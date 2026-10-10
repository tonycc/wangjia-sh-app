import { describe, expect, it } from "vitest";
import { emptyDocument, type Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { furniture, wallRunCandidates } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { kitchenIssues, kitchenOptions, bentKitchenOptions } from "../miniprogram/pkg-design/lib/plan-editor/core/kitchen-layout";
import { doorZones, footprint, placementChecker, usage } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
import { layoutDiagnostics } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
import { area, difference, intersection, box } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
function room(width = 3200, depth = 2300): Document {
  const d = emptyDocument("kitchen-regression", "00000000-0000-4000-8000-000000000001", "厨房布局回归");
  [[0, 0], [width, 0], [width, depth], [0, depth]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y };
    d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "unknown" };
  });
  d.rooms.r = { type: "kitchen", name: "厨房", anchor: { x: width / 2, y: depth / 2 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.openings.d = { wallId: "w0", offset: width / 2, width: 900, kind: "opening", sill: 0, head: 2100 };
  return d;
}
describe("M2 连续厨房与实际墙段", () => {
  it("水槽、备餐柜、灶台连续且各自占地互不重叠，仍留出使用面", () => {
    const input = room(), result = defaultLayout(input), items = Object.values(result.document.furniture).filter(f=>f.categoryId!=="refrigerator"), r = regions(result.document)[0];
    expect(items.map(f => f.categoryId).sort()).toEqual(["kitchen-cabinet", "sink", "stove"]);
    expect(kitchenIssues(items)).toEqual([]); expect(result.results[0].grade).toBe("完整");
    expect(placementProblems(result.document, [r])).toEqual([]);
    const counter = items.find(f => f.categoryId === "kitchen-cabinet")!;
    expect(counter.width).toBe(1200);
    for (const f of items) for (const zone of usage(f)) {
      expect(area(difference(zone, r.polygon))).toBeLessThanOrEqual(1);
      for (const other of items.filter(o => o !== f)) expect(area(intersection(zone, footprint(other)))).toBeLessThanOrEqual(1);
    }
    expect(result).toEqual(defaultLayout(input)); expect(input.furniture).toEqual({});
  });
  it("窄厨房使用 600 mm 标准备餐柜，不连续缩小水槽和灶台", () => {
    const input = room(2500);
    // 两侧低窗排除转角柜，专门验证只能使用一字形时的标准窄档。
    for (const wallId of ["w1", "w3"]) input.openings[wallId] = { wallId, offset: 1150, width: 2300, kind: "window", sill: 0, head: 2400 };
    const result = defaultLayout(input), items = Object.values(result.document.furniture).filter(f=>f.categoryId!=="refrigerator");
    expect(items).toHaveLength(3); expect(kitchenIssues(items)).toEqual([]);
    expect(items.find(f => f.categoryId === "kitchen-cabinet")!.width).toBe(600);
    expect(items.filter(f => f.categoryId !== "kitchen-cabinet").every(f => f.width === 800)).toBe(true);
    expect(result.results[0].grade).toBe("完整");
  });
  it("任意角度旋转后仍保持柜体接边、净空和确定性", () => {
    const d = room(), radians = 37 * Math.PI / 180;
    const rotate = (p: { x: number; y: number }) => ({ x: p.x * Math.cos(radians) - p.y * Math.sin(radians), y: p.x * Math.sin(radians) + p.y * Math.cos(radians) });
    Object.keys(d.nodes).forEach(id => { d.nodes[id] = rotate(d.nodes[id]); });
    d.rooms.r.anchor = rotate(d.rooms.r.anchor);
    const result = defaultLayout(d), items = Object.values(result.document.furniture).filter(f=>f.categoryId!=="refrigerator");
    expect(items).toHaveLength(3); expect(kitchenIssues(items)).toEqual([]);
    expect(result.results[0].grade).toBe("完整");
    expect(placementProblems(result.document, regions(result.document))).toEqual([]);
  });
  it("移动断开台面后动态诊断提示，重开仍提示且不改动家具", () => {
    const d = defaultLayout(room()).document, id = Object.keys(d.furniture).find(id => d.furniture[id].categoryId === "sink")!;
    expect(layoutDiagnostics(d).results[0].grade).toBe("完整");
    const f = d.furniture[id], counter = Object.values(d.furniture).find(f => f.categoryId === "kitchen-cabinet")!;
    const length = Math.hypot(f.x - counter.x, f.y - counter.y);
    d.furniture[id] = { ...f, x: f.x + (f.x - counter.x) * 30 / length, y: f.y + (f.y - counter.y) * 30 / length };
    const before = JSON.stringify(d), restored = JSON.parse(before) as Document;
    expect(layoutDiagnostics(restored).results[0].reasons).toContain("厨房柜体未形成连续台面");
    expect(layoutDiagnostics(restored).results[0].grade).toBe("需调整");
    expect(layoutDiagnostics(restored).problemIds.has(id)).toBe(true);
    expect(defaultLayout(restored).document.furniture).toEqual(d.furniture);
    expect(JSON.stringify(d)).toBe(before);
  });
  it("只角点相碰、水槽灶台直接相邻都不能冒充合格连续厨房", () => {
    const sink = furniture("sink", [800, 600, 850], 0, 0, 0);
    const stove = furniture("stove", [800, 600, 850], 800, 0, 0);
    const counter = furniture("kitchen-cabinet", [600, 600, 850], 1500, 0, 0);
    expect(kitchenIssues([sink, stove, counter])).toContain("水槽与灶台之间缺少备餐柜");
    counter.y = 600;
    expect(kitchenIssues([sink, stove, counter])).toContain("厨房柜体未形成连续台面");
  });
  it("柜体高度不一致时不报告连续台面", () => {
    const d = defaultLayout(room()).document, items = Object.values(d.furniture);
    items.find(f => f.categoryId === "kitchen-cabinet")!.height = 950;
    expect(kitchenIssues(items)).toContain("厨房柜体未形成连续台面");
  });
  it("低梁下不生成超高模块，门区冲突仍被拒绝，搜索不超额", () => {
    const d = room(); d.structuralElements.beam = { kind: "beam", polygon: [{x:0,y:0},{x:3200,y:0},{x:3200,y:2300},{x:0,y:2300}], bottom: 800, top: 1200 };
    const r = regions(d)[0], accept = placementChecker(d, r, doorZones(d));
    expect(kitchenOptions(d, r, accept)).toEqual([]);
    const result = defaultLayout(d); expect(Object.values(result.document.furniture)).toEqual([]);
    expect(result.results[0].grade).toBe("需调整"); expect(result.results[0].checks).toBeLessThanOrEqual(5000);
    expect(result.results[0].combinations).toBeLessThanOrEqual(16);
  });
  it("跨房间长墙只从本房间的实际墙面生成靠墙位置", () => {
    const d = room(8000, 4000); delete d.openings.d;
    d.nodes.a = { x: 2800, y: 0 }; d.nodes.b = { x: 2800, y: 4000 };
    d.walls.partition = { ...d.walls.w0, a: "a", b: "b" };
    d.rooms.r.type = "bedroom"; d.rooms.r.anchor = { x: 1400, y: 2000 };
    d.rooms.other = { ...d.rooms.r, anchor: { x: 5000, y: 2000 } };
    // 使用已推导的左房间地面，源墙仍保留跨房间的原始长度。
    const r = { id: "r", room: d.rooms.r, polygon: box(1400, 2000, 2600, 3800, 0) }, candidates = wallRunCandidates(d, r, [[2200, 600, 850]]);
    const headWalls = candidates.filter(c => c.wallId === "w0" || c.wallId === "w2");
    expect(headWalls.length).toBeGreaterThan(0);
    expect(headWalls.every(c => c.item.width === 2200)).toBe(true);
    for (const c of headWalls) expect(area(difference(footprint(c.item), r.polygon))).toBeLessThanOrEqual(1);
  });
  it("柱垛从实际墙面中切掉，靠墙柜不会横跨柱体", () => {
    const d = room(5000, 3000); d.structuralElements.column = { kind: "pillar", polygon: [{ x: 2300, y: 2500 }, { x: 2700, y: 2500 }, { x: 2700, y: 3000 }, { x: 2300, y: 3000 }] };
    const r = regions(d)[0], candidates = wallRunCandidates(d, r, [[1600, 600, 850]]).filter(c => c.wallId === "w2");
    expect(candidates.length).toBeGreaterThan(0);
    for (const c of candidates) expect(area(difference(footprint(c.item), r.polygon))).toBeLessThanOrEqual(1);
  });
});

it("L/U 厨房转角柜独占角落，全部模块连续且使用面不互相遮挡",()=>{
  const d=room(2820,3200);delete d.openings.d;const r=regions(d)[0],accept=placementChecker(d,r,[]),options=bentKitchenOptions(d,r,accept);
  expect(options.some(o=>o.items.length===3)).toBe(true);
  expect(options.some(o=>o.items.length===5)).toBe(true);
  for(const option of options){
    expect(kitchenIssues(option.items)).toEqual([]);
    option.items.forEach((f,i)=>expect(accept(f,option.items.filter((_,j)=>i!==j))).toBe(true));
  }
});
it("标准拼接柜模数不被误判为整组规格减配",async()=>{
  const {reducedFurniture}=await import("../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates");
  expect(reducedFurniture(furniture("kitchen-cabinet",[900,900,850],0,0,0))).toBe(false);
  expect(reducedFurniture(furniture("kitchen-cabinet",[600,600,850],0,0,0))).toBe(false);
});

it("共线墙的厚度变化不会打断连续台面，候选副本不改写原墙图",()=>{
  const d=room(3600,2500);delete d.openings.d;
  d.nodes.mid={x:1600,y:2500};
  d.walls.w2={...d.walls.w2,b:'mid',thickness:120};
  d.walls.tail={...d.walls.w2,a:'mid',b:'n3',thickness:240};
  // 其余墙有低窗，只有被分段的后墙可放连续橱柜。
  for(const id of ['w0','w1','w3'])d.openings[id]={wallId:id,kind:'window',offset:id==='w0'?1800:1250,width:id==='w0'?3600:2500,sill:0,head:2400};
  const before=JSON.stringify(d),r=regions(d)[0],check=placementChecker(d,r,[]),options=kitchenOptions(d,r,check);
  expect(options.length).toBeGreaterThan(0);
  for(const option of options){expect(kitchenIssues(option.items)).toEqual([]);option.items.forEach(f=>expect(check(f,option.items.filter(v=>v!==f))).toBe(true));}
  expect(JSON.stringify(d)).toBe(before);
});
it("共线柜体候选合并时，反向墙段上的低窗仍阻断台面",()=>{
  const d=room(3600,2500);delete d.openings.d;
  d.nodes.mid={x:1600,y:2500};d.walls.w2={...d.walls.w2,b:'mid',thickness:120};
  d.walls.tail={...d.walls.w2,a:'n3',b:'mid',thickness:240};
  for(const id of ['w0','w1','w3'])d.openings[id]={wallId:id,kind:'window',offset:id==='w0'?1800:1250,width:id==='w0'?3600:2500,sill:0,head:2400};
  d.openings.block={wallId:'tail',kind:'window',offset:800,width:1400,sill:0,head:2400};
  const r=regions(d)[0];
  expect(kitchenOptions(d,r,placementChecker(d,r,[]))).toEqual([]);
});
it("真实分段厨房恢复连续柜体，仍保留四座餐组与洗衣机，重开不重新排布",async()=>{
  const {readFileSync}=require('node:fs') as {readFileSync:(file:string,encoding:string)=>string};
  const {importStructure}=await import('../miniprogram/pkg-design/lib/plan-editor/core/import');
  const input=importStructure(JSON.parse(readFileSync('tests/fixtures/plan-editor-real/kujiale-4cd16cf8a880.json','utf8')),'sample','sample').document;
  const result=defaultLayout(input),r=regions(result.document).find(r=>r.id==='room-313')!;
  const {contains}=await import('../miniprogram/pkg-design/lib/plan-editor/core/geometry');
  const items=Object.values(result.document.furniture).filter(f=>contains(r.polygon,f));
  expect(kitchenIssues(items)).toEqual([]);expect(result.results.find(v=>v.roomId===r.id)!.grade).toBe('完整');
  expect(Object.values(result.document.furniture).map(f=>f.categoryId)).toEqual(expect.arrayContaining(['dining-set','washing-machine']));
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  expect(defaultLayout(JSON.parse(JSON.stringify(result.document))).document).toEqual(result.document);
  expect(result.results.every(r=>r.combinations<=16&&r.checks<=5000)).toBe(true);
});

it("一字形可用时仍比较 L/U 形，不因先发现一字形而删除转角方案", () => {
  const d = room(2820, 3200); delete d.openings.d;
  const r = regions(d)[0], options = kitchenOptions(d, r, placementChecker(d, r, []));
  expect(options.some(o => new Set(o.items.map(f => f.rotation)).size === 1)).toBe(true);
  expect(options.some(o => new Set(o.items.map(f => f.rotation)).size > 1)).toBe(true);
  expect(options.length).toBeLessThanOrEqual(16);
  for (const o of options) expect(kitchenIssues(o.items)).toEqual([]);
});
