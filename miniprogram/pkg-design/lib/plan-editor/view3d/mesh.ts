// 按材质合并顶面和侧面三角形；每组只创建一个网格，保留洞口与地面纹理比例。
import type { ThreeNamespace, ThreeObject } from "threejs-miniprogram";
import type { Surface } from "../core/projection";
import { floorMaterials } from "../core/materials";
export function surfaceMeshes(t:ThreeNamespace,surfaces:Surface[],target:ThreeObject){
  const batches=new Map<string,Surface[]>();
  for(const s of surfaces){const key=JSON.stringify([s.color,s.opacity,s.materialId]);const list=batches.get(key)??[];list.push(s);batches.set(key,list);}
  for(const list of batches.values()){
    const positions:number[]=[],uv:number[]=[],s0=list[0],floor=floorMaterials.find(m=>m.id===s0.materialId);
    const vertex=(x:number,y:number,z:number)=>{positions.push(x,y,z);uv.push(x/(floor?.length??1000),z/(floor?.width??1000));};
    for(const s of list)for(const rings of s.polygon){
      const points=rings.map(r=>(r.length>1&&r[0][0]===r[r.length-1][0]&&r[0][1]===r[r.length-1][1]?r.slice(0,-1):r).map(([x,y])=>new t.Vector2(x,y))),all=points.flat();
      for(const face of t.ShapeUtils.triangulateShape(points[0],points.slice(1)))for(const index of face){const p=all[index];vertex(p.x,s.top,p.y);}
      if(s.top<=s.bottom)continue;
      for(const ring of rings)for(let i=0;i<ring.length;i++){
        const [x,z]=ring[i],[a,b]=ring[(i+1)%ring.length];if(x===a&&z===b)continue;
        for(const p of [[x,s.bottom,z],[a,s.bottom,b],[a,s.top,b],[x,s.bottom,z],[a,s.top,b],[x,s.top,z]])vertex(p[0],p[1],p[2]);
      }
    }
    if(!positions.length)continue;
    const geometry=new t.BufferGeometry();
    const attribute=(name:string,data:number[],size:number)=>{const a=new t.BufferAttribute(new Float32Array(data),size);if(geometry.setAttribute)geometry.setAttribute(name,a);else geometry.addAttribute!(name,a);};
    attribute("position",positions,3);attribute("uv",uv,2);geometry.computeVertexNormals();
    let texture;
    if(floor){
      const size=128,pixels=new Uint8Array(size*size*3);
      for(let y=0;y<size;y++)for(let x=0;x<size;x++){
        const grout=x<2||y<2,wood=floor.id.includes("wood"),value=grout?190:wood?240+Math.floor(10*Math.sin(y*.53+x*.09)):252;
        const i=(y*size+x)*3;pixels[i]=pixels[i+1]=pixels[i+2]=value;
      }
      texture=new t.DataTexture(pixels,size,size,t.RGBFormat);texture.wrapS=texture.wrapT=t.RepeatWrapping;texture.needsUpdate=true;
    }
    // 无纹理的面不传 map，避免 three.js 每个材质都告警「'map' parameter is undefined」。
    const material=new t.MeshLambertMaterial({color:s0.color,side:t.DoubleSide,...(texture?{map:texture}:{}),opacity:s0.opacity??1,transparent:s0.opacity!=null,depthWrite:s0.opacity==null});
    target.add(new t.Mesh(geometry,material));
  }
}
