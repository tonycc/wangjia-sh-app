import { expect, it } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { normalize } from "../miniprogram/pkg-design/lib/plan-editor/core/topology";
import { analyzeCirculation } from "../miniprogram/pkg-design/lib/plan-editor/core/circulation";
// L 形走廊两端各一扇门，门点之间没有直线视线，只能靠网格通路判定。
function corridor(net: number, length: number, stub: number) {
  const d = emptyDocument("corridor", "00000000-0000-4000-8000-000000000001", "走廊对齐"), t = 100, w = net + t;
  const pts = [[0, -stub], [length, -stub], [length, 4000], [length - w, 4000], [length - w, w], [0, w]];
  pts.forEach(([x, y], i) => { d.nodes[`n${i}`] = { x, y }; });
  pts.forEach((_, i) => { d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % pts.length}`, thickness: t, bottom: 0, top: 2800, structure: "partition" }; });
  d.rooms.hall = { type: "hallway", name: "过道", anchor: { x: 1000, y: (w - stub) / 2 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  const door = Math.min(800, net);
  d.openings.a = { wallId: "w5", offset: (w + stub) / 2, width: door, sill: 0, head: 2100, kind: "opening" };
  d.openings.b = { wallId: "w2", offset: w / 2, width: door, sill: 0, head: 2100, kind: "opening" };
  return normalize(d, []);
}
const blocked = (net: number, length: number, stub: number) => [...analyzeCirculation(corridor(net, length, stub)).checks.values()]
  .some(c => c.reasons.some(r => r.includes("未找到连续 800 mm 通道")));
it("净宽 850 mm 的 L 形走廊在任意网格对齐下都判为可通行", () => {
  for (const length of [5000, 5025, 5050, 5075]) for (const stub of [0, 30, 60]) expect(blocked(850, length, stub)).toBe(false);
});
it("净宽 700 mm 的走廊在任意网格对齐下都判为不足 800 mm", () => {
  for (const length of [5000, 5040]) for (const stub of [0, 50]) expect(blocked(700, length, stub)).toBe(true);
});
