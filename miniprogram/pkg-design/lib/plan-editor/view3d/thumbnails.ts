// 效果图结果页的房间视角缩略图与户型平面图：在页面隐藏的画布上按服务端出图机位逐个截图，
// 平面图沿用编辑器的示意图样式并高亮当前房间。
// 预览缩略图直接使用参数化 3D 立即出图，不阻塞等待远程 GLB 模型下载。
// 结果页在主包，经 require.async 按需加载本模块，three.js 仍只留在设计分包。
import type { Document } from "../core/model";
import { contains } from "../core/geometry";
import { regions } from "../core/projection";
import { Plan3D, type ShotCamera } from "./render";
import { fit, render as drawPlan } from "../view2d/render";

export type ThumbnailCamera = ShotCamera;

// 同时用于底部空间栏和大图区，按大图区清晰度导出。
const EXPORT_WIDTH = 720;
const EXPORT_HEIGHT = 960;
let fileSequence = 0;

type ThumbnailCanvas = WechatMiniprogram.Canvas;

export class RoomThumbnailRenderer {
  private view: Plan3D;
  private loaded: Document | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(private canvas: ThumbnailCanvas, private width: number, private height: number, dpr: number) {
    this.view = new Plan3D(canvas, width, height, dpr);
  }

  /** 串行截图，返回本地图片路径；房间地面标高叠加到机位高度上。 */
  capture(document: Document, camera: ThumbnailCamera, elevation = 0): Promise<string> {
    const task = this.queue.then(() => this.shoot(document, camera, elevation));
    this.queue = task.catch(() => undefined);
    return task;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.view.dispose();
  }

  private shoot(document: Document, camera: ThumbnailCamera, elevation: number): Promise<string> {
    if (this.disposed) return Promise.reject(new Error("缩略图画布已释放"));
    if (this.loaded !== document) {
      this.view.update(document);
      this.loaded = document;
    }
    return new Promise<string>((resolve, reject) => {
      const shoot = () => {
        if (this.disposed) { reject(new Error("缩略图画布已释放")); return; }
        const draw = () => this.view.shoot(camera, elevation);
        try { draw(); } catch (error) { reject(error); return; }
        // 绘制与导出放在同一帧，避免缓冲区被清空后截到空白。
        this.export(draw).then(resolve, reject);
      };
      // 真机 WebGL 提交是异步的，跨两帧后再绘制导出，避免首帧空缓冲。
      if (typeof this.canvas.requestAnimationFrame === "function") {
        this.canvas.requestAnimationFrame(() => this.canvas.requestAnimationFrame(shoot));
      } else {
        setTimeout(shoot, 34);
      }
    });
  }

  private export(redraw: () => void): Promise<string> {
    return new Promise((resolve, reject) => {
      wx.canvasToTempFilePath({
        canvas: this.canvas,
        x: 0,
        y: 0,
        width: this.width,
        height: this.height,
        destWidth: EXPORT_WIDTH,
        destHeight: EXPORT_HEIGHT,
        fileType: "jpg",
        quality: 0.85,
        success: result => resolve(result.tempFilePath),
        fail: error => {
          // 部分真机基础库对 WebGL canvasToTempFilePath 会失败，改读画布数据写入本地文件。
          // 失败回调已不在绘制那一帧，先重绘再同步读取。
          try { redraw(); resolve(this.writeDataUrl()); } catch (fallback) {
            reject(new Error(`${error.errMsg}; ${fallback instanceof Error ? fallback.message : String(fallback)}`));
          }
        },
      });
    });
  }

  private writeDataUrl(): string {
    const dataUrl = this.canvas.toDataURL("image/jpeg", 0.85);
    const marker = dataUrl.indexOf(";base64,");
    if (marker < 0) throw new Error("画布未返回图片数据");
    // 循环覆盖有限数量的文件，避免反复进入页面占满本地存储。
    fileSequence = (fileSequence + 1) % 32;
    const path = `${wx.env.USER_DATA_PATH}/room-thumb-${fileSequence}.jpg`;
    wx.getFileSystemManager().writeFileSync(path, dataUrl.slice(marker + 8), "base64");
    return path;
  }
}

/** 交互式视角调整预览器：绑定到可见 WebGL 画布，随手势实时按机位重绘 3D 房间。 */
export class RoomCameraPreviewer {
  private view: Plan3D;
  private loaded: Document | null = null;
  private disposed = false;

  constructor(canvas: ThumbnailCanvas, width: number, height: number, dpr: number) {
    this.view = new Plan3D(canvas, width, height, dpr);
  }

  render(document: Document, camera: ThumbnailCamera, elevation = 0): void {
    if (this.disposed) return;
    if (this.loaded !== document) {
      this.view.update(document);
      this.loaded = document;
    }
    this.view.shoot(camera, elevation);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.view.dispose();
  }
}

const MARGIN_DIRECTIONS: [number, number][] = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, 0.7071], [-0.7071, -0.7071],
];

/**
 * 为指定房间生成机位水平坐标安全校验器：限制在房间轮廓多边形内并距墙保留安全边距，
 * 若默认机位本身紧贴墙体（如狭小卫生间）则自动降级边距，避免卡死无法移动。
 */
export function createRoomSafePointChecker(
  document: Document,
  roomId: string,
  referenceEye?: { x: number; y: number },
): (point: { x: number; y: number }) => boolean {
  const region = regions(document).find(item => item.id === roomId);
  if (!region) return () => true;
  const insideWithMargin = (p: { x: number; y: number }, marginMm: number): boolean => {
    if (!contains(region.polygon, p)) return false;
    if (marginMm <= 0) return true;
    return MARGIN_DIRECTIONS.every(([dx, dy]) => contains(region.polygon, { x: p.x + dx * marginMm, y: p.y + dy * marginMm }));
  };
  let margin = 280;
  if (referenceEye && !insideWithMargin(referenceEye, margin)) {
    margin = insideWithMargin(referenceEye, 140) ? 140 : 0;
  }
  return point => insideWithMargin(point, margin);
}

/** 在 2D 画布上绘制整户方案平面图（高亮当前房间）并导出为本地图片，供结果页「我的户型图」展示。 */
export function exportFloorplan(
  canvas: WechatMiniprogram.Canvas,
  width: number,
  height: number,
  dpr: number,
  document: Document,
  selectedRoom?: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);
      drawPlan(ctx, document, fit(document, width, height), null, undefined, new Set(), [], undefined, { schematic: true, selectedRoom });
    } catch (error) {
      reject(error);
      return;
    }
    wx.canvasToTempFilePath({
      canvas,
      x: 0,
      y: 0,
      width,
      height,
      destWidth: width * 2,
      destHeight: height * 2,
      fileType: "png",
      success: result => resolve(result.tempFilePath),
      fail: error => reject(new Error(error.errMsg)),
    });
  });
}
