// 只跨 Viewer 共享不可变 GLB 字节；Three 对象、材质和贴图仍由各自 WebGL 上下文创建。
export const MODEL_DOWNLOAD_TIMEOUT_MS = 12000;
const MODEL_REQUEST_TIMEOUT_MS = 8000;
const MODEL_CACHE_MAX_BYTES = 32 * 1024 * 1024;

type Download = { cancel: () => void; promise: Promise<ArrayBuffer> };

function removeDownloadFile(filePath: string): void {
  try {
    wx.getFileSystemManager().unlink({ filePath, fail: () => {} });
  } catch {
    // 临时文件清理不能覆盖下载结果。
  }
}

/** request 与 downloadFile 共用总预算，切换路径和超时时中止旧网络任务。 */
function downloadModelBytes(url: string, timeoutMs: number): Download {
  let cancel = () => {};
  const promise = new Promise<ArrayBuffer>((resolve, reject) => {
    let settled = false;
    let phase = 0;
    let task: { abort: () => void } | undefined;
    const deadline = Date.now() + timeoutMs;
    const finish = (buffer?: ArrayBuffer, error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
      if (error) {
        task?.abort();
        reject(error);
      } else {
        resolve(buffer!);
      }
    };
    const totalTimer = setTimeout(() => {
      finish(undefined, new Error("家具模型下载超时，请重新加载"));
    }, timeoutMs);
    cancel = () => finish(undefined, new Error("家具模型下载已取消"));
    const current = (value: number) => !settled && phase === value;
    const fallback = (): void => {
      if (!current(0)) return;
      phase = 1;
      if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
      task?.abort();
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        finish(undefined, new Error("家具模型下载超时，请重新加载"));
        return;
      }
      try {
        task = wx.downloadFile({
          url,
          timeout: remaining,
          success: (response) => {
            if (!current(1)) {
              removeDownloadFile(response.tempFilePath);
              return;
            }
            if (response.statusCode !== 200) {
              removeDownloadFile(response.tempFilePath);
              finish(undefined, new Error(`下载模型 HTTP ${response.statusCode}`));
              return;
            }
            wx.getFileSystemManager().readFile({
              filePath: response.tempFilePath,
              success: (result) => {
                // 文件完成读取即可回收，模型字节不依赖临时下载文件存活。
                removeDownloadFile(response.tempFilePath);
                if (current(1)) finish(result.data as ArrayBuffer);
              },
              fail: () => {
                removeDownloadFile(response.tempFilePath);
                if (current(1)) finish(undefined, new Error("读取模型下载文件失败"));
              },
            });
          },
          fail: () => {
            if (current(1)) finish(undefined, new Error("家具模型下载失败，请重新加载"));
          },
        });
      } catch {
        finish(undefined, new Error("家具模型下载失败，请重新加载"));
      }
    };
    const fallbackTimer = setTimeout(fallback, Math.min(MODEL_REQUEST_TIMEOUT_MS, timeoutMs));
    try {
      task = wx.request({
        url,
        responseType: "arraybuffer",
        timeout: Math.min(MODEL_REQUEST_TIMEOUT_MS, timeoutMs),
        success: (response) => {
          if (!current(0)) return;
          if (response.statusCode === 200 && response.data instanceof ArrayBuffer) {
            finish(response.data);
          } else {
            fallback();
          }
        },
        fail: fallback,
      });
    } catch {
      fallback();
    }
  });
  return { cancel: () => cancel(), promise };
}

type DownloadJob = {
  cancel?: () => void;
  deadline: number;
  key: string;
  promise: Promise<ArrayBuffer>;
  reject: (reason: Error) => void;
  resolve: (buffer: ArrayBuffer) => void;
  settled: boolean;
  started: boolean;
  timer?: ReturnType<typeof setTimeout>;
  url: string;
};

