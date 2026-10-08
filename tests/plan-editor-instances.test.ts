import { expect, it, vi } from "vitest";
import { createScopedThreejs } from "threejs-miniprogram";
import { FurnitureInstances, instanceShader } from "../miniprogram/pkg-design/lib/plan-editor/view3d/instances";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { regions, furnitureSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { surfaceMeshes } from "../miniprogram/pkg-design/lib/plan-editor/view3d/mesh";
function fixture(){
  const t=createScopedThreejs({}),target=new t.Group(),d=emptyDocument("instances","00000000-0000-4000-8000-000000000001","实例回归");
  [[0,0],[6000,0],[6000,6000],[0,6000]].forEach(([x,y],i)=>{d.nodes[`n${i}`]={x,y};d.walls[`w${i}`]={a:`n${i}`,b:`n${(i+1)%4}`,thickness:200,bottom:0,top:2800,structure:"partition"};});
  d.rooms.r={name:"房间",type:"bedroom",anchor:{x:3000,y:3000},floorMaterialId:"floor-wood-1",floorElevation:200,ceilingHeight:2800};
  d.furniture.a=furniture("bed",[1500,2000,900],1500,2000,0);d.furniture.b=furniture("bed",[1500,2000,900],4200,3800,90);
  const release=vi.fn((g:typeof target)=>{g.traverse(o=>{o.geometry?.dispose();if(o.material)for(const m of Array.isArray(o.material)?o.material:[o.material])m.dispose();});g.parent?.remove(g);});
  return {t,target,d,release,rs:regions(d)};
}
type MeshData={geometry:{isInstancedBufferGeometry:boolean;maxInstancedCount:number;attributes:{position:{array:Float32Array};planPose:{array:Float32Array}}};frustumCulled:boolean};
it("重复家具使用 r108 实例属性，旋转和平移后与普通网格顶点一致且保留标高",()=>{
  const {t,target,d,rs,release}=fixture(),instances=new FurnitureInstances(t,target,release,true);
  expect([...instances.update(d,rs,null,1)]).toEqual(["a","b"]);
  const batch=target.children![0],meshes=batch.children! as unknown as MeshData[];
  expect(meshes.length).toBeGreaterThan(0);
  for(const m of meshes){expect(m.geometry.isInstancedBufferGeometry).toBe(true);expect(m.geometry.maxInstancedCount).toBe(2);expect(m.frustumCulled).toBe(false);}
  for(const [index,id] of ["a","b"].entries()){
    const normal=new t.Group();surfaceMeshes(t,furnitureSurfaces({...d,furniture:{[id]:d.furniture[id]}},rs),normal);
    const normalized=(points:number[][])=>points.map(p=>p.map(v=>Math.round(v*100)/100).join(",")).sort();
    meshes.forEach((mesh,k)=>{
      const a=mesh.geometry.attributes.position.array,pose=mesh.geometry.attributes.planPose.array,o=index*4,[x,y,c,s]=Array.from(pose.slice(o,o+4));
      const actual:number[][]=[];for(let j=0;j<a.length;j+=3)actual.push([a[j]*c-a[j+2]*s+x,a[j+1],a[j]*s+a[j+2]*c+y]);
      const b=(normal.children![k] as unknown as MeshData).geometry.attributes.position.array,expected:number[][]=[];
      for(let j=0;j<b.length;j+=3)expected.push([b[j],b[j+1],b[j+2]]);
      expect(normalized(actual)).toEqual(normalized(expected));
    });release(normal);
  }
});
it("移动只更新实例属性，选中或删除后退出批次并释放旧网格",()=>{
  const {target,d,rs,t,release}=fixture(),instances=new FurnitureInstances(t,target,release,true);
  instances.update(d,rs,null,1);const group=target.children![0],geometry=group.children![0].geometry;
  const moved:typeof d={...d,furniture:{...d.furniture,b:{...d.furniture.b,x:4300}}};instances.update(moved,rs,null,1);
  expect(target.children![0]).toBe(group);expect(target.children![0].children![0].geometry).toBe(geometry);
  expect(instances.update(moved,rs,"a",1).size).toBe(0);expect(target.children).toHaveLength(0);expect(release).toHaveBeenCalledOnce();
  instances.update(moved,rs,null,1);instances.update({...moved,furniture:{a:moved.furniture.a}},rs,null,1);expect(target.children).toHaveLength(0);
  instances.update(moved,rs,null,1);instances.dispose();expect(target.children).toHaveLength(0);
});
it("不支持扩展时所有家具走普通路径，材质着色器同步旋转位置与法线",()=>{
  const {t,target,d,rs,release}=fixture();expect(new FurnitureInstances(t,target,release,false).update(d,rs,null,1).size).toBe(0);
  const shader={vertexShader:"#include <beginnormal_vertex>\n#include <begin_vertex>"};instanceShader(shader);
  expect(shader.vertexShader).toContain("attribute vec4 planPose;");expect(shader.vertexShader).toContain("objectNormal.xz = mat2");expect(shader.vertexShader).toContain("transformed.xz = mat2");expect(target.children).toHaveLength(0);
});
it("200 件相同家具共用同一批次，不随件数复制基础网格",()=>{
  const {t,target,d,rs,release}=fixture();d.furniture={};for(let i=0;i<200;i++)d.furniture[`f${i}`]=furniture("nightstand",[500,450,500],500+i%10*500,500+Math.floor(i/10)*200,i%4*90);
  const instances=new FurnitureInstances(t,target,release,true);expect(instances.update(d,rs,null,1).size).toBe(200);
  expect(target.children).toHaveLength(1);for(const m of target.children![0].children! as unknown as MeshData[])expect(m.geometry.maxInstancedCount).toBe(200);
  instances.dispose();
});
