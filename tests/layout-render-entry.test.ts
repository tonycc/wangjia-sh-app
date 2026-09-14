import { afterEach, describe, expect, it, vi } from "vitest";

type PageContext = Record<string, any>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function capturePage() {
  let definition!: PageContext;
  const resetOverviewViewport = vi.fn();
  const runtime = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    getStorageSync: () => "",
    navigateTo: vi.fn(),
    showToast: vi.fn(),
  };
  vi.stubGlobal("wx", runtime);
  vi.stubGlobal("Page", (value: PageContext) => { definition = value; });
  await import("../miniprogram/pkg-design/layout-confirm/index");
  const page: PageContext = {
    ...definition,
    pageAlive: true,
    data: {
      ...definition.data,
      layoutPresentation: "final",
      structureSnapshotId: "snapshot-1",
      plan: { plan_id: "plan-1" },
      style: { id: "style-1" },
      rooms: [{ id: "room-1", name: "客厅" }],
      focusRoomId: "room-1",
      viewMode: "3d",
      threeScale: 1.3,
      spacePanelVisible: true,
    },
    structureSnapshot: { id: "snapshot-1" },
    layoutData: { structure_snapshot_id: "snapshot-1", layout_revision: 1, rooms: [] },
    autoSaveLayout: vi.fn(async () => true),
    loadThreePreviewFurniture: vi.fn(async () => undefined),
    selectComponent: vi.fn((selector: string) => selector === "#layoutThreeViewer"
      ? { resetOverviewViewport }
      : null),
    setData(this: PageContext, patch: Record<string, unknown>, callback?: () => void) {
      Object.assign(this.data, patch);
      callback?.();
    },
  };
  return { page, resetOverviewViewport, runtime };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("布局页打开设计效果的过渡与恢复", () => {
  it("从2D切到3D时恢复与平面图一致的鸟瞰方向", async () => {
    const { page, resetOverviewViewport } = await capturePage();
    page.data.viewMode = "2d";

    await page.handleSwitchLayoutMode({ currentTarget: { dataset: { mode: "3d" } } });

    expect(page.data.viewMode).toBe("3d");
    expect(resetOverviewViewport).toHaveBeenCalledOnce();
  });

  it("先提交隐藏画布的视图更新，完成保存后只跳转一次，跳转期间不恢复布局", async () => {
    const { page, runtime } = await capturePage();
    const saved = deferred<boolean>();
    let viewCommitted!: () => void;
    page.autoSaveLayout.mockReturnValue(saved.promise);
    page.setData = (patch: Record<string, unknown>, callback?: () => void) => {
      Object.assign(page.data, patch);
      if (callback) viewCommitted = callback;
    };
    const opening = page.handleCreateRenderJob();
    expect(page.data.creating).toBe(true);
    expect(page.navigationPending).toBe(true);
    expect(page.autoSaveLayout).not.toHaveBeenCalled();
    expect(runtime.navigateTo).not.toHaveBeenCalled();
    await page.handleCreateRenderJob();
    viewCommitted();
    await Promise.resolve();
    expect(page.autoSaveLayout).toHaveBeenCalledOnce();
    expect(runtime.navigateTo).not.toHaveBeenCalled();
    saved.resolve(true);
    await opening;
    expect(runtime.navigateTo).toHaveBeenCalledOnce();
    expect(runtime.navigateTo.mock.calls[0][0].url)
      .toBe("/pkg-design/render-space/index?snapshotId=snapshot-1&roomId=room-1");
    expect(page.data.creating).toBe(true);
    const { takeRenderSpaceHandoff } = await import("../miniprogram/pkg-design/lib/render-space/handoff");
    expect(takeRenderSpaceHandoff({ snapshotId: "snapshot-1", sourcePlanId: "plan-1", styleId: "style-1" })?.layout)
      .toBe(page.layoutData);
  });

  it("保存失败恢复原视角、空间和编辑数据，并允许重试", async () => {
    const { page, runtime } = await capturePage();
    const layout = page.layoutData;
    page.autoSaveLayout.mockResolvedValueOnce(false);
    await page.handleCreateRenderJob();
    expect(page.data).toMatchObject({ creating: false, navigating: false, renderEntryFailed: true,
      errorMessage: "", viewMode: "3d", threeScale: 1.3, focusRoomId: "room-1", spacePanelVisible: true });
    expect(page.layoutData).toBe(layout);
    expect(page.navigationPending).toBe(false);
    expect(runtime.navigateTo).not.toHaveBeenCalled();
    await page.handleCreateRenderJob();
    expect(runtime.navigateTo).toHaveBeenCalledOnce();
    expect(page.data.renderEntryFailed).toBe(false);
  });

  it("路由失败恢复布局并清理交接，重试继续携带当前空间", async () => {
    const { page, runtime } = await capturePage();
    await page.handleCreateRenderJob();
    runtime.navigateTo.mock.calls[0][0].fail();
    expect(page.data).toMatchObject({ creating: false, navigating: false, errorMessage: "", renderEntryFailed: true });
    expect(runtime.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: "效果页面打开失败，请重试" }));
    const { takeRenderSpaceHandoff } = await import("../miniprogram/pkg-design/lib/render-space/handoff");
    expect(takeRenderSpaceHandoff({ snapshotId: "snapshot-1", sourcePlanId: "plan-1", styleId: "style-1" })).toBeNull();
    await page.handleCreateRenderJob();
    expect(runtime.navigateTo).toHaveBeenCalledTimes(2);
  });

  it.each(["save", "route"])("%s 同步抛错也能关闭过渡页并恢复重试", async stage => {
    const { page, runtime } = await capturePage();
    if (stage === "save") page.autoSaveLayout.mockImplementation(() => { throw new Error("保存异常"); });
    else runtime.navigateTo.mockImplementation(() => { throw new Error("路由异常"); });
    await expect(page.handleCreateRenderJob()).resolves.toBeUndefined();
    expect(page.data).toMatchObject({ creating: false, navigating: false, renderEntryFailed: true, errorMessage: "" });
    expect(page.navigationPending).toBe(false);
    expect(runtime.showToast).toHaveBeenCalledOnce();
  });

  it("隐藏后返回并再次打开，旧保存完成不能触发第二次路由", async () => {
    const { page, runtime } = await capturePage();
    const oldSave = deferred<boolean>();
    page.autoSaveLayout.mockReturnValueOnce(oldSave.promise);
    const oldOpening = page.handleCreateRenderJob();
    await Promise.resolve();
    page.onHide();
    page.onShow();
    expect(page.data.creating).toBe(false);
    await page.handleCreateRenderJob();
    oldSave.resolve(true);
    await oldOpening;
    expect(runtime.navigateTo).toHaveBeenCalledOnce();
    expect(page.data.creating).toBe(true);
  });

  it("旧路由失败回调不能关闭返回后新一轮的过渡页或清除新交接", async () => {
    const { page, runtime } = await capturePage();
    await page.handleCreateRenderJob();
    const oldFail = runtime.navigateTo.mock.calls[0][0].fail;
    page.onHide();
    page.onShow();
    await page.handleCreateRenderJob();
    oldFail();
    expect(page.data).toMatchObject({ creating: true, renderEntryFailed: false });
    expect(page.navigationPending).toBe(true);
    expect(runtime.showToast).not.toHaveBeenCalled();
    const { takeRenderSpaceHandoff } = await import("../miniprogram/pkg-design/lib/render-space/handoff");
    expect(takeRenderSpaceHandoff({ snapshotId: "snapshot-1", sourcePlanId: "plan-1", styleId: "style-1" })).not.toBeNull();
  });

  it("保存期间销毁页面，迟到结果不再导航或回写", async () => {
    const { page, runtime } = await capturePage();
    const saved = deferred<boolean>();
    page.autoSaveLayout.mockReturnValue(saved.promise);
    const opening = page.handleCreateRenderJob();
    await Promise.resolve();
    page.onUnload();
    page.setData = vi.fn();
    saved.resolve(false);
    await opening;
    expect(runtime.navigateTo).not.toHaveBeenCalled();
    expect(page.setData).not.toHaveBeenCalled();
  });

  it("过渡期间忽略编辑工具事件，返回后恢复预览与原视角", async () => {
    const { page } = await capturePage();
    await page.handleCreateRenderJob();
    const data = { ...page.data };
    page.handleToggleSpacePanel();
    page.handleSelectSpace({ currentTarget: { dataset: { roomId: "room-2" } } });
    await page.handleSwitchLayoutMode({ currentTarget: { dataset: { mode: "2d" } } });
    page.furnitureUndoStack = [{}];
    page.furnitureRedoStack = [{}];
    page.handleUndoFurniture();
    page.handleRedoFurniture();
    expect(page.data).toEqual(data);
    expect(page.furnitureUndoStack).toHaveLength(1);
    expect(page.furnitureRedoStack).toHaveLength(1);
    page.onHide();
    page.onShow();
    expect(page.data).toMatchObject({ creating: false, navigating: false, viewMode: "3d", threeScale: 1.3 });
    expect(page.loadThreePreviewFurniture).toHaveBeenCalledOnce();
  });
});
