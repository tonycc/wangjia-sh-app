// @ts-expect-error 测试在 Node 运行，生产小程序不注入 Node 类型。
import { existsSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { catalog } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { furnitureStyles } from "../miniprogram/pkg-design/lib/plan-editor/core/presets";
import { EditorStore } from "../miniprogram/pkg-design/lib/plan-editor/core/store";
import { builtinGoodsModels, goodsByGroup, goodsGroups } from "../miniprogram/pkg-design/plan-editor/goods-catalog";
import { shellControls, shellData } from "../miniprogram/pkg-design/plan-editor/editor-shell";

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

function fixture() {
  const d = emptyDocument("goods", "00000000-0000-4000-8000-000000000001", "商品目录");
  [[0, 0], [6000, 0], [6000, 5000], [0, 5000]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y };
    d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "partition" };
  });
  d.rooms.living = { type: "living", name: "客厅", anchor: { x: 3000, y: 2500 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  return d;
}

function host(readonly = false) {
  const store = new EditorStore(fixture());
  return {
    ...shellControls,
    data: { ...shellData, drawer: "goods", mode: "2d", loading: false, readonly, transitioning: false },
    planId: "plan", alive: true, store, viewport: { x: 3000, y: 2500 }, three: null,
    ctx: { canvas: { toDataURL: () => "data:image/png;base64,ok" } } as unknown as CanvasRenderingContext2D,
    canvas3d: null,
    touchCancel: vi.fn(), refreshControls: vi.fn(), focusSpace: vi.fn(), redraw: vi.fn(),
    reportError: vi.fn(), persistPlan: vi.fn(),
    setData(patch: object, callback?: () => void) { Object.assign(this.data, patch); callback?.(); },
  };
}

it("商品目录包含系统内置全部标准品类与目录款式（64 款），分组与缩略图完整无遗漏", () => {
  const expectedTotal = Object.keys(catalog.categories).length + furnitureStyles.length;
  expect(builtinGoodsModels).toHaveLength(expectedTotal);
  expect(builtinGoodsModels.length).toBe(64);
  expect(shellData.goodsTotal).toBe(64);
  expect(goodsGroups[0]).toBe("全部");
  expect(goodsByGroup("全部")).toHaveLength(64);
  const groupedCount = goodsGroups.slice(1).reduce((sum, g) => sum + goodsByGroup(g).length, 0);
  expect(groupedCount).toBe(64);
  const pageDir = new URL("../miniprogram/pkg-design/plan-editor/", import.meta.url);
  for (const model of builtinGoodsModels) {
    expect(model.label.trim().length).toBeGreaterThan(0);
    expect(model.width).toBeGreaterThan(0);
    expect(model.depth).toBeGreaterThan(0);
    expect(model.height).toBeGreaterThan(0);
    expect(model.image).toMatch(/^\.\.\/assets\/goods\/.+\.png$/);
    expect(existsSync(new URL(model.image, pageDir)), `缺少商品图片: ${model.image}`).toBe(true);
  }
});

it("打开商品面板并切换分组时展示对应内置家具模型", () => {
  const h = host();
  h.data.drawer = "";
  shellControls.openDrawer.call(h as never, { currentTarget: { dataset: { drawer: "goods" } } } as never);
  expect(h.data.drawer).toBe("goods");
  expect(h.data.furnitureChoices).toHaveLength(64);

  shellControls.chooseGoodsGroup.call(h as never, { currentTarget: { dataset: { group: "客厅" } } } as never);
  expect(h.data.goodsGroup).toBe("客厅");
  expect(h.data.furnitureChoices.length).toBeGreaterThan(10);
  expect(h.data.furnitureChoices.every(m => m.group === "客厅")).toBe(true);
});

it("点击商品添加标准品类、目录款式与挂墙模型到方案中并关闭抽屉", () => {
  const h = host();
  // 添加目录款式：转角沙发
  shellControls.selectGoods.call(h as never, { currentTarget: { dataset: { id: "style:sofa-corner" } } } as never);
  expect(h.data.drawer).toBe("");
  const cornerId = h.store.selected!;
  expect(h.store.document.furniture[cornerId]).toMatchObject({
    categoryId: "sofa", presetId: "style:sofa-corner", width: 2800, depth: 1700, height: 820, x: 3000, y: 2500, origin: "user",
  });

  // 添加挂墙品类：挂机空调（自动带上默认离地高度 2100）
  h.data.drawer = "goods";
  shellControls.selectGoods.call(h as never, { currentTarget: { dataset: { id: "cat:wall-air-conditioner" } } } as never);
  const acId = h.store.selected!;
  expect(h.store.document.furniture[acId]).toMatchObject({
    categoryId: "wall-air-conditioner", presetId: "wall-air-conditioner-1", elevation: 2100, origin: "user",
  });
  expect(Object.keys(h.store.document.furniture)).toHaveLength(2);
});

it("只读方案点击商品不添加家具", () => {
  const showToast = vi.fn();
  vi.stubGlobal("wx", { showToast });
  const h = host(true);
  shellControls.selectGoods.call(h as never, { currentTarget: { dataset: { id: "cat:sofa" } } } as never);
  expect(Object.keys(h.store.document.furniture)).toHaveLength(0);
  expect(showToast).toHaveBeenCalledOnce();
});

it("替换模式下从商品抽屉选择内置家具会原地替换并保留位置与朝向，支持挂墙高度与撤销", () => {
  const h = host();
  h.data.drawer = "";
  h.store.add("sofa", 2200, 1800, "f1");
  h.store.rotate("f1", 90);

  // 打开替换商品抽屉
  shellControls.openReplaceGoods.call(h as never, "f1");
  expect(h.data.drawer).toBe("goods");
  expect(h.data.replacingFurnitureId).toBe("f1");

  // 替换为挂机空调（跨品类替换 + 自动带上离地高度 2100）
  shellControls.selectGoods.call(h as never, { currentTarget: { dataset: { id: "cat:wall-air-conditioner" } } } as never);
  expect(h.data.drawer).toBe("");
  expect(h.data.replacingFurnitureId).toBe("");
  expect(Object.keys(h.store.document.furniture)).toEqual(["f1"]);
  expect(h.store.document.furniture.f1).toMatchObject({
    categoryId: "wall-air-conditioner",
    presetId: "wall-air-conditioner-1",
    x: 2200,
    y: 1800,
    rotation: 90,
    elevation: 2100,
    origin: "user",
  });

  // 再从挂墙件替换回落地件（转角沙发），清除 elevation
  shellControls.openReplaceGoods.call(h as never, "f1");
  shellControls.selectGoods.call(h as never, { currentTarget: { dataset: { id: "style:sofa-corner" } } } as never);
  expect(h.store.document.furniture.f1).toMatchObject({
    categoryId: "sofa",
    presetId: "style:sofa-corner",
    width: 2800,
    depth: 1700,
    height: 820,
    x: 2200,
    y: 1800,
    rotation: 90,
  });
  expect(h.store.document.furniture.f1.elevation).toBeUndefined();

  // 支持撤销回到上一次模型
  h.store.undo();
  expect(h.store.document.furniture.f1.categoryId).toBe("wall-air-conditioner");
  expect(h.store.document.furniture.f1.elevation).toBe(2100);
});

it("3D 模式下添加商品优先使用 3D 视口中心而非旧 2D 视口坐标", () => {
  const h = host();
  h.data.mode = "3d";
  h.viewport = { x: 1000, y: 1000 };
  h.three = { view2d: { x: 4200, y: 3100, scale: 0.1 }, setVisible: vi.fn() } as never;

  shellControls.selectGoods.call(h as never, { currentTarget: { dataset: { id: "cat:sofa" } } } as never);
  const id = h.store.selected!;
  expect(h.store.document.furniture[id]).toMatchObject({ x: 4200, y: 3100 });
});

it("3D 其他抽屉切到替换商品抽屉时复用现有画布截图；锁定家具不能打开替换", () => {
  const h = host();
  h.store.add("bed", 3000, 2500, "b1");
  h.data.mode = "3d";
  h.data.drawer = "wall";
  h.data.drawerPreview = "data:image/png;base64,existing3d";

  shellControls.openReplaceGoods.call(h as never, "b1");
  expect(h.data.drawer).toBe("goods");
  expect(h.data.replacingFurnitureId).toBe("b1");
  expect(h.data.drawerPreview).toBe("data:image/png;base64,existing3d");

  // 锁定家具不可进入替换
  h.data.drawer = "";
  h.data.replacingFurnitureId = "";
  h.store.setLocked("b1", true);
  shellControls.openReplaceGoods.call(h as never, "b1");
  expect(h.data.drawer).toBe("");
  expect(h.data.replacingFurnitureId).toBe("");
});
