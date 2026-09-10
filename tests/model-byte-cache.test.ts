import { afterEach, describe, expect, it, vi } from "vitest";

type RequestOptions = Record<string, any>;

function network() {
  const requests: Array<{ options: RequestOptions; abort: ReturnType<typeof vi.fn> }> = [];
  const downloads: Array<{ options: RequestOptions; abort: ReturnType<typeof vi.fn> }> = [];
  const readFile = vi.fn();
  const unlink = vi.fn();
  const request = vi.fn((options: RequestOptions) => {
    const item = { options, abort: vi.fn(() => options.fail?.({ errMsg: "abort" })) };
    requests.push(item);
    return item;
  });
  const downloadFile = vi.fn((options: RequestOptions) => {
    const item = { options, abort: vi.fn(() => options.fail?.({ errMsg: "abort" })) };
    downloads.push(item);
    return item;
  });
  vi.stubGlobal("wx", {
    request, downloadFile, getDeviceInfo: () => ({ platform: "devtools" }),
    getFileSystemManager: () => ({ readFile, unlink }),
  });
  return { requests, downloads, request, downloadFile, readFile, unlink };
}

afterEach(() => {
  vi.doUnmock("../miniprogram/pkg-design/lib/gltf/mini-gltf");
  vi.useRealTimers();
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("跨 Viewer 模型字节缓存", () => {
  it("同一内容 hash 共用在途下载，签名变更仍命中字节缓存", async () => {
    const { requests } = network();
    const { ModelByteCache } = await import("../miniprogram/pkg-design/lib/gltf/model-byte-cache");
    const cache = new ModelByteCache();
    const first = cache.load("signed-a", "hash-a");
    const second = cache.load("signed-b", "hash-a");
    expect(first).toBe(second);
    expect(requests).toHaveLength(1);
    const bytes = new ArrayBuffer(16);
    requests[0].options.success({ statusCode: 200, data: bytes });
    await expect(first).resolves.toBe(bytes);
    await expect(cache.load("signed-c", "hash-a")).resolves.toBe(bytes);
    expect(requests).toHaveLength(1);
  });

  it("缓存按字节预算淘汰最久未使用内容，超大文件不常驻", async () => {
    const { requests } = network();
    const { ModelByteCache } = await import("../miniprogram/pkg-design/lib/gltf/model-byte-cache");
    const cache = new ModelByteCache({ maxBytes: 16, maxEntries: 8 });
    const fetch = async (hash: string, bytes = 8) => {
      const promise = cache.load(hash, hash);
      requests[requests.length - 1].options.success({ statusCode: 200, data: new ArrayBuffer(bytes) });
      return promise;
    };
    await fetch("a");
    await fetch("b");
    await cache.load("a", "a");
    await fetch("c");
    expect(requests).toHaveLength(3);
    await cache.load("a", "a");
    await fetch("b");
    expect(requests).toHaveLength(4);
    await fetch("large", 17);
    await fetch("large", 17);
    expect(requests).toHaveLength(6);
  });

  it("8秒 request 失败回退只使用剩余4秒，并忽略旧路径晚到成功", async () => {
    vi.useFakeTimers();
    const { requests, downloads, readFile, unlink } = network();
    const { ModelByteCache } = await import("../miniprogram/pkg-design/lib/gltf/model-byte-cache");
    const cache = new ModelByteCache();
    const pending = cache.load("model", "hash");
    let completed = false;
    void pending.then(() => { completed = true; });
    await vi.advanceTimersByTimeAsync(8000);
    expect(requests[0].abort).toHaveBeenCalledOnce();
    expect(downloads[0].options.timeout).toBe(4000);
    requests[0].options.success({ statusCode: 200, data: new ArrayBuffer(1) });
    await Promise.resolve();
    expect(completed).toBe(false);
    const bytes = new ArrayBuffer(2);
    readFile.mockImplementation((options) => options.success({ data: bytes }));
    downloads[0].options.success({ statusCode: 200, tempFilePath: "local-model" });
    await expect(pending).resolves.toBe(bytes);
    expect(unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: "local-model" }));
  });

  it("总预算包含排队，超时中止网络且晚到回包不进入缓存", async () => {
    vi.useFakeTimers();
    const { requests, downloads } = network();
    const { ModelByteCache } = await import("../miniprogram/pkg-design/lib/gltf/model-byte-cache");
    const cache = new ModelByteCache({ maxConcurrent: 1 });
    const first = cache.load("one", "one");
    const queued = cache.load("two", "two");
    const settled = Promise.allSettled([first, queued]);
    await vi.advanceTimersByTimeAsync(12000);
    expect((await settled).every((result) => result.status === "rejected")).toBe(true);
    expect(requests).toHaveLength(1);
    expect(downloads[0].abort).toHaveBeenCalledOnce();
    requests[0].options.success({ statusCode: 200, data: new ArrayBuffer(1) });
    const retry = cache.load("fresh-signature", "one");
    expect(requests).toHaveLength(2);
    requests[1].options.success({ statusCode: 200, data: new ArrayBuffer(2) });
    expect((await retry).byteLength).toBe(2);
  });

  it("网络失败不留坏缓存，重试使用新签名", async () => {
    const { requests, downloads } = network();
    const { ModelByteCache } = await import("../miniprogram/pkg-design/lib/gltf/model-byte-cache");
    const cache = new ModelByteCache();
    const failed = cache.load("expired", "same-hash");
    const rejected = expect(failed).rejects.toThrow("下载失败");
    requests[0].options.fail({ errMsg: "403" });
    downloads[0].options.fail({ errMsg: "403" });
    await rejected;
    const retried = cache.load("fresh", "same-hash");
    expect(requests[1].options.url).toBe("fresh");
    requests[1].options.success({ statusCode: 200, data: new ArrayBuffer(8) });
    await retried;
  });

  it("不同 WebGL 上下文只共用字节，分别解析出各自模型", async () => {
    const { requests } = network();
    const parseGlb = vi.fn(async (three: object) => ({ clone: () => ({ three }) }));
    vi.doMock("../miniprogram/pkg-design/lib/gltf/mini-gltf", () => ({ parseGlb }));
    const { FurnitureModelCache } = await import("../miniprogram/pkg-design/lib/gltf/wx-model-loader");
    const one = { context: "one" };
    const two = { context: "two" };
    const cacheOne = new FurnitureModelCache(one as any);
    const cacheTwo = new FurnitureModelCache(two as any);
    const models = [cacheOne.loadClone("one", "hash"), cacheTwo.loadClone("two", "hash")];
    requests[0].options.success({ statusCode: 200, data: new ArrayBuffer(8) });
    expect(await Promise.all(models)).toEqual([{ three: one }, { three: two }]);
    expect(requests).toHaveLength(1);
    expect(parseGlb).toHaveBeenCalledTimes(2);
  });

  it("解析失败剔除该份字节，清理 Viewer 后不再解析晚到模型", async () => {
    const { requests } = network();
    const parseGlb = vi.fn().mockImplementationOnce(() => { throw new Error("无效GLB"); })
      .mockResolvedValue({ clone: () => ({}) });
    vi.doMock("../miniprogram/pkg-design/lib/gltf/mini-gltf", () => ({ parseGlb }));
    const { FurnitureModelCache } = await import("../miniprogram/pkg-design/lib/gltf/wx-model-loader");
    const cache = new FurnitureModelCache({} as any);
    const failed = cache.loadClone("one", "hash");
    const rejected = expect(failed).rejects.toThrow("无效GLB");
    requests[0].options.success({ statusCode: 200, data: new ArrayBuffer(8) });
    await rejected;
    const retry = cache.loadClone("two", "hash");
    const canceled = expect(retry).rejects.toThrow("已取消");
    cache.clear();
    requests[1].options.success({ statusCode: 200, data: new ArrayBuffer(8) });
    await canceled;
    expect(parseGlb).toHaveBeenCalledOnce();
  });

  it("后台 Viewer 停止解析，当前新批次可以接续同一在途下载", async () => {
    const { requests } = network();
    const parseGlb = vi.fn().mockResolvedValue({ clone: () => ({}) });
    vi.doMock("../miniprogram/pkg-design/lib/gltf/mini-gltf", () => ({ parseGlb }));
    const { FurnitureModelCache } = await import("../miniprogram/pkg-design/lib/gltf/wx-model-loader");
    const cache = new FurnitureModelCache({} as any);
    let generation = 1;
    const old = cache.loadClone("one", "hash", () => generation === 1);
    const canceled = expect(old).rejects.toThrow("已取消");
    generation = 2;
    const current = cache.loadClone("two", "hash", () => generation === 2);
    requests[0].options.success({ statusCode: 200, data: new ArrayBuffer(8) });
    await canceled;
    await current;
    expect(requests).toHaveLength(1);
    expect(parseGlb).toHaveBeenCalledOnce();

    let visible = true;
    const hidden = cache.loadClone("hidden", "other-hash", () => visible);
    const hiddenCanceled = expect(hidden).rejects.toThrow("已取消");
    visible = false;
    requests[1].options.success({ statusCode: 200, data: new ArrayBuffer(8) });
    await hiddenCanceled;
    expect(parseGlb).toHaveBeenCalledOnce();
  });
});
