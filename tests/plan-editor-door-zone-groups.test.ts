import { expect, it } from "vitest";
import { emptyDocument, type Furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { normalize } from "../miniprogram/pkg-design/lib/plan-editor/core/topology";
import { analyzeCirculation } from "../miniprogram/pkg-design/lib/plan-editor/core/circulation";
import { doorZones, doorZoneGroups } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
// 1200 mm 平开门的扇超出 1 m 禁区深度，会带额外扫掠区；后续门的禁区不能因此错位。
function plan() {
  const d = emptyDocument("doors", "00000000-0000-4000-8000-000000000001", "宽门");
  [[0, 0], [8000, 0], [8000, 6000], [0, 6000], [4000, 0], [4000, 6000]].forEach(([x, y], i) => { d.nodes[`n${i}`] = { x, y }; });
  for (let i = 0; i < 4; i++) d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "partition" };
  d.walls.mid = { a: "n4", b: "n5", thickness: 200, bottom: 0, top: 2800, structure: "partition" };
  d.rooms.left = { type: "living", name: "客厅", anchor: { x: 2000, y: 3000 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.rooms.right = { ...d.rooms.left, type: "bedroom", name: "卧室", anchor: { x: 6000, y: 3000 } };
  d.openings.entry = { wallId: "w3", offset: 3000, width: 1200, sill: 0, head: 2100, kind: "swing_door", hinge: "start", swingSide: "left" };
  d.openings.inner = { wallId: "mid", offset: 4500, width: 900, sill: 0, head: 2100, kind: "swing_door" };
  return normalize(d, []);
}
it("门禁区按门分组，宽门的额外扫掠区不改变其他门的对应关系", () => {
  const d = plan(), groups = doorZoneGroups(d);
  expect(groups.map(g => g.id)).toEqual(["entry", "inner"]);
  expect(groups[0].zones.length).toBeGreaterThan(1);
  expect(groups.flatMap(g => g.zones)).toEqual(doorZones(d));
});
it("只有真正被家具挡住的门才判为堵塞", () => {
  const d = plan(), inner = d.openings.inner, wall = d.walls.mid, a = d.nodes[wall.a];
  const block: Furniture = { categoryId: "wardrobe", presetId: "wardrobe-1", x: a.x + 300, y: a.y + inner.offset, width: 400, depth: 400, height: 2200, rotation: 0, origin: "user", locked: false };
  d.furniture.block = block;
  expect(analyzeCirculation(d).house.blockedDoors).toEqual(["inner"]);
});
