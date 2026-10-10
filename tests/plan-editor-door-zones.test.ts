import { expect, it } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { doorZones } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
import { bounds, contains } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
import { importStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/import";
import { layoutDiagnostics } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
const {readFileSync}=require("node:fs") as {readFileSync:(file:string,encoding:string)=>string};
function balcony() {
  const d=emptyDocument("balcony","00000000-0000-4000-8000-000000000001","推拉门阳台");
  [[0,0],[3300,0],[3300,1100],[0,1100]].forEach(([x,y],i)=>{d.nodes['n'+i]={x,y};d.walls['w'+i]={a:'n'+i,b:'n'+((i+1)%4),thickness:200,bottom:0,top:2800,structure:'partition'};});
  d.rooms.r={type:'balcony',name:'阳台',anchor:{x:1650,y:550},floorMaterialId:'floor-wood-1',floorElevation:0,ceilingHeight:2800};
  d.openings.d={kind:'sliding_door',wallId:'w0',offset:1650,width:2700,sill:0,head:2200};
  return d;
}
it("宽推拉门保留中央 800 mm 通行区，不生成整门宽的平开扇禁区",()=>{
  const d=balcony(),b=bounds(doorZones(d)[0]);
  expect(b.maxX-b.minX).toBe(800);expect(b.maxY-b.minY).toBe(2000);
  expect(contains(doorZones(d)[0],{x:1650,y:500})).toBe(true);
  expect(contains(doorZones(d)[0],{x:450,y:500})).toBe(false);
  d.openings.d.kind='swing_door';expect(bounds(doorZones(d)[0]).maxX-bounds(doorZones(d)[0]).minX).toBe(2700);
  d.openings.d.kind='opening';expect(bounds(doorZones(d)[0]).maxX-bounds(doorZones(d)[0]).minX).toBe(2700);
});
it("穿行阳台的窄推拉门不会缩小 800 mm 禁区或消除净宽诊断",()=>{
  const d=balcony();d.openings.d.width=700;d.openings.exit={...d.openings.d,wallId:"w2",width:900};
  const b=bounds(doorZones(d)[0]);expect(b.maxX-b.minX).toBe(800);
  expect(defaultLayout(d).results[0].reasons.some(r=>r.includes('净宽不足 800'))).toBe(true);
});
it("推拉门旁可放标准洗衣机，通路、检查次数和原样重开都达标",()=>{
  const d=balcony(),before=JSON.stringify(d),result=defaultLayout(d),items=Object.values(result.document.furniture);
  expect(items.map(f=>f.categoryId)).toEqual(expect.arrayContaining(['washing-machine']));
  expect(items.filter(f=>f.categoryId==='washing-machine')).toHaveLength(1);
  expect(items.find(f=>f.categoryId==='washing-machine')).toMatchObject({categoryId:'washing-machine',width:600,depth:650});
  expect(result.results[0].grade).toBe('完整');expect(result.house.passed).toBe(true);
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  expect(defaultLayout(JSON.parse(JSON.stringify(result.document))).document).toEqual(result.document);
  expect(layoutDiagnostics(result.document).results[0].grade).toBe('完整');
  expect(result.results[0].checks).toBeLessThanOrEqual(5000);expect(result.results[0].combinations).toBeLessThanOrEqual(16);
  expect(JSON.stringify(d)).toBe(before);
  const washerId=Object.keys(result.document.furniture).find(id=>result.document.furniture[id].categoryId==='washing-machine')!;
  result.document.furniture[washerId]={...result.document.furniture[washerId],x:1650,y:550};
  expect(placementProblems(result.document,regions(result.document)).length).toBeGreaterThan(0);
});
it.each(['kujiale-4cd16cf8a880','kujiale-0caac021f49a','kujiale-e10ffcbb1fc2','kujiale-c09246f91ec1','kujiale-867eb7791007','kujiale-935580daff9b','kujiale-feb996a6f4ce','kujiale-08bc5d98f112'])("真实样本 %s 恢复洗衣机且通路保持通过",id=>{
  const input=importStructure(JSON.parse(readFileSync(`tests/fixtures/plan-editor-real/${id}.json`,'utf8')),id,id).document;
  const result=defaultLayout(input);
  expect(Object.values(result.document.furniture).some(f=>f.categoryId==='washing-machine')).toBe(true);
  expect(result.house.passed).toBe(true);expect(placementProblems(result.document,regions(result.document))).toEqual([]);
  expect(result.results.every(r=>r.checks<=5000&&r.combinations<=16)).toBe(true);
});
it.each([
  ['kujiale-ba51ae597dcd','room-67',['bed','wardrobe']],
  ['kujiale-55adf2e971e2','room-168',['sofa','coffee-table','dining-set']],
  ['kujiale-fa6616f240ba','room-109',['sofa','coffee-table']],
] as const)("扩大候选后仍保留 %s 的既有核心组合",(id,roomId,categories)=>{
  const input=importStructure(JSON.parse(readFileSync(`tests/fixtures/plan-editor-real/${id}.json`,'utf8')),id,id).document;
  const result=defaultLayout(input),r=regions(result.document).find(r=>r.id===roomId)!;
  expect(Object.values(result.document.furniture).filter(f=>contains(r.polygon,f)).map(f=>f.categoryId)).toEqual(expect.arrayContaining([...categories]));
});
