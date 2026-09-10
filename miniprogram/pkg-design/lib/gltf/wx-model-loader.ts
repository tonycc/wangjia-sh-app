// 小程序端 glTF 模型加载器:COS 下载 → mini-gltf 解析 → wx 临时文件建贴图。
// 模型加载链已完成真机验证。按 URL 缓存模型模板,每次摆位取 clone。
import type { ThreeNamespace, ThreeObject, ThreeTexture } from "threejs-miniprogram";
import { parseGlb } from "./mini-gltf";
import { sharedModelByteCache } from "./model-byte-cache";

let texSeq = 0;

// 开发者工具判定:其 __usr__ 静态服务读不了刚写入的临时文件(500),
// 贴图直接走 data URL,不浪费一次注定失败的请求。真机行为不变。
const isDevtools = (() => {
  try {
    return wx.getDeviceInfo().platform === "devtools";
  } catch {
    try {
      return wx.getSystemInfoSync().platform === "devtools";
    } catch {
      return false;
    }
  }
})();

// 贴图工厂:图字节写临时文件 → scoped TextureLoader 加载(真机首验的核心风险,已通过)。
// 导出复用:地板贴图也走这条(包内路径直接给 TextureLoader 在真机上不生效)。
export function makeWxLoadTexture(three: ThreeNamespace) {
  return (bytes: Uint8Array, mime: string): Promise<ThreeTexture> =>
    new Promise((resolve, reject) => {
      const ext = mime.indexOf("png") >= 0 ? "png" : "jpg";
      const filePath = `${wx.env.USER_DATA_PATH}/fmodel_${Date.now()}_${texSeq++}.${ext}`;
      let tempFileCreated = false;
      let tempFileRemoved = false;
      const removeTempFile = (): void => {
        if (!tempFileCreated || tempFileRemoved) {
          return;
        }
        tempFileRemoved = true;
        try {
          wx.getFileSystemManager().unlink({
            filePath,
            fail: () => {},
          });
        } catch {
          // 文件清理不能覆盖已经完成的贴图加载结果。
        }
      };
      // 兜底:开发者工具的 __usr__ 静态服务对刚写入的临时文件可能 500(真机无此问题),
      // 退而用 data URL 直载(内存换可用;真机若不支持也不会比直接失败更差)
      const loadAsDataUrl = (): void => {
        const base64 = wx.arrayBufferToBase64(bytes.slice().buffer as ArrayBuffer);
        new three.TextureLoader().load(
          `data:${mime};base64,${base64}`,
          (tex) => {
            removeTempFile();
            resolve(tex);
          },
          undefined,
          () => {
            removeTempFile();
            reject(new Error("贴图加载失败(临时文件与 data URL 均不可用)"));
          },
        );
      };
      if (isDevtools) {
        loadAsDataUrl();
        return;
      }
      wx.getFileSystemManager().writeFile({
        data: bytes.slice().buffer as ArrayBuffer,
        filePath,
        success: () => {
          tempFileCreated = true;
          new three.TextureLoader().load(
            filePath,
            (tex) => {
              // TextureLoader 回调时图片字节已进入内存，临时文件无需长期保留。
              removeTempFile();
              resolve(tex);
            },
            undefined,
            () => {
              removeTempFile();
              loadAsDataUrl();
            },
          );
        },
        fail: () => loadAsDataUrl(),
      });
    });
}

// 模型模板缓存(按 URL):同一模型只下载+解析一次,每次摆位取 clone(几何/材质共享)。
export class FurnitureModelCache {
  private readonly templates = new Map<string, Promise<ThreeObject>>();
  private readonly continueByKey = new Map<string, () => boolean>();
  private readonly three: ThreeNamespace;
  private generation = 0;

  constructor(three: ThreeNamespace) {
    this.three = three;
  }

  // 取模型模板的克隆(可安全放进场景做变换,不影响缓存模板)。
  // cacheKey 优先用 content_hash：签名 URL 会过期，内容不变时应复用已下载字节。
  loadClone(url: string, cacheKey?: string, shouldContinue?: () => boolean): Promise<ThreeObject> {
    if (shouldContinue && !shouldContinue()) return Promise.reject(new Error("家具模型加载已取消"));
    const key = cacheKey || url;
    // 同一 Viewer 重建场景会复用在途字节，以最新批次判断是否还需要解析。
    this.continueByKey.set(key, shouldContinue ?? (() => true));
    let template = this.templates.get(key);
    if (!template) {
      const generation = this.generation;
      template = sharedModelByteCache.load(url, cacheKey).then((buffer) => {
        if (generation !== this.generation || !this.continueByKey.get(key)?.()) {
          throw new Error("家具模型加载已取消");
        }
        return Promise.resolve().then(() => parseGlb(
          this.three, buffer, makeWxLoadTexture(this.three),
        )).catch((error: unknown) => {
          sharedModelByteCache.forget(url, cacheKey, buffer);
          throw error;
        });
      });
      this.templates.set(key, template);
      // 加载失败不留缓存:一次网络抖动不应让该模型在组件生命周期内永久不可用
      const currentTemplate = template;
      template.catch(() => {
        if (this.templates.get(key) === currentTemplate) {
          this.templates.delete(key);
          this.continueByKey.delete(key);
        }
      });
    }
    return template.then((group) => {
      if (shouldContinue && !shouldContinue()) throw new Error("家具模型加载已取消");
      return group.clone();
    });
  }

  clear(): void {
    // 模板的 GL 资源随渲染器 dispose / 页面销毁释放;这里仅清引用,允许 GC
    this.generation += 1;
    this.templates.clear();
    this.continueByKey.clear();
  }
}
