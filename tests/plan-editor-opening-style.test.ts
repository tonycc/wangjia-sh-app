import { expect, it } from "vitest";
import { emptyDocument, type Opening } from "../miniprogram/services/plan-document/model";
import { structuralSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { styledOpeningSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/view3d/openings";
import { area, bounds } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
function scene(kind: Opening["kind"], width = 2400) {
  const d = emptyDocument("test", "test", "门窗样式");
  const points = [[0, 0], [6000, 0], [6000, 6000], [0, 6000]];
  points.forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y };
    d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 100, top: 2900, structure: "unknown" };
  });
  d.rooms.r = { type: "bedroom", name: "卧室", floorMaterialId: "floor-wood-1", floorElevation: 100, ceilingHeight: 2800, anchor: { x: 2000, y: 2000 } };
  d.openings.o = { wallId: "w0", offset: 3000, width, sill: kind === "window" ? 900 : 0, head: 2200, kind, hinge: "start", swingSide: "left" };
  return d;
}
it.each(["window", "sliding_door", "swing_door"] as const)("%s 外观替换不改结构、洞口和通行使用的投影", kind => {
  const d = scene(kind), before = JSON.stringify(d), structural = structuralSurfaces(d), copy = structuredClone(structural);
  const styled = styledOpeningSurfaces(d, structural);
  expect(JSON.stringify(d)).toBe(before); expect(structural).toEqual(copy);
  expect(structuralSurfaces(d)).toEqual(copy);
  expect(styled.filter(s => !s.id.startsWith("opening-")).every(s => structural.includes(s))).toBe(true);
  for (const s of styled.filter(s => s.id.startsWith("opening-"))) {
    const b = bounds(s.polygon);
    expect(b.minX).toBeGreaterThanOrEqual(1800); expect(b.maxX).toBeLessThanOrEqual(4200);
    expect(s.bottom).toBeGreaterThanOrEqual(kind === "window" ? 1000 : 100);
    expect(s.top).toBeLessThanOrEqual(2300); expect(area(s.polygon)).toBeGreaterThan(0);
  }
  expect(styledOpeningSurfaces(d, structural)).toEqual(styled);
});
it("宽窗有完整四边深色框和分格玻璃，窄窗不强塞分格", () => {
  const d = scene("window"); const styled = styledOpeningSurfaces(d, structuralSurfaces(d));
  expect(styled.filter(s => s.id.includes("mullion"))).toHaveLength(2);
  expect(styled.filter(s => s.id.startsWith("opening-o-glass"))).toHaveLength(3);
  for (const name of ["jamb-left", "jamb-right", "head", "sill"])
    expect(styled.find(s => s.id === `opening-o-${name}`)).toMatchObject({ color: 0x373a3b });
  const narrow = scene("window", 500);
  expect(styledOpeningSurfaces(narrow, structuralSurfaces(narrow)).filter(s => s.id.includes("mullion"))).toHaveLength(0);
});
it("推拉门有玻璃分扇，普通通道仍保持开放", () => {
  const sliding = scene("sliding_door", 1600);
  expect(styledOpeningSurfaces(sliding, structuralSurfaces(sliding)).filter(s => s.id.startsWith("opening-o-glass"))).toHaveLength(2);
  const open = scene("opening"); const original = structuralSurfaces(open);
  expect(styledOpeningSurfaces(open, original)).toEqual(original);
});
it("平开门用灰色关闭门板和双面把手，原通行投影仍保留打开的门扇", () => {
  const d = scene("swing_door", 900), original = structuralSurfaces(d), styled = styledOpeningSurfaces(d, original);
  expect(original.some(s => s.id === "leaf-o")).toBe(true);
  expect(styled.some(s => s.id === "leaf-o")).toBe(false);
  expect(styled.find(s => s.id === "opening-o-panel")).toMatchObject({ color: 0xaaa69f });
  expect(styled.filter(s => s.id.startsWith("opening-o-handle"))).toHaveLength(2);
});
