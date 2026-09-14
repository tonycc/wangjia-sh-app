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
    definition = { ...page, selectComponent: vi.fn(() => null) };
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
  vi.useRealTimers();
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("渲染主链路并发保护", () => {
  it("保存冲突后3D展示完整草稿，但不修改已保存布局", async () => {
    const page = await capturePage("layout");
    const { toEditable } = await import("../miniprogram/pkg-design/lib/floorplan/furniture-edit");
    vi.stubGlobal("wx", { showToast: vi.fn() });
    const items = ["sofa", "floor_lamp"].map(category => ({
      slot_id: category, name: category, role: "primary", required_category: category,
      x_mm: 1000, y_mm: 1000, width_mm: 600, depth_mm: 600, height_mm: 800, orientation_deg: 0,
    }));
    const context: PageDefinition = {
      ...page, pageAlive: true, layoutDirty: true, savingLayout: false,
      layoutData: { rooms: [{ room_id: "r", items }] },
      editRoomsState: [{ roomId: "r", items: items.map(toEditable) }],
      data: { ...page.data, viewMode: "2d", focusRoomId: "r" },
      autoSaveLayout: vi.fn(async () => false), loadThreePreviewFurniture: vi.fn(),
    };
    context.editRoomsState[0].items[0].xMm = 1500;
    context.setData = (patch: Record<string, unknown>) => Object.assign(context.data, patch);
    await page.handleSwitchLayoutMode.call(context, { currentTarget: { dataset: { mode: "3d" } } });
    const draft = context.loadThreePreviewFurniture.mock.calls[0][1];
    expect(draft.rooms[0].items).toHaveLength(2);
    expect(draft.rooms[0].items[0].x_mm).toBe(1500);
    expect(context.layoutData.rooms[0].items[0].x_mm).toBe(1000);
    expect(context.layoutDirty).toBe(true);
  });
  it("实际保存入口只提交本次修改项，服务端负责合并二维隐藏物品", async () => {
    const page = await capturePage("layout");
    const api = await import("../miniprogram/services/api");
    const { toEditable } = await import("../miniprogram/pkg-design/lib/floorplan/furniture-edit");
    const items = ["sofa", "rug", "pendant_lamp"].map((category, index) => ({
      slot_id: category, name: category, required_category: category, role: "primary",
      x_mm: 1000 + index * 1000, y_mm: 2000, width_mm: 600, depth_mm: 600,
      height_mm: category === "rug" ? 10 : 800, orientation_deg: 0,
      mounting_mode: category === "pendant_lamp" ? "ceiling" : "floor",
      base_elevation_mm: category === "pendant_lamp" ? 2300 : 0,
    }));
    const layout = { layout_revision: 0, ruleset_version: 41, structure_hash: "h", rooms: [],
      structure_snapshot_id: "snapshot", schema_version: 1, solver_type: "cp-sat",
      catalog_version: 16, override_stale: false };
    const context: PageDefinition = {
      ...page, pageAlive: false, layoutData: layout, layoutRevision: 0,
      layoutEditGeneration: 0, editRoomsState: [{ roomId: "r", items: items.map(toEditable) }],
      layoutDirtyItems: new Map([["r", new Set(["sofa"])]]),
      data: { ...page.data, previewFurniture: [{ slotId: "sofa" }] },
    };
    const save = vi.spyOn(api, "saveLayoutOverride").mockImplementation(async () => {
      // 避免本测试进入几何归一化；实际测试目标是提交集合与身份保留。
      context.layoutEditGeneration += 1;
      return { ...layout, layout_revision: 1 };
    });
    expect(await page.saveLayoutOnce.call(context, "snapshot")).toBe(true);
    expect(save.mock.calls[0][1].rooms).toEqual([{ room_id: "r", items: [items[0]] }]);
    vi.restoreAllMocks();
  });

  it("422 展示具体房间和家具并记录服务端违规高亮", async () => {
    const page = await capturePage("layout");
    const api = await import("../miniprogram/services/api");
    const { toEditable } = await import("../miniprogram/pkg-design/lib/floorplan/furniture-edit");
    const showToast = vi.fn();
    vi.stubGlobal("wx", { showToast });
    const furniture = {
      slot_id: "105:central:0", name: "休闲椅", required_category: "lounge_chair",
      role: "central", x_mm: 1000, y_mm: 1000, width_mm: 910, depth_mm: 910,
      height_mm: 1170, orientation_deg: 90,
    };
    const layout = { layout_revision: 1, ruleset_version: 45, structure_hash: "h",
      rooms: [], structure_snapshot_id: "snapshot", schema_version: 1,
      solver_type: "cp-sat", catalog_version: 16, override_stale: false };
    vi.spyOn(api, "saveLayoutOverride").mockRejectedValue(new api.ApiError(
      "2 处布局非法",
      422,
      { message: "2 处布局非法", violations: [{ slot_id: furniture.slot_id,
        kind: "furniture_overlap", message: "家具与完整三维布局中的物品重叠" }] },
    ));
    const context: PageDefinition = {
      ...page, pageAlive: true, layoutData: layout, layoutRevision: 1,
      layoutEditGeneration: 1,
      editRoomsState: [{ roomId: "105", label: "阳台", items: [toEditable(furniture)] }],
      layoutDirtyItems: new Map([["105", new Set([furniture.slot_id])]]),
      serverInvalidFurnitureIds: new Set<string>(),
      data: { ...page.data, focusRoomId: "" },
      focusLayoutRoom: vi.fn(),
      refreshEditOverlay: vi.fn(),
    };

    expect(await page.saveLayoutOnce.call(context, "snapshot")).toBe(false);
    expect(context.serverInvalidFurnitureIds).toEqual(new Set(["105-105:central:0"]));
    expect(context.focusLayoutRoom).toHaveBeenCalledWith("105");
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({
      title: expect.stringContaining("阳台·休闲椅"),
    }));
    vi.restoreAllMocks();
  });
  it("绑定失效后实际页面阻止再次渲染，要求先重新校验布局", async () => {
    const page = await capturePage("render");
    const helper = await import("../miniprogram/pkg-design/lib/render-space/prepare-create");
    const api = await import("../miniprogram/services/api");
    vi.spyOn(api, "getSelectedRoomNameOverrides").mockReturnValue([]);
    const create = vi.spyOn(helper, "createRenderJobWithPreparedBindings")
      .mockRejectedValue(new helper.RenderLayoutReconfirmationRequired());
    vi.stubGlobal("wx", { showToast: vi.fn() });
    const space = {
      roomId: "room", state: "idle", label: "客厅", furniturePoints: [], cameraObstacles: [],
      worldPolygon: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 5000 }, { x: 0, y: 5000 }],
      initialCamera: { eyeXMm: 1000, eyeYMm: 2500, targetXMm: 5000, targetYMm: 2500,
        eyeHeightMm: 1400, targetHeightMm: 1000, fovHorizontalDeg: 60 },
    };
    const context: PageDefinition = {
      ...page, pageAlive: true, renderOperationActive: false,
      plan: { plan_id: "plan" }, style: { id: "style" }, cameraByRoom: {}, imageDownloadGenerations: {},
      data: { ...page.data, snapshotId: "snapshot", activeRoomId: "room",
        currentViewCameraSafe: true, spaces: [space] },
      startProgress: vi.fn(), stopProgress: vi.fn(), updateSpace: vi.fn(),
      refreshQuota: vi.fn(), syncStage: vi.fn(), pollSpace: vi.fn(),
    };
    context.setData = (patch: Record<string, unknown>) => Object.assign(context.data, patch);
    await page.renderSpace.call(context, "room");
    expect(create).toHaveBeenCalledTimes(1);
    expect(context.data.layoutFreshnessErrorText).toContain("重新校验并确认");
    expect(context.renderOperationActive).toBe(false);
    expect(context.pollSpace).not.toHaveBeenCalled();
    await page.renderSpace.call(context, "room");
    expect(create).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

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

  it("家具拖拽视图只保留一笔在途更新，并在回调后发送最新位置", async () => {
    const page = await capturePage("layout");
    const renderCallbacks: Array<() => void> = [];
    const item = {
      depthMm: 800,
      heightMm: 700,
      name: "茶几",
      orientationDeg: 0,
      role: "central",
      slotId: "table-1",
      widthMm: 1200,
      xMm: 2000,
      yMm: 2000,
    };
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        previewFurniture: [{ id: "room-1-table-1", invalid: false, styleText: "" }],
      },
      editRoomsState: [{
        items: [item],
        label: "客厅",
        openingsLocal: [],
        originX: 0,
        originY: 0,
        polygonLocal: [
          { x: 0, y: 0 },
          { x: 4000, y: 0 },
          { x: 4000, y: 4000 },
          { x: 0, y: 4000 },
        ],
        roomId: "room-1",
        wallsLocal: [],
      }],
      furnitureDragRenderActiveId: "room-1-table-1",
      furnitureDragRenderInFlight: false,
      furnitureDragRenderQueued: false,
      pageAlive: true,
      setData: vi.fn((_patch: Record<string, unknown>, callback?: () => void) => {
        if (callback) {
          renderCallbacks.push(callback);
        }
      }),
      structureSnapshot: {
        edit_revision: 0,
        element_mesh_summary: [],
        floor_plan_snapshot_id: "plan-1",
        id: "snapshot-1",
        openings: [],
        rooms: [{
          name: "客厅",
          roomContour: {
            curves: [
              { p0: { x: 0, y: 0 }, p1: { x: 4000, y: 0 } },
              { p0: { x: 4000, y: 0 }, p1: { x: 4000, y: 4000 } },
              { p0: { x: 4000, y: 4000 }, p1: { x: 0, y: 4000 } },
              { p0: { x: 0, y: 4000 }, p1: { x: 0, y: 0 } },
            ],
          },
          roomId: "room-1",
        }],
        walls: [],
      },
    };

    page.queueFurnitureDragRender.call(context, "room-1-table-1");
    item.xMm += 200;
    page.queueFurnitureDragRender.call(context, "room-1-table-1");

    expect(context.setData).toHaveBeenCalledTimes(1);
    expect(context.furnitureDragRenderQueued).toBe(true);

    renderCallbacks.shift()?.();
    expect(context.setData).toHaveBeenCalledTimes(2);
    expect(context.furnitureDragRenderQueued).toBe(false);
  });

  it.each(["", "room-1"])("%s 视图拖动茶几时同步座椅倍率，松手后不回放旧帧", async focusRoomId => {
    const page = await capturePage("layout");
    const { toEditable, toOverrideItem } = await import("../miniprogram/pkg-design/lib/floorplan/furniture-edit");
    const { toFurnitureOverlay, getSnapshotStageScale } = await import("../miniprogram/pkg-design/lib/floorplan/plan-view");
    const table = { slot_id: "table", name: "茶几", required_category: "coffee_table", role: "central", room_type_code: "living_dining",
      x_mm: 4500, y_mm: 4000, width_mm: 900, depth_mm: 600, height_mm: 750, orientation_deg: 0 };
    const items = [
      { ...table, slot_id: "sofa", name: "沙发", required_category: "sofa", x_mm: 3000, width_mm: 3300, depth_mm: 1350 },
      table,
      ...[-1, 1].map(side => ({ ...table, slot_id: `chair${side}`, name: "座椅", required_category: "chair",
        y_mm: 4000 + side * 1380, width_mm: 650, depth_mm: 650, orientation_deg: side * -90 })),
    ];
    const polygon = [{x:0,y:0},{x:9000,y:0},{x:9000,y:9000},{x:0,y:9000}];
    const snapshot: any = { id: "snapshot", edit_revision: 0, walls: [], openings: [], element_mesh_summary: [],
      rooms: [{ roomId: "room-1", name: "客厅", roomContour: {
        curves: polygon.map((p0, index) => ({ p0, p1: polygon[(index + 1) % polygon.length] })),
      } }] };
    const layout: any = { rooms: [{ room_id: "room-1", room_label: "客厅", origin_world_x: 0,
      origin_world_y: 0, polygon: polygon.map(p => [p.x, p.y]), items, skipped: [] }] };
    const editRoom = { roomId: "room-1", label: "客厅", originX: 0, originY: 0, polygonLocal: polygon,
      wallsLocal: [], openingsLocal: [], items: items.map(toEditable) };
    const initial = toFurnitureOverlay(snapshot, layout, [], focusRoomId);
    const untouchedRoomItem = { ...initial[0], id: "room-2-sofa" };
    const callbacks: Array<() => void> = [];
    const patches: Array<Record<string, any>> = [];
    const context: PageDefinition = {
      ...page, pageAlive: true, structureSnapshot: snapshot, layoutData: layout,
      stageScale: getSnapshotStageScale(snapshot, focusRoomId), editRoomsState: [editRoom],
      furnitureUndoStack: [], furnitureRedoStack: [], autoSaveLayout: vi.fn(async () => true),
      data: { ...page.data, focusRoomId, previewFurniture: [...initial, untouchedRoomItem] },
      setData(patch: Record<string, any>, callback?: () => void) {
        patches.push(patch);
        for (const [key, value] of Object.entries(patch)) {
          const match = /^previewFurniture\[(\d+)\]\.(\w+)$/.exec(key);
          if (match) this.data.previewFurniture[Number(match[1])] = { ...this.data.previewFurniture[Number(match[1])], [match[2]]: value };
          else this.data[key] = value;
        }
        if (callback) callbacks.push(callback);
      },
    };
    const drag = (phase: string, dyMm = 0) => context.handleFurnitureDrag({ detail: {
      id: "room-1-table", phase, stageDx: 0, stageDy: -dyMm * context.stageScale,
    } });
    drag("start");
    drag("move", 600);
    const expected = toFurnitureOverlay(snapshot, { ...layout, rooms: [{ ...layout.rooms[0], items: editRoom.items.map(toOverrideItem) }] }, [], focusRoomId);
    expect(context.data.previewFurniture.slice(0, initial.length)).toEqual(expected);
    expect(context.data.previewFurniture[initial.length]).toEqual(untouchedRoomItem);
    const chairIndex = initial.findIndex(item => item.slotId === "chair1");
    expect(expected[chairIndex].detailSizeRpx).toBeLessThan(initial[chairIndex].detailSizeRpx);
    expect(patches[0][`previewFurniture[${chairIndex}].styleText`]).toBe(expected[chairIndex].styleText);
    expect(patches[0][`previewFurniture[${chairIndex}].detailSizeRpx`]).toBe(expected[chairIndex].detailSizeRpx);
    // 原始家具事实只改变拖动位置，展示倍率不能写入保存尺寸或带动邻居位置。
    expect(editRoom.items.map(toOverrideItem)).toEqual(items.map(item => item.slot_id === "table" ? { ...item, y_mm: 4600 } : item));
    drag("move", 100);
    drag("move", 100);
    expect(patches).toHaveLength(1);
    expect(context.furnitureDragRenderQueued).toBe(true);
    drag("end");
    const finalView = JSON.stringify(context.data.previewFurniture);
    const writesAfterEnd = patches.length;
    callbacks.shift()?.();
    expect(patches).toHaveLength(writesAfterEnd);
    expect(JSON.stringify(context.data.previewFurniture)).toBe(finalView);
    expect(context.furnitureDragRenderQueued).toBe(false);
    expect(context.autoSaveLayout).toHaveBeenCalledOnce();
  });

  it("家具仍在拖动时推迟自动保存，松手后再提交最终布局", async () => {
    const page = await capturePage("layout");
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        structureSnapshotId: "snapshot-1",
      },
      furnitureDragRenderActiveId: "room-1-table-1",
      layoutDirty: true,
      layoutEditingLocked: false,
      layoutSavePromise: null,
      pendingSave: false,
      saveLayoutOnce: vi.fn(async () => {
        context.layoutDirty = false;
        return true;
      }),
    };

    await expect(page.autoSaveLayout.call(context)).resolves.toBe(false);
    expect(context.saveLayoutOnce).not.toHaveBeenCalled();
    expect(context.pendingSave).toBe(true);

    context.furnitureDragRenderActiveId = "";
    await expect(page.autoSaveLayout.call(context)).resolves.toBe(true);
    expect(context.saveLayoutOnce).toHaveBeenCalledTimes(1);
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

  it("历史任务未判定时，当前空间加载完成即可揭开舞台", async () => {
    const page = await capturePage("render");
    const restoration = deferred<boolean>();
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        activeRoomId: "room-1",
        spaces: [{ roomId: "room-1" }],
        stageBootstrapping: true,
        restoringRenderStates: true,
      },
      pageAlive: true,
      furnitureLoadedRoomId: "room-1",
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
    Object.assign(wx, { nextTick: (callback: () => void) => callback() });
    context.completeFurnitureLoad();
    expect(context.data.stageBootstrapping).toBe(false);
    expect(context.data.restoringRenderStates).toBe(true);
    context.scheduleThumbnailWork = vi.fn();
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

  it("后台补截使用独立 Viewer，不冻结或恢复当前房间", async () => {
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
      structure: {},
      thumbnailGeneration: 4,
      setData(patch: Record<string, unknown>) {
        Object.assign(this.data, patch);
      },
      syncStage: vi.fn(),
      captureWarmupThumbnail: vi.fn(() => captured.promise),
      reconcileActiveRoomViewer: vi.fn(),
    };

    const warmup = page.runThumbnailWarmup.call(context, "room-a", 4) as Promise<void>;
    await Promise.resolve();
    await Promise.resolve();

    expect(context.captureWarmupThumbnail).toHaveBeenCalledWith("room-b", 4);
    expect(context.reconcileActiveRoomViewer).not.toHaveBeenCalled();
    expect(context.data.thumbnailWarmupActive).toBe(true);
    expect(context.data.thumbnailFreezeUrl).toBe("");

    captured.resolve();
    await warmup;
    expect(context.data.thumbnailWarmupActive).toBe(false);
    expect(context.data.thumbnailFreezeUrl).toBe("");
  });

  it("后台补截代次失效后旧任务不得清理新任务状态", async () => {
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
      structure: {},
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
    expect(context.data.thumbnailFreezeUrl).toBe("");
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

  it("当前空间等待 artifact 时从 8% 缓慢推进，切房后停止旧进度", async () => {
    vi.useFakeTimers();
    const page = await capturePage("render");
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        activeRoomId: "room-a",
        furnitureProgress: 8,
      },
      pageAlive: true,
      furnitureArtifactProgressRoomId: "",
      furnitureArtifactProgressTimer: null,
      furnitureLoadedRoomId: "",
      furnitureProgressTarget: 8,
      furnitureProgressTimer: null,
      setData(patch: Record<string, unknown>) {
        Object.assign(this.data, patch);
      },
    };

    page.startFurnitureArtifactProgress.call(context, "room-a");
    await vi.advanceTimersByTimeAsync(530);
    expect(context.data.furnitureProgress).toBe(9);

    context.data.activeRoomId = "room-b";
    await vi.advanceTimersByTimeAsync(450);
    expect(context.data.furnitureProgress).toBe(9);
    expect(context.furnitureArtifactProgressRoomId).toBe("");
    expect(context.furnitureArtifactProgressTimer).toBeNull();
  });

  it("快速切房后旧空间 artifact 只进入缓存，不覆盖当前 Viewer", async () => {
    const page = await capturePage("render");
    const furniture = deferred<Array<Record<string, unknown>>>();
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        activeRoomId: "room-a",
        snapshotId: "snapshot-1",
        thumbnailGeneration: 2,
        thumbnailWarmupActive: false,
      },
      layout: {},
      pageAlive: true,
      spacePresentationGeneration: 5,
      resolveRoomFurniture: vi.fn(() => furniture.promise),
      applyFurnitureAfterArtifact: vi.fn(),
      nextFurnitureLoadKey: vi.fn(() => 8),
    };

    const loading = page.loadPreviewFurniture.call(context, "room-a") as Promise<boolean>;
    context.data.activeRoomId = "room-b";
    furniture.resolve([]);

    await expect(loading).resolves.toBe(false);
    expect(context.applyFurnitureAfterArtifact).not.toHaveBeenCalled();
  });

  it("首个空间完成后永久关闭中央家具遮罩并清除切房冻结帧", async () => {
    const page = await capturePage("render");
    const wxRuntime = (globalThis as unknown as {
      wx: Record<string, unknown>;
    }).wx;
    Object.assign(wxRuntime, { nextTick: (callback: () => void) => callback() });
    const room = {
      roomId: "room-a",
      previewLoading: true,
    };
    const context: PageDefinition = {
      ...page,
      data: {
        ...page.data,
        active: room,
        activeRoomId: "room-a",
        firstSpaceReady: false,
        furnitureLoading: true,
        spaces: [room],
        thumbnailFreezeUrl: "room-a.jpg",
        thumbnailWarmupActive: false,
      },
      pageAlive: true,
      furnitureLoadedRoomId: "room-a",
      previewModelsPending: true,
      spaceSwitchLoadingRoomId: "room-a",
      clearFurnitureLoadTimer: vi.fn(),
      selectComponent: vi.fn(() => ({ relayoutCanvas: vi.fn() })),
      setData(patch: Record<string, unknown>, callback?: () => void) {
        Object.assign(this.data, patch);
        callback?.();
      },
    };

    page.completeFurnitureLoad.call(context);

    expect(context.data.firstSpaceReady).toBe(true);
    expect(context.data.furnitureLoading).toBe(false);
    expect(context.data.thumbnailFreezeUrl).toBe("");
    expect(context.data.spaces[0].previewLoading).toBe(false);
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
