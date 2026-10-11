import { expect, it } from "vitest";
import { emptyDocument, type Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { area, contains } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { backToWindow, isBed } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
import { passageTopology } from "../miniprogram/pkg-design/lib/plan-editor/core/circulation-topology";
import { bedDoorRank } from "../miniprogram/pkg-design/lib/plan-editor/core/room-composition";
import { backSupport } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-quality";
import { EditorStore } from "../miniprogram/pkg-design/lib/plan-editor/core/store";
const { readFileSync } = require("node:fs") as { readFileSync: (file: string, encoding: string) => string };
// 墙 w0 底边 (0,0)→(W,0)，w1 右边，w2 顶边，w3 左边；门在底边左侧（中心 x=700）。
function bedroom(width: number, depth: number): Document {
  const d = emptyDocument("bed-orientation", "00000000-0000-4000-8000-000000000002", "床朝向");
  [[0, 0], [width, 0], [width, depth], [0, depth]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y }; d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "unknown" };
  });
  d.rooms.r = { type: "bedroom", name: "卧室", anchor: { x: width / 2, y: depth / 2 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.openings.d = { wallId: "w0", offset: 700, width: 900, kind: "opening", sill: 0, head: 2100 };
  return d;
}
const rankOf = (d: Document) => { const rs = regions(d); return bedDoorRank(d, rs[0], passageTopology(d, rs)); };
it("床与门的朝向分四级：标准、垂直、门冲床尾、床头靠门墙", () => {
  const d = bedroom(3600, 4200), rank = rankOf(d), bed = (x: number, y: number, rotation: number) => furniture("bed", [1500, 2000, 900], x, y, rotation);
  // 床头靠门对面墙（顶墙），门在床尾斜侧：标准。
  expect(rank(bed(2000, 4200 - 100 - 1000, 180))).toBe(0);
  // 床头靠门侧墙（右墙），进门看到床侧：垂直。
  expect(rank(bed(3600 - 100 - 1000, 2400, 90))).toBe(1);
  // 床头靠门对面墙，但门中心落在床宽内：门冲床尾。
  expect(rank(bed(1100, 4200 - 100 - 1000, 180))).toBe(2);
  // 床头靠在门所在的墙（底墙）上：最差。
  expect(rank(bed(2200, 100 + 1000, 0))).toBe(3);
});
it("卧室能放下时，床头靠门对面墙，门在床尾斜侧", () => {
  const d = bedroom(3600, 4200), result = defaultLayout(d), rs = regions(result.document);
  const bed = Object.values(result.document.furniture).find(isBed)!;
  expect(bed.width).toBeGreaterThanOrEqual(1500);
  expect(bedDoorRank(result.document, rs[0], passageTopology(result.document, rs))(bed)).toBe(0);
});
it("门对面墙是窗时不让床头对窗，退为床头靠门侧墙", () => {
  const d = bedroom(3600, 4200);
  d.openings.top = { wallId: "w2", offset: 1800, width: 1800, kind: "window", sill: 900, head: 2100 };
  const result = defaultLayout(d), rs = regions(result.document), bed = Object.values(result.document.furniture).find(isBed)!;
  expect(bed.width).toBeGreaterThanOrEqual(1500);
  expect(backToWindow(result.document, rs[0], bed)).toBe(false);
  expect(bedDoorRank(result.document, rs[0], passageTopology(result.document, rs))(bed)).toBe(1);
});
it("对比样本：卧室的床都不靠门墙，13.9 m² 卧室按标准朝向摆放", () => {
  const result = defaultLayout(JSON.parse(readFileSync("tests/fixtures/plan-editor-functional-comparison.json", "utf8")) as Document);
  const d = result.document, rs = regions(d), topology = passageTopology(d, rs);
  const ranks = rs.filter(r => r.room.type === "bedroom").sort((a, b) => area(a.polygon) - area(b.polygon))
    .map(r => bedDoorRank(d, r, topology)(Object.values(d.furniture).find(f => isBed(f) && contains(r.polygon, f))!));
  expect(ranks.every(rank => rank < 2)).toBe(true);
  expect(ranks[2]).toBe(0);
});
it("床头必须靠墙：长边贴墙的双人床不能把床头顶在衣柜侧板上", () => {
  // 3FO3U9AHQJ17 次卧：卧室门在左墙上端、阳台门在下墙；原结果为 1500 床长边贴右墙、床头顶着衣柜。
  const input = JSON.parse(readFileSync("tests/fixtures/plan-editor-bed-head-wall.json", "utf8")) as Document;
  const result = defaultLayout(input), d = result.document, rs = regions(d), r = rs.find(x => x.id === "room-144")!;
  const bed = Object.values(d.furniture).find(f => isBed(f) && contains(r.polygon, f))!;
  expect(backSupport(d, r, bed)).toBeTruthy();
  // 卧室门间通路按 600 mm：床头靠门对面墙、床尾留约 620 mm 通往阳台门。
  expect(bed.width).toBe(1200);
  expect(bedDoorRank(d, r, passageTopology(d, rs))(bed)).toBe(0);
  expect(result.results.find(v => v.roomId === r.id)!.circulation.passed).toBe(true);
});
it("重新生成布局：清空手动调整按当前规则重排，一步撤销恢复原方案", () => {
  const input = JSON.parse(readFileSync("tests/fixtures/plan-editor-bed-head-wall.json", "utf8")) as Document;
  const generated = defaultLayout(input).document, changed: Document[] = [];
  const store = new EditorStore(generated, d => changed.push(d));
  const [first] = Object.keys(store.document.furniture);
  store.move(first, store.document.furniture[first].x + 300, store.document.furniture[first].y);
  store.add("desk", 0, 0, "user-desk");
  const edited = JSON.stringify(store.document.furniture);
  store.regenerateLayout();
  expect(store.document.furniture).toEqual(generated.furniture);
  expect(store.selected).toBeNull();
  expect(changed[changed.length - 1]).toBe(store.document);
  store.undo();
  expect(JSON.stringify(store.document.furniture)).toBe(edited);
  store.redo();
  expect(store.document.furniture).toEqual(generated.furniture);
});
