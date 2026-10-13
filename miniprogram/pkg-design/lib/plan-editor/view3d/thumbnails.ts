// 效果图结果页的房间视角缩略图与户型平面图：在页面隐藏的画布上按服务端出图机位逐个截图，
// 平面图沿用编辑器的示意图样式并高亮当前房间。
// 传入 fetchModels 时，缩略图里的家具换成所选风格对应的真实模型（与出图绑定一致），
// 截图前等待模型加载，超时或失败的家具保持参数化外形。
// 结果页在主包，经 require.async 按需加载本模块，three.js 仍只留在设计分包。
import type { Document } from "../core/model";
import { Plan3D, type ShotCamera } from "./render";
import type { FetchModels } from "./furniture-models";
import { fit, render as drawPlan } from "../view2d/render";

export type ThumbnailCamera = ShotCamera;

// 同时用于底部空间栏和大图区，按大图区清晰度导出。
const EXPORT_WIDTH = 720;
const EXPORT_HEIGHT = 960;
// 首次截图最多等这么久让家具模型就位；之后同一方案的截图直接复用已加载的模型。
const MODEL_WAIT_MS = 8000;
let fileSequence = 0;

type ThumbnailCanvas = WechatMiniprogram.Canvas;

export class RoomThumbnailRenderer {
  private view: Plan3D;
  private loaded: Document | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(private canvas: ThumbnailCanvas, private width: number, private height: number, dpr: number, fetchModels?: FetchModels) {
    this.view = new Plan3D(canvas, width, height, dpr);
    if (fetchModels) this.view.enableModels(fetchModels);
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
    return this.view.modelsSettled(MODEL_WAIT_MS).then(() => new Promise<string>((resolve, reject) => {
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
    }));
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
      drawPlan(ctx, document, fit(document, width, height), null, undefined, new Set(), [], undefined, undefined, { schematic: true, selectedRoom });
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
