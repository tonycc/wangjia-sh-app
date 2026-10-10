import { expect, it } from "vitest";
import { emptyDocument, type Furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { normalize } from "../miniprogram/pkg-design/lib/plan-editor/core/topology";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { passageTopology } from "../miniprogram/pkg-design/lib/plan-editor/core/circulation-topology";
import { analyzeCirculation, groupCirculation, houseCirculation } from "../miniprogram/pkg-design/lib/plan-editor/core/circulation";
import { layoutDiagnostics, importNotes } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { area, intersection, polygon, union, box, difference } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
function house(virtual = true) {
  const d = emptyDocument("passage", "00000000-0000-4000-8000-000000000001", "通行回归");
  [[0, 0], [8000, 0], [8000, 6000], [0, 6000], [4000, 0], [4000, 6000]].forEach(([x, y], i) => { d.nodes[`n${i}`] = { x, y }; });
  for (let i = 0; i < 4; i++) d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "unknown" };
  d.walls.divider = { ...d.walls.w0, a: "n4", b: "n5", thickness: virtual ? 0 : 200, structure: virtual ? "virtual" : "partition" };
  d.rooms.left = { type: "living", name: "客厅", anchor: { x: 2000, y: 3000 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.rooms.right = { ...d.rooms.left, type: "dining", name: "餐厅", anchor: { x: 6000, y: 3000 } };
  d.openings.entry = { wallId: "w3", offset: 3000, width: 1000, sill: 0, head: 2100, kind: "opening" };
  if (!virtual) d.openings.between = { ...d.openings.entry, wallId: "divider", offset: 3000 };
  return normalize(d, []);
}
const barrier: Furniture = { categoryId: "wardrobe", presetId: "wardrobe-1", x: 4000, y: 3000, width: 600, depth: 5800, height: 2200, rotation: 0, origin: "user", locked: true };
it("没有独立门的餐厅通过虚拟分区纳入同一通路", () => {
  const d = house(), result = analyzeCirculation(d), group = result.topology.groups[0];
  expect(result.topology.groups).toHaveLength(1); expect(group.rooms).toHaveLength(2);
  expect(group.portals[0].zone).toBeDefined(); expect(result.checks.get(group.id)?.passed).toBe(true);
  expect(result.house.passed).toBe(true); expect(result.house.entryReason).toContain("请确认");
});
it("通行口绕开柱子，并保留地面孔洞", () => {
  const d = house();
  d.structuralElements.pillar = { kind: "pillar", polygon: [{ x: 3500, y: 2500 }, { x: 4500, y: 2500 }, { x: 4500, y: 3500 }, { x: 3500, y: 3500 }] };
  const result = analyzeCirculation(d), group = result.topology.groups[0];
  expect(result.house.passed).toBe(true);
  expect(area(intersection(group.portals[0].zone!, polygon(d.structuralElements.pillar.polygon)))).toBe(0);
  d.structuralElements.pillar.kind = "floor_hole";
  expect(area(intersection(passageTopology(d, regions(d)).groups[0].polygon, polygon(d.structuralElements.pillar.polygon)))).toBe(0);
});
it("共享区域里的后放家具挡路时，整组终检失败且不改写手动锁定家具", () => {
  const d = house(); d.furniture.block = barrier; const before = JSON.stringify(d);
  const result = analyzeCirculation(d);
  expect(result.house.passed).toBe(false); expect([...result.checks.values()][0].passed).toBe(false);
  expect(JSON.stringify(d)).toBe(before);
});
it("闭合房间依靠真实门连通；无门隔墙不会被当作开放分区", () => {
  const d = house(false); expect(analyzeCirculation(d).house.passed).toBe(true);
  delete d.openings.between;
  const result = analyzeCirculation(d);
  expect(result.topology.groups).toHaveLength(2); expect(result.house.unreachableRooms).toContain("right");
});
it("堵住真实门洞会切断整户图，移走后恢复", () => {
  const d = house(false); d.furniture.block = { ...barrier, width: 800, depth: 1000 };
  const blocked = analyzeCirculation(d);
  expect(blocked.house.blockedDoors).toContain("between"); expect(blocked.house.unreachableRooms).toContain("right");
  delete d.furniture.block; expect(analyzeCirculation(d).house.passed).toBe(true);
});
it("原始窄门单独说明，不伪装成家具堵塞，布局仍如实不达标", () => {
  const d = house(false); d.openings.between.width = 700;
  const result = analyzeCirculation(d), left = result.checks.get(result.topology.byRoom.get("left")!.id)!;
  expect(left.structuralReasons).toContain("原有门洞净宽不足 800 mm，需核对结构尺寸");
  expect(result.house.blockedDoors).toEqual([]); expect(left.passed).toBe(false);
});
it("通路预留确定且开放组网格总计不超过 20000 格", () => {
  const d = house(), topology = passageTopology(d, regions(d)), e = groupCirculation(topology.groups[0]);
  expect(e.reserve()).toEqual(e.reserve()); expect(e.reserve().length).toBeGreaterThan(0);
  expect(e.evaluate([]).cells).toBeLessThanOrEqual(20000);
  const before = JSON.stringify(d); expect(defaultLayout(d)).toEqual(defaultLayout(d)); expect(JSON.stringify(d)).toBe(before);
});
it("高于地面的门洞不被误当作房间通行入口", () => {
  const d = house(false); d.openings.between.sill = 1000;
  expect(analyzeCirculation(d).house.unreachableRooms).toContain("right");
});

it("移动、重开后的通路提示取当前文档，原始导入提示仍保留", () => {
  const d = house(), rs = regions(d), before = JSON.stringify(d);
  const clean = layoutDiagnostics(d, rs); expect(clean.house.passed).toBe(true); expect(JSON.stringify(d)).toBe(before);
  d.furniture.block = barrier;
  const blocked = layoutDiagnostics(d, rs); expect(blocked.house.passed).toBe(false); expect(blocked.problemIds.has("block")).toBe(true);
  expect(layoutDiagnostics(JSON.parse(JSON.stringify(d))).issues).toEqual(blocked.issues);
  delete d.furniture.block; expect(layoutDiagnostics(d, rs).house.passed).toBe(true);
  expect(importNotes(["客厅：需调整；旧结论", "客厅：墙段已合并", "结构数据已修复"], rs)).toEqual(["客厅：墙段已合并", "结构数据已修复"]);
});
it("评分不会因为原始结构限制而忽略家具通行情况", () => {
  const d = house(false); d.openings.between.width = 700;
  const result = defaultLayout(d), left = result.results.find(r => r.roomId === "left")!;
  expect(left.grade).toBe("需调整"); expect(left.circulation.structuralReasons.length).toBeGreaterThan(0);
  expect(left.circulation.layoutPassed).toBe(true);
});

it("只有一侧的虚拟边界保持结构失败，但不掩盖家具通行比较", () => {
  const d = house(); d.walls.w0.structure = "virtual"; d.walls.w0.thickness = 0;
  const result = analyzeCirculation(d), check = [...result.checks.values()][0];
  expect(check.structuralReasons).toContain("虚拟分区未连接两个有效房间，请检查户型结构");
  expect(check.layoutPassed).toBe(true); expect(check.passed).toBe(false); expect(result.house.passed).toBe(false);
});
it("整户旋转后仍可跨区连通，网格不会依赖正交墙方向", () => {
  const d = house(); const angle = 37 * Math.PI / 180;
  for (const [id, p] of Object.entries(d.nodes)) d.nodes[id] = { x: p.x * Math.cos(angle) - p.y * Math.sin(angle), y: p.x * Math.sin(angle) + p.y * Math.cos(angle) };
  for (const r of Object.values(d.rooms)) { const p = r.anchor; r.anchor = { x: p.x * Math.cos(angle) - p.y * Math.sin(angle), y: p.x * Math.sin(angle) + p.y * Math.cos(angle) }; }
  const result = analyzeCirculation(d); expect(result.house.passed).toBe(true);
  expect([...result.checks.values()].every(c => c.cells <= 20000)).toBe(true);
});

function shallowVestibule() {
  const d=house(false);
  // 两道门间净深 390 mm；门洞外侧有真实地面，不能把门口裁成封闭边界。
  d.nodes.n4.x=590;d.nodes.n5.x=590;
  d.rooms.left.anchor={x:295,y:3000};d.rooms.left.type="unknown";
  d.openings.entry.width=1000;d.openings.between.width=1000;
  return normalize(d,[]);
}
it("浅门厅经两道真实门洞连通，门口净空不被房间裁剪边界截断",()=>{
  const d=shallowVestibule(),before=JSON.stringify(d),result=analyzeCirculation(d);
  expect(result.house.passed).toBe(true);
  expect([...result.checks.values()].every(c=>c.passed&&c.cells<=20000)).toBe(true);
  expect(JSON.stringify(d)).toBe(before);
});
it("门口通行延伸不穿墙、不穿柱或楼板洞，也不豁免堵门家具",()=>{
  for(const obstruction of ["wall","pillar","floor_hole","furniture"]){
    const d=shallowVestibule();
    if(obstruction==="wall") delete d.openings.between;
    else if(obstruction==="furniture")d.furniture.block={...barrier,x:700,y:3000,width:500,depth:1200};
    else d.structuralElements.block={kind:obstruction as "pillar"|"floor_hole",polygon:[{x:100,y:2400},{x:800,y:2400},{x:800,y:3600},{x:100,y:3600}]};
    expect(analyzeCirculation(d).house.passed,obstruction).toBe(false);
  }
});

// 610 mm 颈部可以容纳 500 mm 通路，不能再隐含增加一个网格宽度。
import { passageGrid } from "../miniprogram/pkg-design/lib/plan-editor/core/passage-grid";
it("窄通道按真实净宽判定，保留 500 与 800 mm 的区别",()=>{
  const floor=union(box(1000,1000,2000,2000),box(4000,1000,2000,2000),box(2500,1000,1500,610));
  const grid=passageGrid(floor,[{x:1000,y:1000},{x:4000,y:1000}]);
  const access=grid.evaluate([]).flood(250),through=grid.evaluate([]).flood(400);
  expect(access.seen[access.indices[1]]).toBe(1);
  expect(through.seen[through.indices[1]]).toBe(0);
  const blocked=grid.evaluate([{...barrier,x:2500,y:1000,width:20,depth:620,rotation:7}]).flood(250);
  expect(blocked.seen[blocked.indices[1]]).toBe(0);
});
it("网格连线不能跨越细洞，目标点到格点也必须连续安全",()=>{
  const floor=difference(box(1000,1000,2000,2000),box(1000,1000,2,2000));
  const grid=passageGrid(floor,[{x:500,y:1000},{x:1500,y:1000}]),r=grid.evaluate([]).flood(1);
  expect(r.seen[r.indices[1]]).toBe(0);
  const target=passageGrid(difference(box(1000,1000,2000,2000),box(520,1000,2,2000)),[{x:510,y:1000},{x:1500,y:1000}]).evaluate([]).flood(1);
  expect(target.seen[target.indices[1]]).not.toBe(1);
});

it("单门浅凹间的目标点退到真实可达范围，普通房间目标保持不变",()=>{
  const ordinary=house(false),normal=passageTopology(ordinary,regions(ordinary));
  expect(normal.doors.find(d=>d.id==="entry")!.sides[0].point.x).toBe(550);
  const d=house(false);d.nodes.n4.x=890;d.nodes.n5.x=890;d.rooms.left.anchor={x:445,y:3000};
  delete d.openings.between;
  const r=analyzeCirculation(normalize(d,[])),group=r.topology.byRoom.get("left")!;
  expect(r.checks.get(group.id)!.passagePassed).toBe(true);
  expect(r.topology.doors.find(d=>d.id==="entry")!.sides[0].point.x).toBeLessThan(550);
  expect(r.house.unreachableRooms).toContain("right");
});

it("明确过道保持空置并验证通路，不再反复要求选择用途",()=>{
  const d=house(false);d.rooms.left.type="hallway";d.rooms.left.name="过道";
  const result=defaultLayout(d),diagnostic=layoutDiagnostics(result.document);
  expect(result.results.find(r=>r.roomId==="left")!.grade).toBe("完整");
  expect(Object.values(result.document.furniture).some(f=>f.x<3900)).toBe(false);
  expect(result.issues.some(v=>v.includes("过道：请选择"))).toBe(false);
  expect(diagnostic.issues.some(v=>v.includes("过道：请选择"))).toBe(false);
  expect(diagnostic.results.find(r=>r.roomId==="left")!.grade).toBe("完整");
});


it.each([799.9999694824219, 799.9999389648809, 800, 800.00003, 799.99, 799, 780, 750])("门洞 %s mm 按裁剪数值精度判定，保留真实窄门和原始尺寸", width => {
  const d = house(false); d.openings.between.width = width;
  const before = JSON.stringify(d), topology = passageTopology(d, regions(d));
  const reasons = topology.byRoom.get("left")!.structuralReasons;
  expect(reasons.includes("原有门洞净宽不足 800 mm，需核对结构尺寸")).toBe(width < 799.9995);
  expect(JSON.stringify(d)).toBe(before);
});
it.each([499.9999694824219, 500, 499.99])("整户门边与入户门 %s mm 使用同一数值精度", width => {
  const d = house(false); d.openings.between.width = width; d.openings.entry.width = width;
  const before = JSON.stringify(d), topology = passageTopology(d, regions(d));
  // 单独验证门图阈值，房内网格的可通行性由独立回归覆盖。
  const checks = new Map(topology.groups.map(g => [g.id, { passed: true, layoutPassed: true, passagePassed: true, reasons: [], structuralReasons: [], cells: 0 }]));
  expect(houseCirculation(d, topology, checks).passed).toBe(width > 499.9995);
  expect(JSON.stringify(d)).toBe(before);
});

it.each([[499.99,250,false],[500,250,true],[500.01,250,true],[550,250,true],
  [799.99,400,false],[800,400,true],[800.01,400,true],[850,400,true]])("入口连线按真实净宽 %s mm 验证，不额外要求网格对齐",(width,radius,passed)=>{
  const floor=union(box(1000,1000,2000,2000),box(4000,1000,2000,2000),box(2500,1000,1500,width as number));
  const grid=passageGrid(floor,[{x:1000,y:1000},{x:4000,y:1000}]),result=grid.evaluate([]).flood(radius as number);
  expect(result.indices.every(i=>i>=0&&!!result.seen[i])).toBe(passed);
  expect(grid.count).toBeLessThanOrEqual(20000);
});
it("入口连续连接不穿细洞或家具，清除家具后恢复",()=>{
  const floor=union(box(1000,1000,2000,2000),box(4000,1000,2000,2000),box(2500,1000,1500,850));
  const targets=[{x:1000,y:1000},{x:4000,y:1000}],grid=passageGrid(floor,targets);
  const connected=(result:ReturnType<ReturnType<typeof grid.evaluate>["flood"]>)=>result.indices.every(i=>i>=0&&!!result.seen[i]);
  expect(connected(grid.evaluate([]).flood(400))).toBe(true);
  expect(connected(grid.evaluate([{...barrier,x:2500,y:1000,width:2,depth:900,rotation:0}]).flood(400))).toBe(false);
  expect(connected(passageGrid(difference(floor,box(2500,1000,2,900)),targets).evaluate([]).flood(400))).toBe(false);
  expect(connected(grid.evaluate([]).flood(400))).toBe(true);
  const reserve=grid.reserve();expect(reserve.length).toBeGreaterThan(0);
  expect(reserve).toEqual(grid.reserve());expect(reserve.every(p=>area(difference(p,floor))<=1)).toBe(true);
});
it.each([799,801])("旋转 37 度的窄通道 %s mm 仍按连续净空判断",width=>{
  const angle=37*Math.PI/180,rotate=(x:number,y:number)=>({x:x*Math.cos(angle)-y*Math.sin(angle),y:x*Math.sin(angle)+y*Math.cos(angle)});
  const floor=union(box(1000,1000,2000,2000),box(4000,1000,2000,2000),box(2500,1000,1500,width))
    .map(rings=>rings.map(ring=>ring.map(([x,y])=>{const p=rotate(x,y);return [p.x,p.y] as [number,number];})));
  const r=passageGrid(floor,[rotate(1000,1000),rotate(4000,1000)]).evaluate([]).flood(400);
  expect(r.indices.every(i=>i>=0&&!!r.seen[i])).toBe(width>=800);
});

it("卫生间常规 700 mm 门只归属卫生间，不让客厅整组带结构问题", () => {
  const d = house(false); d.rooms.right.type = "bathroom"; d.rooms.right.name = "卫生间"; d.openings.between.width = 700;
  const topology = passageTopology(d, regions(d));
  expect(topology.byRoom.get("left")!.structuralReasons).not.toContain("原有门洞净宽不足 800 mm，需核对结构尺寸");
  expect(topology.byRoom.get("right")!.structuralReasons).not.toContain("原有门洞净宽不足 800 mm，需核对结构尺寸");
  const result = analyzeCirculation(d);
  expect(result.checks.get(topology.byRoom.get("left")!.id)!.structuralReasons).toEqual([]);
  expect(result.house.unreachableRooms).toEqual([]);
});
it("公共区域之间的窄门仍按结构问题提示（多门一侧）", () => {
  const d = house(false); d.openings.between.width = 700;
  const topology = passageTopology(d, regions(d));
  expect(topology.byRoom.get("left")!.structuralReasons).toContain("原有门洞净宽不足 800 mm，需核对结构尺寸");
  d.rooms.right.type = "bedroom"; d.rooms.left.type = "bathroom";
  // 私密一侧（此处为左侧多门房间）才承担窄门提示。
  expect(passageTopology(d, regions(d)).byRoom.get("left")!.structuralReasons).toContain("原有门洞净宽不足 800 mm，需核对结构尺寸");
});
it.each([[-50, true, true], [-200, true, true], [0, true, false], [-250, false, false]])("下沉 %s mm 的房间按门槛容差判断入口并单独提示", (level, reachable, noted) => {
  const d = house(false); d.rooms.right.type = "bathroom"; d.rooms.right.name = "卫生间"; d.rooms.right.floorElevation = level as number;
  const before = JSON.stringify(d), result = analyzeCirculation(d);
  expect(result.house.unreachableRooms.includes("right")).toBe(!reachable);
  expect(result.house.notes.some(v => v.startsWith("卫生间：门洞下沿高出地面"))).toBe(noted);
  expect(layoutDiagnostics(d).issues.some(v => v.includes("已按可通行入口处理"))).toBe(noted);
  expect(importNotes(layoutDiagnostics(d).issues, regions(d)).some(v => v.includes("已按可通行入口处理"))).toBe(false);
  expect(JSON.stringify(d)).toBe(before);
});
