// 效果图结果页的房间视角缩略图：在页面隐藏的 WebGL 画布上按服务端出图机位逐个截图。
// 结果页在主包，经 require.async 按需加载本模块，three.js 仍只留在设计分包。
import type { Document } from "../core/model";
import { Plan3D, type ShotCamera } from "./render";

export type ThumbnailCamera = ShotCamera;

const EXPORT_WIDTH = 360;
const EXPORT_HEIGHT = 480;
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
    return new Promise((resolve, reject) => {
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
