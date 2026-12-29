// 效果图结果页的房间视角缩略图、4:3 AI 离屏底图与户型平面图。
// 结果页在主包，经 require.async 按需加载本模块，three.js 与 @tonycc/plan-editor 仍只留在设计分包。
import { recommendRoomCameras, type RoomCameraPreset } from "@tonycc/plan-editor";
import type { Document } from "../core/model";
import { contains } from "../core/geometry";
import { regions } from "../core/projection";
import { Plan3D, type ShotCamera } from "./render";
import { fit, render as drawPlan } from "../view2d/render";

export type ThumbnailCamera = ShotCamera;

export interface RecommendedRoomCamera {
  id: string;
  roomId: string;
  roomType: string;
  roomName: string;
  focalZone: "default" | "living" | "dining";
  label: string;
  camera: ShotCamera;
}

export interface AiBaseFrameCaptureResult {
  filePath: string;
  width: number;
  height: number;
  byteLength: number;
  clayCategories: string[];
}

// 3:4 竖幅缩略图尺寸。
const EXPORT_WIDTH = 480;
const EXPORT_HEIGHT = 640;
// 移动端直通出图离屏底图规范：固定 960×1280（3:4 竖幅）JPEG，初始 quality=0.88，硬限 ≤ 1 MB。
export const AI_BASE_FRAME_WIDTH = 960;
export const AI_BASE_FRAME_HEIGHT = 1280;
export const AI_BASE_FRAME_ASPECT = AI_BASE_FRAME_WIDTH / AI_BASE_FRAME_HEIGHT;
export const AI_BASE_FRAME_MAX_BYTES = 1_048_576;
const AI_BASE_FRAME_QUALITIES = [0.88, 0.82, 0.74, 0.65];

let fileSequence = 0;
let baseFrameSequence = 0;

function presetToShotCamera(preset: RoomCameraPreset): ShotCamera {
  // 3:4 竖幅室内摄影构图：将 4:3 推荐垂直视场映射到 72°~82°（约 20~22mm 等效广角），
  // 再按 3:4 宽高比换算为水平视场角，避免竖屏出现过度鱼眼拉伸。
  const targetFovV = Math.min(82, Math.max(72, preset.fovV + 10));
  const halfVRad = ((targetFovV / 2) * Math.PI) / 180;
  const hDeg = (2 * Math.atan(Math.tan(halfVRad) * AI_BASE_FRAME_ASPECT) * 180) / Math.PI;
  return {
    eye: { x: Math.round(preset.eye.x * 1000), y: Math.round(-preset.eye.z * 1000) },
    target: { x: Math.round(preset.target.x * 1000), y: Math.round(-preset.target.z * 1000) },
    eye_height_mm: Math.round(preset.eye.y * 1000),
    target_height_mm: Math.round(preset.target.y * 1000),
    fov_horizontal_deg: Math.round(hDeg * 10) / 10,
  };
}

/** 本地计算 3:4 竖幅室内焦点机位（零网络请求；living_dining 自动输出「看客厅 / 看餐厅」双焦点）。 */
export function recommendRoomCameraViews(document: Document): RecommendedRoomCamera[] {
  return recommendRoomCameras(document, undefined, 4 / 3).map(preset => ({
    id: preset.id,
    roomId: preset.roomId,
    roomType: preset.roomType,
    roomName: preset.roomName,
    focalZone: preset.focalZone,
    label: preset.label,
    camera: presetToShotCamera(preset),
  }));
}

function measureFileBytes(path: string): number {
  try {
    const stat = wx.getFileSystemManager().statSync(path) as { size?: number };
    return typeof stat?.size === "number" ? stat.size : 0;
  } catch {
    return 0;
  }
}

type ThumbnailCanvas = WechatMiniprogram.Canvas;

export class RoomThumbnailRenderer {
  private view: Plan3D;
  private loaded: Document | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(private canvas: ThumbnailCanvas, private width: number, private height: number, dpr: number) {
    // 离屏截图必须开启 preserveDrawingBuffer，否则微信真机异步 canvasToTempFilePath 会读到已清空的空白缓冲。
    const effectiveDpr = Math.max(2, Math.min(3, dpr || 2));
    this.view = new Plan3D(canvas, width, height, effectiveDpr, { preserveDrawingBuffer: true });
  }

  /** 串行截图，返回本地 4:3 缩略图路径；房间地面标高叠加到机位高度上。 */
  capture(document: Document, camera: ThumbnailCamera, elevation = 0): Promise<string> {
    const task = this.queue.then(() => this.shoot(document, camera, elevation));
    this.queue = task.catch(() => undefined);
    return task;
  }

