import { expect, it, vi } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { Plan3D } from "../miniprogram/pkg-design/lib/plan-editor/view3d/render";
vi.mock("../miniprogram/pkg-design/vendor/threejs", async()=>{
  const {createScopedThreejs}=await import("threejs-miniprogram");
  return {createScopedThreejs:()=>({...createScopedThreejs({}),WebGLRenderer:class{
    setPixelRatio(){} setSize(){} setClearColor(){} render(){} dispose(){}
  }})};
});
it("家具按实体更新：移动和替换只重建目标，标高改变重算全部投影",()=>{
  const d=emptyDocument("scene","00000000-0000-4000-8000-000000000001","场景回归");
  [[0,0],[6000,0],[6000,5000],[0,5000]].forEach(([x,y],i)=>{d.nodes[`n${i}`]={x,y};d.walls[`w${i}`]={a:`n${i}`,b:`n${(i+1)%4}`,thickness:200,bottom:0,top:2800,structure:"partition"};});
  d.rooms.r={anchor:{x:3000,y:2500},name:"客厅",type:"living",floorMaterialId:"floor-tile-1",floorElevation:0,ceilingHeight:2800};
  d.furniture.a=furniture("sofa",[2400,950,850],1800,2000,0);d.furniture.b=furniture("bed",[1500,2000,900],4000,2500,0);
  const scene=new Plan3D({},400,600,1),internal=scene as unknown as {entities:Map<string,{group:unknown}>;group:{children:unknown[]}};
  scene.update(d);const a=internal.entities.get("a")!.group,b=internal.entities.get("b")!.group;
  expect(internal.group.children.length).toBeLessThan(10);
  scene.update(d);expect(internal.entities.get("a")!.group).toBe(a);
  const moved={...d,furniture:{...d.furniture,a:{...d.furniture.a,x:1900}}};scene.update(moved);
  expect(internal.entities.get("a")!.group).not.toBe(a);expect(internal.entities.get("b")!.group).toBe(b);
  scene.update({...moved,rooms:{r:{...d.rooms.r,floorElevation:300}}});expect(internal.entities.get("b")!.group).not.toBe(b);
  scene.dispose();
});

it("未闭合的矩形环完整生成顶面和四个侧面，闭合环结果一致",async()=>{
  const {surfaceMeshes}=await import("../miniprogram/pkg-design/lib/plan-editor/view3d/mesh");
  const {createScopedThreejs}=await import("threejs-miniprogram"),t=createScopedThreejs({});
  const make=(closed:boolean)=>{const group=new t.Group(),ring:[number,number][]=[[0,0],[1000,0],[1000,600],[0,600]];if(closed)ring.push([0,0]);surfaceMeshes(t,[{id:"box",polygon:[[ring]],bottom:0,top:500,color:0xffffff}],group);return group.children![0].geometry as unknown as {attributes:{position:{array:Float32Array}}};};
  const a=make(false).attributes.position.array,b=make(true).attributes.position.array;
  expect(Array.from(a)).toEqual(Array.from(b));expect(a.length).toBe(90);
  let topArea=0;for(let i=0;i<a.length;i+=9)if(a[i+1]===500&&a[i+4]===500&&a[i+7]===500)topArea+=Math.abs((a[i+3]-a[i])*(a[i+8]-a[i+2])-(a[i+6]-a[i])*(a[i+5]-a[i+2]))/2;
  expect(topArea).toBe(600000);
});
