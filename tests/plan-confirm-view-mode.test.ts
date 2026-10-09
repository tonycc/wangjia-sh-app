import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/view3d/render", () => ({
  Plan3D: class { constructor(...args: unknown[]) { return mocks.create(...args); } },
}));
const event = (mode: string) => ({ currentTarget: { dataset: { mode } } });
async function setup() {
  let page!: Record<string, any>;
  vi.stubGlobal("Page", (value: Record<string, any>) => { page = value; });
  vi.stubGlobal("wx", { getWindowInfo: () => ({ pixelRatio: 2 }) });
  await import("../miniprogram/pkg-design/plan-confirm/index");
  const canvas = {}, three = { setVisible: vi.fn() };
  mocks.create.mockReturnValue(three);
  page.alive = true;
  page.data = { ...page.data, loading: false };
  page.store = { document: { rooms: { r: { name: "主卧" } } } };
  page.setData = vi.fn((patch, callback) => { Object.assign(page.data, patch); callback?.(); });
  page.redraw = vi.fn();
  const query = { select: vi.fn().mockReturnThis(), fields: vi.fn().mockReturnThis(),
    exec: vi.fn(callback => callback([{ node: canvas, width: 390, height: 600 }])) };
  page.createSelectorQuery = vi.fn(() => query);
  return { page, canvas, three };
}
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); vi.clearAllMocks(); });

it("首次切换初始化鸟瞰，返回 2D 后再次进入复用渲染器且保留房间名称", async () => {
  const { page, canvas, three } = await setup();
  const document = page.store.document;
  await page.switchMode(event("3d"));
  expect(mocks.create).toHaveBeenCalledWith(canvas, 390, 600, 2);
  expect(page.data).toMatchObject({ mode: "3d", switching: false });
  expect(three.setVisible).toHaveBeenLastCalledWith(true);
  await page.switchMode(event("2d"));
  expect(page.data.mode).toBe("2d");
  expect(three.setVisible).toHaveBeenLastCalledWith(false);
  await page.switchMode(event("3d"));
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(page.store.document).toBe(document);
  expect(page.store.document.rooms.r.name).toBe("主卧");
});
it("鸟瞰初始化失败保留 2D，重试成功清除错误", async () => {
  const { page } = await setup();
  mocks.create.mockImplementationOnce(() => { throw Error("WebGL unavailable"); });
  await page.switchMode(event("3d"));
  expect(page.data).toMatchObject({ mode: "2d", switching: false, error: "鸟瞰暂不可用，请使用 2D 确认空间" });
  await page.switchMode(event("3d"));
  expect(page.data).toMatchObject({ mode: "3d", switching: false, error: "" });
});
it.each([{ loading: true }, { loadError: "加载失败" }, { busy: true }, { switching: true }, { selectedRoom: "r" }])("不可切换状态 %j 不初始化鸟瞰", async state => {
  const { page } = await setup();
  Object.assign(page.data, state);
  await page.switchMode(event("3d"));
  expect(page.data.mode).toBe("2d");
  expect(mocks.create).not.toHaveBeenCalled();
});

it("原生画布完成显示后才测量初始化，切回 2D 等显示完成再重绘", async () => {
  const { page, three } = await setup();
  const pending: (() => void)[] = [];
  page.setData = vi.fn((patch, callback) => { Object.assign(page.data, patch); if (callback) pending.push(callback); });
  const entering = page.switchMode(event("3d"));
  expect(mocks.create).not.toHaveBeenCalled();
  expect(page.redraw).not.toHaveBeenCalled();
  pending.shift()!(); await entering;
  expect(mocks.create).toHaveBeenCalledTimes(1);
  page.redraw.mockClear();
  page.gesture = { moved: true };
  const leaving = page.switchMode(event("2d"));
  expect(page.gesture).toBeNull();
  expect(three.setVisible).toHaveBeenLastCalledWith(false);
  expect(page.redraw).not.toHaveBeenCalled();
  pending.shift()!(); await leaving;
  expect(page.data).toMatchObject({ mode: "2d", switching: false });
  expect(page.redraw).toHaveBeenCalledTimes(1);
});
it("首次 3D 绘制失败恢复 2D，按钮解锁后仍能重试", async () => {
  const { page, three } = await setup();
  page.redraw.mockImplementationOnce(() => { throw Error("draw failed"); });
  await page.switchMode(event("3d"));
  expect(page.data).toMatchObject({ mode: "2d", switching: false });
  expect(three.setVisible).toHaveBeenLastCalledWith(false);
  await page.switchMode(event("3d"));
  expect(page.data).toMatchObject({ mode: "3d", error: "", switching: false });
});