/** 有界 LRU 与在途去重；排队时间也计入总预算，不把单次失败保留为缓存。 */
export class ModelByteCache {
  private readonly completed = new Map<string, ArrayBuffer>();
  private readonly pending = new Map<string, DownloadJob>();
  private readonly queue: DownloadJob[] = [];
  private bytes = 0;
  private active = 0;

  constructor(private readonly options: {
    maxBytes?: number;
    maxEntries?: number;
    maxConcurrent?: number;
    maxPending?: number;
    timeoutMs?: number;
  } = {}) {}

  private key(url: string, contentHash?: string): string {
    return contentHash && contentHash !== url ? `hash:${contentHash}` : `url:${url}`;
  }

  load(url: string, contentHash?: string): Promise<ArrayBuffer> {
    const key = this.key(url, contentHash);
    const cached = this.completed.get(key);
    if (cached) {
      this.completed.delete(key);
      this.completed.set(key, cached);
      return Promise.resolve(cached);
    }
    const pending = this.pending.get(key);
    if (pending) return pending.promise;
    if (this.pending.size >= (this.options.maxPending ?? 64)) {
      return Promise.reject(new Error("家具模型加载队列已满，请稍后重试"));
    }
    let resolve!: (buffer: ArrayBuffer) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<ArrayBuffer>((done, fail) => { resolve = done; reject = fail; });
    const timeout = this.options.timeoutMs ?? MODEL_DOWNLOAD_TIMEOUT_MS;
    const job: DownloadJob = {
      deadline: Date.now() + timeout, key, promise, reject, resolve,
      settled: false, started: false, url,
    };
    job.timer = setTimeout(() => this.finish(job, undefined, new Error("家具模型下载超时，请重新加载")), timeout);
    this.pending.set(key, job);
    this.queue.push(job);
    this.drain();
    return promise;
  }

  /** 解析失败时移除该份字节；旧失败不能误删重试刚写入的新内容。 */
  forget(url: string, contentHash?: string, expected?: ArrayBuffer): void {
    const key = this.key(url, contentHash);
    const current = this.completed.get(key);
    if (current && (!expected || expected === current)) {
      this.bytes -= current.byteLength;
      this.completed.delete(key);
    }
  }

  private drain(): void {
    while (this.active < (this.options.maxConcurrent ?? 6) && this.queue.length > 0) {
      const job = this.queue.shift()!;
      if (job.settled) continue;
      const remaining = job.deadline - Date.now();
      if (remaining <= 0) {
        this.finish(job, undefined, new Error("家具模型下载超时，请重新加载"));
        continue;
      }
      job.started = true;
      this.active += 1;
      const download = downloadModelBytes(job.url, remaining);
      job.cancel = download.cancel;
      void download.promise.then(
        (buffer) => this.finish(job, buffer),
        (error: Error) => this.finish(job, undefined, error),
      );
    }
  }

  private finish(job: DownloadJob, buffer?: ArrayBuffer, error?: Error): void {
    if (job.settled) return;
    job.settled = true;
    if (job.timer !== undefined) clearTimeout(job.timer);
    this.pending.delete(job.key);
    if (job.started) this.active -= 1;
    else {
      const queuedIndex = this.queue.indexOf(job);
      if (queuedIndex >= 0) this.queue.splice(queuedIndex, 1);
    }
    if (error) {
      job.cancel?.();
      job.reject(error);
    } else {
      const maxBytes = this.options.maxBytes ?? MODEL_CACHE_MAX_BYTES;
      const maxEntries = this.options.maxEntries ?? 32;
      if (buffer!.byteLength <= maxBytes && maxEntries > 0) {
        this.completed.set(job.key, buffer!);
        this.bytes += buffer!.byteLength;
        while (this.bytes > maxBytes || this.completed.size > maxEntries) {
          const oldest = this.completed.keys().next().value!;
          this.bytes -= this.completed.get(oldest)!.byteLength;
          this.completed.delete(oldest);
        }
      }
      job.resolve(buffer!);
    }
    this.drain();
  }
}

export const sharedModelByteCache = new ModelByteCache();
