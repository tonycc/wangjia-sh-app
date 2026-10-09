import { afterEach, expect, it, vi } from "vitest";
const preview = "data:image/png;base64,c25hcHNob3Q=";
async function setup(mode = "2d") {
  let page!: Record<string, any>;
  vi.stubGlobal("Page", (p: Record<string, any>) => { page = p; });
  await import("../miniprogram/pkg-design/plan-confirm/index");
  page.alive = true; page.data = { ...page.data, mode };
  page.setData = vi.fn((patch, callback) => { Object.assign(page.data, patch); callback?.(); });
  page.store = { document: { rooms: { r: { name: "卧室" } } }, updateRoom: vi.fn(), undo: vi.fn(), redo: vi.fn() };
  page.ctx = { canvas: { toDataURL: vi.fn(() => preview) } };
  page.three = { setVisible: vi.fn(), orbit: vi.fn(), zoom: vi.fn() }; page.redraw = vi.fn();
  return page;
}
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
it("2D 打开名称浮窗使用当前帧，关闭后清理截图并恢复画布", async () => {
  const page = await setup(), before = JSON.stringify(page.store.document);
  page.openRoomSheet("r");
  expect(page.data).toMatchObject({ selectedRoom: "r", selectedName: "卧室", sheetPreview: preview });
  expect(page.redraw).toHaveBeenCalledWith("r");
  expect(page.ctx.canvas.toDataURL).toHaveBeenCalledWith("image/png");
  expect(page.three.setVisible).toHaveBeenLastCalledWith(false);
  expect(JSON.stringify(page.store.document)).toBe(before);
  page.closeSheet();
  expect(page.data).toMatchObject({ selectedRoom: "", sheetPreview: "" });
  expect(page.three.setVisible).toHaveBeenLastCalledWith(false);
});
it("截图失败不打开被画布遮住的浮窗，也不丢失房间数据", async () => {
  const page = await setup(); page.ctx.canvas.toDataURL.mockImplementation(() => { throw new Error("unsupported"); });
  page.openRoomSheet("r");
  expect(page.data.selectedRoom).toBe(""); expect(page.data.sheetPreview).toBe("");
  expect(page.data.error).toContain("请重试"); expect(page.store.updateRoom).not.toHaveBeenCalled();
});
it("弹窗选名仍更新原房间，并关闭浮窗恢复画布", async () => {
  const page = await setup(); page.openRoomSheet("r");
  page.chooseName({ currentTarget: { dataset: { name: "主卧" } } });
  expect(page.store.updateRoom).toHaveBeenCalledWith("r", { name: "主卧", type: "bedroom" });
  expect(page.data.selectedRoom).toBe(""); expect(page.data.sheetPreview).toBe("");
});
it("浮窗未关闭时返回页面不恢复原生鸟瞰画布", async () => {
  const page = await setup(); page.openRoomSheet("r"); page.onShow();
  expect(page.three.setVisible).toHaveBeenLastCalledWith(false);
});

it("3D 点击空间不打开改名浮窗，改名和撤销入口也不修改名称", async () => {
  const page = await setup("3d");
  page.openRoomSheet("r");
  expect(page.data.selectedRoom).toBe("");
  expect(page.ctx.canvas.toDataURL).not.toHaveBeenCalled();
  page.viewport = { width: 390, height: 600, scale: 1, x: 0, y: 0 };
  page.data.loading = false;
  const openSheet = vi.spyOn(page, "openRoomSheet");
  page.touchStart({ touches: [{ x: 10, y: 20 }], changedTouches: [] });
  page.touchEnd({ touches: [], changedTouches: [{ x: 10, y: 20 }] });
  expect(openSheet).not.toHaveBeenCalled();
  expect(page.gesture).toBeNull();
  page.data.selectedRoom = "r";
  page.chooseName({ currentTarget: { dataset: { name: "主卧" } } });
  page.undo(); page.redo();
  expect(page.store.updateRoom).not.toHaveBeenCalled();
  expect(page.store.undo).not.toHaveBeenCalled();
  expect(page.store.redo).not.toHaveBeenCalled();
});
it("3D 保留单指旋转、双指缩放，返回 2D 后仍可改名", async () => {
  const page = await setup("3d");
  page.data.loading = false;
  page.viewport = { width: 390, height: 600, scale: 1, x: 0, y: 0 };
  page.touchStart({ touches: [{ x: 10, y: 20 }], changedTouches: [] });
  page.touchMove({ touches: [{ x: 30, y: 25 }], changedTouches: [] });
  expect(page.three.orbit).toHaveBeenCalledWith(20, 5);
  page.touchCancel();
  page.touchStart({ touches: [{ x: 0, y: 0 }, { x: 100, y: 0 }], changedTouches: [] });
  page.touchMove({ touches: [{ x: 0, y: 0 }, { x: 200, y: 0 }], changedTouches: [] });
  expect(page.three.zoom).toHaveBeenCalledWith(0.5);
  page.touchCancel();
  await page.switchMode({ currentTarget: { dataset: { mode: "2d" } } });
  page.openRoomSheet("r");
  page.chooseName({ currentTarget: { dataset: { name: "主卧" } } });
  expect(page.store.updateRoom).toHaveBeenCalledWith("r", { name: "主卧", type: "bedroom" });
});
