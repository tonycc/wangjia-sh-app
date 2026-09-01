import { afterEach, describe, expect, it, vi } from "vitest";

type PageDefinition = Record<string, any>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function capturePage(modulePath: "layout" | "render"): Promise<PageDefinition> {
  let definition: PageDefinition | undefined;
  vi.stubGlobal("Page", (page: PageDefinition) => {
    definition = page;
  });
  vi.stubGlobal("wx", {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
  });
  if (modulePath === "layout") {
    await import("../miniprogram/pkg-design/layout-confirm/index");
  } else {
    await import("../miniprogram/pkg-design/render-space/index");
  }
  if (!definition) {
    throw new Error("页面定义未注册");
  }
  return definition;
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("渲染主链路并发保护", () => {
  it("布局保存期间的新编辑与跳转调用共享同一串行保存队列", async () => {
    const page = await capturePage("layout");
    const firstSave = deferred<void>();
    let saveCount = 0;
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        structureSnapshotId: "snapshot-1",
      },
      layoutDirty: true,
      layoutEditingLocked: false,
      layoutSavePromise: null,
      pendingSave: false,
      saveLayoutOnce: vi.fn(async () => {
        saveCount += 1;
        context.layoutDirty = false;
        if (saveCount === 1) {
          await firstSave.promise;
        }
        return true;
      }),
    };

    const backgroundSave = page.autoSaveLayout.call(context) as Promise<boolean>;
    context.layoutDirty = true;
    const navigationFlush = page.autoSaveLayout.call(context) as Promise<boolean>;

    expect(context.pendingSave).toBe(true);
    expect(saveCount).toBe(1);
    firstSave.resolve();

    await expect(backgroundSave).resolves.toBe(true);
    await expect(navigationFlush).resolves.toBe(true);
    expect(saveCount).toBe(2);
    expect(context.layoutDirty).toBe(false);
    expect(context.layoutSavePromise).toBeNull();
  });

  it("额度确认尚未结束时重复点击只进入一次确认流程", async () => {
    const page = await capturePage("render");
    const confirmation = deferred<void>();
    const space = {
      label: "客厅",
      roomId: "room-1",
      state: "idle",
    };
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        active: space,
        activeRoomId: "room-1",
        currentViewCameraSafe: true,
        quota: { daily_limit: 3, remaining: 3, used: 0 },
        renderDisabled: false,
        renderSubmitting: false,
        restoreErrorText: "",
        restoringRenderStates: false,
        spaces: [space],
        threeDViewMode: "interior",
      },
      pageAlive: true,
      setData(patch: Record<string, unknown>) {
        Object.assign(this.data, patch);
      },
      syncStage: vi.fn(),
      isSameJobRetry: vi.fn(() => false),
      confirmAndRenderSpace: vi.fn(() => confirmation.promise),
    };

    const firstTap = page.handleTapRender.call(context) as Promise<void>;
    const secondTap = page.handleTapRender.call(context) as Promise<void>;

    await secondTap;
    expect(context.confirmAndRenderSpace).toHaveBeenCalledTimes(1);
    expect(context.data.renderSubmitting).toBe(true);

    confirmation.resolve();
    await firstTap;
    expect(context.data.renderSubmitting).toBe(false);
  });

  it("历史任务未判定前保持舞台准备遮罩，判定后直接切到最终状态", async () => {
    const page = await capturePage("render");
    const restoration = deferred<boolean>();
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        activeRoomId: "room-1",
        stageBootstrapping: true,
      },
      pageAlive: true,
      furnitureLoadedRoomId: "",
      setData(patch: Record<string, unknown>) {
        Object.assign(this.data, patch);
      },
      isSpacePresentationActive: vi.fn(() => true),
      restoreRenderStates: vi.fn(() => restoration.promise),
      syncStage: vi.fn(),
      flushPendingDefaultThumbnail: vi.fn(),
      ensureDefaultThumbnail: vi.fn(),
      runThumbnailWarmup: vi.fn(),
    };

    const bootstrap = page.finishSpaceBootstrap.call(
      context,
      "plan-1",
      "room-1",
      1,
      Promise.resolve(false),
      1,
      1,
    ) as Promise<void>;

    expect(context.data.stageBootstrapping).toBe(true);
    restoration.resolve(true);
    await bootstrap;
    expect(context.data.stageBootstrapping).toBe(false);
    expect(context.data.restoringRenderStates).toBe(false);
  });

  it("交接布局尚未校验或校验失败时持续禁用付费入口", async () => {
    const page = await capturePage("render");
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        active: null,
        layoutFreshnessChecking: true,
        layoutFreshnessErrorText: "",
        spaces: [],
      },
      pageAlive: true,
      cameraByRoom: {},
      setData(patch: Record<string, unknown>) {
        Object.assign(this.data, patch);
      },
    };

    page.syncStage.call(context);
    expect(context.data.renderDisabled).toBe(true);
    expect(context.data.renderButtonText).toBe("正在校验最新布局…");

    context.data.layoutFreshnessChecking = false;
    context.data.layoutFreshnessErrorText = "最新布局校验失败";
    page.syncStage.call(context);
    expect(context.data.renderDisabled).toBe(true);
    expect(context.data.renderButtonText).toBe("请先校验最新布局");
  });

  it("后台补截结束后先恢复当前房间，再清除冻结帧", async () => {
    const page = await capturePage("render");
    const reconciled = deferred<void>();
    const camera = {
      eyeXMm: 1,
      eyeYMm: 2,
      fovHorizontalDeg: 65,
      targetXMm: 3,
      targetYMm: 4,
    };
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        activeRoomId: "room-a",
        restoringRenderStates: false,
        showViewer: true,
        spaces: [
          {
            roomId: "room-a",
            initialCamera: camera,
            defaultThumbnailUrl: "freeze.jpg",
            imageUrl: "",
          },
          {
            roomId: "room-b",
            initialCamera: camera,
            defaultThumbnailUrl: "",
            imageUrl: "",
          },
        ],
        thumbnailFreezeUrl: "",
        thumbnailWarmupActive: false,
      },
      pageAlive: true,
      thumbnailGeneration: 4,
      setData(patch: Record<string, unknown>) {
        Object.assign(this.data, patch);
      },
      syncStage: vi.fn(),
      captureWarmupThumbnail: vi.fn(async () => undefined),
      reconcileActiveRoomViewer: vi.fn(() => reconciled.promise),
    };

    const warmup = page.runThumbnailWarmup.call(context, "room-a", 4) as Promise<void>;
    await Promise.resolve();
    await Promise.resolve();

    expect(context.reconcileActiveRoomViewer).toHaveBeenCalledWith(true);
    // 恢复期间 Viewer 继续留在离屏位置，原生 Canvas 不会压过冻结帧。
    expect(context.data.thumbnailWarmupActive).toBe(true);
    expect(context.data.thumbnailFreezeUrl).toBe("freeze.jpg");

    reconciled.resolve();
    await warmup;
    expect(context.data.thumbnailWarmupActive).toBe(false);
    expect(context.data.thumbnailFreezeUrl).toBe("");
  });

  it("后台补截被恢复流程接管后不得由旧任务提前清除冻结帧", async () => {
    const page = await capturePage("render");
    const captured = deferred<void>();
    const camera = {
      eyeXMm: 1,
      eyeYMm: 2,
      fovHorizontalDeg: 65,
      targetXMm: 3,
      targetYMm: 4,
    };
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        activeRoomId: "room-a",
        restoringRenderStates: false,
        showViewer: true,
        spaces: [
          {
            roomId: "room-a",
            initialCamera: camera,
            defaultThumbnailUrl: "freeze.jpg",
            imageUrl: "",
          },
          {
            roomId: "room-b",
            initialCamera: camera,
            defaultThumbnailUrl: "",
            imageUrl: "",
          },
        ],
        thumbnailFreezeUrl: "",
        thumbnailWarmupActive: false,
      },
      pageAlive: true,
      thumbnailGeneration: 4,
      setData(patch: Record<string, unknown>) {
        Object.assign(this.data, patch);
      },
      syncStage: vi.fn(),
      captureWarmupThumbnail: vi.fn(() => captured.promise),
      reconcileActiveRoomViewer: vi.fn(async () => undefined),
    };

    const warmup = page.runThumbnailWarmup.call(context, "room-a", 4) as Promise<void>;
    await Promise.resolve();
    expect(context.data.thumbnailWarmupActive).toBe(true);

    // 模拟 cancelThumbnailWarmupAndRestore 抬升代次并接管冻结帧清理。
    context.thumbnailGeneration = 5;
    captured.resolve();
    await warmup;

    expect(context.reconcileActiveRoomViewer).not.toHaveBeenCalled();
    expect(context.data.thumbnailWarmupActive).toBe(true);
    expect(context.data.thumbnailFreezeUrl).toBe("freeze.jpg");
  });

  it("3D 家具进度只接受当前加载批次，旧 Canvas 事件不得提前揭开", async () => {
    const page = await capturePage("render");
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        activeRoomId: "room-a",
        furnitureLoadKey: 7,
        furnitureLoaded: 0,
        furnitureProgress: 28,
        furnitureTotal: 2,
      },
      furnitureLoadedRoomId: "room-a",
      previewModelsPending: true,
      setData(patch: Record<string, unknown>) {
        Object.assign(this.data, patch);
      },
      completeFurnitureLoad: vi.fn(),
    };
    const event = (loadKey: number) => ({
      detail: {
        completed: 1,
        failed: 0,
        loaded: 1,
        loadKey,
        percent: 50,
        total: 2,
      },
    });

    page.handleFurnitureProgress.call(context, event(6));
    expect(context.data.furnitureLoaded).toBe(0);
    page.handleFurnitureSettled.call(context, event(6));
    expect(context.completeFurnitureLoad).not.toHaveBeenCalled();

    page.handleFurnitureProgress.call(context, event(7));
    expect(context.data.furnitureLoaded).toBe(1);
    page.handleFurnitureSettled.call(context, event(7));
    expect(context.completeFurnitureLoad).toHaveBeenCalledTimes(1);
  });

  it("失败任务即使剩余 0 次也能进入冲正后的新机位确认", async () => {
    const page = await capturePage("render");
    const space = {
      label: "客厅",
      roomId: "room-1",
      state: "failed",
      jobId: "job-1",
    };
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        active: space,
        activeRoomId: "room-1",
        currentViewCameraSafe: true,
        quota: { daily_limit: 1, remaining: 0, used: 1 },
        quotaLoading: false,
        renderDisabled: false,
        renderSubmitting: false,
        restoreErrorText: "",
        restoringRenderStates: false,
        spaces: [space],
        threeDViewMode: "interior",
      },
      pageAlive: true,
      setData(patch: Record<string, unknown>) {
        Object.assign(this.data, patch);
      },
      syncStage: vi.fn(),
      isSameJobRetry: vi.fn(() => false),
      confirmAndRenderSpace: vi.fn(async () => undefined),
    };

    await page.handleTapRender.call(context);

    expect(context.confirmAndRenderSpace).toHaveBeenCalledWith(space);
  });

  it("失败任务冲正后额度仍为 0 时恢复失败态，不继续新建任务", async () => {
    const page = await capturePage("render");
    const showToast = vi.fn();
    const wxRuntime = (globalThis as unknown as {
      wx: Record<string, unknown>;
    }).wx;
    Object.assign(wxRuntime, { showToast });
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        quota: { daily_limit: 1, remaining: 0, used: 1 },
        quotaErrorText: "",
        quotaLoading: false,
      },
      pageAlive: true,
      stopProgress: vi.fn(),
      updateSpace: vi.fn(),
    };

    const allowed = page.ensureQuotaAfterFailedRecovery.call(
      context,
      "room-1",
      { cameraKey: "camera-old", jobId: "job-1", sceneId: "scene-1" },
    );

    expect(allowed).toBe(false);
    expect(context.stopProgress).toHaveBeenCalledWith("room-1");
    expect(context.updateSpace).toHaveBeenCalledWith("room-1", expect.objectContaining({
      state: "failed",
      jobId: "job-1",
      sceneId: "scene-1",
      cameraKey: "camera-old",
    }));
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({
      title: expect.stringContaining("仍已用完"),
    }));
  });
});
