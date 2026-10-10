// 漫游仅改变视角，结构、家具与保存文档均保持不变。
import { isRug } from "./floor-items";
import type { Document, Point } from "./model";
import { regions, structuralSurfaces, isConcealedRegion, type Surface, type Region } from "./projection";
import { add, sub, mul, unit, contains, box, union, bounds, distance, projection, lerp } from "./geometry";
export interface WalkPose extends Point { elevation: number; yaw: number; pitch: number }
export function walkSpace(d: Document, rs = regions(d)) {
  rs = rs.filter(r => !isConcealedRegion(r));
  const floor = rs.length ? union(rs[0].polygon, ...rs.slice(1).map(r => r.polygon)) : [];
  const thresholds = Object.values(d.openings).filter(o => o.kind !== "window").flatMap(o => {
    const w = d.walls[o.wallId], a = d.nodes[w.a], b = d.nodes[w.b], u = unit(sub(b, a)), center = add(a, mul(u, o.offset));
    const sides = rs.filter(r => [-1, 1].some(side => contains(r.polygon, { x: center.x-u.y*side*(w.thickness/2+20), y: center.y+u.x*side*(w.thickness/2+20) })));
    if (!sides.length || w.bottom + o.sill > Math.max(...sides.map(r => r.room.floorElevation ?? 0)) + 20 || w.bottom + o.head < Math.max(...sides.map(r => r.room.floorElevation ?? 0)) + 1800) return [];
    return [box(center.x, center.y, o.width, w.thickness + 4, Math.atan2(u.y,u.x)*180/Math.PI)];
  });
  const ground = union(floor, ...thresholds);
  // 地毯贴地可行走，不作为漫游障碍。
  const furniture = Object.values(d.furniture).filter(f => !isRug(f));
  const valid = (p: Point, elevation: number) => {
    if (!contains(ground,p)) return false;
    for(const rings of ground) for(const ring of rings) for(let i=0;i<ring.length;i++){
      const a={x:ring[i][0],y:ring[i][1]},b={x:ring[(i+1)%ring.length][0],y:ring[(i+1)%ring.length][1]};
      if(distance(p,lerp(a,b,Math.max(0,Math.min(1,projection(p,a,b)))))<180)return false;
    }
    const room = rs.find(r => contains(r.polygon, p));
    if (room && Math.abs((room.room.floorElevation ?? 0) - elevation) > 200) return false;
    return !furniture.some(f => {
      const angle=f.rotation*Math.PI/180, dx=p.x-f.x,dy=p.y-f.y;
      const x=Math.max(0,Math.abs(dx*Math.cos(angle)+dy*Math.sin(angle))-f.width/2),y=Math.max(0,Math.abs(-dx*Math.sin(angle)+dy*Math.cos(angle))-f.depth/2);
      return x*x+y*y<180*180;
    });
  };
  return { valid, rs, ground };
}
export function startWalk(d: Document): WalkPose | null {
  const space=walkSpace(d), candidates=space.rs.map(r=>r.room.anchor);
  if (!space.ground.length) return null;
  const b=bounds(space.ground); let step=Math.max(250,Math.sqrt((b.maxX-b.minX)*(b.maxY-b.minY)/2000));
  while(Math.ceil((b.maxX-b.minX)/step)*Math.ceil((b.maxY-b.minY)/step)>2000)step*=1.01;
  for(let y=b.minY+180;y<b.maxY;y+=step) for(let x=b.minX+180;x<b.maxX;x+=step) candidates.push({x,y});
  for(const p of candidates){const room=space.rs.find(r=>contains(r.polygon,p));const elevation=room?.room.floorElevation??0;if(space.valid(p,elevation))return {...p,elevation,yaw:0,pitch:0};}
  return null;
}
export function moveWalk(space: ReturnType<typeof walkSpace>, pose: WalkPose, dx: number, dy: number): WalkPose {
  const amount=Math.hypot(dx,dy), factor=Math.min(1,1000/(amount||1)), steps=Math.max(1,Math.ceil(amount*factor/80));
  let current={...pose};
  for(let i=0;i<steps;i++){
    const x=dx*factor/steps,y=dy*factor/steps, diagonal={x:current.x+x,y:current.y+y};
    const next=space.valid(diagonal,current.elevation)?diagonal:space.valid({x:current.x+x,y:current.y},current.elevation)?{x:current.x+x,y:current.y}:space.valid({x:current.x,y:current.y+y},current.elevation)?{x:current.x,y:current.y+y}:current;
    current={...current,...next,elevation:space.rs.find(r=>contains(r.polygon,next))?.room.floorElevation??current.elevation};
  }
  return current;
}
export interface Ray { origin: {x:number;y:number;z:number}; direction: {x:number;y:number;z:number} }
export function rayPick(d: Document, ray: Ray, rs: Region[] = regions(d)): string | null {
  let nearest=obstructionDistance(d, ray, rs), selected:string|null=null;
  for(const [id,f] of Object.entries(d.furniture)){
    const angle=f.rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle),dx=ray.origin.x-f.x,dy=ray.origin.z-f.y;
    const z=rs.find(r=>contains(r.polygon,f))?.room.floorElevation??0;
    const origin=[dx*c+dy*s,ray.origin.y-z,-dx*s+dy*c], direction=[ray.direction.x*c+ray.direction.z*s,ray.direction.y,-ray.direction.x*s+ray.direction.z*c];
    const lo=[-f.width/2,0,-f.depth/2],hi=[f.width/2,f.height,f.depth/2];let enter=0,exit=Infinity;
    for(let axis=0;axis<3;axis++){
      if(Math.abs(direction[axis])<1e-9){if(origin[axis]<lo[axis]||origin[axis]>hi[axis])exit=-1;continue;}
      const a=(lo[axis]-origin[axis])/direction[axis],b=(hi[axis]-origin[axis])/direction[axis];enter=Math.max(enter,Math.min(a,b));exit=Math.min(exit,Math.max(a,b));
    }
    if(exit>=enter&&enter<nearest){nearest=enter;selected=id;}
  }
  return selected;
}

// 射线先与不透明结构相交；门洞使用实际分层几何，不能隔墙点选或瞬移。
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
export function teleportPoint(d:Document, space:ReturnType<typeof walkSpace>, ray:Ray) {
  if(ray.direction.y>=-1e-6)return null;
  const blocked=obstructionDistance(d,ray,space.rs);
  const candidates=space.rs.map(r=>{
    const elevation=r.room.floorElevation??0,t=(elevation-ray.origin.y)/ray.direction.y;
    return {r,t,elevation,x:ray.origin.x+t*ray.direction.x,y:ray.origin.z+t*ray.direction.z};
  }).filter(p=>p.t>0&&p.t<=blocked+.01&&contains(p.r.polygon,p)&&space.valid(p,p.elevation)).sort((a,b)=>a.t-b.t);
  const p=candidates[0];return p?{x:p.x,y:p.y,elevation:p.elevation}:null;
}
