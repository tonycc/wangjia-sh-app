import { expect, it } from "vitest";
import type { Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { regions, furnitureSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { area, contains, intersection } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { doorZones, footprint, usage, placementChecker, clearUsageAlternatives } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
import { isOpenShower, OPEN_SHOWER_PRESET, OPEN_SHOWER_NOTE } from "../miniprogram/pkg-design/lib/plan-editor/core/shower";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
import { createCirculation } from "../miniprogram/pkg-design/lib/plan-editor/core/circulation";
import { layoutDiagnostics } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
import { furnitureShapes } from "../miniprogram/pkg-design/lib/plan-editor/view2d/furniture-shapes";
import { EditorStore } from "../miniprogram/pkg-design/lib/plan-editor/core/store";
const {readFileSync}=require("node:fs") as {readFileSync:(path:string,encoding:string)=>string};
const generated=defaultLayout(JSON.parse(readFileSync("tests/fixtures/plan-editor-functional-comparison.json","utf8")) as Document);
const d=generated.document,r=regions(d).find(r=>r.id==="room-226")!,entries=Object.entries(d.furniture).filter(([,f])=>contains(r.polygon,f));
const [id,open]=entries.find(([,f])=>isOpenShower(f))!,items=entries.map(([,f])=>f),others=items.filter(f=>f!==open);

it("开放湿区只共享使用面和门前地面，仍保持标准占地且不重叠实体",()=>{
  expect(open).toMatchObject({width:900,depth:900,presetId:OPEN_SHOWER_PRESET});
  expect(doorZones(d).some(z=>area(intersection(z,footprint(open)))>1)).toBe(true);
  expect(others.some(f=>usage(f).some(z=>area(intersection(z,footprint(open)))>1))).toBe(true);
  for(const f of others){
    expect(area(intersection(footprint(f),footprint(open)))).toBeLessThanOrEqual(1);
    expect(clearUsageAlternatives(f,r.polygon,items.filter(o=>o!==f))).not.toEqual([]);
  }
  const check=placementChecker(d,r,doorZones(d));
  for(const f of items)expect(check(f,items.filter(o=>o!==f))).toBe(true);
  expect(placementProblems(d,regions(d))).toEqual([]);
  expect(generated.house.passed).toBe(true);
  expect(layoutDiagnostics(d).results.find(v=>v.roomId===r.id)!.reasons).toContain(OPEN_SHOWER_NOTE);
});

it("同位置切回独立淋浴房后恢复实体和门区检查，通路缓存不得混用款式",()=>{
  const closed={...open,presetId:"shower-1"},check=placementChecker(d,r,doorZones(d)),evaluate=createCirculation(d,r);
  expect(check(closed,others)).toBe(false);
  expect(evaluate(items).passed).toBe(true);
  expect(evaluate([...others,closed]).layoutPassed).toBe(false);
  expect(evaluate(items).passed).toBe(true);
  const changed={...d,furniture:{...d.furniture,[id]:closed}};
  expect(placementProblems(changed,regions(changed)).some(p=>p.id===id&&p.message.includes("门口"))).toBe(true);
  expect(layoutDiagnostics(changed).results.find(v=>v.roomId===r.id)!.grade).toBe("需调整");
});

it("开放湿区不可跨墙、压住台盆或放到其它用途房间，伪造其它类别的款式没有豁免",()=>{
  const check=placementChecker(d,r,doorZones(d)),basin=others.find(f=>f.categoryId==="washbasin")!;
  const overlap={...open,x:basin.x,y:basin.y};
  expect(check(overlap,others)).toBe(false);
  const changed={...d,furniture:{...d.furniture,[id]:overlap}};
  expect(placementProblems(changed,regions(changed)).some(p=>p.id===id&&p.message.includes("重叠"))).toBe(true);
  expect(check({...open,x:open.x+10000},others)).toBe(false);
  expect(check({...open,categoryId:"wardrobe"},others)).toBe(false);
  const nonBath={...r,room:{...r.room,type:"bedroom"}};
  expect(placementChecker(d,nonBath,doorZones(d))(open,others)).toBe(false);
  const movedRoom={...d,rooms:{...d.rooms,[r.id]:nonBath.room}};
  expect(placementProblems(movedRoom,regions(movedRoom)).some(p=>p.id===id&&p.message.includes("须位于卫生间"))).toBe(true);
});

it("款式、旋转、撤销及重载保留湿区语义，已有方案不会自动改写",()=>{
  const store=new EditorStore(d),before=JSON.stringify(d);
  store.changePreset(id,"shower-1");
  expect(isOpenShower(store.document.furniture[id])).toBe(false);
  store.undo();expect(isOpenShower(store.document.furniture[id])).toBe(true);
  store.rotate(id,180);expect(isOpenShower(store.document.furniture[id])).toBe(true);store.undo();
  const reopened=JSON.parse(JSON.stringify(store.document)) as Document;
  expect(defaultLayout(reopened).document).toEqual(d);
  expect(layoutDiagnostics(reopened).results).toEqual(layoutDiagnostics(d).results);
  store.changePreset(id,"shower-2");expect(isOpenShower(store.document.furniture[id])).toBe(false);
  expect(JSON.stringify(d)).toBe(before);
});

it("2D 使用开放花洒符号，3D 只显示贴地湿区，旧款式仍为实体围挡",()=>{
  // 开放湿区只画角标与花洒，没有湿区底色和实体围挡外框。
  const solid=(f:typeof open)=>furnitureShapes(f).some(s=>s.style==="wet"||s.style==="frame"||s.style==="outline");
  expect(solid(open)).toBe(false);expect(furnitureShapes(open).some(s=>s.kind==="poly")).toBe(true);
  const surfaces=furnitureSurfaces({...d,furniture:{[id]:open}});
  expect(surfaces).toHaveLength(2);
  expect(Math.max(...surfaces.map(s=>s.top))).toBeLessThanOrEqual(4);
  const closed={...open,presetId:"shower-1"};expect(solid(closed)).toBe(true);
  expect(Math.max(...furnitureSurfaces({...d,furniture:{[id]:closed}}).map(s=>s.top))).toBe(2100);
});
