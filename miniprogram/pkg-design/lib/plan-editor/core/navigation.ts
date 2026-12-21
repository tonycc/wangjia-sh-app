// 3D 家具与墙面射线拾取及遮挡计算。
import { isOpenShower, type WallFinish } from "@tonycc/plan-editor";
import type { Document } from "./model";
import { regions, structuralSurfaces, type Surface, type Region } from "./projection";
import { add, sub, mul, unit, contains, distance } from "./geometry";
/** 墙面饰面向房间内移出的距离，绘制与点选共用。 */
export const WALL_FINISH_OFFSET_MM = 3;
export interface Ray { origin: {x:number;y:number;z:number}; direction: {x:number;y:number;z:number} }
/** 家具局部坐标的盒子（毫米）：x 沿面宽，y 为离家具底面的高度，z 朝向正面。 */
export interface LocalBox { min: [number, number, number]; max: [number, number, number] }
/** 高出家具本体的部件，如电视柜上方的电视、橱柜上方的吊柜。 */
export type FurnitureParts = ReadonlyMap<string, readonly LocalBox[]>;
export function rayPick(d: Document, ray: Ray, rs: Region[] = regions(d), parts?: FurnitureParts): string | null {
  const hit=nearestFurniture(d.furniture,ray,rs,parts);
  return hit&&hit.distance<obstructionDistance(d, ray, rs)?hit.id:null;
}
function nearestFurniture(furniture: Document["furniture"], ray: Ray, rs: Region[], parts?: FurnitureParts): { id: string; distance: number } | null {
  let nearest=Infinity,selected:string|null=null;
  for(const [id,f] of Object.entries(furniture)){
    const angle=f.rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle),dx=ray.origin.x-f.x,dy=ray.origin.z-f.y;
    const z=(rs.find(r=>contains(r.polygon,f))?.room.floorElevation??0)+(f.elevation??0);
    const origin=[dx*c+dy*s,ray.origin.y-z,-dx*s+dy*c], direction=[ray.direction.x*c+ray.direction.z*s,ray.direction.y,-ray.direction.x*s+ray.direction.z*c];
    const body:LocalBox={min:[-f.width/2,0,-f.depth/2],max:[f.width/2,f.height,f.depth/2]};
    for(const {min:lo,max:hi} of [body,...parts?.get(id)??[]]){
      let enter=0,exit=Infinity;
      for(let axis=0;axis<3;axis++){
        if(Math.abs(direction[axis])<1e-9){if(origin[axis]<lo[axis]||origin[axis]>hi[axis])exit=-1;continue;}
        const a=(lo[axis]-origin[axis])/direction[axis],b=(hi[axis]-origin[axis])/direction[axis];enter=Math.max(enter,Math.min(a,b));exit=Math.min(exit,Math.max(a,b));
      }
      if(exit>=enter&&enter<nearest){nearest=enter;selected=id;}
    }
  }
  return selected===null?null:{id:selected,distance:nearest};
}
/** 点选墙面：饰面须是射线最先碰到的物体。drawn 为画面上实际显示的结构，关闭的门扇和玻璃都算遮挡。 */
export function wallPick(d: Document, ray: Ray, rs: Region[], finishes: WallFinish[], drawn: Surface[], parts?: FurnitureParts): WallFinish | null {
  const {origin:o,direction:v}=ray;
  // 开放淋浴区画面上只有贴地的湿区，不挡后面的墙。
  const solid=Object.fromEntries(Object.entries(d.furniture).filter(([,f])=>!isOpenShower(f)));
  let nearest=nearestFurniture(solid,ray,rs,parts)?.distance??Infinity,selected:WallFinish|null=null;
  for(const f of finishes){
    const facing=v.x*f.inward.x+v.z*f.inward.y;
    if(facing>-1e-9)continue;
    const start=add(f.start,mul(f.inward,WALL_FINISH_OFFSET_MM));
    const t=((start.x-o.x)*f.inward.x+(start.y-o.z)*f.inward.y)/facing,y=o.y+t*v.y;
    if(t<.001||t>=nearest||y<f.bottom||y>f.top)continue;
    const length=distance(f.start,f.end),along=unit(sub(f.end,f.start));
    const offset=(o.x+t*v.x-start.x)*along.x+(o.z+t*v.z-start.y)*along.y;
    if(offset>=0&&offset<=length){nearest=t;selected=f;}
  }
  return selected&&!drawn.some(s=>surfaceDistance(ray,s)<nearest)?selected:null;
}

// 射线先与不透明结构相交；门洞使用实际分层几何，不能隔墙点选。
const obstructionCache = new WeakMap<Document, Surface[]>();
export function obstructionDistance(d: Document, ray: Ray, rs = regions(d)) {
  let surfaces = obstructionCache.get(d);
  if (!surfaces) { surfaces = structuralSurfaces(d, rs).filter(s => s.opacity == null); obstructionCache.set(d, surfaces); }
  return Math.min(Infinity, ...surfaces.map(s => surfaceDistance(ray, s)));
}
export function surfaceDistance(ray: Ray, surface: Surface) {
  const { origin: o, direction: v } = ray; let nearest = Infinity;
  const hit = (t: number) => {
    if (t < .001 || t >= nearest) return;
    const y = o.y+t*v.y;
    if (y >= surface.bottom-.01 && y <= surface.top+.01 && contains(surface.polygon, {x:o.x+t*v.x,y:o.z+t*v.z})) nearest=t;
  };
  if (Math.abs(v.y)>1e-9) { hit((surface.bottom-o.y)/v.y); hit((surface.top-o.y)/v.y); }
  for (const rings of surface.polygon) for (const ring of rings) for (let i=0;i<ring.length;i++) {
    const [x,z]=ring[i], [bx,bz]=ring[(i+1)%ring.length], ex=bx-x,ez=bz-z,det=v.x*ez-v.z*ex;
    if(Math.abs(det)<1e-9)continue;
    const t=((x-o.x)*ez-(z-o.z)*ex)/det,u=((x-o.x)*v.z-(z-o.z)*v.x)/det;
    if(t>=.001&&u>=0&&u<=1&&o.y+t*v.y>=surface.bottom&&o.y+t*v.y<=surface.top)nearest=Math.min(nearest,t);
  }
  return nearest;
}