  /**
   * 离屏导出 1280×960（4:3）AI 直通出图底图：
   * - 等待场景内所有真实 .glb 模型加载完成；
   * - 临时隐藏选中高亮与辅助线，程序化占位家具切换为暖灰石膏素模（#d8d5ce, roughness: 0.85）；
   * - 提取视锥内可见素模家具中文品类（clayCategories，去重 ≤ 20）；
   * - JPEG quality=0.88 导出，体积 > 1MB 时自动降质量重试；完成后无痕恢复原材质与视口。
   */
  captureAiBaseFrame(document: Document, camera: ThumbnailCamera, elevation = 0): Promise<AiBaseFrameCaptureResult> {
    const task = this.queue.then(() => this.shootAiBaseFrame(document, camera, elevation));
    this.queue = task.catch(() => undefined);
    return task;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.view.dispose();
  }

  private async shootAiBaseFrame(document: Document, camera: ThumbnailCamera, elevation: number): Promise<AiBaseFrameCaptureResult> {
    if (this.disposed) throw new Error("离屏画布已释放");
    if (this.loaded !== document) {
      this.view.update(document);
      this.loaded = document;
    }
    await this.view.modelsSettled();
    if (this.disposed) throw new Error("离屏画布已释放");

    await new Promise<void>(resolve => {
      if (typeof this.canvas.requestAnimationFrame === "function") {
        this.canvas.requestAnimationFrame(() => this.canvas.requestAnimationFrame(() => resolve()));
      } else {
        setTimeout(resolve, 34);
      }
    });
    if (this.disposed) throw new Error("离屏画布已释放");

    const { clayCategories, redraw, restore } = this.view.shootClay(
      camera,
      elevation,
      AI_BASE_FRAME_WIDTH,
      AI_BASE_FRAME_HEIGHT,
    );
    try {
      let lastPath = "";
      let lastSize = 0;
      for (const quality of AI_BASE_FRAME_QUALITIES) {
        redraw();
        lastPath = await this.exportFrame(
          redraw,
          this.width,
          this.height,
          AI_BASE_FRAME_WIDTH,
          AI_BASE_FRAME_HEIGHT,
          quality,
          true,
        );
        lastSize = measureFileBytes(lastPath);
        if (lastSize <= AI_BASE_FRAME_MAX_BYTES) {
          return {
            filePath: lastPath,
            width: AI_BASE_FRAME_WIDTH,
            height: AI_BASE_FRAME_HEIGHT,
            byteLength: lastSize,
            clayCategories,
          };
        }
      }
      return {
        filePath: lastPath,
        width: AI_BASE_FRAME_WIDTH,
        height: AI_BASE_FRAME_HEIGHT,
        byteLength: lastSize,
        clayCategories,
      };
    } finally {
      restore();
    }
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
    return this.exportFrame(redraw, this.width, this.height, EXPORT_WIDTH, EXPORT_HEIGHT, 0.85, false);
  }

  private exportFrame(
    redraw: () => void,
    srcWidth: number,
    srcHeight: number,
    destWidth: number,
    destHeight: number,
    quality: number,
    isBaseFrame: boolean,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      wx.canvasToTempFilePath({
        canvas: this.canvas,
        x: 0,
        y: 0,
        width: srcWidth,
        height: srcHeight,
        destWidth,
        destHeight,
        fileType: "jpg",
        quality,
        success: result => resolve(result.tempFilePath),
        fail: error => {
          // 部分真机基础库对 WebGL canvasToTempFilePath 会失败，改读画布数据写入本地文件。
          // 失败回调已不在绘制那一帧，先重绘再同步读取。
          try { redraw(); resolve(this.writeDataUrl(quality, isBaseFrame)); } catch (fallback) {
            reject(new Error(`${error.errMsg}; ${fallback instanceof Error ? fallback.message : String(fallback)}`));
          }
        },
      });
    });
  }

  private writeDataUrl(quality = 0.85, isBaseFrame = false): string {
    const dataUrl = this.canvas.toDataURL("image/jpeg", quality);
    const marker = dataUrl.indexOf(";base64,");
    if (marker < 0) throw new Error("画布未返回图片数据");
    const prefix = isBaseFrame ? "ai-base-frame" : "room-thumb";
    const seq = isBaseFrame ? (baseFrameSequence = (baseFrameSequence + 1) % 8) : (fileSequence = (fileSequence + 1) % 32);
    const path = `${wx.env.USER_DATA_PATH}/${prefix}-${seq}.jpg`;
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
