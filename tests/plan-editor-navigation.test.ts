import { expect, it } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { rayPick } from "../miniprogram/pkg-design/lib/plan-editor/core/navigation";
import { normalize } from "../miniprogram/pkg-design/lib/plan-editor/core/topology";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { distanceForScale, scaleForDistance } from "../miniprogram/pkg-design/lib/plan-editor/view3d/camera";
function plan() {
  const d=emptyDocument("pick","00000000-0000-4000-8000-000000000001","点选回归");
  [[0,0],[6000,0],[6000,4000],[0,4000]].forEach(([x,y],i)=>{d.nodes[`n${i}`]={x,y};d.walls[`w${i}`]={a:`n${i}`,b:`n${(i+1)%4}`,thickness:200,bottom:0,top:2800,structure:"partition"};});
  d.nodes.a={x:3000,y:0};d.nodes.b={x:3000,y:4000};d.walls.middle={...d.walls.w0,a:"a",b:"b"};
  d.rooms.left={anchor:{x:1500,y:2000},name:"左",type:"living",floorMaterialId:"floor-wood-1",floorElevation:0,ceilingHeight:2800};
  d.rooms.right={...d.rooms.left,anchor:{x:4500,y:2000},name:"右"};
  return normalize(d,[]);
}
it("点选尊重遮挡，不能隔墙选中；直接可见家具可选",()=>{
  const d=plan();d.furniture.f=furniture("wardrobe",[1200,600,2200],4500,2000,90);
  const ray={origin:{x:1500,y:1600,z:2000},direction:{x:1,y:0,z:0}};
  expect(rayPick(d,ray)).toBeNull();
  d.openings.door={wallId:"middle",offset:2000,width:1000,kind:"opening",sill:0,head:2100};
  expect(rayPick(JSON.parse(JSON.stringify(d)),ray)).toBe("f");
});
it("二维缩放与三维距离在不同画幅及视场下可逆",()=>{
  for(const height of [400,900])for(const scale of [.01,.08,.2])for(const fov of [10,50])expect(scaleForDistance(height,distanceForScale(height,scale,fov),fov)).toBeCloseTo(scale,10);
});
