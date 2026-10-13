// 家具模型下载与模板缓存：签名 URL 下载 GLB 字节 → 解析为模板 → 每次摆放取 clone（几何与材质共享）。
// 下载链沿用已在真机验证的做法：先 wx.request 取 arraybuffer，失败或超时改走 wx.downloadFile；
// 贴图字节写临时文件后交给 TextureLoader，开发者工具读不了刚写的临时文件时改用 data URL。
import type { ThreeNamespace, ThreeObject, ThreeTexture } from "threejs-miniprogram";
import type { LoadTexture } from "./glb";

const DOWNLOAD_TIMEOUT_MS = 12000;
const REQUEST_TIMEOUT_MS = 8000;
const BYTE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const BYTE_CACHE_MAX_ENTRIES = 48;
const MAX_CONCURRENT = 4;

function removeFile(filePath: string) {
  try { wx.getFileSystemManager().unlink({ filePath, fail: () => {} }); } catch { /* 清理失败不影响结果。 */ }
}

/** request 与 downloadFile 共用总时限；切换路径时中止旧任务。 */
export function downloadBytes(url: string, timeoutMs = DOWNLOAD_TIMEOUT_MS): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    let settled = false, phase = 0, task: { abort: () => void } | undefined;
    const deadline = Date.now() + timeoutMs;
    const finish = (buffer?: ArrayBuffer, error?: Error) => {
      if (settled) return;
      settled = true; clearTimeout(total); clearTimeout(fallbackTimer);
      if (error) { task?.abort(); reject(error); } else resolve(buffer!);
    };
    const total = setTimeout(() => finish(undefined, new Error("家具模型下载超时")), timeoutMs);
    const current = (value: number) => !settled && phase === value;
    const fallback = () => {
      if (!current(0)) return;
      phase = 1; clearTimeout(fallbackTimer); task?.abort();
      const remaining = deadline - Date.now();
      if (remaining <= 0) { finish(undefined, new Error("家具模型下载超时")); return; }
      try {
        task = wx.downloadFile({
          url, timeout: remaining,
          success: response => {
            if (!current(1)) { removeFile(response.tempFilePath); return; }
            if (response.statusCode !== 200) { removeFile(response.tempFilePath); finish(undefined, new Error(`家具模型下载失败 HTTP ${response.statusCode}`)); return; }
            wx.getFileSystemManager().readFile({
              filePath: response.tempFilePath,
              success: result => { removeFile(response.tempFilePath); if (current(1)) finish(result.data as ArrayBuffer); },
              fail: () => { removeFile(response.tempFilePath); if (current(1)) finish(undefined, new Error("读取家具模型失败")); },
            });
          },
          fail: () => { if (current(1)) finish(undefined, new Error("家具模型下载失败")); },
        });
      } catch { finish(undefined, new Error("家具模型下载失败")); }
    };
    const fallbackTimer = setTimeout(fallback, Math.min(REQUEST_TIMEOUT_MS, timeoutMs));
    try {
      task = wx.request({
        url, responseType: "arraybuffer", timeout: Math.min(REQUEST_TIMEOUT_MS, timeoutMs),
        success: response => {
          if (!current(0)) return;
          if (response.statusCode === 200 && response.data instanceof ArrayBuffer) finish(response.data);
          else fallback();
        },
        fail: fallback,
      });
    } catch { fallback(); }
  });
}

/** 按内容哈希缓存 GLB 字节的有界 LRU；跨页面共享，签名 URL 过期不影响已下载内容。
 * 同时下载数受限：小程序网络请求并发有上限，不能被家具模型占满。 */
export class ModelByteCache {
  private completed = new Map<string, ArrayBuffer>();
  private pending = new Map<string, Promise<ArrayBuffer>>();
  private waiting: (() => void)[] = [];
  private active = 0;
  private bytes = 0;
  constructor(private download: (url: string) => Promise<ArrayBuffer> = downloadBytes, private maxBytes = BYTE_CACHE_MAX_BYTES, private maxEntries = BYTE_CACHE_MAX_ENTRIES, private maxConcurrent = MAX_CONCURRENT) {}
  load(hash: string, url: string): Promise<ArrayBuffer> {
    const cached = this.completed.get(hash);
    if (cached) { this.completed.delete(hash); this.completed.set(hash, cached); return Promise.resolve(cached); }
    const pending = this.pending.get(hash);
    if (pending) return pending;
    const promise = this.slot().then(() => this.download(url)).then(buffer => {
      if (buffer.byteLength <= this.maxBytes) {
        this.completed.set(hash, buffer); this.bytes += buffer.byteLength;
        while (this.bytes > this.maxBytes || this.completed.size > this.maxEntries) {
          const oldest = this.completed.keys().next().value!;
          this.bytes -= this.completed.get(oldest)!.byteLength; this.completed.delete(oldest);
        }
      }
      return buffer;
    }).finally(() => { this.pending.delete(hash); this.active -= 1; this.waiting.shift()?.(); });
    this.pending.set(hash, promise);
    return promise;
  }
  forget(hash: string) {
    const buffer = this.completed.get(hash);
    if (buffer) { this.bytes -= buffer.byteLength; this.completed.delete(hash); }
  }
  private slot(): Promise<void> {
    // 占位在下载开始前计数，释放时唤醒一个等待者，等待者直接继承该名额。
    if (this.active < this.maxConcurrent) { this.active += 1; return Promise.resolve(); }
    return new Promise(resolve => this.waiting.push(() => { this.active += 1; resolve(); }));
  }
}

