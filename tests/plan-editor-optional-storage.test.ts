import { expect, it } from "vitest";
import { emptyDocument, type Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
import { wallCandidates } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { contains } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
const { readFileSync } = require("node:fs") as { readFileSync: (file: string, encoding: string) => string };
function room(type: string, width: number, depth: number): Document {
  const d = emptyDocument("optional-storage", "00000000-0000-4000-8000-000000000001", "附加收纳");
  [[0, 0], [width, 0], [width, depth], [0, depth]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y }; d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "unknown" };
  });
  d.rooms.r = { type, name: "测试房间", anchor: { x: width / 2, y: depth / 2 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.openings.d = { wallId: "w0", offset: 1100, width: 900, kind: "opening", sill: 0, head: 2100 };
  return d;
}
it("阳台在洗衣机、水槽柜之外补高柜收纳，且不挡落地窗", () => {
  const d = room("balcony", 4000, 1500);
  d.openings.window = { wallId: "w2", offset: 2000, width: 2000, kind: "window", sill: 0, head: 2400 };
  const result = defaultLayout(d), items = Object.values(result.document.furniture);
  expect(items.map(f => f.categoryId)).toEqual(expect.arrayContaining(["washing-machine", "storage-cabinet"]));
  expect(placementProblems(result.document, regions(result.document))).toEqual([]);
  // 落地窗 1000–3000 mm 段（上墙）前不放高柜。
  const cabinet = items.find(f => f.categoryId === "storage-cabinet")!;
  expect(cabinet.y < 1000 || cabinet.x + cabinet.width / 2 <= 1000 || cabinet.x - cabinet.width / 2 >= 3000).toBe(true);
  expect(defaultLayout(d)).toEqual(result);
});
it("书桌低于窗台时优先与窗居中，高柜仍避开窗前", () => {
  const d = room("bedroom", 4000, 3500), r = regions(d)[0];
  d.openings.window = { wallId: "w2", offset: 1500, width: 1600, kind: "window", sill: 900, head: 2400 };
  const desks = wallCandidates(d, regions(d)[0], "desk", 40).filter(c => c.wallId === "w2" && c.tier === 0);
  // w2 自 (4000,3500) 指向 (0,3500)，偏移 1500 处窗中心 x = 2500。
  expect(desks[0].item.x).toBeCloseTo(2500, 0);
  expect(wallCandidates(d, r, "wardrobe", 40).filter(c => c.wallId === "w2").every(c => Math.abs(c.item.x - 2500) >= (1600 + c.item.width) / 2)).toBe(true);
});
it("入户鞋柜按门旁剩余墙段加宽并留在入户门 1.5 m 内", () => {
  const input = JSON.parse(readFileSync("tests/fixtures/plan-editor-functional-comparison.json", "utf8")) as Document;
  const result = defaultLayout(input), d = result.document, entry = d.openings["opening-210"];
  const shoe = Object.values(d.furniture).find(f => f.categoryId === "shoe-cabinet")!;
  expect(shoe.width).toBeGreaterThan(800);
  const w = d.walls[entry.wallId], a = d.nodes[w.a], b = d.nodes[w.b], len = Math.hypot(b.x - a.x, b.y - a.y);
  const center = { x: a.x + (b.x - a.x) * entry.offset / len, y: a.y + (b.y - a.y) * entry.offset / len };
  expect(Math.hypot(shoe.x - center.x, shoe.y - center.y)).toBeLessThanOrEqual(1500 + shoe.width / 2);
  expect(regions(d).some(r => r.room.type === "living_dining" && contains(r.polygon, shoe))).toBe(true);
});
it("客厅补边几和地毯：地毯压在沙发前沿与茶几下，不算重叠、不挡通路，绘制和点选在其他家具之下", async () => {
  const { isRug } = await import("../miniprogram/pkg-design/lib/plan-editor/core/floor-items");
  const { hit } = await import("../miniprogram/pkg-design/lib/plan-editor/view2d/render");
  const { analyzeCirculation } = await import("../miniprogram/pkg-design/lib/plan-editor/core/circulation");
  const input = JSON.parse(readFileSync("tests/fixtures/plan-editor-functional-comparison.json", "utf8")) as Document;
  const result = defaultLayout(input), d = result.document, items = Object.entries(d.furniture);
  const rug = items.find(([, f]) => isRug(f))!, sofa = items.find(([, f]) => f.categoryId === "sofa")![1], coffee = items.find(([, f]) => f.categoryId === "coffee-table")![1];
  expect(items.some(([, f]) => f.categoryId === "side-table")).toBe(true);
  expect(rug[1].rotation).toBe(sofa.rotation);
  expect(Math.abs(rug[1].x - coffee.x) + Math.abs(rug[1].y - coffee.y)).toBeLessThan(rug[1].depth / 2);
  expect(placementProblems(d, regions(d))).toEqual([]);
  expect(analyzeCirculation(d).house.passed).toBe(result.house.passed);
  expect(hit(d, { x: coffee.x, y: coffee.y })).not.toBe(rug[0]);
  const without = JSON.parse(JSON.stringify(d)) as Document; delete without.furniture[rug[0]];
  expect(analyzeCirculation(without).checks).toEqual(analyzeCirculation(d).checks);
});
