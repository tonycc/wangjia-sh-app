import { afterEach, describe, expect, it, vi } from "vitest";
import { realCameraRooms } from "./fixtures/render-camera-real-rooms";

type PageDefinition = Record<string, any>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const camera = {
  eyeXMm: 500,
  eyeYMm: 500,
  targetXMm: 2000,
  targetYMm: 2000,
  fovHorizontalDeg: 65,
};

function room(roomId: string, defaultThumbnailUrl = "") {
  return {
    cameraObstacles: [],
    defaultThumbnailUrl,
    furniturePoints: [],
    imageUrl: "",
    initialCamera: camera,
    previewLoading: false,
    roomId,
    state: "idle",
    worldPolygon: [
      { x: 0, y: 0 },
      { x: 3000, y: 0 },
      { x: 3000, y: 3000 },
      { x: 0, y: 3000 },
    ],
  };
}

async function capturePage(): Promise<PageDefinition> {
  let page!: PageDefinition;
  vi.stubGlobal("Page", (definition: PageDefinition) => { page = definition; });
  vi.stubGlobal("wx", {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    nextTick: (callback: () => void) => callback(),
    showToast: vi.fn(),
  });
  await import("../miniprogram/pkg-design/render-space/index");
  // 本组覆盖旧接口滚动升级路径；新汇总接口有独立专项测试。
  page.taskSummarySupported = false;
  return page;
}

function pageContext(page: PageDefinition): PageDefinition {
  return {
    ...page,
    data: {
      ...page.data,
      active: room("room-a", "anchor.jpg"),
      activeRoomId: "room-a",
      restoringRenderStates: false,
      snapshotId: "snapshot-1",
      spaces: [room("room-a", "anchor.jpg"), room("room-b")],
    },
    layout: { layout_revision: 1, structure_hash: "hash-1" },
    pageAlive: true,
    lifecycleGeneration: 1,
    spacePresentationGeneration: 1,
    structure: {},
    style: { id: "style-1" },
    thumbnailGeneration: 4,
    setData(patch: Record<string, unknown>, callback?: () => void) {
      Object.assign(this.data, patch);
      callback?.();
    },
    selectComponent: vi.fn(() => null),
    syncStage: vi.fn(),
  };
}