export const sharedModelBytes = new ModelByteCache();

let textureSequence = 0;
const isDevtools = (() => {
  try { return wx.getDeviceInfo().platform === "devtools"; } catch { return false; }
})();

/** 贴图工厂：字节写临时文件 → 画布作用域内的 TextureLoader 加载，失败退回 data URL。 */
export function wxTextureLoader(t: ThreeNamespace): LoadTexture {
  return (bytes, mime) => new Promise<ThreeTexture>((resolve, reject) => {
    const filePath = `${wx.env.USER_DATA_PATH}/furniture_tex_${Date.now()}_${textureSequence++}.${mime.includes("png") ? "png" : "jpg"}`;
    let written = false;
    const cleanup = () => { if (written) { written = false; removeFile(filePath); } };
    const asDataUrl = () => {
      const base64 = wx.arrayBufferToBase64(bytes.slice().buffer as ArrayBuffer);
      new t.TextureLoader().load(`data:${mime};base64,${base64}`, tex => { cleanup(); resolve(tex); }, undefined, () => { cleanup(); reject(new Error("家具贴图加载失败")); });
    };
    if (isDevtools) { asDataUrl(); return; }
    wx.getFileSystemManager().writeFile({
      filePath, data: bytes.slice().buffer as ArrayBuffer,
      success: () => { written = true; new t.TextureLoader().load(filePath, tex => { cleanup(); resolve(tex); }, undefined, () => { cleanup(); asDataUrl(); }); },
      fail: asDataUrl,
    });
  });
}

export type ParseModel = (buffer: ArrayBuffer) => Promise<ThreeObject>;

/** 单个 WebGL 上下文内的模型模板；失败的模型一段时间内不再重试，避免反复下载。 */
export class ModelTemplates {
  private templates = new Map<string, ThreeObject>();
  private loading = new Set<string>();
  private failedUntil = new Map<string, number>();
  private disposed = false;
  constructor(private parse: ParseModel, private bytes: Pick<ModelByteCache, "load" | "forget"> = sharedModelBytes, private retryMs = 60000, private now = () => Date.now()) {}
  get(hash: string) { return this.templates.get(hash) ?? null; }
  get busy() { return this.loading.size > 0; }
  /** 未加载时开始加载；加载中或近期失败时不重复发起，完成后回调 onReady。 */
  request(hash: string, url: string, onReady: () => void): void {
    if (this.disposed || this.templates.has(hash) || this.loading.has(hash) || (this.failedUntil.get(hash) ?? 0) > this.now()) return;
    this.loading.add(hash);
    this.bytes.load(hash, url).then(buffer => this.parse(buffer).catch(error => { this.bytes.forget(hash); throw error; })).then(template => {
      this.loading.delete(hash);
      if (this.disposed) { disposeObject(template); return; }
      this.templates.set(hash, template); onReady();
    }, (error: unknown) => {
      this.loading.delete(hash);
      this.failedUntil.set(hash, this.now() + this.retryMs);
      console.warn(`[家具模型] 加载失败 ${url.split("?")[0]}：`, error instanceof Error ? error.message : error);
    });
  }
  dispose() {
    this.disposed = true;
    for (const template of this.templates.values()) disposeObject(template);
    this.templates.clear();
  }
}

export function disposeObject(object: ThreeObject) {
  const materials = new Set<unknown>();
  object.traverse(node => {
    node.geometry?.dispose();
    if (node.material) for (const m of Array.isArray(node.material) ? node.material : [node.material]) {
      if (materials.has(m)) continue;
      materials.add(m); m.map?.dispose(); m.dispose();
    }
  });
}
