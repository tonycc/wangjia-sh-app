// r108 底层实例化：同款、同尺寸、同标高（含离地高度）共用网格，只上传位置与角度。
import type { ThreeNamespace, ThreeObject, ThreeBufferGeometry, ThreeBufferAttribute, ThreeMaterial } from "threejs-miniprogram";
import type { Document, Furniture } from "../core/model";
import { furnitureSurfaces, type Region } from "../core/projection";
import { contains } from "../core/geometry";
import { surfaceMeshes } from "./mesh";
interface Member { id:string; furniture:Furniture }
interface Batch { group:ThreeObject; poses:Float32Array; attributes:ThreeBufferAttribute[]; membership:string; poseKey:string }
export function instanceShader(shader:{vertexShader:string}) {
  shader.vertexShader="attribute vec4 planPose;\n"+shader.vertexShader
    .replace("#include <beginnormal_vertex>","#include <beginnormal_vertex>\nobjectNormal.xz = mat2(planPose.z, planPose.w, -planPose.w, planPose.z) * objectNormal.xz;")
    .replace("#include <begin_vertex>","#include <begin_vertex>\ntransformed.xz = mat2(planPose.z, planPose.w, -planPose.w, planPose.z) * transformed.xz + planPose.xy;");
}
export class FurnitureInstances {
  private batches=new Map<string,Batch>();
  constructor(private t:ThreeNamespace,private target:ThreeObject,private release:(g:ThreeObject)=>void,private supported:boolean){}
  update(d:Document,rs:Region[],selected:string|null,structureVersion:number,skip:ReadonlySet<string>=new Set()):Set<string>{
    const consumed=new Set<string>();
    if(!this.supported||!this.t.InstancedBufferGeometry||!this.t.InstancedBufferAttribute)return consumed;
    const groups=new Map<string,Member[]>();
    for(const [id,f] of Object.entries(d.furniture)){
      // 选中件与已换成真实模型的家具不参与实例化。
      if(id===selected||skip.has(id))continue;
      const level=rs.find(r=>contains(r.polygon,f))?.room.floorElevation??0;
      const key=JSON.stringify([f.categoryId,f.presetId,f.width,f.depth,f.height,level,f.elevation??0,structureVersion]);
      const members=groups.get(key)??[];members.push({id,furniture:f});groups.set(key,members);
    }
    const active=new Set<string>();
    for(const [key,members] of groups){
      if(members.length<2)continue;
      members.sort((a,b)=>a.id.localeCompare(b.id));
      const membership=JSON.stringify(members.map(m=>m.id)),poseKey=JSON.stringify(members.map(m=>[m.furniture.x,m.furniture.y,m.furniture.rotation]));
      let batch=this.batches.get(key);
      if(batch&&batch.membership!==membership){this.release(batch.group);this.batches.delete(key);batch=undefined;}
      if(!batch){
        const {id,furniture:f}=members[0];
        const surfaces=furnitureSurfaces({...d,furniture:{[id]:{...f,rotation:0}}},rs);
        // 透明家具需要独立深度排序，保留普通网格路径。
        if(surfaces.some(s=>s.opacity!=null))continue;
        for(const s of surfaces)s.polygon=s.polygon.map(rings=>rings.map(ring=>ring.map(([x,y])=>[x-f.x,y-f.y])));
        const group=new this.t.Group(),poses=new Float32Array(members.length*4),attributes:ThreeBufferAttribute[]=[];
        surfaceMeshes(this.t,surfaces,group);
        for(const mesh of group.children??[]){
          const source=mesh.geometry as ThreeBufferGeometry;
          const geometry=new this.t.InstancedBufferGeometry();geometry.copy(source);source.dispose();
          const attribute=new this.t.InstancedBufferAttribute(poses,4);
          if(geometry.setAttribute)geometry.setAttribute("planPose",attribute);else geometry.addAttribute!("planPose",attribute);
          geometry.maxInstancedCount=members.length;mesh.geometry=geometry;attributes.push(attribute);
          // 局部几何的包围球不代表分散的实例，避免被错误视锥裁掉。
          mesh.frustumCulled=false;(mesh.material as ThreeMaterial).onBeforeCompile=instanceShader;
        }
        batch={group,poses,attributes,membership,poseKey:""};this.target.add(group);this.batches.set(key,batch);
      }
      if(batch.poseKey!==poseKey){
        members.forEach(({furniture:f},i)=>{const angle=f.rotation*Math.PI/180;batch!.poses.set([f.x,f.y,Math.cos(angle),Math.sin(angle)],i*4);});
        batch.attributes.forEach(a=>{a.needsUpdate=true;});batch.poseKey=poseKey;
      }
      active.add(key);members.forEach(m=>consumed.add(m.id));
    }
    for(const [key,batch] of this.batches)if(!active.has(key)){this.release(batch.group);this.batches.delete(key);}
    return consumed;
  }
  dispose(){for(const batch of this.batches.values())this.release(batch.group);this.batches.clear();}
}
