import { afterEach, describe, expect, it, vi } from "vitest";

type Definition = Record<string, any>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function setup() {
  let page!: Definition;
  vi.stubGlobal("Page", (value: Definition) => { page = value; });
  vi.stubGlobal("wx", {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    getStorageSync: () => "",
    nextTick: (callback: () => void) => callback(),
  });
  const api = await import("../miniprogram/services/api");
  await import("../miniprogram/pkg-design/render-space/index");
  const camera = { eyeXMm: 500, eyeYMm: 500, targetXMm: 2000, targetYMm: 2000, fovHorizontalDeg: 65 };
  const room = {
    roomId: "room-a", label: "客厅", initialCamera: camera,
    worldPolygon: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }, { x: 0, y: 3000 }],
    furniturePoints: [], cameraObstacles: [], state: "idle", imageUrl: "", defaultThumbnailUrl: "",
    jobId: "", sceneId: "", cameraKey: "", previewLoading: false,
  };
  const context: Definition = {
    ...page,
    data: {
      ...page.data, loading: false, snapshotId: "snapshot-1", active: room, spaces: [room],
      activeRoomId: "room-a", sceneData: {}, firstSpaceReady: true, viewingThreeD: true,
      showViewer: true, currentViewCameraSafe: true, furnitureLoading: false,
      quotaLoading: false, quota: { remaining: 3 },
    },
    layout: { structure_snapshot_id: "snapshot-1", structure_hash: "hash-1", layout_revision: 2,
      dependency_hash: "dependencies-1", rooms: [] },
    structure: { id: "snapshot-1", edit_revision: 3 },
    plan: { plan_id: "plan-1" }, style: { id: "style-1" },
    pageAlive: true, pageVisible: true, lifecycleGeneration: 1, spacePresentationGeneration: 1,
    cameraByRoom: { "room-a": camera }, furnitureLoadedRoomId: "room-a",
    loadingDiagnostics: [],
    setData(patch: Record<string, unknown>, callback?: () => void) {
      Object.assign(this.data, patch); callback?.();
    },
    selectComponent: vi.fn(() => null),
    scheduleFurniturePrefetch: vi.fn(),
    scheduleThumbnailWork: vi.fn(),
    refreshRestoredActiveSpace: vi.fn(),
  };
  return { api, context, page };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("设计效果首屏独立加载", () => {
  it("布局和历史状态慢时允许浏览，付费入口继续等待校验", async () => {
    const { context } = await setup();
    context.data.layoutFreshnessChecking = true;
    context.data.restoringRenderStates = true;
    context.syncStage();
    expect(context.data.cameraInteractionEnabled).toBe(true);
    expect(context.canAdjustCamera()).toBe(true);
    expect(context.data.renderDisabled).toBe(true);
    context.data.layoutFreshnessChecking = false;
    context.data.layoutFreshnessErrorText = "校验失败";
    context.syncStage();
    expect(context.data.cameraInteractionEnabled).toBe(true);
    expect(context.data.renderDisabled).toBe(true);
  });

  it("相同依赖版本只做轻量检查，不再读取整户布局", async () => {
    const { api, context } = await setup();
    vi.spyOn(api, "getStructureLayoutVersion").mockResolvedValue({
      ...context.layout, edit_revision: 3, override_stale: false,
    });
    const layout = vi.spyOn(api, "getStructureLayout");
    const structure = vi.spyOn(api, "getStructureSnapshot");
    await context.revalidateHandoff(1);
    expect(layout).not.toHaveBeenCalled();
    expect(structure).not.toHaveBeenCalled();
    expect(context.data.layoutFreshnessChecking).toBe(false);
    expect(context.loadingDiagnostics[0].outcome).toBe("reused");
  });

  it("资产版本变化时重建展示，旧校验回包不能解除新一轮gate", async () => {
    const { api, context } = await setup();
    const oldVersion = deferred<any>();
    vi.spyOn(api, "getStructureLayoutVersion").mockReturnValueOnce(oldVersion.promise)
      .mockResolvedValue({ ...context.layout, edit_revision: 3, dependency_hash: "dependencies-2" });
    vi.spyOn(api, "getStructureLayout").mockResolvedValue({ ...context.layout, dependency_hash: "dependencies-2" });
    vi.spyOn(api, "getStructureSnapshot").mockResolvedValue(context.structure);
    context.presentSpaces = vi.fn();
    const oldCheck = context.revalidateHandoff(1);
    await context.revalidateHandoff(1);
    expect(context.presentSpaces).toHaveBeenCalledWith(
      expect.objectContaining({ dependency_hash: "dependencies-2" }), context.structure, 1,
      { preferredRoomId: "room-a" },
    );
    context.data.layoutFreshnessChecking = true;
    oldVersion.resolve({ ...context.layout, edit_revision: 3 });
    await oldCheck;
    expect(context.data.layoutFreshnessChecking).toBe(true);
  });

  it("汇总覆盖隐藏的进行中任务，禁止新建并持续同步直到完成", async () => {
    vi.useFakeTimers();
    const { api, context } = await setup();
    const summary = vi.spyOn(api, "getRenderSpaceTaskSummary").mockResolvedValueOnce({
      structure_snapshot_id: "snapshot-1", style_template_id: "style-1", jobs: [], active_job_ids: ["hidden-job"],
    }).mockResolvedValue({
      structure_snapshot_id: "snapshot-1", style_template_id: "style-1", jobs: [], active_job_ids: [],
    });
    const list = vi.spyOn(api, "listUserRenderJobs");
    const detail = vi.spyOn(api, "getRenderJob");
    await context.restoreRenderStates("plan-1", 1, 1);
    context.syncStage();
    expect(context.data.renderDisabled).toBe(true);
    expect(context.data.cameraInteractionEnabled).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(summary).toHaveBeenCalledTimes(2);
    expect(context.data.activeSummaryJobIds).toEqual([]);
    expect(context.data.renderDisabled).toBe(false);
    expect(context.taskSummaryTimer).toBeNull();
    expect(list).not.toHaveBeenCalled();
    expect(detail).not.toHaveBeenCalled();
  });

  it("任务汇总失败不能清空进行中任务或把未知状态当作空闲", async () => {
    const { api, context } = await setup();
    context.pageVisible = false;
    context.data.activeSummaryJobIds = ["existing"];
    vi.spyOn(api, "getRenderSpaceTaskSummary").mockRejectedValue(new Error("网络失败"));
    expect(await context.restoreRenderStates("plan-1", 1, 1)).toBe(false);
    context.syncStage();
    expect(context.restoreUncertainRoomIds).toEqual({ "room-a": true });
    expect(context.data.activeSummaryJobIds).toEqual(["existing"]);
    expect(context.data.renderDisabled).toBe(true);
  });

  it("旧服务缺少汇总接口时回退，普通网络错误不触发详情风暴", async () => {
    const { api, context } = await setup();
    vi.spyOn(api, "getRenderSpaceTaskSummary").mockRejectedValue(new api.ApiError("旧 API", 404));
    context.restoreLegacyRenderStates = vi.fn(async () => true);
    expect(await context.restoreRenderStates("plan-1", 1, 1)).toBe(true);
    expect(context.restoreLegacyRenderStates).toHaveBeenCalledTimes(1);
    expect(context.taskSummarySupported).toBe(false);
  });

  it("旧展示代次的汇总结果不能覆盖新的布局", async () => {
    const { api, context } = await setup();
    const summary = deferred<any>();
    vi.spyOn(api, "getRenderSpaceTaskSummary").mockReturnValue(summary.promise);
    const restoration = context.restoreRenderStates("plan-1", 1, 1);
    context.spacePresentationGeneration += 1;
    summary.resolve({ structure_snapshot_id: "snapshot-1", style_template_id: "style-1", jobs: [], active_job_ids: ["old"] });
    expect(await restoration).toBe(false);
    expect(context.data.activeSummaryJobIds).toEqual([]);
    expect(context.refreshRestoredActiveSpace).not.toHaveBeenCalled();
  });

  it("模型超时保留失败和重试入口，不显示100%或开放渲染", async () => {
    vi.useFakeTimers();
    const { context } = await setup();
    context.data.furnitureProgress = 52;
    context.data.furnitureLoading = true;
    context.data.stageBootstrapping = true;
    context.previewModelsPending = true;
    context.armFurnitureLoadTimeout();
    await vi.advanceTimersByTimeAsync(15000);
    expect(context.data.furnitureProgress).toBe(52);
    expect(context.data.furnitureErrorText).toContain("超时");
    expect(context.data.stageBootstrapping).toBe(false);
    expect(context.data.renderDisabled).toBe(true);
    expect(context.furnitureLoadedRoomId).toBe("");
  });

  it("相同任务的定时同步不重建当前3D场景", async () => {
    const { api, context } = await setup();
    context.pageVisible = false;
    context.data.active.state = "rendering";
    context.data.active.jobId = "job-1";
    context.data.active.sceneId = "scene-1";
    vi.spyOn(api, "getRenderSpaceTaskSummary").mockResolvedValue({
      structure_snapshot_id: "snapshot-1", style_template_id: "style-1", active_job_ids: ["job-1"],
      jobs: [{ id: "job-1", status: "RENDERING", scenes: [
        { id: "scene-1", structure_room_id: "room-a", status: "RENDERING" },
      ] }],
    } as any);
    await context.restoreRenderStates("plan-1", 1, 1);
    await context.restoreRenderStates("plan-1", 1, 1);
    expect(context.refreshRestoredActiveSpace).not.toHaveBeenCalled();
    context.stopAllProgress();
  });

  it("已有渲染失败且当前预览尚未加载时，恢复主动启动家具加载", async () => {
    const { context, page } = await setup();
    context.refreshRestoredActiveSpace = page.refreshRestoredActiveSpace;
    context.data.active.state = "failed";
    context.data.active.jobId = "job-1";
    context.furnitureLoadedRoomId = "";
    context.activateSpace = vi.fn();
    context.loadPreviewFurniture = vi.fn(async () => true);
    context.refreshRestoredActiveSpace(context.roomFurnitureKey("room-a"));
    expect(context.loadPreviewFurniture).toHaveBeenCalledWith("room-a");
  });
});
