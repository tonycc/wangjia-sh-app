import { expect, it } from "vitest";
import { catalog, furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { defaultElevation } from "@tonycc/plan-editor";
import { isWallMounted } from "../miniprogram/pkg-design/lib/plan-editor/core/floor-items";
import { emptyDocument, type Furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { furnitureStyle, furnitureStyles, stylePresetId } from "../miniprogram/pkg-design/lib/plan-editor/core/presets";
import { furnitureSurfaces, regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
import { EditorStore } from "../miniprogram/pkg-design/lib/plan-editor/core/store";
import { furnitureShapes } from "../miniprogram/pkg-design/lib/plan-editor/view2d/furniture-shapes";

// 6×5 m 房间，地面标高 100，北墙内侧面 y=4900。
function room() {
  const d = emptyDocument("catalog", "00000000-0000-4000-8000-000000000004", "目录");
  [[0, 0], [6000, 0], [6000, 5000], [0, 5000]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y };
    d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "partition" };
  });
  d.rooms.r = { anchor: { x: 3000, y: 2500 }, name: "客厅", type: "living", floorMaterialId: "floor-tile-1", floorElevation: 100, ceilingHeight: 2800 };
  return d;
}
const styled = ({ key, categoryId, width, depth, height }: typeof furnitureStyles[number]): Furniture =>
  ({ ...furniture(categoryId, [width, depth, height], 3000, 2500, 0), presetId: stylePresetId(key), origin: "user" });
const messages = (d: ReturnType<typeof room>) => placementProblems(d, regions(d)).map(p => p.message);
const heights = (d: ReturnType<typeof room>) => {
  const s = furnitureSurfaces(d, regions(d));
  return [Math.min(...s.map(v => v.bottom)), Math.max(...s.map(v => v.top))];
};

it.each([["water-heater", 1300], ["wall-air-conditioner", 2100]] as const)("%s 挂在墙上：3D 高度正确，与下方家具不报重叠", (category, elevation) => {
  const d = room(), size = catalog.categories[category].sizes[0];
  d.furniture.unit = { ...furniture(category, size, 3000, 4900 - size[1] / 2, 180), origin: "user", elevation: defaultElevation(category) };
  expect(isWallMounted(d.furniture.unit)).toBe(true);
  expect(heights(d)).toEqual([100 + elevation, 100 + elevation + size[2]]);
  d.furniture.cabinet = { ...furniture("storage-cabinet", [900, 400, 850], 3000, 4700, 180), origin: "user" };
  expect(messages(d)).toEqual([]);
});

it("新增的落地品类贴地，同位置摆放仍报重叠", () => {
  for (const category of ["floor-lamp", "plant", "floor-air-conditioner", "air-purifier", "piano", "kitchen-island", "dishwasher", "bathtub", "treadmill"]) {
    const d = room(), size = catalog.categories[category].sizes[0];
    d.furniture.item = { ...furniture(category, size, 3000, 2500, 0), origin: "user" };
    expect(isWallMounted(d.furniture.item), category).toBe(false);
    expect(heights(d), category).toEqual([100, 100 + size[2]]);
    d.furniture.other = { ...furniture("storage-cabinet", [900, 400, 850], 3000, 2500, 0), origin: "user" };
    expect(messages(d).some(m => m.includes("重叠")), category).toBe(true);
  }
});

it("全部目录款式按自身尺寸显示，2D 图例不越界", () => {
  expect(furnitureStyles).toHaveLength(16);
  for (const style of furnitureStyles) {
    const d = room(), key = style.key, item = d.furniture.item = styled(style);
    expect(furnitureStyle(item), key).toBeDefined();
    expect(furnitureShapes(item).length, key).toBeGreaterThan(0);
    const points = furnitureSurfaces(d, regions(d)).flatMap(s => s.polygon.flat(2));
    const span = (i: 0 | 1) => Math.max(...points.map(p => p[i])) - Math.min(...points.map(p => p[i]));
    expect(span(0), key).toBeCloseTo(item.width, 6);
    expect(span(1), key).toBeCloseTo(item.depth, 6);
  }
});

it("旋转、移动、复制款式家具保留款式和尺寸", () => {
  const d = room();
  d.furniture.sofa = styled(furnitureStyles.find(s => s.key === "sofa-corner")!);
  const { presetId, width, depth, height } = d.furniture.sofa, store = new EditorStore(d);
  store.rotate("sofa", 90); store.move("sofa", 3200, 2600); store.duplicate("sofa", "copy");
  for (const id of ["sofa", "copy"]) expect(store.document.furniture[id]).toMatchObject({ presetId, width, depth, height });
});
