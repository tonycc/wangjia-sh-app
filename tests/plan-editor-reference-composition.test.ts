import { expect, it } from "vitest";
import { emptyDocument, type Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { box, area, contains } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { placementChecker, clearUsageAlternatives, local, doorZones } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
import { groupCirculation } from "../miniprogram/pkg-design/lib/plan-editor/core/circulation";
import { layoutDiagnostics } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
import { roomRequirements } from "../miniprogram/pkg-design/lib/plan-editor/core/room-requirements";
import { improveBathroom } from "../miniprogram/pkg-design/lib/plan-editor/core/bathroom-composition";
const { readFileSync } = require("node:fs") as { readFileSync: (file:string, encoding:string)=>string };

it.each([0,37,90,180,270])("双人床旋转 %s 度后仍须有一条完整的可达长边，不能由家具冒充贴墙",rotation=>{
  const d=emptyDocument("bed-clearance","snapshot","床位回归"),radians=rotation*Math.PI/180;
  const rotate=(x:number,y:number)=>({x:2000+(x-2000)*Math.cos(radians)-(y-2000)*Math.sin(radians),y:2000+(x-2000)*Math.sin(radians)+(y-2000)*Math.cos(radians)});
  const r={id:"r",room:{type:"bedroom",name:"卧室",anchor:{x:2000,y:2000},floorMaterialId:"floor-wood-1",floorElevation:0,ceilingHeight:2800},polygon:box(2000,2000,4000,4000,rotation)};
  const p=rotate(910,2000),bed=furniture("bed",[1800,2000,900],p.x,p.y,rotation),check=placementChecker(d,r,[]);
  expect(check(bed,[])).toBe(true);expect(clearUsageAlternatives(bed,r.polygon,[])).toHaveLength(1);
  const q=local(bed,1200,250),blocker=furniture("coffee-table",[400,800,450],q.x,q.y,rotation);
  expect(check(bed,[blocker])).toBe(false);expect(check(blocker,[bed])).toBe(false);
  const evaluator=groupCirculation({id:"r",rooms:[r],polygon:r.polygon,targets:[rotate(3100,2000)],doors:[],portals:[],structuralReasons:[]});
  expect(evaluator.evaluate([bed]).layoutPassed).toBe(true);
  expect(evaluator.evaluate([bed,blocker]).layoutPassed).toBe(false);
  const floating=rotate(1200,2000),notAgainstWall={...bed,...floating};
  // 300 mm 夹缝既不能当完整通道，也不能声称贴墙而忽略。
  expect(check(notAgainstWall,[])).toBe(false);
  const centered=furniture("bed",[1800,2000,900],2000,2000,rotation),f=local(centered,1200,250);
  expect(check(centered,[furniture("coffee-table",[400,800,450],f.x,f.y,rotation)])).toBe(false);
});

it("参考户型：三卧优先双人床，主卧与小卧室床头靠门对面墙，右卧床头转向下侧",()=>{
  const input=JSON.parse(readFileSync("tests/fixtures/plan-editor-functional-comparison.json","utf8")) as Document;
  const snapshot=JSON.stringify(input),result=defaultLayout(input),rs=regions(result.document);
  const items=(r:typeof rs[number])=>Object.values(result.document.furniture).filter(f=>contains(r.polygon,f));
  const bedrooms=rs.filter(r=>r.room.type==="bedroom").sort((a,b)=>area(a.polygon)-area(b.polygon));
  expect(bedrooms).toHaveLength(3);
  for(const r of bedrooms){
    const list=items(r),check=placementChecker(result.document,r,doorZones(result.document));
    expect(list.find(f=>f.categoryId==="bed")!.width).toBeGreaterThanOrEqual(1500);
    expect(list.some(f=>f.categoryId==="wardrobe")).toBe(true);
    for(const f of list)expect(check(f,list.filter(o=>o!==f))).toBe(true);
    expect(result.results.find(v=>v.roomId===r.id)!.circulation.passed).toBe(true);
  }
  // 主卧按标准朝向：床头靠门对面墙，门在床尾斜侧（2026-10-11 确认床朝向优先级）。
  expect(items(bedrooms[2]).find(f=>f.categoryId==="bed")).toMatchObject({width:1800,rotation:270});
  expect(items(bedrooms[1]).find(f=>f.categoryId==="bed")).toMatchObject({width:1500,rotation:0});
  // 7.4 m² 小卧室：能配床头柜的 1500 床位只有床头靠门墙一种，朝向优先，改为床头靠门对面墙的 1800 床，不配床头柜。
  expect(items(bedrooms[0]).find(f=>f.categoryId==="bed")).toMatchObject({width:1800,rotation:270});
  expect(items(bedrooms[0]).filter(f=>f.categoryId==="nightstand")).toHaveLength(0);
  for(const r of rs.filter(r=>r.room.type==="bathroom")){
    const list=items(r),toilet=list.find(f=>f.categoryId==="toilet")!,basin=list.find(f=>f.categoryId==="washbasin")!;
    expect(toilet.x).toBeLessThan(basin.x);
    expect(toilet.rotation).toBe(180);
    {
      expect(basin.rotation).toBe(toilet.rotation);
      expect(list.some(f=>f.categoryId==="shower")).toBe(true);
      expect(Math.abs((toilet.y+toilet.depth/2)-(basin.y+basin.depth/2))).toBeLessThan(1);
    }
    expect(roomRequirements(result.document,r,list).missing).toEqual([]);
    expect(result.results.find(v=>v.roomId===r.id)!.circulation.passed).toBe(true);
  }
  expect(JSON.stringify(input)).toBe(snapshot);expect(defaultLayout(input)).toEqual(result);
  const reopened=JSON.parse(JSON.stringify(result.document));expect(defaultLayout(reopened).document).toEqual(result.document);
  const diagnostics=layoutDiagnostics(reopened);
  for(const r of rs.filter(r=>["bedroom","bathroom"].includes(r.room.type)))expect(diagnostics.results.find(v=>v.roomId===r.id)!.grade).toBe(result.results.find(v=>v.roomId===r.id)!.grade);
  expect(result.results.every(r=>r.checks<=5000&&r.combinations<=16)).toBe(true);
});

it("卫浴改善失败或配额耗尽必须保留原合格组合，不能丢核心件",()=>{
  const d=JSON.parse(readFileSync("tests/fixtures/plan-editor-functional-comparison.json","utf8")) as Document;
  const generated=defaultLayout(d),r=regions(generated.document).find(r=>r.room.type==="bathroom")!;
  const base=Object.values(generated.document.furniture).filter(f=>contains(r.polygon,f)),snapshot=JSON.stringify(base);
  const check=placementChecker(d,r,doorZones(d));let calls=0;
  expect(improveBathroom(d,r,base,check,()=>{calls++;return false;},items=>items===base?-100:1,()=>true)).toBe(base);
  expect(calls).toBeLessThanOrEqual(8);
  expect(improveBathroom(d,r,base,check,()=>true,()=>1,()=>false)).toBe(base);
  expect(JSON.stringify(base)).toBe(snapshot);
});


it("标准三件齐全时不为并排缩小淋浴，也不消耗补位检查",()=>{
  const d=emptyDocument("bathroom-complete","snapshot","完整卫浴"),r={id:"r",room:{type:"bathroom",name:"卫生间",anchor:{x:2000,y:2000},floorMaterialId:"floor-wood-1",floorElevation:0,ceilingHeight:2800},polygon:box(2000,2000,4000,4000,0)};
  const base=[furniture("toilet",[700,800,800],500,3500,180),furniture("washbasin",[800,500,850],3500,2500,90),furniture("shower",[900,900,2100],500,500,0)];
  let calls=0;
  expect(improveBathroom(d,r,base,()=>{calls++;return true;},()=>true,()=>0,()=>true)).toBe(base);
  expect(calls).toBe(0);
});
