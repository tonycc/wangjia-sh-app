import { expect, it } from "vitest";
import { emptyDocument, type Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
import { layoutDiagnostics } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
import { viewingGap, VIEWING_GAP } from "../miniprogram/pkg-design/lib/plan-editor/core/optional-layout";
function room(type: string, width: number, depth: number, name = "测试房间"): Document {
  const d = emptyDocument("zoning", "00000000-0000-4000-8000-000000000001", "分区");
  [[0, 0], [width, 0], [width, depth], [0, depth]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y }; d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "unknown" };
  });
  d.rooms.r = { type, name, anchor: { x: width / 2, y: depth / 2 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.openings.d = { wallId: "w0", offset: 700, width: 900, kind: "opening", sill: 0, head: 2100 };
  return d;
}
it("大客厅：沙发与茶几离墙，按约 3.2 m 观看距离对着电视柜，沙发背后两把单椅夹一张边几做休闲角", () => {
  const result = defaultLayout(room("living", 7600, 6800)), items = Object.values(result.document.furniture);
  const sofa = items.find(f => f.categoryId === "sofa")!, tv = items.find(f => f.categoryId === "tv-cabinet")!;
  expect(viewingGap(sofa, tv)).toBeCloseTo(VIEWING_GAP, -2);
  const chairs = items.filter(f => f.categoryId === "lounge-chair");
  expect(chairs).toHaveLength(2); expect(items.some(f => f.categoryId === "side-table")).toBe(true);
  // 两把单椅都在沙发背后（与电视柜分处沙发两侧）。
  const side = (f: { x: number; y: number }) => Math.sign((f.x - sofa.x) * (tv.x - sofa.x) + (f.y - sofa.y) * (tv.y - sofa.y));
  expect(chairs.every(c => side(c) < 0)).toBe(true);
  expect(placementProblems(result.document, regions(result.document))).toEqual([]);
  expect(result.house.passed).toBe(true);
});
it("普通客厅不做分区，沙发仍靠墙", () => {
  const result = defaultLayout(room("living", 5200, 4200)), items = Object.values(result.document.furniture);
  const sofa = items.find(f => f.categoryId === "sofa")!, tv = items.find(f => f.categoryId === "tv-cabinet")!;
  expect(viewingGap(sofa, tv)).toBeLessThan(4400);
  expect(items.filter(f => f.categoryId === "lounge-chair").length).toBeLessThan(2);
});
it("储物间默认留空且不提示选择用途；大主卧配梳妆台；大阳台不放储物柜", () => {
  const store = defaultLayout(room("unknown", 1800, 1600, "储物间"));
  expect(Object.keys(store.document.furniture)).toEqual([]);
  expect(store.issues.some(v => v.includes("请选择房间用途"))).toBe(false);
  expect(layoutDiagnostics(store.document).issues.some(v => v.includes("请选择房间用途"))).toBe(false);
  const master = Object.values(defaultLayout(room("bedroom", 5000, 3800, "主卧")).document.furniture).map(f => f.categoryId);
  expect(master).toContain("dresser"); expect(master).not.toContain("desk");
  const balcony = Object.values(defaultLayout(room("balcony", 6000, 1600)).document.furniture).map(f => f.categoryId);
  expect(balcony).not.toContain("storage-cabinet");
});
