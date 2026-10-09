import { expect, it, vi } from "vitest";
import { emptyDocument, clone, type Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { normalize, remount } from "../miniprogram/pkg-design/lib/plan-editor/core/topology";
import { doorDirections } from "../miniprogram/pkg-design/lib/plan-editor/core/door-directions";
import { area, intersection, contains, polygon } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { regions, structuralSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { render, fit } from "../miniprogram/pkg-design/lib/plan-editor/view2d/render";
import { doorZones } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
import { importStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/import";
import { restoreDoorSources } from "../miniprogram/pkg-design/lib/plan-editor/core/door-source";
function plan(width = 6000, type = "bedroom") {
  const d = emptyDocument("doors", "00000000-0000-4000-8000-000000000001", "开门方向回归");
  [[0,0],[width,0],[width,4000],[0,4000],[3000,0],[3000,4000]].forEach(([x,y],i)=>{d.nodes[`n${i}`]={x,y};});
  [[0,1],[1,2],[2,3],[3,0],[4,5]].forEach(([a,b],i)=>{d.walls[`w${i}`]={a:`n${a}`,b:`n${b}`,thickness:200,bottom:0,top:2800,structure:"partition"};});
  d.rooms.living={name:"客餐厅",type:"living_dining",anchor:{x:1500,y:2000},floorMaterialId:"floor-wood-1",floorElevation:0,ceilingHeight:2800};
  d.rooms.private={...d.rooms.living,name:"内侧空间",type,anchor:{x:(3000+width)/2,y:2000}};
  d.openings.door={kind:"swing_door",wallId:"w4",offset:750,width:900,sill:0,head:2100,hinge:null,swingSide:null};
  return normalize(d,[]);
}
it.each(["bedroom","bathroom","kitchen","study"])("客餐厅与 %s 之间优先内开，铰链靠侧墙",type=>{
  const d=plan(6000,type),before=JSON.stringify(d),a=doorDirections(d).get("door")!;
  expect(a.source).toBe("inferred");expect(a.opening).toMatchObject({hinge:"start",swingSide:"right"});
  expect(contains(regions(d).find(r=>r.id==="private")!.polygon,a.swing!.tip)).toBe(true);
  expect(JSON.stringify(d)).toBe(before);
});
it("紧凑卫浴内开会碰墙时外开，双侧都受阻时保持未知",()=>{
  const d=plan(3600,"bathroom");expect(doorDirections(d).get("door")!.opening.swingSide).toBe("left");
  const blocked=clone(d);blocked.structuralElements.p={kind:"pillar",polygon:[{x:1900,y:150},{x:2900,y:150},{x:2900,y:2200},{x:1900,y:2200}],bottom:0,top:2800};
  expect(doorDirections(blocked).get("door")!.source).toBe("unknown");
  expect(structuralSurfaces(blocked).some(s=>s.id==="leaf-door")).toBe(false);
});
it("来源提供的外开方向保持原样，部分已知字段也不被推断覆盖",()=>{
  const d=plan();d.openings.door={...d.openings.door,hinge:"end",swingSide:"left"};
  expect(doorDirections(d).get("door")).toMatchObject({source:"provided",opening:{hinge:"end",swingSide:"left"}});
  const partial=clone(d);partial.openings.door.swingSide=null;
  expect(doorDirections(partial).get("door")!.opening).toMatchObject({hinge:"end",swingSide:"right"});
});
it("入户门只有室内一侧时向户内开；推拉门和窗不推导门扇",()=>{
  const d=plan(),wall=Object.entries(d.walls).find(([,w])=>d.nodes[w.a].x===0&&d.nodes[w.b].x===0)!;
  d.openings={entry:{kind:"swing_door",wallId:wall[0],offset:1000,width:900,sill:0,head:2100}};
  const a=doorDirections(d).get("entry")!;expect(a.source).toBe("inferred");expect(a.swing!.tip.x).toBeGreaterThan(0);
  const other=clone(d);other.openings.entry.kind="sliding_door";other.openings.window={...other.openings.entry,kind:"window"};
  expect(doorDirections(other).size).toBe(0);
});
it("墙线倒序不改变推定门的世界坐标，旋转户型后仍向服务空间开",()=>{
  const d=plan(),expected=doorDirections(d).get("door")!.swing!,reversed=clone(d),old=reversed.walls[reversed.openings.door.wallId],next={...old,a:old.b,b:old.a};
  reversed.openings.door=remount(reversed.openings.door,old,next,reversed.nodes);reversed.walls[reversed.openings.door.wallId]=next;
  const actual=doorDirections(reversed).get("door")!.swing!;
  expect(actual.hinge).toEqual(expected.hinge);expect(actual.tip).toEqual(expected.tip);
  const rotated=clone(d),turn=(p:{x:number;y:number})=>({x:-p.y,y:p.x});
  for(const [id,p] of Object.entries(rotated.nodes))rotated.nodes[id]=turn(p);
  for(const r of Object.values(rotated.rooms))r.anchor=turn(r.anchor);
  expect(doorDirections(rotated).get("door")!.swing!.tip).toEqual(turn(expected.tip));
});
it("门扇扫掠区避开柱和其他门，选择保持确定性",()=>{
  const d=plan();d.openings.second={...d.openings.door,offset:1700};
  d.structuralElements.p={kind:"pillar",polygon:[{x:3300,y:350},{x:3500,y:350},{x:3500,y:700},{x:3300,y:700}],bottom:0,top:2800};
  const values=[...doorDirections(d).values()].filter(v=>v.swing);
  expect(values.length).toBeGreaterThan(0);
  for(const v of values)expect(area(intersection(v.swing!.sector,polygon(d.structuralElements.p.polygon)))).toBeLessThanOrEqual(1);
  for(let i=0;i<values.length;i++)for(let j=i+1;j<values.length;j++)expect(area(intersection(values[i].swing!.sector,values[j].swing!.sector))).toBeLessThanOrEqual(1);
  expect([...doorDirections(clone(d))]).toEqual([...doorDirections(d)]);
});
it("2D 弧线和 3D 门扇共用方向，家具避让覆盖宽门超出原通行带的扫掠区",()=>{
  const d=plan();d.openings.door.width=1200;d.openings.door.offset=1000;
  const choice=doorDirections(d).get("door")!,swing=choice.swing!;
  expect(structuralSurfaces(d).find(s=>s.id==="leaf-door")!.polygon).toEqual(swing.leaf);
  const ctx=new Proxy({} as CanvasRenderingContext2D,{get(target,key){const m=target as unknown as Record<PropertyKey,unknown>;return m[key]??(m[key]=vi.fn());}});
  render(ctx,d,fit(d,400,600),null);
  expect(ctx.arc).toHaveBeenCalledWith(swing.hinge.x,swing.hinge.y,swing.radius,swing.start,swing.end,swing.anticlockwise);
  const p={x:swing.tip.x-60,y:swing.tip.y+100};expect(contains(swing.sector,p)).toBe(true);expect(doorZones(d).some(zone=>contains(zone,p))).toBe(true);
  d.furniture.f={categoryId:"chair",presetId:"chair-1",...p,width:40,depth:40,height:850,rotation:0,locked:false,origin:"user"};
  expect(placementProblems(d,regions(d)).some(p=>p.message.includes("门口"))).toBe(true);
  expect(doorDirections(d).get("door")!.opening).toEqual(choice.opening);
});
function snapshot() {
  const d=plan();const loop=(pts:number[][])=>({curves:pts.map(([x,y],i)=>({p0:{x,y},p1:{x:pts[(i+1)%pts.length][0],y:pts[(i+1)%pts.length][1]}}))});
  return {id:d.source.structureSnapshotId,floor_plan_snapshot_id:"00000000-0000-4000-8000-000000000002",edit_revision:0,
    walls:Object.entries(d.walls).map(([id,w])=>({id,thickness:w.thickness,location:{p0:d.nodes[w.a],p1:d.nodes[w.b]}})),
    rooms:[{name:"客餐厅",roomType:"living_dining",roomContour:loop([[100,100],[2900,100],[2900,3900],[100,3900]])},{name:"卧室",roomType:"bedroom",roomContour:loop([[3100,100],[5900,100],[5900,3900],[3100,3900]])}],
    openings:[{tp:"door",doorType:1,hostId:d.openings.door.wallId,plan_span:[{x:3000,y:300},{x:3000,y:1200}]}] as Record<string,unknown>[],element_mesh_summary:[]};
}
it("导入保留未知方向；旧方案仅在来源和旧默认值都吻合时清除虚构方向",()=>{
  const source=snapshot(),fresh=importStructure(source,"doors","开门").document;
  expect(Object.values(fresh.openings)[0]).toMatchObject({hinge:null,swingSide:null});
  const legacy=importStructure({...source,openings:source.openings.map(o=>({...o,hinge:"start",swingSide:"left"}))},"doors","开门").document;
  legacy.furniture.user={categoryId:"chair",presetId:"chair-1",x:4000,y:3000,width:500,depth:500,height:850,rotation:30,origin:"user",locked:false};
  Object.values(legacy.rooms)[0].name="用户改名";
  const fixed=restoreDoorSources(legacy,source);
  expect(fixed.openings).toEqual(fresh.openings);expect(fixed.furniture).toEqual(legacy.furniture);expect(fixed.rooms).toEqual(legacy.rooms);expect(fixed.nodes).toEqual(legacy.nodes);
  expect(restoreDoorSources(fixed,source)).toEqual(fixed);
  const changed=clone(legacy),id=Object.keys(changed.openings)[0];changed.openings[id].offset+=100;
  expect(restoreDoorSources(changed,source)).toEqual(changed);
  expect(restoreDoorSources(legacy,{...source,id:"other"})).toEqual(legacy);
});
it("来源明确指定外开方向时，历史核对不会清空真实值",()=>{
  const source=snapshot();source.openings[0]={...source.openings[0],hinge:"end",swingSide:"left"};
  const current=importStructure(source,"doors","开门").document;
  expect(restoreDoorSources(current,source)).toEqual(current);
});
