import { expect, it } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { normalize } from "../miniprogram/pkg-design/lib/plan-editor/core/topology";
import { EditorStore } from "../miniprogram/pkg-design/lib/plan-editor/core/store";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { contains } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
function plan(){
 const d=emptyDocument("rooms","00000000-0000-4000-8000-000000000001","房间编辑回归"),id="r".repeat(128);
 [[0,0],[12000,0],[12000,6000],[0,6000]].forEach(([x,y],i)=>{d.nodes[`n${i}`]={x,y};d.walls[`w${i}`]={a:`n${i}`,b:`n${(i+1)%4}`,thickness:200,bottom:0,top:2800,structure:"partition"};});
 d.nodes.a={x:6000,y:0};d.nodes.b={x:6000,y:6000};d.walls.middle={...d.walls.w0,a:"a",b:"b"};
 d.rooms[id]={anchor:{x:3000,y:3000},name:"左",type:"bedroom",floorMaterialId:"floor-wood-1",floorElevation:0,ceilingHeight:2800};d.rooms.other={...d.rooms[id],anchor:{x:9000,y:3000},name:"右"};
 return {d:normalize(d,[]),id};
}
it("单房间重置是一个可撤销事务，不填充其他空房，长房间 ID 不产生超长家具 ID",()=>{
 const {d,id}=plan(),store=new EditorStore(d),r=regions(d).find(r=>r.id===id)!;
 store.resetRoom(id);expect(Object.keys(store.document.furniture).length).toBeGreaterThan(0);
 expect(Object.keys(store.document.furniture).every(key=>key.length<=128)).toBe(true);
 expect(Object.values(store.document.furniture).every(f=>contains(r.polygon,f))).toBe(true);expect(store.document.rooms).toEqual(d.rooms);
 const after=JSON.stringify(store.document);store.undo();expect(store.document).toEqual(d);store.redo();expect(JSON.stringify(store.document)).toBe(after);
 const previous=Object.keys(store.document.furniture);store.resetRoom(id);expect(Object.keys(store.document.furniture).some(key=>previous.includes(key))).toBe(false);
});
it("房间材料和标高可撤销并原样重载，既有未知材料不阻止改名称",()=>{
 const {d,id}=plan();d.rooms[id].floorMaterialId="legacy-floor";const store=new EditorStore(d);
 store.updateRoom(id,{name:"新名称"});store.updateRoom(id,{floorMaterialId:"floor-tile-2",floorElevation:200});
 expect(store.document.nodes).toEqual(d.nodes);expect(store.document.walls).toEqual(d.walls);
 const reopened=new EditorStore(JSON.parse(JSON.stringify(store.document)));expect(reopened.document).toEqual(store.document);
 store.undo();store.undo();expect(store.document).toEqual(d);
 expect(()=>store.updateRoom(id,{floorElevation:NaN})).toThrow("无效");expect(store.document).toEqual(d);
});

it("更换墙面材质可撤销；本来就是默认时再选默认不产生记录，未知材质不能选但已有的不影响其他修改",()=>{
 const {d,id}=plan(),store=new EditorStore(d);
 store.updateRoom(id,{wallMaterialId:null});expect(store.document).toEqual(d);
 store.updateRoom(id,{wallMaterialId:"wall-tile-1"});expect(store.document.rooms[id].wallMaterialId).toBe("wall-tile-1");
 store.undo();expect(store.document).toEqual(d);store.redo();
 store.updateRoom(id,{wallMaterialId:null});expect(store.document.rooms[id].wallMaterialId).toBeNull();
 expect(()=>store.updateRoom(id,{wallMaterialId:"wall-future-9"})).toThrow("房间属性无效");
 d.rooms[id].wallMaterialId="wall-future-9";const legacy=new EditorStore(d);legacy.updateRoom(id,{name:"新名称"});
 expect(legacy.document.rooms[id]).toMatchObject({name:"新名称",wallMaterialId:"wall-future-9"});
});
