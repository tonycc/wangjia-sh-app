import { afterEach, describe, expect, it, vi } from "vitest";

type PageContext = Record<string, any>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function capturePage(): Promise<PageContext> {
  let page!: PageContext;
  vi.stubGlobal("Page", (definition: PageContext) => { page = definition; });
  vi.stubGlobal("wx", {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    getStorageSync: () => "",
  });
  await import("../miniprogram/pkg-design/layout-confirm/index");
  return {
    ...page,
    data: { ...page.data, structureSnapshotId: "snapshot", plan: { plan_id: "plan" } },
    pageAlive: true,
    setData(this: PageContext, patch: Record<string, unknown>) { Object.assign(this.data, patch); },
  };
}

function layoutRooms(count = 3) {
  return Array.from({ length: count }, (_, index) => ({
    room_id: `room-${index}`, room_label: `卧室${index}`, origin_world_x: 0, origin_world_y: 0,
    items: [{
      slot_id: `bed-${index}`, name: "床", role: "primary", required_category: "bed",
      x_mm: 1000, y_mm: 1000, width_mm: 1500, depth_mm: 2000, height_mm: 800, orientation_deg: 0,
    }],
  }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("布局页隐藏期间的预览与保存边界", () => {
  it("隐藏页不继续预取第三个房间，旧回包不回写，返回后可重新加载", async () => {
    const page = await capturePage();
    const api = await import("../miniprogram/services/api");
    const first = deferred<any>();
    const second = deferred<any>();
    const fetch = vi.spyOn(api, "postRoomPreviewArtifact")
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
      .mockResolvedValue({ manifest: { furniture_bindings: [] } } as any);
    page.layoutData = { structure_hash: "hash", layout_revision: 1, rooms: layoutRooms() };
    page.commitThreePreviewFurniture = vi.fn();
    const loading = page.loadThreePreviewFurniture("");
    expect(fetch).toHaveBeenCalledTimes(2);
    page.onHide();
    const hiddenState = { ...page.data };
    first.resolve({ manifest: { furniture_bindings: [] } });
    second.resolve({ manifest: { furniture_bindings: [] } });
    await loading;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(page.commitThreePreviewFurniture).not.toHaveBeenCalled();
    expect(page.data).toEqual(hiddenState);
    expect(page.pageAlive).toBe(true);
    expect(page.data.pageVisible).toBe(false);
    await page.loadThreePreviewFurniture("");
    expect(fetch).toHaveBeenCalledTimes(2);
    page.onShow();
    // onShow 启动恢复，等待并行任务与最终提交结束。
    await vi.waitFor(() => expect(page.commitThreePreviewFurniture).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(page.data.pageVisible).toBe(true);
  });

  it("隐藏页保留串行保存 Promise，服务端修订回包不会丢失或启动预览", async () => {
    const page = await capturePage();
    const api = await import("../miniprogram/services/api");
    const saved = deferred<any>();
    const save = vi.spyOn(api, "saveLayoutOverride").mockImplementation(() => saved.promise);
    const preview = vi.spyOn(api, "postRoomPreviewArtifact");
    page.layoutData = {
      structure_snapshot_id: "snapshot", structure_hash: "hash", layout_revision: 1,
      ruleset_version: 1, rooms: [],
    };
    page.layoutRevision = 1;
    page.layoutDirty = true;
    page.layoutDirtyItems = new Map([["room", new Set(["sofa"])]]);
    page.editRoomsState = [{
      roomId: "room",
      items: [{ slotId: "sofa", name: "沙发", role: "primary", xMm: 1000, yMm: 1000,
        widthMm: 1800, depthMm: 900, heightMm: 800, orientationDeg: 0 }],
    }];
    const saving = page.autoSaveLayout();
    expect(page.layoutSavePromise).not.toBeNull();
    const worker = page.layoutSavePromise;
    page.onHide();
    expect(page.layoutSavePromise).toBe(worker);
    expect(page.pageAlive).toBe(true);
    saved.resolve({ ...page.layoutData, layout_revision: 2 });
    await expect(saving).resolves.toBe(true);
    expect(save).toHaveBeenCalledOnce();
    expect(page.layoutRevision).toBe(2);
    expect(page.layoutDirty).toBe(false);
    expect(preview).not.toHaveBeenCalled();
    expect(page.threePreviewResumeNeeded).toBe(true);
  });
});
