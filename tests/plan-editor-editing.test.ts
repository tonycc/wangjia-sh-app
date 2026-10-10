import { expect, it, vi } from "vitest";
import { emptyDocument, type Furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { EditorStore } from "../miniprogram/pkg-design/lib/plan-editor/core/store";
import { resize, snapAngle } from "../miniprogram/pkg-design/lib/plan-editor/core/editing";
import { handles, hitHandle, dragHandle } from "../miniprogram/pkg-design/lib/plan-editor/core/handles";
import { snap } from "../miniprogram/pkg-design/lib/plan-editor/core/snap";
import { box, bounds, area, intersection, wallPolygon } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
const item = (patch: Partial<Furniture> = {}): Furniture => ({ categoryId: "bed", presetId: "bed-1", x: 2500, y: 1200, rotation: 0,
  width: 1800, depth: 2000, height: 900, locked: false, origin: "auto", ...patch });
function document() {
  const d = emptyDocument("p", "00000000-0000-4000-8000-000000000001", "编辑测试");
  d.nodes.a = { x: 0, y: 0 }; d.nodes.b = { x: 6000, y: 0 };
  d.walls.wall = { a: "a", b: "b", thickness: 200, bottom: 0, top: 2800, structure: "partition" };
  d.furniture.bed = item();
  return d;
}
it("添加、旋转、改尺寸、复制、删除按补丁精确撤销，重做保留 ID", () => {
  const initial = document(), change = vi.fn(), store = new EditorStore(initial, change);
  const id = store.add("bed", 3000, 3500, "new-bed");
  store.rotate(id, 93); store.resize(id, 1500, 2000);
  expect(store.document.furniture[id]).toMatchObject({ rotation: 90, width: 1500, depth: 2000 });
  const copy = store.duplicate(id, "copied-bed")!;
  expect(store.document.furniture[copy]).toMatchObject({ x: 3200, y: 3700, rotation: 90, width: 1500 });
  store.remove(id); const final = JSON.stringify(store.document);
  for (let i = 0; i < 5; i++) store.undo();
  expect(store.document).toEqual(initial);
  for (let i = 0; i < 5; i++) store.redo();
  expect(JSON.stringify(store.document)).toBe(final);
  expect(change).toHaveBeenCalledTimes(15);
});
it("锁定家具无法移动、缩放、旋转、删除或复制，仍能解锁及撤销", () => {
  const store = new EditorStore(document()); store.setLocked("bed", true);
  const locked = JSON.stringify(store.document);
  store.move("bed", 0, 0); store.resize("bed", 1500, 2000); store.rotate("bed", 90); store.remove("bed");
  expect(store.duplicate("bed", "copy")).toBeUndefined(); expect(JSON.stringify(store.document)).toBe(locked);
  store.setLocked("bed", false); expect(store.document.furniture.bed.locked).toBe(false);
  store.undo(); expect(JSON.stringify(store.document)).toBe(locked);
});
it("原样移动不占历史；新增操作清空重做但不得复用曾发出的 ID", () => {
  const store = new EditorStore(document()); store.move("bed", 2500, 1200); expect(store.canUndo).toBe(false);
  store.duplicate("bed", "once"); store.undo(); store.move("bed", 2500, 1300);
  expect(store.canRedo).toBe(false); expect(() => store.duplicate("bed", "once")).toThrow("已使用");
  store.duplicate("bed", "next"); expect(store.document.furniture.next).toBeDefined();
});
it("历史上限为 200 条，替换文档后清空历史，家具编辑不改结构", () => {
  const d = document(), store = new EditorStore(d);
  for (let i = 1; i <= 205; i++) store.move("bed", 2500 + i, 1200);
  for (let i = 0; i < 205; i++) store.undo();
  expect(store.document.furniture.bed.x).toBe(2505); expect(store.document.walls).toEqual(d.walls);
  store.replace(d); expect(store.canUndo || store.canRedo).toBe(false);
});
it("拒绝无效尺寸和位置；锁定新版本文档的所有编辑入口", () => {
  const d = document(), store = new EditorStore(d);
  expect(() => store.move("bed", NaN, 100)).toThrow("无效"); expect(store.document).toEqual(d);
  expect(() => store.resize("bed", 1000, 1400)).toThrow("标准");
  d.catalogVersion = "999"; store.replace(d);
  for (const action of [() => store.add("bed", 0, 0, "new"), () => store.remove("bed"), () => store.setLocked("bed", false), () => store.duplicate("bed", "copy")]) expect(action).toThrow("更新");
});
it("改尺寸遵循标准档、只改宽度、自由范围及固定设备规则", () => {
  const bed = item(); expect(resize(bed, 1200, 2000)).toMatchObject({ width: 1200, depth: 2000 });
  const sofa = item({ categoryId: "sofa", width: 2000, depth: 900, height: 850 });
  expect(resize(sofa, 2200)).toMatchObject({ width: 2200, depth: 900, height: 850 });
  expect(() => resize(sofa, 2200, 800)).toThrow("仅允许"); expect(() => resize(sofa, 100)).toThrow("范围");
  expect(resize(item({ categoryId: "coffee-table" }), 900, 550)).toMatchObject({ width: 900, depth: 550 });
  expect(() => resize(item({ categoryId: "toilet" }), 900, 900)).toThrow("标准尺寸档");
  expect(resize(item({ categoryId: "toilet" }), 500, 700)).toMatchObject({ width: 500, depth: 700, height: 800 });
  expect(() => resize(item({ categoryId: "stove" }), 900, 900)).toThrow("固定");
  expect(snapAngle(-14)).toBe(345); expect(snapAngle(361)).toBe(0);
});
it("墙面吸附修正朝向后背面贴墙，不穿墙且不修改输入", () => {
  const d = document(), before = JSON.stringify(d), input = item({ rotation: 12 });
  const result = snap(input, d, "bed", .1);
  expect(result.kind).toBe("wall"); expect(result.furniture).toMatchObject({ x: 2500, y: 1100, rotation: 0 });
  expect(area(intersection(box(2500, 1100, 1800, 2000), wallPolygon(d.nodes.a, d.nodes.b, 200)))).toBe(0);
  expect(JSON.stringify(d)).toBe(before); expect(input.rotation).toBe(12);
});
it("虚拟分区不作靠墙吸附，大角度不自动转正，墙优先于家具对齐", () => {
  const d = document(); d.furniture.other = item({ x: 2510, y: 3400 });
  expect(snap(item(), d, "bed", .1).kind).toBe("wall");
  expect(snap(item({ rotation: 30 }), d, "bed", .1).kind).not.toBe("wall");
  d.walls.wall.structure = "virtual"; d.walls.wall.thickness = 0;
  expect(snap(item(), d, "bed", .1).kind).not.toBe("wall");
});
it("斜墙及柱面按真实法线吸附，家具不能超过可用墙段", () => {
  const d = document(); d.nodes.b = { x: 6000, y: 6000 };
  const n = Math.SQRT1_2, input = item({ x: 3000 - 1200*n, y: 3000 + 1200*n, rotation: 50 });
  const result = snap(input, d, "bed", .1);
  expect(result.kind).toBe("wall"); expect(result.furniture.rotation).toBe(45);
  expect(result.furniture.x).toBeCloseTo(3000 - 1100*n);
  d.walls = {}; d.structuralElements.p = { kind: "pillar", polygon: [{x:0,y:0},{x:2000,y:0},{x:2000,y:300},{x:0,y:300}] };
  expect(snap(item({ x: 1000, y: -1050, rotation: 180 }), d, "bed", .1).kind).toBe("wall");
  expect(snap(item({ x: 100, y: -1050, rotation: 180 }), d, "bed", .1).kind).not.toBe("wall");
});
it("附近家具边线吸附给出参考线，远端家具和高缩放超阈值不抢吸附", () => {
  const d = document(); d.walls = {}; d.furniture.other = item({ x: 4000, y: 3000 });
  const own = item({ x: 4020, y: 5400 }); const result = snap(own, d, "bed", .1);
  expect(result.kind).toBe("furniture"); expect(result.furniture.x).toBe(4000); expect(result.guides.length).toBeGreaterThan(0);
  const b = bounds(box(result.furniture.x,result.furniture.y,1800,2000)); expect(b.minX).toBe(3100);
  expect(snap(own, d, "bed", 2).kind).toBe("grid");
  expect(snap(item({ x: 4020, y: 10000 }), d, "bed", .1).kind).toBe("grid");
});

it("移动、替换和旋转可独立撤销，尺寸及历史测量在保存重载后保持不变", () => {
  const d = document();
  d.measurements.legacy = { a: { x: 0, y: 0 }, b: { x: 1500, y: 600 } };
  const saved: typeof d[] = [], store = new EditorStore(d, next => saved.push(JSON.parse(JSON.stringify(next))));
  store.move("bed", 2800, 1400); store.changePreset("bed", "bed-2"); store.rotate("bed", 90);
  expect(store.document.furniture.bed).toMatchObject({ x: 2800, y: 1400, presetId: "bed-2", rotation: 90, width: 1800, depth: 2000, height: 900 });
  const reopened = new EditorStore(saved[saved.length - 1]);
  expect(reopened.document).toEqual(store.document);
  for (const snapshot of saved) expect(snapshot.measurements).toEqual(d.measurements);
  for (let i = 0; i < 3; i++) store.undo();
  expect(store.document).toEqual(d);
  for (let i = 0; i < 3; i++) store.redo();
  expect(store.document).toEqual(reopened.document);
});

it("替换只接受同类款式并遵守只读和历史锁定状态", () => {
  const d = document(), store = new EditorStore(d);
  expect(() => store.changePreset("bed", "sofa-2")).toThrow("同类");
  store.setLocked("bed", true); store.changePreset("bed", "bed-2");
  expect(store.document.furniture.bed.presetId).toBe("bed-1");
  d.catalogVersion = "999"; store.replace(d);
  expect(() => store.changePreset("bed", "bed-2")).toThrow("更新");
});

it("拖拽旋转把手仅改变朝向，原尺寸角点不再命中编辑把手", () => {
  const f = item(), scale = .1;
  expect(hitHandle(f, handles(f, scale).rotate, scale)).toBe("rotate");
  expect(hitHandle(f, { x: f.x + f.width / 2, y: f.y + f.depth / 2 }, scale)).toBeNull();
  expect(dragHandle(f, { x: f.x + 1000, y: f.y })).toEqual({ ...f, rotation: 90 });
  expect(f.rotation).toBe(0);
  const locked = { ...f, locked: true };
  expect(hitHandle(locked, handles(locked, scale).rotate, scale)).toBeNull();
  expect(dragHandle(locked, { x: f.x + 1000, y: f.y })).toEqual(locked);
});
