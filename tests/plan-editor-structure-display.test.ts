import { expect, it } from "vitest";
import sample from "./fixtures/kujiale-structure-edge-cases.json";
import { importStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/import";
import { regions, isConcealedRegion } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { area, contains, bounds, polygon } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { structureDisplay } from "../miniprogram/pkg-design/lib/plan-editor/view2d/structure-display";
const imported = () => importStructure(sample, "display", "脱敏结构").document;
it("三个红框的小围合与墙角块融入所属房间，不改写文档和真实面积", () => {
  const d = imported(), before = JSON.stringify(d), rs = regions(d), display = structureDisplay(d, rs);
  expect(display.hiddenWalls.size).toBe(7);
  expect(display.hiddenElements.size).toBe(2);
  for (const child of rs.filter(isConcealedRegion)) {
    expect(display.regions.some(r => r.id === child.id)).toBe(false);
    expect(contains(display.regions.find(r => r.id === child.parentRoomId)!.polygon, child.room.anchor)).toBe(true);
  }
  const kitchen = display.regions.find(r => r.room.type === "kitchen")!;
  const e = Object.values(d.structuralElements).find(e => e.kind === "pillar" && e.top! > 0)!;
  const b = bounds(polygon(e.polygon));
  expect(contains(kitchen.polygon, { x: (b.minX+b.maxX)/2, y: (b.minY+b.maxY)/2 })).toBe(true);
  expect(area(kitchen.polygon)).toBeGreaterThan(area(rs.find(r => r.id === kitchen.id)!.polygon));
  expect(JSON.stringify(d)).toBe(before);
  expect(regions(d).map(r => area(r.polygon))).toEqual(rs.map(r => area(r.polygon)));
});
it("外墙、门窗宿主墙和正常房间分隔保留", () => {
  const d = imported(), display = structureDisplay(d);
  for (const o of Object.values(d.openings)) expect(display.hiddenWalls.has(o.wallId)).toBe(false);
  for (const [id,w] of Object.entries(d.walls))
    if (w.top > 900 && (w.structure !== "partition" || w.thickness > 100)) expect(display.hiddenWalls.has(id)).toBe(false);
  const rs = regions(d);
  expect(display.regions.filter(r => !r.parentRoomId).length).toBe(rs.filter(r => !r.parentRoomId).length);
});
it("独立柱和大面积墙角结构不按小空间省略", () => {
  const d = imported(), element = Object.values(d.structuralElements).find(e => e.kind === "pillar" && e.top! > 0)!;
  d.structuralElements.standalone = { ...element, polygon: [{x:2000,y:-4000},{x:2300,y:-4000},{x:2300,y:-3700},{x:2000,y:-3700}] };
  d.structuralElements.large = { ...element, polygon: [{x:984,y:3977},{x:2000,y:3977},{x:2000,y:3335},{x:984,y:3335}] };
  const display = structureDisplay(d);
  expect(display.hiddenElements.has("standalone")).toBe(false);
  expect(display.hiddenElements.has("large")).toBe(false);
});
it("普通独立小房间仍保留边界", () => {
  const d = imported(), child = regions(d).find(isConcealedRegion)!;
  d.rooms[child.id].type = "unknown"; d.rooms[child.id].name = "独立小空间";
  const rs = regions(d), display = structureDisplay(d, rs);
  expect(display.regions.find(r => r.id === child.id)?.polygon).toEqual(child.polygon);
});

it("飘窗内侧矮墙不显示，卧室背景连续且外侧窗墙保留", () => {
  const d = imported(), before = JSON.stringify(d), rs = regions(d);
  const recess = rs.find(r => r.room.type === "window_recess")!;
  const [wallId, wall] = Object.entries(d.walls).find(([, w]) => w.top === 330)!;
  const display = structureDisplay(d, rs), parent = display.regions.find(r => r.id === recess.parentRoomId)!;
  expect(display.hiddenWalls.has(wallId)).toBe(true);
  expect(display.regions.some(r => r.id === recess.id)).toBe(false);
  expect(contains(parent.polygon, recess.room.anchor)).toBe(true);
  const a=d.nodes[wall.a],b=d.nodes[wall.b];
  expect(contains(parent.polygon, { x:(a.x+b.x)/2, y:(a.y+b.y)/2 })).toBe(true);
  for (const o of Object.values(d.openings)) expect(display.hiddenWalls.has(o.wallId)).toBe(false);
  expect(JSON.stringify(d)).toBe(before);
});
it("无飘窗归属的矮墙和正常全高墙不会被省略", () => {
  const d = imported(), recess = regions(d).find(r => r.room.type === "window_recess")!;
  const [wallId,wall] = Object.entries(d.walls).find(([,w]) => w.top === 330)!;
  d.rooms[recess.id].type="unknown";
  expect(structureDisplay(d).hiddenWalls.has(wallId)).toBe(false);
  d.rooms[recess.id].type="window_recess"; wall.top=2800;
  expect(structureDisplay(d).hiddenWalls.has(wallId)).toBe(false);
});
