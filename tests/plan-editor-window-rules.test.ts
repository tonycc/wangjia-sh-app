import { expect, it } from "vitest";
import { emptyDocument, type Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { contains } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { blocksWindow, backToWindow } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
// 墙 w0 底边 (0,0)→(W,0)，w1 右边，w2 顶边 (W,D)→(0,D)，w3 左边；门在底边左侧。
function room(type: string, width: number, depth: number): Document {
  const d = emptyDocument("window-rules", "00000000-0000-4000-8000-000000000001", "窗前规则");
  [[0, 0], [width, 0], [width, depth], [0, depth]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y }; d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "unknown" };
  });
  d.rooms.r = { type, name: "测试房间", anchor: { x: width / 2, y: depth / 2 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.openings.d = { wallId: "w0", offset: 700, width: 900, kind: "opening", sill: 0, head: 2100 };
  return d;
}
it("家具各面对窗按实际高度判断：床头板、床垫、低柜分别比较窗台", () => {
  const d = room("bedroom", 4000, 3600), r = regions(d)[0];
  d.openings.low = { wallId: "w2", offset: 2000, width: 1600, kind: "window", sill: 450, head: 2100 };
  d.openings.side = { wallId: "w1", offset: 1800, width: 1400, kind: "window", sill: 750, head: 2100 };
  // 床头靠右墙（旋转 90°：背面朝 +x），床头板 900 高于 750 窗台即挡窗。
  expect(blocksWindow(d, r, furniture("bed", [1500, 2000, 900], 4000 - 100 - 1000, 1800, 90))).toBe(true);
  // 床长边贴右墙：床垫约 630 mm，低于 750 窗台，不算挡窗。
  expect(blocksWindow(d, r, furniture("bed", [1500, 2000, 900], 4000 - 100 - 750, 1800, 0))).toBe(false);
  // 500 高的床头柜放在 450 低窗前：挡窗。
  expect(blocksWindow(d, r, furniture("nightstand", [500, 450, 500], 2000, 3600 - 100 - 225, 180))).toBe(true);
});
it("床头、沙发靠背、洗手台背面对窗作为软规则：低于窗台也记为对窗", () => {
  const d = room("bedroom", 4000, 3600), r = regions(d)[0];
  d.openings.top = { wallId: "w2", offset: 2000, width: 1600, kind: "window", sill: 900, head: 2100 };
  const bed = furniture("bed", [1500, 2000, 900], 2000, 3600 - 100 - 1000, 180);
  expect(blocksWindow(d, r, bed)).toBe(false); expect(backToWindow(d, r, bed)).toBe(true);
  expect(backToWindow(d, r, furniture("desk", [1400, 600, 750], 2000, 3600 - 100 - 300, 180))).toBe(false);
});
it("卧室有其他墙可用时，床头不对着窗", () => {
  const d = room("bedroom", 3600, 4200);
  d.openings.top = { wallId: "w2", offset: 1800, width: 1800, kind: "window", sill: 900, head: 2100 };
  const result = defaultLayout(d), rs = regions(result.document), r = rs[0];
  const bed = Object.values(result.document.furniture).find(f => f.categoryId === "bed")!;
  expect(bed.width).toBeGreaterThanOrEqual(1500); expect(backToWindow(result.document, r, bed)).toBe(false);
  expect(Object.values(result.document.furniture).filter(f => contains(r.polygon, f)).some(f => blocksWindow(result.document, r, f))).toBe(false);
});
it("客厅一面是大窗时，沙发靠背不对着窗，电视柜仍与沙发相对", () => {
  const d = room("living", 6000, 4200);
  d.openings.top = { wallId: "w2", offset: 3000, width: 4000, kind: "window", sill: 900, head: 2400 };
  const result = defaultLayout(d), r = regions(result.document)[0], items = Object.values(result.document.furniture);
  const sofa = items.find(f => f.categoryId === "sofa")!;
  expect(items.map(f => f.categoryId)).toEqual(expect.arrayContaining(["sofa", "tv-cabinet", "coffee-table"]));
  expect(backToWindow(result.document, r, sofa)).toBe(false);
});
