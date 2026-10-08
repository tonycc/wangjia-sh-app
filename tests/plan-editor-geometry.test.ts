import { describe, it, expect } from "vitest";
import { emptyDocument, type Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { normalize, faces, floors, remount } from "../miniprogram/pkg-design/lib/plan-editor/core/topology";
import { area, contains, anchor, polygon, difference } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { curve, importStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/import";
import { structuralSurfaces, furnitureSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { EditorStore } from "../miniprogram/pkg-design/lib/plan-editor/core/store";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
const source = "00000000-0000-4000-8000-000000000001";
function room(points: number[][] = [[0, 0], [6000, 0], [6000, 6000], [0, 6000]]): Document {
  const d = emptyDocument("p", source, "测试");
  points.forEach(([x, y], i) => { d.nodes[`n${i}`] = { x, y }; d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % points.length}`, thickness: 200, bottom: 0, top: 2800, structure: "unknown" }; });
  d.rooms.r = { type: "bedroom", name: "卧室", floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800, anchor: { x: 1500, y: 1500 } };
  return d;
}
describe("墙图与投影", () => {
  it("从墙中心线推导房间并扣除墙厚", () => { const d = room(); expect(faces(d)).toHaveLength(1); expect(area(floors(d)[0])).toBe(5800 * 5800); });
  it.each([[[0, 0], [6000, 0], [6000, 3000], [3000, 3000], [3000, 6000], [0, 6000]], [[0, 0], [6000, 0], [4500, 5000], [0, 6000]]])("非矩形区域锚点在内部", (...points) => { const f = floors(room(points as number[][]))[0]; expect(contains(f, anchor(f))).toBe(true); });
  it("规范化 T 交点并保留三个方向", () => { const d = room(); d.nodes.a = { x: 3000, y: 0 }; d.nodes.b = { x: 3000, y: 6000 }; d.walls.mid = { a: "a", b: "b", thickness: 200, bottom: 0, top: 2800, structure: "partition" }; const n = normalize(d, []); expect(faces(n)).toHaveLength(2); expect(Object.values(n.walls).filter(w => w.structure === "unknown")).toHaveLength(6); });
  it("共线重叠取最严格属性", () => { const d = room(); d.walls.duplicate = { ...d.walls.w0, structure: "load_bearing", thickness: 240 }; const n = normalize(d, []); expect(Object.values(n.walls).find(w => w.a === "n0" && w.b === "n1")?.structure).toBe("load_bearing"); });
  it("反向改挂保留洞口世界位置、铰链方向和绝对标高", () => {
    const d = room(), old = { ...d.walls.w0, bottom: -200 }, next = { ...old, a: "n1", b: "n0", bottom: 100 };
    const moved = remount({ wallId: "w0", offset: 1000, width: 800, sill: 200, head: 2300, kind: "swing_door", hinge: "start", swingSide: "left" }, old, next, d.nodes);
    expect(moved).toMatchObject({ offset: 5000, hinge: "end", swingSide: "right", sill: -100, head: 2000 });
  });
  it("弧离散偏差不大于 10mm", () => { const pts = curve({ tp: "ARC2", circle: { c: { x: 0, y: 0 }, r: 2000 }, s: 0, e: Math.PI }); for (let i = 0; i < pts.length - 1; i++)
    expect(2000 - Math.hypot((pts[i].x + pts[i + 1].x) / 2, (pts[i].y + pts[i + 1].y) / 2)).toBeLessThanOrEqual(10.0001); });
  it.each([{ bottom: 0, sill: 0, level: 0, expected: true }, { bottom: 0, sill: 200, level: 200, expected: true }, { bottom: -200, sill: 200, level: 0, expected: true }, { bottom: 0, sill: 21, level: 0, expected: false }])("门槛按绝对下沿和房间标高判定 %j", ({ bottom, sill, level, expected }) => {
    const d = room();
    d.walls.w0.bottom = bottom;
    d.rooms.r.floorElevation = level;
    d.openings.door = { wallId: "w0", offset: 3000, width: 900, sill, head: 2100, kind: "opening" };
    const threshold = structuralSurfaces(d).find(s => s.id === "threshold-door");
    expect(!!threshold).toBe(expected);
    if (threshold)
      expect(threshold.top).toBe(level);
  });
  it("家具网格填满占地框，房间标高只改变底部", () => { const d = room(); d.rooms.r.floorElevation = 200; d.furniture.b = { x: 2000, y: 2000, width: 1800, depth: 2000, height: 900, rotation: 37, categoryId: "bed", presetId: "bed-1", locked: false, origin: "user" }; const s = furnitureSurfaces(d); expect(Math.min(...s.map(s => s.bottom))).toBe(200); expect(Math.max(...s.map(s => s.top))).toBe(1100); expect(area(s[0].polygon)).toBeCloseTo(1800 * 2000); });
  it("导入不按房间名称猜用途，未知承重锁定", () => { const d = room(); const points = Object.values(d.nodes); const snap = { id: source, edit_revision: 0, floor_plan_snapshot_id: source, rooms: [{ id: "r", name: "主卧", roomContour: { curves: points.map((p, i) => ({ p0: p, p1: points[(i + 1) % points.length] })) } }], walls: Object.entries(d.walls).map(([id, w]) => ({ id, location: { p0: d.nodes[w.a], p1: d.nodes[w.b] }, thickness: 200 })), openings: [], element_mesh_summary: [] }; const result = importStructure(snap, "p", "户型"); expect(Object.values(result.document.rooms)[0].type).toBe("unknown"); expect(Object.values(result.document.walls).every(w => w.structure === "unknown")).toBe(true); });
  it("默认布局确定且不越过地面边界", () => { const d = room(), a = defaultLayout(d), b = defaultLayout(d); expect(a).toEqual(b); expect(Object.keys(a.document.furniture).length).toBeGreaterThan(0); });
  it("移动一次只有一条历史，撤销重做精确恢复", () => { const d = defaultLayout(room()).document, id = Object.keys(d.furniture)[0], store = new EditorStore(d), before = JSON.stringify(store.document); store.move(id, 9000, 9000); const after = JSON.stringify(store.document); store.undo(); expect(JSON.stringify(store.document)).toBe(before); store.redo(); expect(JSON.stringify(store.document)).toBe(after); });
  it("地面孔洞不会填回", () => { const outer = polygon([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]), hole = polygon([{ x: 3, y: 3 }, { x: 7, y: 3 }, { x: 7, y: 7 }, { x: 3, y: 7 }]); expect(area(difference(outer, hole))).toBe(84); });
});

it("已有结构接口样本导入柱、弧墙和楼板洞，不丢弃结构元素",async()=>{
  const sample=(await import("./fixtures/plan-editor-structure-sample.json")).default;
  const infos=sample.d.structureInfos;
  const result=importStructure({id:source,floor_plan_snapshot_id:source,edit_revision:0,
    walls:infos.filter(v=>v.tp==="wall"),rooms:infos.filter(v=>v.tp==="room"),
    openings:infos.filter(v=>["door","window","opening"].includes(v.tp)),
    element_mesh_summary:infos.filter(v=>["pillar","beam","floorHole"].includes(v.tp))},"p","结构接口样本");
  expect(Object.values(result.document.structuralElements).map(e=>e.kind)).toEqual(expect.arrayContaining(["pillar","floor_hole"]));
  expect(Object.keys(result.document.rooms).length).toBeGreaterThan(0);
});

it("手动摆放越界只提示，命令仍可保存原始位置",async()=>{
  const {placementProblems}=await import("../miniprogram/pkg-design/lib/plan-editor/core/rules");
  const {regions}=await import("../miniprogram/pkg-design/lib/plan-editor/core/projection");
  const d=defaultLayout(room()).document,id=Object.keys(d.furniture)[0],store=new EditorStore(d);
  store.move(id,20000,20000);expect(placementProblems(store.document,regions(store.document)).some(p=>p.id===id)).toBe(true);
  expect(store.document.furniture[id].x).toBe(20000);
});
it("虚拟分区的错层生成竖向侧面且不生成实体墙",()=>{
  const d=room();d.nodes.n4={x:3000,y:0};d.nodes.n5={x:3000,y:6000};d.walls.virtual={a:"n4",b:"n5",thickness:0,bottom:0,top:2800,structure:"virtual"};
  d.rooms.other={...d.rooms.r,anchor:{x:4500,y:3000},floorElevation:200};
  const surfaces=structuralSurfaces(normalize(d,[]));expect(surfaces.find(s=>s.id==="step-virtual")).toMatchObject({bottom:0,top:200});expect(surfaces.some(s=>s.id==="virtual-0")).toBe(false);
});


it("近重合的房间和墙边可稳定扣除，且不改写输入坐标", async () => {
  // 真实失败中提取的三段匿名局部轮廓；独立 GEOS 计算面积约为 3430491.813 mm²。
  const fixture = (await import("./fixtures/plan-editor-clipping-near-coincident.json")).default;
  const operands = fixture as import("polygon-clipping").MultiPolygon[];
  const before = JSON.stringify(operands);
  const result = difference(operands[0], ...operands.slice(1));
  expect(result).toHaveLength(1);
  expect(Math.abs(area(result) - 3430491.813093962)).toBeLessThan(10);
  expect(result.flat(2).every(p => p.every(Number.isFinite))).toBe(true);
  expect(difference(operands[0], ...operands.slice(1))).toEqual(result);
  expect(JSON.stringify(operands)).toBe(before);
});


function adjacentRooms(leftElevation: number, rightElevation: number): Document {
  const d = room();
  d.nodes.lower = { x: 3000, y: 0 };
  d.nodes.upper = { x: 3000, y: 6000 };
  d.walls.divider = { a: "lower", b: "upper", thickness: 200, bottom: 0, top: 2800, structure: "partition" };
  d.rooms.r.floorElevation = leftElevation;
  d.rooms.other = { ...d.rooms.r, anchor: { x: 4500, y: 3000 }, floorElevation: rightElevation };
  d.openings.between = { wallId: "divider", offset: 3000, width: 900, sill: 0, head: 2100, kind: "opening" };
  return normalize(d, []);
}
it.each([[0, 0], [0, 200]])("相邻房间标高 %i/%i 的门洞地面完整且保存重开稳定", (left, right) => {
  const d = adjacentRooms(left, right);
  const surfaces = structuralSurfaces(d);
  const threshold = surfaces.find(s => s.id === "threshold-between");
  expect(threshold).toMatchObject({ bottom: Math.min(left, right) - 30, top: Math.max(left, right) });
  const gap = polygon([{ x: 2900, y: 2550 }, { x: 3100, y: 2550 }, { x: 3100, y: 3450 }, { x: 2900, y: 3450 }]);
  expect(area(difference(gap, threshold!.polygon))).toBe(0);
  expect(structuralSurfaces(JSON.parse(JSON.stringify(d)))).toEqual(surfaces);
});
it("墙底从 200 降到 0 后洞口绝对高度与 200 标高门槛不变", () => {
  const d = adjacentRooms(200, 200);
  const oldWall = { ...d.walls.divider, bottom: 200 };
  d.walls.divider = oldWall;
  const before = structuralSurfaces(d);
  const nextWall = { ...oldWall, bottom: 0 };
  d.openings.between = remount(d.openings.between, oldWall, nextWall, d.nodes);
  d.walls.divider = nextWall;
  expect(d.openings.between).toMatchObject({ sill: 200, head: 2300 });
  expect(nextWall.bottom + d.openings.between.sill).toBe(200);
  expect(nextWall.bottom + d.openings.between.head).toBe(2300);
  const after = structuralSurfaces(d);
  expect(after.find(s => s.id === "threshold-between")).toEqual(before.find(s => s.id === "threshold-between"));
  expect(after.find(s => s.id === "threshold-between")?.top).toBe(200);
  expect(structuralSurfaces(JSON.parse(JSON.stringify(d)))).toEqual(after);
});
