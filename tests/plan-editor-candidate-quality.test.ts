import { describe, expect, it } from "vitest";
const { readFileSync } = require("node:fs") as { readFileSync: (path:string, encoding:string)=>string };
import type { components } from "@tonycc/api-client";
import { emptyDocument, type Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { wallCandidates, diningCandidates, sofaCandidates, oppositeTV, furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { roomOptions } from "../miniprogram/pkg-design/lib/plan-editor/core/room-options";
import { placementChecker, doorZones, doorApproaches } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
import { regions, type Region } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { box, contains } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { importStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/import";
import { layoutDiagnostics } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
function room(type = "living_dining", width = 8000, depth = 6000): Document {
  const d = emptyDocument("layout-regression", "00000000-0000-4000-8000-000000000001", "布局回归");
  [[0, 0], [width, 0], [width, depth], [0, depth]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y }; d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "unknown" };
  });
  d.rooms.r = { type, name: "测试房间", anchor: { x: width / 2, y: depth / 2 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.openings.d = { wallId: "w0", offset: 1100, width: 900, kind: "opening", sill: 0, head: 2100 };
  return d;
}

function sample(id:string) {
  const raw=JSON.parse(readFileSync(`tests/fixtures/plan-editor-real/${id}.json`,"utf8"));
  return importStructure(raw as components["schemas"]["StructureSnapshot"],id,id).document;
}
describe("真实墙段和功能组候选覆盖",()=>{
  it("跨房间长墙按本房间墙面取居中点，不因已有一个合法端点跳过",()=>{
    const d=room("bedroom",12000,4500);delete d.openings.d;
    const r:Region={id:"r",room:d.rooms.r,polygon:box(2000,2250,3800,4300)};
    const candidates=wallCandidates(d,r,"bed",60);
    expect(candidates.some(c=>c.wallId==="w0"&&Math.abs(c.item.x-2000)<1&&c.item.rotation===0)).toBe(true);
    expect(candidates.length).toBeLessThanOrEqual(60);
  });
  it("餐组在中线不可用时仍覆盖侧边，最多保留四个合法位置",()=>{
    const d=room("dining",6000,6000),r=regions(d)[0];
    const candidates=diningCandidates(d,[r],r,[{center:{x:3000,y:3000},width:5000,depth:5000,rotation:0}],f=>f.y<2100);
    expect(candidates.length).toBeGreaterThan(0);expect(candidates.length).toBeLessThanOrEqual(6);
    expect(candidates.every(c=>c.item.y<2100)).toBe(true);
  });
  it("真实异形卧室保留床、狭长厨房补齐灶台，生成与重载诊断一致",()=>{
    const input=sample("kujiale-4cd16cf8a880"), result=defaultLayout(input),d=result.document,rs=regions(d);
    const categories=(id:string)=>Object.values(d.furniture).filter(f=>contains(rs.find(r=>r.id===id)!.polygon,f)).map(f=>f.categoryId);
    expect(categories("room-315")).toContain("bed");expect(categories("room-313")).toContain("stove");
    expect(placementProblems(d,rs)).toEqual([]);
    expect(defaultLayout(input)).toEqual(result);
    const reopened=JSON.parse(JSON.stringify(d));expect(defaultLayout(reopened).document).toEqual(d);
    expect(layoutDiagnostics(reopened).results.map(r=>[r.roomId,r.grade])).toEqual(result.results.map(r=>[r.roomId,r.grade]));
    expect(result.results.every(r=>r.checks<=5000&&r.combinations<=16)).toBe(true);
  },20_000);
  it("真实多门卧室在无法完整布置时优先保留去阳台的通路",()=>{
    const result=defaultLayout(sample("kujiale-c767c7e2b8e0"));
    expect(result.house.passed).toBe(true);
    expect(result.house.unreachableRooms).not.toContain("room-101");
    expect(result.results.find(r=>r.roomId==="room-100")!.circulation.passagePassed).toBe(true);
    expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  });
  it("真实客餐厅餐桌阻断共享通路时保留完整对向会客组",()=>{
    const result=defaultLayout(sample("kujiale-feb996a6f4ce")),r=regions(result.document).find(r=>r.id==="room-57")!;
    const categories=Object.values(result.document.furniture).filter(f=>contains(r.polygon,f)).map(f=>f.categoryId);
    expect(categories).toEqual(expect.arrayContaining(["sofa","coffee-table","tv-cabinet"]));
    expect(result.results.find(v=>v.roomId===r.id)!.circulation.layoutPassed).toBe(true);
    expect(result.house.passed).toBe(true);
    expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  });
});

it("前八个大衣柜不能排除后续的小标准档",()=>{
  const bed={item:furniture("bed",[1800,2000,900],2000,2000,0),tier:0,score:10,wallId:"bed-wall"};
  const wardrobes=Array.from({length:9},(_,i)=>({item:furniture("wardrobe",[2400,600,2200],i*100,4000,0),tier:0,score:10-i,wallId:"cabinet-wall"}));
  wardrobes.push({item:furniture("wardrobe",[1200,600,2200],5000,4000,0),tier:2,score:0,wallId:"cabinet-wall"});
  const options=roomOptions([[bed],wardrobes],()=>true,undefined,f=>f.categoryId==="wardrobe"&&f.width>1200?1:0);
  expect(options.length).toBeLessThanOrEqual(16);
  expect(options[0].items.some(f=>f.categoryId==="wardrobe"&&f.width===1200)).toBe(true);
});
it.each([false,true])("靠边单人床预留使用空间，墙的端点反向=%s",reverse=>{
  const d=room("bedroom",1800,4500);delete d.openings.d;
  if(reverse)for(const w of Object.values(d.walls)){const a=w.a;w.a=w.b;w.b=a;}
  const r=regions(d)[0],accept=placementChecker(d,r,[]);
  const beds=wallCandidates(d,r,"bed",60).filter(c=>c.item.width===900&&c.wallId==="w0"&&accept(c.item,[]));
  expect(beds.length).toBeGreaterThan(0);
});
it("相对墙开口错位时，从窄电视墙反推沙发位置组成完整会客组",()=>{
  const d=room("living",6000,4000);d.openings.d.offset=700;
  d.openings.left={wallId:"w2",offset:750,width:1500,kind:"window",sill:0,head:2400};
  d.openings.right={wallId:"w2",offset:4500,width:3000,kind:"window",sill:0,head:2400};
  d.openings.side1={wallId:"w1",offset:2000,width:4000,kind:"window",sill:0,head:2400};
  d.openings.side2={...d.openings.side1,wallId:"w3"};
  const r=regions(d)[0],accept=placementChecker(d,r,doorZones(d));
  expect(sofaCandidates(d,r,accept).length).toBeLessThanOrEqual(60);
  const result=defaultLayout(d);
  expect(Object.values(result.document.furniture).map(f=>f.categoryId)).toEqual(expect.arrayContaining(["sofa","coffee-table","tv-cabinet"]));
  expect(result.results[0].grade).not.toBe("需调整");
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
});

it("餐组本体放入主区域后，使用区可共享主区域外的通路空间",()=>{
  const d=room("dining",6000,6000),r=regions(d)[0],check=placementChecker(d,r,doorZones(d));
  const candidates=diningCandidates(d,[r],r,[{center:{x:3000,y:3000},width:2000,depth:2200,rotation:0}],f=>check(f,[]));
  expect(candidates.length).toBeGreaterThan(0);expect(candidates.length).toBeLessThanOrEqual(6);
  expect(candidates.every(c=>check(c.item,[]))).toBe(true);
});

it("默认餐区保持四座容量，不用双座代替核心功能通过验收",()=>{
  const d=room("dining",1700,4500),r=regions(d)[0],check=placementChecker(d,r,doorZones(d));
  const candidates=diningCandidates(d,[r],r,[{center:{x:850,y:3000},width:1500,depth:2600,rotation:0}],f=>check(f,[]));
  expect(candidates).toEqual([]);
  expect(defaultLayout(d).results[0].grade).toBe("需调整");
  const large=room("dining",6000,6000),lr=regions(large)[0];
  const standard=diningCandidates(large,[lr],lr,[{center:{x:3000,y:3000},width:5000,depth:5000,rotation:0}]);
  expect(standard.length).toBeGreaterThan(0);expect(standard.every(c=>c.item.width===1600&&c.tier===0)).toBe(true);
});

it("整门宽净空下靠墙候选不可用时，仍尝试主区域独立摆放",()=>{
  const d=sample("kujiale-0caac021f49a"),r=regions(d).find(r=>r.id==="room-131")!,check=placementChecker(d,r,doorApproaches(d));
  const wall=wallCandidates(d,r,"washing-machine",40,undefined,doorApproaches(d),0);
  expect(wall.length).toBeGreaterThan(0);expect(wall.every(c=>!check(c.item,[]))).toBe(true);
  const fallback=wallCandidates(d,r,"washing-machine",40,f=>check(f,[]),doorApproaches(d),0);
  expect(fallback.some(c=>check(c.item,[]))).toBe(true);expect(fallback.length).toBeLessThanOrEqual(40);
  const result=defaultLayout(d),generated=regions(result.document).find(v=>v.id===r.id)!;
  expect(Object.values(result.document.furniture).filter(f=>contains(generated.polygon,f)).some(f=>f.categoryId==="washing-machine")).toBe(true);
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  expect(defaultLayout(JSON.parse(JSON.stringify(result.document))).document).toEqual(result.document);
});

it("紧凑卧室床柜只能二选一时优先保留睡眠功能",()=>{
  const d=sample("kujiale-feb996a6f4ce"),result=defaultLayout(d),r=regions(result.document).find(r=>r.id==="room-59")!;
  const items=Object.values(result.document.furniture).filter(f=>contains(r.polygon,f));
  expect(items.some(f=>f.categoryId==="bed")).toBe(true);
  expect(result.results.find(v=>v.roomId===r.id)!.circulation.layoutPassed).toBe(true);
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
});

it("餐区先校验几何再合并邻近位置，非法点不能挤掉相距 200 mm 的合法点",()=>{
  const d=room("dining",6000,4800),r=regions(d)[0],check=placementChecker(d,r,doorZones(d));
  const obstacle=furniture("coffee-table",[1100,600,450],3000,1200,0);
  const candidates=diningCandidates(d,[r],r,[{center:{x:3000,y:3000},width:1600,depth:3200,rotation:0}],f=>check(f,[obstacle]));
  expect(candidates.length).toBeGreaterThan(0);
  expect(candidates.some(c=>c.item.y===3100)).toBe(true);
  expect(candidates.every(c=>check(c.item,[obstacle]))).toBe(true);
  expect(candidates.length).toBeLessThanOrEqual(6);
});

it.each([
  { floor: 0, bottom: 0, sill: 900, kind: "window", allowed: true },
  { floor: 200, bottom: 0, sill: 700, kind: "window", allowed: true },
  { floor: 200, bottom: 100, sill: 600, kind: "window", allowed: true },
  { floor: 200, bottom: 0, sill: 600, kind: "window", allowed: false },
  { floor: 0, bottom: 0, sill: 0, kind: "window", allowed: false },
  { floor: 0, bottom: 0, sill: 900, kind: "opening", allowed: false },
] as const)("对向电视柜按绝对窗台高度判断，不挡低窗或门洞：%j", ({floor,bottom,sill,kind,allowed}) => {
  const d=room("living",6000,4000);d.rooms.r.floorElevation=floor;d.walls.w2.bottom=bottom;
  d.openings.window={wallId:"w2",offset:3000,width:6000,kind,sill,head:2400};
  const sofa=furniture("sofa",[2400,950,850],3000,585,0),r=regions(d)[0];
  const check=placementChecker(d,r,doorZones(d));
  const candidates=oppositeTV(d,sofa,floor).filter(c=>check(c.item,[sofa]));
  expect(candidates.length>0).toBe(allowed);
  expect(candidates.every(c=>c.item.height+floor<=bottom+sill)).toBe(true);
});


it("真实浅门厅不使整户失联，修复后保留完整客餐厅和原样重开",()=>{
  const input=sample("kujiale-08bc5d98f112"),result=defaultLayout(input);
  expect(result.house.passed).toBe(true);
  const r=regions(result.document).find(r=>r.id==="room-108")!;
  const categories=Object.values(result.document.furniture).filter(f=>contains(r.polygon,f)).map(f=>f.categoryId);
  expect(categories).toEqual(expect.arrayContaining(["dining-set","sofa","coffee-table","tv-cabinet"]));
  expect(["完整","减配"]).toContain(result.results.find(v=>v.roomId===r.id)!.grade);
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  const saved=JSON.parse(JSON.stringify(result.document));
  expect(defaultLayout(saved).document).toEqual(saved);
  expect(layoutDiagnostics(saved).house.passed).toBe(true);
});

it("开放客餐厅终检保留不同墙面和标准档，完整会客组不被相近大沙发挤掉",()=>{
  const input=sample("kujiale-813663ada415"),before=JSON.stringify(input),result=defaultLayout(input);
  const r=regions(result.document).find(r=>r.room.type==="living_dining")!;
  const categories=Object.values(result.document.furniture).filter(f=>contains(r.polygon,f)).map(f=>f.categoryId);
  expect(categories).toEqual(expect.arrayContaining(["dining-set","sofa","coffee-table","tv-cabinet"]));
  expect(result.results.find(v=>v.roomId===r.id)!.grade).toBe("减配");
  expect(result.house.passed).toBe(true);
  expect(result.results.every(r=>r.checks<=5000&&r.combinations<=16)).toBe(true);
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  expect(JSON.stringify(input)).toBe(before);
  expect(defaultLayout(result.document).document).toEqual(result.document);
});

it("对面门洞错位时，电视柜在沙发中央半宽内偏移，仍通过使用空间硬检查",()=>{
  const d=room("living",6000,4000),r=regions(d)[0];
  d.openings.opposite={wallId:"w2",offset:4000,width:900,kind:"opening",sill:0,head:2100};
  const sofa=furniture("sofa",[2400,950,850],3000,585,0),check=placementChecker(d,r,doorZones(d));
  const before=JSON.stringify(d),candidates=oppositeTV(d,sofa,0).filter(c=>check(c.item,[sofa]));
  expect(candidates.length).toBeGreaterThan(0);
  expect(candidates.every(c=>Math.abs(c.item.x-sofa.x)<=sofa.width/4&&c.item.x!==sofa.x&&c.item.rotation===180)).toBe(true);
  expect(oppositeTV(d,sofa,0).length).toBeLessThanOrEqual(8);
  expect(JSON.stringify(d)).toBe(before);
  d.openings.opposite.width=6000;d.openings.opposite.offset=3000;
  expect(oppositeTV(d,sofa,0)).toEqual([]);
});
it.each(["kujiale-4cd16cf8a880","kujiale-fec276dcb30f"])("%s 有界对向偏移恢复四座餐组，不能挤掉会客组或改写保存布局",id=>{
  const input=sample(id),result=defaultLayout(input),r=regions(result.document).find(r=>r.room.type==="living_dining")!;
  const items=Object.values(result.document.furniture).filter(f=>contains(r.polygon,f));
  expect(items.map(f=>f.categoryId)).toEqual(expect.arrayContaining(["dining-set","sofa","coffee-table","tv-cabinet"]));
  expect(items.find(f=>f.categoryId==="dining-set")!.width).toBe(1600);
  expect(result.results.find(v=>v.roomId===r.id)!.circulation.layoutPassed).toBe(true);
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  expect(defaultLayout(result.document).document).toEqual(result.document);
});

it("无可用实墙的小空间不能只试中心点，独立衣柜仍须留出完整使用面",()=>{
  const d=room("bedroom",1700,1700);delete d.openings.d;
  for(const wall of Object.values(d.walls)){wall.structure="virtual";wall.thickness=0;}
  const before=JSON.stringify(d),r=regions(d)[0],accept=placementChecker(d,r,[]);
  const candidates=wallCandidates(d,r,"wardrobe",40,f=>accept(f,[]));
  expect(candidates.some(c=>accept(c.item,[]))).toBe(true);
  expect(candidates.length).toBeLessThanOrEqual(40);
  expect(candidates.every(c=>c.item.width===1200&&c.item.depth===600)).toBe(true);
  expect(JSON.stringify(d)).toBe(before);
});
it("真实开放厨房户型补回卧室衣柜，通路和已保存摆放不变",()=>{
  const input=sample("kujiale-feb996a6f4ce"),result=defaultLayout(input),r=regions(result.document).find(r=>r.id==="room-59")!;
  const items=Object.values(result.document.furniture).filter(f=>contains(r.polygon,f));
  expect(items.map(f=>f.categoryId)).toEqual(expect.arrayContaining(["bed","wardrobe"]));
  // 衣柜按墙段可用长度加宽后不再使用较小标准档，等级由「减配」提升为「完整」。
  expect(items.find(f=>f.categoryId==="wardrobe")!.width).toBeGreaterThan(1200);
  expect(result.results.find(v=>v.roomId===r.id)!.grade).toBe("完整");
  expect(result.house.passed).toBe(true);
  expect(defaultLayout(input)).toEqual(result);
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  expect(defaultLayout(JSON.parse(JSON.stringify(result.document))).document).toEqual(result.document);
});


it("卧室先缩衣柜再缩床，真实次卧升级双人床且不改写历史保存",()=>{
  const input=sample("kujiale-08bc5d98f112"),before=JSON.stringify(input),result=defaultLayout(input);
  const r=regions(result.document).find(r=>r.id==="room-107")!;
  const items=Object.values(result.document.furniture).filter(f=>contains(r.polygon,f));
  expect(items.find(f=>f.categoryId==="bed")).toMatchObject({width:1800,depth:2000});
  // 衣柜先取标准档，再按所在墙段的剩余长度加宽（100 mm 取整）。
  expect(items.find(f=>f.categoryId==="wardrobe")).toMatchObject({depth:600});
  expect(items.find(f=>f.categoryId==="wardrobe")!.width).toBeGreaterThanOrEqual(1800);
  expect(result.results.find(v=>v.roomId===r.id)!.circulation.layoutPassed).toBe(true);
  expect(result.house.passed).toBe(true);
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  expect(result.results.every(v=>v.checks<=5000&&v.combinations<=16)).toBe(true);
  expect(JSON.stringify(input)).toBe(before);
  expect(defaultLayout(input)).toEqual(result);
  const saved=JSON.parse(JSON.stringify(result.document));
  expect(defaultLayout(saved).document).toEqual(saved);
  // 用户已保存的小床不得因默认规格优先级变化而被替换。
  const bed=Object.values(saved.furniture as Document["furniture"]).find(f=>f.categoryId==="bed"&&contains(r.polygon,f))!;
  bed.width=900;
  expect(defaultLayout(saved).document).toEqual(saved);
});


it.each([
  ["kujiale-f872d2563a15","room-96",1500],
  ["kujiale-0caac021f49a","room-133",1800],
  ["kujiale-d961ad38fe0d","room-132",1800],
] as const)("%s 衣柜组合分散保留，不能把可用大床挤出终检",(id,roomId,width)=>{
  const input=sample(id),result=defaultLayout(input),r=regions(result.document).find(v=>v.id===roomId)!;
  const items=Object.values(result.document.furniture).filter(f=>contains(r.polygon,f));
  expect(items.find(f=>f.categoryId==="bed")).toMatchObject({width,depth:2000});
  expect(items.some(f=>f.categoryId==="wardrobe")).toBe(true);
  expect(result.results.find(v=>v.roomId===roomId)!.circulation.layoutPassed).toBe(true);
  expect(result.house.passed).toBe(true);
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  expect(result.results.every(v=>v.checks<=5000&&v.combinations<=16)).toBe(true);
  expect(defaultLayout(input)).toEqual(result);
  expect(defaultLayout(JSON.parse(JSON.stringify(result.document))).document).toEqual(result.document);
});


it("推拉门阳台家具齐全但通路失败时，剩余配额仍可改放合法位置",()=>{
  const input=sample("kujiale-250c13a82903"),result=defaultLayout(input);
  const room=result.results.find(r=>r.roomId==="room-124")!;
  expect(room.grade).toBe("完整");expect(room.circulation.layoutPassed).toBe(true);
  const region=regions(result.document).find(r=>r.id==="room-124")!;
  const cats=Object.values(result.document.furniture).filter(f=>contains(region.polygon,f)).map(f=>f.categoryId);
  expect(cats).toEqual(expect.arrayContaining(["washing-machine"]));
  expect(cats.filter(c=>c==="washing-machine")).toHaveLength(1);
  expect(result.results.every(r=>r.combinations<=16&&r.checks<=5000)).toBe(true);
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  expect(defaultLayout(input)).toEqual(result);
  expect(defaultLayout(JSON.parse(JSON.stringify(result.document))).document).toEqual(result.document);
});

it("真实推拉门卫浴为回退保留预算，补齐合法的马桶洗手台淋浴组合",()=>{
  const input=sample("kujiale-20d664ef6d86"),result=defaultLayout(input),rs=regions(result.document),r=rs.find(r=>r.id==="room-124")!;
  const items=Object.values(result.document.furniture).filter(f=>contains(r.polygon,f));
  expect(items.map(f=>f.categoryId)).toEqual(expect.arrayContaining(["toilet","washbasin","shower"]));
  expect(items.find(f=>f.categoryId==="shower")).toMatchObject({width:900,depth:900});
  expect(result.results.find(v=>v.roomId===r.id)).toMatchObject({grade:"完整",reasons:[],circulation:{passed:true}});
  expect(result.house.passed).toBe(true);expect(placementProblems(result.document,rs)).toEqual([]);
  expect(result.results.every(v=>v.checks<=5000&&v.combinations<=16)).toBe(true);
  expect(defaultLayout(input)).toEqual(result);
  const reopened=JSON.parse(JSON.stringify(result.document));expect(defaultLayout(reopened).document).toEqual(result.document);
  expect(layoutDiagnostics(reopened).results.map(v=>[v.roomId,v.grade])).toEqual(result.results.map(v=>[v.roomId,v.grade]));
});

it("常规穿行次卧按卧室 600 mm 门间通路放下 1500 床，保留标准衣柜",()=>{
  const input=sample("kujiale-250c13a82903"),result=defaultLayout(input),r=regions(result.document).find(r=>r.id==="room-127")!;
  const items=Object.values(result.document.furniture).filter(f=>contains(r.polygon,f));
  // 2026-10-11 卧室门间通路由 800 mm 放宽到 600 mm，原 900 单人床升为 1500 床。
  expect(items.find(f=>f.categoryId==="bed")).toMatchObject({width:1500,depth:2000});
  expect(items.find(f=>f.categoryId==="wardrobe")).toMatchObject({width:1200,depth:600});
  expect(result.results.find(v=>v.roomId===r.id)).toMatchObject({grade:"减配",reasons:["部分家具已使用较小标准规格"],circulation:{passed:true}});
  expect(result.house.passed).toBe(true);expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  expect(result.results.every(v=>v.checks<=5000&&v.combinations<=16)).toBe(true);
  expect(defaultLayout(input)).toEqual(result);
  const restored=JSON.parse(JSON.stringify(result.document));expect(defaultLayout(restored).document).toEqual(result.document);
  expect(layoutDiagnostics(restored).results.map(v=>[v.roomId,v.grade])).toEqual(result.results.map(v=>[v.roomId,v.grade]));
});