afterEach(() => {
  vi.doUnmock("../miniprogram/pkg-design/lib/render-space/prepare-create");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("设计效果页加载回归", () => {
  it("后台补图在第一次异步等待前取得所有权，重复调度只执行一次", async () => {
    const page = await capturePage();
    const context = pageContext(page);
    const captured = deferred<void>();
    context.captureWarmupThumbnail = vi.fn(() => captured.promise);

    const first = page.runThumbnailWarmup.call(context, "room-a", 4) as Promise<void>;
    const second = page.runThumbnailWarmup.call(context, "room-a", 4) as Promise<void>;

    expect(context.data.thumbnailWarmupActive).toBe(true);
    expect(context.captureWarmupThumbnail).toHaveBeenCalledTimes(1);
    captured.resolve();
    await Promise.all([first, second]);
    expect(context.data.thumbnailWarmupActive).toBe(false);
  });

  it("旧取消任务等待期间出现新任务时，不清除新任务状态", async () => {
    const page = await capturePage();
    const context = pageContext(page);
    const restored = deferred<void>();
    context.data.thumbnailWarmupActive = true;
    context.data.thumbnailFreezeUrl = "old.jpg";
    context.reconcileActiveRoomViewer = vi.fn(() => restored.promise);

    const cancellation = page.cancelThumbnailWarmupAndRestore.call(context) as Promise<void>;
    context.thumbnailGeneration += 1;
    context.data.activeRoomId = "room-b";
    context.data.thumbnailWarmupActive = true;
    context.data.thumbnailFreezeUrl = "new.jpg";
    restored.resolve();
    await cancellation;

    expect(context.data.thumbnailWarmupActive).toBe(true);
    expect(context.data.thumbnailFreezeUrl).toBe("new.jpg");
  });

  it("家具资源超时后展示可重试结构，晚到响应不能覆盖当前状态", async () => {
    vi.useFakeTimers();
    const page = await capturePage();
    const context = pageContext(page);
    const resource = deferred<unknown[]>();
    context.data.active = context.data.spaces[0];
    context.data.furnitureLoading = true;
    context.resolveRoomFurniture = vi.fn(() => resource.promise);
    context.applyFurnitureAfterArtifact = vi.fn();

    const loading = page.loadPreviewFurniture.call(context, "room-a") as Promise<boolean>;
    const result = expect(loading).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(20000);
    await result;

    expect(context.furnitureLoadedRoomId).toBe("");
    expect(context.data.firstSpaceReady).toBe(true);
    expect(context.data.furnitureErrorText).toContain("超时");
    expect(context.applyFurnitureAfterArtifact).not.toHaveBeenCalled();
    resource.resolve([]);
    await Promise.resolve();
    expect(context.applyFurnitureAfterArtifact).not.toHaveBeenCalled();
  });

  it("资源失败后原地重试会重新请求，成功后清除失败状态", async () => {
    const page = await capturePage();
    const context = pageContext(page);
    context.data.active = context.data.spaces[0];
    context.resolveRoomFurniture = vi.fn()
      .mockRejectedValueOnce(new Error("资源暂不可用"))
      .mockResolvedValueOnce([]);
    context.scheduleThumbnailWork = vi.fn();
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(page.loadPreviewFurniture.call(context, "room-a")).resolves.toBe(false);
    expect(context.furnitureLoadedRoomId).toBe("");
    expect(context.furnitureResourceFailures["room-a"]).toBe(true);

    page.handleRetryFurniture.call(context);
    for (let index = 0; index < 8; index += 1) {
      await Promise.resolve();
    }

    expect(context.resolveRoomFurniture).toHaveBeenCalledTimes(2);
    expect(context.furnitureLoadedRoomId).toBe("room-a");
    expect(context.data.furnitureErrorText).toBe("");
    expect(context.scheduleThumbnailWork).toHaveBeenCalled();
  });

  it("最新历史任务覆盖全部空间后立即完成，不等待无权覆盖的旧详情", async () => {
    const api = await import("../miniprogram/services/api");
    const oldDetail = deferred<any>();
    vi.spyOn(api, "listUserRenderJobs").mockResolvedValue([
      {
        id: "new",
        status: "SUCCEEDED",
        created_at: "2026-09-06T00:00:00Z",
        floor_plan_snapshot: { source_plan_id: "plan-1" },
        style_template: { id: "style-1" },
      },
      {
        id: "old",
        status: "SUCCEEDED",
        created_at: "2026-09-05T00:00:00Z",
        floor_plan_snapshot: { source_plan_id: "plan-1" },
        style_template: { id: "style-1" },
      },
    ] as any);
    vi.spyOn(api, "getRenderJob").mockImplementation(async (jobId) => {
      if (jobId === "old") {
        return oldDetail.promise;
      }
      return {
        id: "new",
        status: "SUCCEEDED",
        structure_snapshot: { id: "snapshot-1" },
        style_template: { id: "style-1" },
        scenes: ["room-a", "room-b"].map((roomId) => ({
          id: `scene-${roomId}`,
          status: "SUCCEEDED",
          structure_room_id: roomId,
        })),
      } as any;
    });
    const page = await capturePage();
    const context = pageContext(page);
    context.applyRestoredDone = vi.fn();
    context.activateSpace = vi.fn();
    context.stopPolling = vi.fn();
    context.stopProgress = vi.fn();

    await expect(
      page.restoreRenderStates.call(context, "plan-1", 1, 1),
    ).resolves.toBe(true);
    expect(context.applyRestoredDone).toHaveBeenCalledTimes(2);
    expect(context.restoreUncertainRoomIds).toEqual({});
    oldDetail.resolve({ scenes: [] });
  });

  it("旧布局的任务列表失败不能覆盖新布局已经恢复成功的状态", async () => {
    const api = await import("../miniprogram/services/api");
    const oldList = deferred<any[]>();
    vi.spyOn(api, "listUserRenderJobs")
      .mockImplementationOnce(() => oldList.promise)
      .mockResolvedValue([]);
    const context = pageContext(await capturePage());
    context.activateSpace = vi.fn();
    const oldRestore = context.restoreRenderStates("plan-1", 1, 1);

    context.spacePresentationGeneration = 2;
    context.data.spaces = [room("new-room")];
    context.data.activeRoomId = "new-room";
    await expect(context.restoreRenderStates("plan-1", 1, 2)).resolves.toBe(true);
    expect(context.restoreUncertainRoomIds).toEqual({});

    oldList.reject(new Error("旧请求失败"));
    await expect(oldRestore).resolves.toBe(false);
    expect(context.restoreUncertainRoomIds).toEqual({});
    expect(context.data.restoreErrorText).toBe("");
  });

  it("页面卸载后任务列表失败不再改写恢复状态", async () => {
    const api = await import("../miniprogram/services/api");
    const oldList = deferred<any[]>();
    vi.spyOn(api, "listUserRenderJobs").mockImplementation(() => oldList.promise);
    const context = pageContext(await capturePage());
    const oldRestore = context.restoreRenderStates("plan-1", 1, 1);
    context.pageAlive = false;
    context.lifecycleGeneration += 1;
    oldList.reject(new Error("卸载后请求失败"));
    await expect(oldRestore).resolves.toBe(false);
    expect(context.restoreUncertainRoomIds).toEqual({});
  });

  it("空间条本地缩略图失效后清空地址并重新加入补图队列", async () => {
    const page = await capturePage();
    const context = pageContext(page);
    context.data.spaces[1].defaultThumbnailUrl = "expired-local.jpg";
    context.scheduleThumbnailWork = vi.fn();

    page.handleThumbnailImageError.call(context, {
      currentTarget: {
        dataset: { imageUrl: "expired-local.jpg", roomId: "room-b" },
      },
    });

    expect(context.data.spaces[1].defaultThumbnailUrl).toBe("");
    expect(context.pendingDefaultThumbnails["room-b"]).toBe(true);
    expect(context.scheduleThumbnailWork).toHaveBeenCalledWith("room-a", 4);
  });

  it("同一空间自动补图失败三次后停止继续导出并保留待补状态", async () => {
    const page = await capturePage();
    const context = pageContext(page);
    context.data.activeRoomId = "room-b";
    context.data.active = context.data.spaces[1];
    context.data.showViewer = true;
    context.furnitureLoadedRoomId = "room-b";
    context.thumbnailRetryCounts["room-b"] = 3;
    context.snapshotDefaultView = vi.fn();

    await page.ensureDefaultThumbnail.call(context, "room-b", 4);

    expect(context.snapshotDefaultView).not.toHaveBeenCalled();
    expect(context.pendingDefaultThumbnails["room-b"]).toBe(true);
  });

  it.each([false, true])("导出成功但连续显示失败时，三次后停止补图，重新选房可重试（后台：%s）", async (background) => {
    const context = pageContext(await capturePage());
    context.data.activeRoomId = background ? "room-a" : "room-b";
    context.data.active = context.data.spaces[background ? 0 : 1];
    context.data.showViewer = true;
    context.data.thumbnailWarmupActive = background;
    context.furnitureLoadedRoomId = "room-b";
    context.resolveRoomFurniture = vi.fn(async () => []);
    context.waitForSnapshotViewer = vi.fn(async () => ({}));
    context.scheduleThumbnailWork = vi.fn();
    let exports = 0;
    context.snapshotDefaultView = vi.fn(async () => `thumbnail-${++exports}.jpg`);
    const capture = () => background
      ? context.captureWarmupThumbnail("room-b", context.thumbnailGeneration)
      : context.ensureDefaultThumbnail("room-b", context.thumbnailGeneration);

    for (let attempt = 0; attempt < 6; attempt += 1) {
      await capture();
      const imageUrl = context.data.spaces[1].defaultThumbnailUrl;
      if (imageUrl) {
        context.handleThumbnailImageError({ currentTarget: { dataset: { roomId: "room-b", imageUrl } } });
      }
    }
    expect(context.snapshotDefaultView).toHaveBeenCalledTimes(3);
    expect(context.thumbnailRetryCounts["room-b"]).toBe(3);
    expect(context.thumbnailDisplayFailures["room-b"]).toBe(true);
    expect(context.pendingDefaultThumbnails["room-b"]).toBe(true);

    context.activateSpace("room-b");
    await context.ensureDefaultThumbnail("room-b", context.thumbnailGeneration);
    expect(context.snapshotDefaultView).toHaveBeenCalledTimes(4);
    expect(context.data.spaces[1].defaultThumbnailUrl).toBe("thumbnail-4.jpg");
  });

  it("回退效果图可以显示时，损坏的缩略图仍受三次补图上限约束", async () => {
    const context = pageContext(await capturePage());
    context.data.activeRoomId = "room-b";
    context.data.active = context.data.spaces[1];
    context.data.spaces[1].imageUrl = "result.jpg";
    context.data.showViewer = true;
    context.furnitureLoadedRoomId = "room-b";
    context.scheduleThumbnailWork = vi.fn();
    let exports = 0;
    context.snapshotDefaultView = vi.fn(async () => `thumbnail-${++exports}.jpg`);

    for (let attempt = 0; attempt < 6; attempt += 1) {
      await context.ensureDefaultThumbnail("room-b", context.thumbnailGeneration);
      const imageUrl = context.data.spaces[1].defaultThumbnailUrl;
      if (imageUrl) {
        context.handleThumbnailImageError({ currentTarget: { dataset: { roomId: "room-b", imageUrl } } });
        context.handleThumbnailImageLoad({ currentTarget: { dataset: { roomId: "room-b", imageUrl: "result.jpg" } } });
      }
    }
    expect(context.snapshotDefaultView).toHaveBeenCalledTimes(3);
    expect(context.thumbnailRetryCounts["room-b"]).toBe(3);
    expect(context.data.spaces[1].imageUrl).toBe("result.jpg");
  });

  it("只有当前缩略图显示成功才能清除失败次数，旧图片回调不能重置", async () => {
    const context = pageContext(await capturePage());
    context.data.spaces[1].defaultThumbnailUrl = "current.jpg";
    context.thumbnailRetryCounts["room-b"] = 2;
    context.thumbnailDisplayFailures["room-b"] = true;

    context.handleThumbnailImageLoad({ currentTarget: { dataset: { roomId: "room-b", imageUrl: "old.jpg" } } });
    expect(context.thumbnailRetryCounts["room-b"]).toBe(2);
    expect(context.thumbnailDisplayFailures["room-b"]).toBe(true);

    context.handleThumbnailImageLoad({ currentTarget: { dataset: { roomId: "room-b", imageUrl: "current.jpg" } } });
    expect(context.thumbnailRetryCounts["room-b"]).toBeUndefined();
    expect(context.thumbnailDisplayFailures["room-b"]).toBeUndefined();
  });

  it.each([false, true])("高优先级详情失败不能由旧任务解除限制（已有确认空间：%s）", async (hasConfirmedRoom) => {
    const api = await import("../miniprogram/services/api");
    const candidate = (id: string, date: string) => ({
      id,
      status: "SUCCEEDED",
      created_at: date,
      floor_plan_snapshot: { source_plan_id: "plan-1" },
      style_template: { id: "style-1" },
    });
    vi.spyOn(api, "listUserRenderJobs").mockResolvedValue([
      ...(hasConfirmedRoom ? [candidate("confirmed", "2026-09-06T03:00:00Z")] : []),
      candidate("unavailable", "2026-09-06T02:00:00Z"),
      candidate("old", "2026-09-06T01:00:00Z"),
    ] as any);
    vi.spyOn(api, "getRenderJob").mockImplementation(async (id) => {
      if (id === "unavailable") {
        throw new Error("高优先级详情暂不可用");
      }
      return {
        id,
        status: "SUCCEEDED",
        structure_snapshot: { id: "snapshot-1" },
        style_template: { id: "style-1" },
        scenes: (id === "confirmed" ? ["room-a"] : ["room-a", "room-b"])
          .map((roomId) => ({ id: roomId, structure_room_id: roomId, status: "SUCCEEDED" })),
      } as any;
    });
    const page = await capturePage();
    const context = pageContext(page);
    context.applyRestoredDone = vi.fn();
    context.activateSpace = vi.fn();

    await expect(context.restoreRenderStates("plan-1", 1, 1)).resolves.toBe(hasConfirmedRoom);

    expect(context.restoreUncertainRoomIds).toEqual(hasConfirmedRoom
      ? { "room-b": true }
      : { "room-a": true, "room-b": true });
    expect(context.applyRestoredDone).toHaveBeenCalledTimes(hasConfirmedRoom ? 1 : 0);
    expect(context.applyRestoredDone.mock.calls.every((call: any[]) => call[1].id === "confirmed"))
      .toBe(true);
  });

  it.each([true, false])("主房间加载完成即揭开冻结帧，与补图完成顺序无关（主房间先完成：%s）", async (foregroundFirst) => {
    const page = await capturePage();
    const context = pageContext(page);
    const background = deferred<void>();
    context.data.thumbnailFreezeUrl = "anchor.jpg";
    context.data.furnitureLoading = true;
    context.furnitureLoadedRoomId = "room-a";
    context.spaceSwitchLoadingRoomId = "room-a";
    context.previewModelsPending = true;
    context.captureWarmupThumbnail = vi.fn(() => background.promise);

    const warming = context.runThumbnailWarmup("room-a", 4);
    expect(context.data.thumbnailWarmupActive).toBe(true);
    if (foregroundFirst) {
      context.completeFurnitureLoad();
      expect(context.data.thumbnailFreezeUrl).toBe("");
      expect(context.data.thumbnailWarmupActive).toBe(true);
    }
    background.resolve();
    await warming;
    if (!foregroundFirst) {
      expect(context.data.thumbnailFreezeUrl).toBe("anchor.jpg");
      context.completeFurnitureLoad();
    }

    expect(context.data.thumbnailFreezeUrl).toBe("");
    expect(context.spaceSwitchLoadingRoomId).toBe("");
    expect(context.data.furnitureLoading).toBe(false);
  });

  it.each([false, true])("家具重试完成后恢复可用渲染按钮（包含模型：%s）", async (hasModels) => {
    const page = await capturePage();
    const context = pageContext(page);
    context.syncStage = page.syncStage;
    Object.assign(context.data, {
      active: context.data.spaces[0],
      stageBootstrapping: false,
      firstSpaceReady: true,
      currentViewCameraSafe: true,
      quota: { remaining: 20, daily_limit: 20 },
      quotaLoading: false,
    });
    context.scheduleThumbnailWork = vi.fn();
    context.resolveRoomFurniture = vi.fn().mockResolvedValue(hasModels ? [{ modelUrl: "model.glb" }] : []);
    context.confirmAndRenderSpace = vi.fn();
    context.handleFurnitureResourceFailure("room-a", new Error("资源暂不可用"));
    expect(context.data.renderDisabled).toBe(true);

    context.handleRetryFurniture();
    for (let index = 0; index < 12; index += 1) {
      await Promise.resolve();
    }
    if (hasModels) {
      context.handleFurnitureSettled({
        detail: { loaded: 1, failed: 0, total: 1, loadKey: context.data.furnitureLoadKey },
      });
    }

    expect(context.data.furnitureErrorText).toBe("");
    expect(context.data.renderDisabled).toBe(false);
    expect(context.data.renderButtonText).toBe("渲染当前视角");
    await context.handleTapRender();
    expect(context.confirmAndRenderSpace).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("资源失败后历史恢复结束仍可重试（通过空间条重试：%s）", async (viaSpaceStrip) => {
    vi.useFakeTimers();
    const api = await import("../miniprogram/services/api");
    const history = deferred<any[]>();
    vi.spyOn(api, "listUserRenderJobs").mockReturnValue(history.promise);
    const page = await capturePage();
    const context = pageContext(page);
    context.data.stageBootstrapping = true;
    context.data.restoringRenderStates = true;
    context.prefetchRoomFurniture = vi.fn();
    context.flushPendingDefaultThumbnail = vi.fn();
    context.scheduleThumbnailWork = vi.fn();
    const bootstrap = context.finishSpaceBootstrap("plan-1", "room-a", 4, Promise.resolve(false), 1, 1);

    context.handleFurnitureResourceFailure("room-a", new Error("资源加载超时"));
    history.resolve([]);
    await bootstrap;

    expect(context.data.furnitureLoading).toBe(false);
    expect(context.data.furnitureErrorText).not.toBe("");
    expect(context.furnitureArtifactProgressTimer).toBeNull();
    const retried = deferred<any[]>();
    context.resolveRoomFurniture = vi.fn(() => retried.promise);
    if (viaSpaceStrip) {
      await context.selectSpace("room-a");
    } else {
      context.handleRetryFurniture();
    }
    expect(context.resolveRoomFurniture).toHaveBeenCalledTimes(1);
    expect(context.data.furnitureLoading).toBe(true);
    expect(context.data.active.previewLoading).toBe(true);
    retried.resolve([]);
    for (let index = 0; index < 12; index += 1) {
      await Promise.resolve();
    }
    expect(context.data.furnitureLoading).toBe(false);
    expect(context.data.furnitureErrorText).toBe("");
  });
});

function navigationContext(page: PageDefinition): PageDefinition {
  const context = pageContext(page);
  Object.assign(context.data, {
    loading: false, showViewer: true, viewingThreeD: true, furnitureLoading: false,
    viewerCamera: camera, currentViewCameraSafe: true,
  });
  context.cameraByRoom = { "room-a": { ...camera } };
  context.thumbnailDirtyRooms = {};
  context.furnitureLoadedRoomId = "room-a";
  context.writeStoredCameras = vi.fn();
  return context;
}

async function cameraControlsContext() {
  const context = navigationContext(await capturePage());
  const events = vi.spyOn(context, "handleCameraJoystick").mockImplementation(() => {});
  const measurements: Array<(rect: any) => void> = [];
  context.createSelectorQuery = () => ({ select: () => ({ boundingClientRect: (callback: (rect: any) => void) => {
    measurements.push(callback);
    return { exec: () => {} };
  } }) });
  const touch = (x = 150, y = 220, identifier = 3) => ({ identifier, clientX: x, clientY: y });
  const measure = () => measurements[measurements.length - 1]({ left: 100, top: 200, width: 100, height: 100 });
  const start = () => {
    context.handleJoystickStart({ detail: { touches: [touch()], changedTouches: [] } });
    measure();
  };
  return { context, events, touch, measure, start };
}

describe("预览内悬浮相机操作", () => {
  it("摇杆从底座中心计算方向，松开自身触点才结束并回中", async () => {
    const { context, events, touch, start } = await cameraControlsContext();
    start();
    const first = (events.mock.calls[0][0] as any).detail;
    expect(first).toMatchObject({ phase: "start", roomId: "room-a", forward: 1, right: 0 });
    context.handleJoystickMove({ detail: { touches: [touch(180, 250)], changedTouches: [] } });
    expect((events.mock.lastCall![0] as any).detail).toMatchObject({ phase: "move", sessionId: first.sessionId, right: 1 });
    context.handleJoystickEnd({ detail: { touches: [], changedTouches: [touch(150, 250, 8)] } });
    expect(context.data.joystickActive).toBe(true);
    context.handleJoystickEnd({ detail: { touches: [], changedTouches: [touch()] } });
    expect((events.mock.lastCall![0] as any).detail).toMatchObject({ phase: "end", sessionId: first.sessionId });
    expect(context.data).toMatchObject({ joystickActive: false, joystickLeft: 30, joystickTop: 30 });
  });

  it("松手后的延迟测量不启动移动，等待测量时移动以最后触点为准", async () => {
    const { context, events, touch, measure } = await cameraControlsContext();
    context.handleJoystickStart({ detail: { touches: [touch()], changedTouches: [] } });
    context.handleJoystickEnd({ detail: { touches: [], changedTouches: [touch()] } });
    measure();
    expect(events).not.toHaveBeenCalled();
    context.handleJoystickStart({ detail: { touches: [touch()], changedTouches: [] } });
    context.handleJoystickMove({ detail: { touches: [touch(120, 250)], changedTouches: [] } });
    measure();
    expect((events.mock.lastCall![0] as any).detail).toMatchObject({ phase: "start", right: -1 });
  });

  it.each(["cancel", "hide", "resize", "room", "multitouch"])("%s 中断摇杆，迟到触摸不能重启", async (reason) => {
    const { context, events, touch, start } = await cameraControlsContext();
    context.measureCameraControls = vi.fn();
    start();
    if (reason === "cancel") context.cancelJoystick();
    if (reason === "hide") context.onHide();
    if (reason === "resize") context.onResize();
    if (reason === "room") context.activateSpace("room-b");
    if (reason === "multitouch") context.handleJoystickMove({ detail: { touches: [touch(), touch(180, 250, 9)], changedTouches: [] } });
    const count = events.mock.calls.length;
    expect((events.mock.lastCall![0] as any).detail).toMatchObject({ phase: "end", roomId: "room-a" });
    expect(context.joystickSession).toBeNull();
    context.handleJoystickMove({ detail: { touches: [touch()], changedTouches: [] } });
    expect(events).toHaveBeenCalledTimes(count);
    expect(context.data.joystickActive).toBe(false);
  });

  it.each(["before-measure", "moving"])("第二指在 %s 阶段落下即取消摇杆，旧测量和移动不能重启", async phase => {
    vi.useFakeTimers();
    const { context, events, touch, measure } = await cameraControlsContext();
    events.mockRestore();
    const first = touch();
    const second = touch(155, 225, 9);
    context.handleJoystickStart({ detail: { touches: [first], changedTouches: [first] } });
    if (phase === "moving") {
      measure();
      await vi.advanceTimersByTimeAsync(99);
      expect(context.data.viewerCamera).not.toEqual(camera);
    }
    const stoppedCamera = { ...context.data.viewerCamera };

    context.handleJoystickStart({ detail: { touches: [first, second], changedTouches: [second] } });

    expect(context.joystickSession).toBeNull();
    expect(context.cameraMoveTimer).toBeNull();
    expect(context.cameraMoveSession).toBe("");
    expect(context.data).toMatchObject({ cameraMoving: false, joystickActive: false, joystickLeft: 30, joystickTop: 30 });
    measure();
    context.handleJoystickMove({ detail: { touches: [first], changedTouches: [first] } });
    context.handleJoystickEnd({ detail: { touches: [first], changedTouches: [second] } });
    await vi.advanceTimersByTimeAsync(198);
    expect(context.data.viewerCamera).toEqual(stoppedCamera);
    expect(context.cameraMoveTimer).toBeNull();
    context.clearCameraThumbnailTimer();
  });

  it("Canvas 仅携带局部 x/y 时从中心拖动可持续移动，松手立即停止", async () => {
    vi.useFakeTimers();
    const { context, events, measure } = await cameraControlsContext();
    events.mockRestore();
    const center = { identifier: 0, x: 50, y: 50 };
    const forward = { identifier: 0, x: 50, y: 20 };
    context.handleJoystickStart({ detail: { touches: [center], changedTouches: [center] } });
    measure();
    await vi.advanceTimersByTimeAsync(66);
    expect(context.data.viewerCamera).toEqual(camera);
    context.handleJoystickMove({ detail: { touches: [forward], changedTouches: [forward] } });
    await vi.advanceTimersByTimeAsync(198);
    const moved = { ...context.data.viewerCamera };
    expect(Math.hypot(moved.eyeXMm - camera.eyeXMm, moved.eyeYMm - camera.eyeYMm)).toBeCloseTo(178.2);
    expect(context.data.joystickTop).toBe(0);
    context.handleJoystickEnd({ detail: { touches: [], changedTouches: [forward] } });
    await vi.advanceTimersByTimeAsync(198);
    expect(context.data.viewerCamera).toEqual(moved);
    expect(context.data).toMatchObject({ cameraMoving: false, joystickActive: false, joystickTop: 30 });
    context.clearCameraThumbnailTimer();
  });

  it("摇杆接管残留画布手势并保留实际朝向，仍能启动移动", async () => {
    vi.useFakeTimers();
    const { context, events, measure } = await cameraControlsContext();
    const visible = { ...camera, eyeXMm: 800, targetXMm: 2300, targetYMm: 1500 };
    const finish = vi.fn(() => visible);
    context.selectComponent = vi.fn(() => ({ finishCameraInteraction: finish, interiorWorldCamera: () => visible }));
    context.data.cameraGestureActive = true;
    context.handleJoystickStart({ detail: { touches: [{ identifier: 0, x: 50, y: 20 }], changedTouches: [] } });
    measure();
    expect(finish).toHaveBeenCalledOnce();
    expect(context.data.cameraGestureActive).toBe(false);
    expect(context.cameraByRoom["room-a"]).toEqual(visible);
    expect((events.mock.lastCall![0] as any).detail).toMatchObject({ phase: "start", forward: 1 });
    context.cancelJoystick();
    context.clearCameraThumbnailTimer();
  });

  it("延迟测量采用最新 Canvas 触点，异常坐标或无触点结束会停止摇杆", async () => {
    const { context, events, measure } = await cameraControlsContext();
    context.handleJoystickStart({ detail: { touches: [{ identifier: 0, x: 50, y: 50 }], changedTouches: [] } });
    context.handleJoystickMove({ detail: { touches: [{ identifier: 0, x: 80, y: 50 }], changedTouches: [] } });
    measure();
    expect((events.mock.lastCall![0] as any).detail).toMatchObject({ phase: "start", right: 1 });
    context.handleJoystickMove({ detail: { touches: [{ identifier: 0, x: NaN, y: 50 }], changedTouches: [] } });
    expect((events.mock.lastCall![0] as any).detail.phase).toBe("end");
    expect(context.data.joystickActive).toBe(false);
    context.handleJoystickStart({ detail: { touches: [{ identifier: 0, x: 80, y: 50 }], changedTouches: [] } });
    measure();
    context.handleJoystickEnd({ detail: { touches: [], changedTouches: [] } });
    expect(context.data.joystickActive).toBe(false);
  });

  it("Canvas 面板局部坐标可以选择档位，不受页面偏移影响", async () => {
    const { context, measure } = await cameraControlsContext();
    context.handleCameraFovSelect = vi.fn();
    context.handleToggleLensPanel();
    context.handleLensPanelTap({ detail: { touches: [], changedTouches: [{ identifier: 2, x: 50, y: 28 }] } });
    measure();
    expect(context.handleCameraFovSelect).toHaveBeenCalledWith({ detail: {
      roomId: "room-a", loadKey: context.data.furnitureLoadKey, fov: 74,
    } });
  });

  it("人像入口打开面板并结束摇杆，加载时不接受视角选择", async () => {
    const { context, events, start } = await cameraControlsContext();
    context.handleCameraFovSelect = vi.fn();
    start();
    context.handleToggleLensPanel();
    expect((events.mock.lastCall![0] as any).detail.phase).toBe("end");
    expect(context.data.lensPanelOpen).toBe(true);
    context.handleLensSelect({ currentTarget: { dataset: { fov: 74 } } });
    expect(context.handleCameraFovSelect).toHaveBeenCalledWith({ detail: { roomId: "room-a", loadKey: context.data.furnitureLoadKey, fov: 74 } });
    expect(context.data.lensPanelOpen).toBe(false);
    context.data.furnitureLoading = true;
    context.handleCameraFovSelect.mockClear();
    context.handleLensSelect({ currentTarget: { dataset: { fov: 60 } } });
    expect(context.handleCameraFovSelect).not.toHaveBeenCalled();
  });

  it("画布面板按实际触点选择档位，点击标题不触发选择", async () => {
    const { context, touch, measure } = await cameraControlsContext();
    context.handleCameraFovSelect = vi.fn();
    context.handleToggleLensPanel();
    context.handleLensPanelTap({ detail: { touches: [], changedTouches: [touch(150, 210)] } });
    measure();
    expect(context.handleCameraFovSelect).not.toHaveBeenCalled();
    context.handleLensPanelTap({ detail: { x: 150, y: 228 } });
    measure();
    expect(context.handleCameraFovSelect).toHaveBeenCalledWith({ detail: {
      roomId: "room-a", loadKey: context.data.furnitureLoadKey, fov: 74,
    } });
    expect(context.data.lensPanelOpen).toBe(false);
  });

  it.each(["reopen", "room", "load", "disabled"])("面板测量完成前 %s 后不应用旧点击", async reason => {
    const { context, touch, measure } = await cameraControlsContext();
    context.handleCameraFovSelect = vi.fn();
    context.handleToggleLensPanel();
    context.handleLensPanelTap({ detail: { touches: [], changedTouches: [touch(150, 228)] } });
    if (reason === "reopen") {
      context.handleToggleLensPanel();
      context.handleToggleLensPanel();
    }
    if (reason === "room") context.data.activeRoomId = "room-b";
    if (reason === "load") context.data.furnitureLoadKey += 1;
    if (reason === "disabled") context.data.furnitureLoading = true;
    measure();
    expect(context.handleCameraFovSelect).not.toHaveBeenCalled();
  });

  it("面板读取实际相机 FOV，缩放得到的非档位角度展示为自定义", async () => {
    const { context } = await cameraControlsContext();
    context.selectComponent = vi.fn(() => ({ interiorWorldCamera: () => ({ ...camera, fovHorizontalDeg: 74 }) }));
    context.syncLensPresentation();
    expect(context.data.lensPresentation).toEqual({ id: "wide", label: "广角", angle: 74 });
    context.selectComponent = vi.fn(() => ({ interiorWorldCamera: () => ({ ...camera, fovHorizontalDeg: 67 }) }));
    context.syncLensPresentation();
    expect(context.data.lensPresentation).toEqual({ id: "", label: "自定义", angle: 67 });
  });

  it("人像点击接管未收尾的转向手势，保留实际机位并允许选择视角", async () => {
    vi.useFakeTimers();
    const context = navigationContext(await capturePage());
    const visible = { ...camera, eyeXMm: 800, targetXMm: 2300, targetYMm: 1500, fovHorizontalDeg: 67 };
    const finish = vi.fn(() => visible);
    context.selectComponent = vi.fn(() => ({ finishCameraInteraction: finish, interiorWorldCamera: () => visible }));
    context.handleCameraGestureStart();
    expect(context.data.cameraGestureActive).toBe(true);

    context.handleToggleLensPanel();

    expect(finish).toHaveBeenCalledTimes(1);
    expect(context.data.cameraGestureActive).toBe(false);
    expect(context.data.lensPanelOpen).toBe(true);
    expect(context.cameraByRoom["room-a"]).toEqual(visible);
    context.handleLensSelect({ currentTarget: { dataset: { fov: 74 } } });
    expect(context.data.viewerCamera).toEqual({ ...visible, fovHorizontalDeg: 74 });
    context.clearCameraThumbnailTimer();
  });

  it("旧手势已失效时人像入口解除残留锁，重复点击仍可关闭面板", async () => {
    const context = navigationContext(await capturePage());
    context.selectComponent = vi.fn(() => ({ finishCameraInteraction: () => null, interiorWorldCamera: () => camera }));
    context.data.cameraGestureActive = true;
    context.handleToggleLensPanel();
    expect(context.data.cameraGestureActive).toBe(false);
    expect(context.data.lensPanelOpen).toBe(true);
    expect(context.data.viewerCamera).toEqual(camera);
    context.handleToggleLensPanel();
    expect(context.data.lensPanelOpen).toBe(false);
  });

  it.each(["furnitureLoading", "renderSubmitting", "thumbnailFreezeUrl"])("%s 期间人像入口不能接管相机或打开面板", async field => {
    const context = navigationContext(await capturePage());
    const finish = vi.fn(() => camera);
    context.selectComponent = vi.fn(() => ({ finishCameraInteraction: finish }));
    context.data[field] = field === "thumbnailFreezeUrl" ? "switch.jpg" : true;
    context.data.cameraGestureActive = true;
    context.handleToggleLensPanel();
    expect(finish).not.toHaveBeenCalled();
    expect(context.data.lensPanelOpen).toBe(false);
  });
});

describe("唯一相机的移动与缩略图", () => {
  it("摇杆持续推动更新唯一机位，松手后停止并保存位置", async () => {
    vi.useFakeTimers();
    const page = await capturePage();
    const context = navigationContext(page);
    context.handleCameraJoystick({ detail: { phase: "start", sessionId: 1, roomId: "room-a", loadKey: context.data.furnitureLoadKey, forward: 1, right: 0 } });
    await vi.advanceTimersByTimeAsync(240);
    context.handleCameraJoystick({ detail: { phase: "end", sessionId: 1, roomId: "room-a", loadKey: context.data.furnitureLoadKey, forward: 0, right: 0 } });
    const moved = { ...context.data.viewerCamera };
    expect(Math.hypot(moved.eyeXMm - camera.eyeXMm, moved.eyeYMm - camera.eyeYMm)).toBeCloseTo(207.9);
    expect(context.cameraByRoom["room-a"]).toEqual(moved);
    expect(Object.keys(context.cameraByRoom)).toEqual(["room-a"]);
    expect(context.writeStoredCameras).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(240);
    expect(context.data.viewerCamera).toEqual(moved);
    context.clearCameraThumbnailTimer();
  });

  it("同一次摇杆可减速、回中和换向，旧触摸结束不能停止新触摸", async () => {
    vi.useFakeTimers();
    const context = navigationContext(await capturePage());
    const send = (phase: string, forward: number, right: number, sessionId = 1) => context.handleCameraJoystick({
      detail: { phase, forward, right, sessionId, roomId: "room-a", loadKey: context.data.furnitureLoadKey },
    });
    send("start", 0.5, 0);
    await vi.advanceTimersByTimeAsync(66);
    const half = { ...context.data.viewerCamera };
    expect(Math.hypot(half.eyeXMm - camera.eyeXMm, half.eyeYMm - camera.eyeYMm)).toBeCloseTo(29.7);
    send("move", 0, 0);
    await vi.advanceTimersByTimeAsync(66);
    expect(context.data.viewerCamera).toEqual(half);
    expect(context.cameraMoveTimer).not.toBeNull();
    send("move", -0.5, 0);
    await vi.advanceTimersByTimeAsync(66);
    expect(context.data.viewerCamera.eyeXMm).toBeCloseTo(camera.eyeXMm);
    send("start", 1, 0, 2);
    send("end", 0, 0);
    send("move", -1, 0);
    await vi.advanceTimersByTimeAsync(66);
    expect(context.data.viewerCamera.eyeXMm).toBeGreaterThan(camera.eyeXMm);
    send("end", 0, 0, 2);
    expect(context.cameraMoveTimer).toBeNull();
    context.clearCameraThumbnailTimer();
  });

  it("视角选择保留已旋转的实际位置与朝向，旧房间和越界档位无效", async () => {
    vi.useFakeTimers();
    const context = navigationContext(await capturePage());
    const visible = { ...camera, eyeXMm: 800, targetXMm: 2300, targetYMm: 1500, fovHorizontalDeg: 67 };
    context.selectComponent = vi.fn(() => ({ interiorWorldCamera: () => visible }));
    const choose = (fov: number, roomId = "room-a", loadKey = context.data.furnitureLoadKey) => context.handleCameraFovSelect({ detail: { roomId, loadKey, fov } });
    choose(74, "room-b");
    choose(74, "room-a", -1);
    choose(100);
    expect(context.data.viewerCamera).toEqual(camera);
    choose(74);
    expect(context.data.viewerCamera).toEqual({ ...visible, fovHorizontalDeg: 74 });
    expect(context.cameraByRoom["room-a"]).toEqual(context.data.viewerCamera);
    expect(context.writeStoredCameras).toHaveBeenCalled();
    context.clearCameraThumbnailTimer();
  });

  it.each(["furnitureLoading", "renderSubmitting"])("%s 期间不能移动、选择视角或接受相机变化", async (field) => {
    const page = await capturePage();
    const context = navigationContext(page);
    context.data[field] = true;
    context.handleCameraJoystick({ detail: { phase: "start", sessionId: 1, roomId: "room-a", loadKey: context.data.furnitureLoadKey, forward: 0, right: 1 } });
    context.handleCameraFovSelect({ detail: { roomId: "room-a", loadKey: context.data.furnitureLoadKey, fov: 74 } });
    context.handleCameraChange({ detail: { ...camera, eyeXMm: 800 } });
    expect(context.data.viewerCamera).toEqual(camera);
    expect(context.writeStoredCameras).not.toHaveBeenCalled();
  });

  it("离开页面取消移动，返回后不延续上一次摇杆操作", async () => {
    vi.useFakeTimers();
    const page = await capturePage();
    const context = navigationContext(page);
    context.handleCameraJoystick({ detail: { phase: "start", sessionId: 1, roomId: "room-a", loadKey: context.data.furnitureLoadKey, forward: 0, right: 1 } });
    context.onHide();
    const moved = { ...context.data.viewerCamera };
    await vi.advanceTimersByTimeAsync(1000);
    expect(context.data.viewerCamera).toEqual(moved);
    expect(context.cameraMoveTimer).toBeNull();
    expect(context.cameraThumbnailTimer).toBeNull();
  });

  it("切回房间优先恢复保存的唯一机位", async () => {
    vi.useFakeTimers();
    const page = await capturePage();
    const context = navigationContext(page);
    const changed = { ...camera, eyeXMm: 750, targetXMm: 2250 };
    context.handleCameraChange({ detail: changed });
    context.activateSpace("room-a");
    expect(context.data.viewerCamera).toEqual(changed);
    expect(context.cameraByRoom["room-a"]).toEqual(changed);
    context.clearCameraThumbnailTimer();
  });

  it("连续调整只在停止后补图，旧缩略图保留至当前机位截图完成", async () => {
    vi.useFakeTimers();
    const page = await capturePage();
    const context = navigationContext(page);
    const capture = deferred<string>();
    context.snapshotDefaultView = vi.fn(() => capture.promise);
    context.runThumbnailWarmup = vi.fn();
    context.handleCameraChange({ detail: { ...camera, eyeXMm: 700, targetXMm: 2200 } });
    await vi.advanceTimersByTimeAsync(400);
    const latest = { ...camera, eyeXMm: 800, targetXMm: 2300 };
    context.handleCameraChange({ detail: latest });
    await vi.advanceTimersByTimeAsync(599);
    expect(context.snapshotDefaultView).not.toHaveBeenCalled();
    expect(context.data.spaces[0].defaultThumbnailUrl).toBe("anchor.jpg");
    await vi.advanceTimersByTimeAsync(1);
    expect(context.snapshotDefaultView).toHaveBeenCalledTimes(1);
    expect(context.snapshotDefaultView.mock.calls[0][1]).toEqual(latest);
    capture.resolve("current.jpg");
    await vi.advanceTimersByTimeAsync(1);
    expect(context.data.spaces[0].defaultThumbnailUrl).toBe("current.jpg");
    expect(context.thumbnailDirtyRooms["room-a"]).toBeUndefined();
  });

  it("旧截图完成时相机已变化，不能覆盖新视角缩略图", async () => {
    const page = await capturePage();
    const context = navigationContext(page);
    context.thumbnailDirtyRooms["room-a"] = true;
    const capture = deferred<string>();
    context.snapshotDefaultView = vi.fn(() => capture.promise);
    const pending = context.ensureDefaultThumbnail("room-a", context.thumbnailGeneration);
    context.cameraByRoom["room-a"] = { ...camera, eyeXMm: 800, targetXMm: 2300 };
    capture.resolve("old.jpg");
    await pending;
    expect(context.data.spaces[0].defaultThumbnailUrl).toBe("anchor.jpg");
    expect(context.thumbnailDirtyRooms["room-a"]).toBe(true);
  });

  it("后台补图使用保存的相机，切房间后旧任务不写回", async () => {
    const page = await capturePage();
    const context = navigationContext(page);
    const saved = { ...camera, eyeXMm: 800, targetXMm: 2300 };
    context.cameraByRoom["room-b"] = saved;
    context.data.thumbnailWarmupActive = true;
    context.resolveRoomFurniture = vi.fn(async () => []);
    context.waitForSnapshotViewer = vi.fn(async () => ({}));
    const capture = deferred<string>();
    context.snapshotDefaultView = vi.fn(() => capture.promise);
    const pending = context.captureWarmupThumbnail("room-b", context.thumbnailGeneration);
    await vi.waitFor(() => expect(context.snapshotDefaultView).toHaveBeenCalled());
    expect(context.snapshotDefaultView.mock.calls[0][1]).toEqual(saved);
    context.abortThumbnailWorkOnRoomChange();
    capture.resolve("old-room.jpg");
    await pending;
    expect(context.data.spaces[1].defaultThumbnailUrl).toBe("");
  });
});

describe("移动后的提交一致性", () => {
  it("提交恰好一个 room_camera，使用移动后的位置、朝向和所选视角", async () => {
    vi.useFakeTimers();
    const create = vi.fn(async () => ({ id: "job-new", scenes: [] }));
    vi.doMock("../miniprogram/pkg-design/lib/render-space/prepare-create", () => ({
      createRenderJobWithPreparedBindings: create,
    }));
    const page = await capturePage();
    const context = navigationContext(page);
    context.plan = { plan_id: "plan-1" };
    context.startProgress = vi.fn();
    context.pollSpace = vi.fn();
    context.refreshQuota = vi.fn();
    context.handleCameraJoystick({ detail: { phase: "start", sessionId: 1, roomId: "room-a", loadKey: context.data.furnitureLoadKey, forward: 1, right: 0 } });
    await vi.advanceTimersByTimeAsync(180);
    context.stopCameraMove();
    context.handleCameraFovSelect({ detail: { roomId: "room-a", loadKey: context.data.furnitureLoadKey, fov: 74 } });
    context.clearCameraThumbnailTimer();
    const selected = { ...context.data.viewerCamera };
    await context.renderSpace("room-a");
    expect(create).toHaveBeenCalledTimes(1);
    const submitted = (create.mock.calls[0] as any)[0].createBody.room_cameras;
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      room_id: "room-a", eye_x_mm: selected.eyeXMm, eye_y_mm: selected.eyeYMm,
      target_x_mm: selected.targetXMm, target_y_mm: selected.targetYMm,
      fov_horizontal_deg: selected.fovHorizontalDeg,
    });
    expect(submitted[0].eye_x_mm).not.toBe(camera.eyeXMm);
    expect(submitted[0].fov_horizontal_deg).toBe(74);
  });

  it("摇杆操作途中切房间会停止旧空间移动", async () => {
    vi.useFakeTimers();
    const page = await capturePage();
    const context = navigationContext(page);
    context.handleCameraJoystick({ detail: { phase: "start", sessionId: 1, roomId: "room-a", loadKey: context.data.furnitureLoadKey, forward: 1, right: 0 } });
    context.activateSpace("room-b");
    const saved = { ...context.cameraByRoom["room-a"] };
    await vi.advanceTimersByTimeAsync(1000);
    expect(context.cameraByRoom["room-a"]).toEqual(saved);
    expect(context.data.activeRoomId).toBe("room-b");
    expect(context.cameraByRoom["room-b"]).toEqual(camera);
    expect(context.cameraMoveTimer).toBeNull();
  });
});

describe("模型就绪后的唯一默认相机", () => {
  function realRoomContext(page: PageDefinition): PageDefinition {
    const context = pageContext(page);
    const sample = realCameraRooms[0];
    const space = { ...room("room-a"), initialCamera: sample.previousCamera,
      furniturePoints: sample.furniture, cameraObstacles: sample.obstacles, worldPolygon: sample.polygon };
    context.data.spaces = [space];
    context.data.active = space;
    context.cameraByRoom = { "room-a": sample.previousCamera };
    return context;
  }

  it("主场景测量后替换默认机位，只持久化用户调整", async () => {
    const context = realRoomContext(await capturePage());
    context.calibrateDefaultCamera("room-a", realCameraRooms[0].measurements);
    expect(context.data.viewerCamera).not.toEqual(realCameraRooms[0].previousCamera);
    expect(context.data.viewerCamera).toEqual(context.data.active.initialCamera);
    expect(context.cameraByRoom["room-a"]).toEqual(context.data.viewerCamera);
    expect(context.thumbnailDirtyRooms["room-a"]).toBe(true);
    expect(context.sceneCameraDiagnostics["room-a"].framing.acceptable).toBe(true);
    const store = vi.fn();
    vi.stubGlobal("wx", { setStorageSync: store });
    context.cameraCacheScope = "sample";
    context.writeStoredCameras();
    expect(store.mock.calls[0][1]).toEqual({});
    context.userAdjustedCameraRooms["room-a"] = true;
    context.writeStoredCameras();
    expect(store.mock.calls[1][1]).toEqual(context.cameraByRoom);
  });

  it("用户停下调整后才给出可忽略建议，主动应用只更新预览相机", async () => {
    vi.useFakeTimers();
    const context = realRoomContext(await capturePage());
    context.data.loading = false;
    context.data.showViewer = true;
    context.data.viewingThreeD = true;
    context.data.firstSpaceReady = true;
    context.data.currentViewCameraSafe = true;
    context.furnitureLoadedRoomId = "room-a";
    context.sceneCameraDiagnostics["room-a"] = {
      measurementKey: "sample",
      measurements: realCameraRooms[0].measurements,
      camera: realCameraRooms[0].previousCamera,
    };

    context.scheduleCameraCompositionAdvice();
    expect(context.data.cameraSuggestionVisible).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(context.data.cameraSuggestionVisible).toBe(true);
    expect(context.data.cameraSuggestionCanApply).toBe(true);

    const previous = { ...context.data.viewerCamera };
    context.handleApplyCameraSuggestion();
    expect(context.data.viewerCamera).not.toEqual(previous);
    expect(context.userAdjustedCameraRooms["room-a"]).toBe(true);
    expect(context.data.cameraSuggestionVisible).toBe(false);
    context.clearCameraThumbnailTimer();
    context.clearCameraCompositionAdvice();
  });

  it("切换空间会使延迟到达的旧构图建议失效", async () => {
    vi.useFakeTimers();
    const context = realRoomContext(await capturePage());
    context.data.loading = false;
    context.data.showViewer = true;
    context.data.viewingThreeD = true;
    context.data.firstSpaceReady = true;
    context.data.currentViewCameraSafe = true;
    context.furnitureLoadedRoomId = "room-a";
    context.sceneCameraDiagnostics["room-a"] = {
      measurementKey: "sample",
      measurements: realCameraRooms[0].measurements,
      camera: realCameraRooms[0].previousCamera,
    };

    context.scheduleCameraCompositionAdvice();
    context.data.activeRoomId = "room-b";
    await vi.advanceTimersByTimeAsync(500);
    expect(context.data.cameraSuggestionVisible).toBe(false);
  });

  it("迟到测量只更新初始构图，不能覆盖用户选定的视角", async () => {
    const context = realRoomContext(await capturePage());
    context.userAdjustedCameraRooms["room-a"] = true;
    context.data.viewerCamera = realCameraRooms[0].previousCamera;
    context.calibrateDefaultCamera("room-a", realCameraRooms[0].measurements);
    expect(context.data.viewerCamera).toEqual(realCameraRooms[0].previousCamera);
    expect(context.cameraByRoom["room-a"]).toEqual(realCameraRooms[0].previousCamera);
    expect(context.data.active.initialCamera).not.toEqual(realCameraRooms[0].previousCamera);
  });

  it("后台截图先等待实景测量，并使用校准后相机而非加载前捕获的旧相机", async () => {
    const context = realRoomContext(await capturePage());
    context.data.thumbnailWarmupActive = true;
    context.data.activeRoomId = "another-room";
    context.resolveRoomFurniture = vi.fn(async () => []);
    context.waitForSnapshotViewer = vi.fn(async () => ({
      getFurnitureMeasurements: () => realCameraRooms[0].measurements,
    }));
    context.snapshotDefaultView = vi.fn(async () => "calibrated.jpg");
    await context.captureWarmupThumbnail("room-a", context.thumbnailGeneration);
    expect(context.snapshotDefaultView.mock.calls[0][1]).toEqual(context.cameraByRoom["room-a"]);
    expect(context.snapshotDefaultView.mock.calls[0][1]).not.toEqual(realCameraRooms[0].previousCamera);
    expect(context.data.spaces[0].defaultThumbnailUrl).toBe("calibrated.jpg");
    expect(context.data.thumbnailCamera).toEqual(context.cameraByRoom["room-a"]);
  });
});

describe("自动机位与手动调整的边界", () => {
  it("只点击画面未改变相机，不将自动机位误存为用户调整", async () => {
    vi.useFakeTimers();
    const context = navigationContext(await capturePage());
    context.handleCameraChange({ detail: { ...camera } });
    expect(context.userAdjustedCameraRooms["room-a"]).toBeUndefined();
  });
});
