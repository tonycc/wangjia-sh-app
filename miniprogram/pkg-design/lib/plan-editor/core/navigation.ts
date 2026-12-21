// 漫游仅改变视角，结构、家具与保存文档均保持不变。
import { isOpenShower, type WallFinish } from "@tonycc/plan-editor";
import { clearsFloor } from "./floor-items";
import type { Document, Point } from "./model";
import { regions, structuralSurfaces, isConcealedRegion, type Surface, type Region } from "./projection";
import { add, sub, mul, unit, contains, box, union, bounds, distance, projection, lerp } from "./geometry";
import { passageTopology } from "./circulation-topology";
/** 墙面饰面向房间内移出的距离，绘制与点选共用。 */
export const WALL_FINISH_OFFSET_MM = 3;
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
  // 地毯贴地可行走、墙饰不占地面，均不作为漫游障碍。
  const furniture = Object.values(d.furniture).filter(f => !clearsFloor(f));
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
// 16 个方向在本房间内可走的距离（每 100 mm 采样，最多 6 m），用于挑起点和朝向。
function reaches(space: ReturnType<typeof walkSpace>, p: Point, elevation: number): number[] {
  const room = space.rs.find(r => contains(r.polygon, p));
  const inside = (q: Point) => space.valid(q, elevation) && (!room || contains(room.polygon, q));
  return Array.from({ length: 16 }, (_, i) => {
    const yaw = i * Math.PI / 8, dx = Math.sin(yaw), dy = Math.cos(yaw);
    let length = 0;
    while (length < 6000 && inside({ x: p.x + dx * (length + 100), y: p.y + dy * (length + 100) })) length += 100;
    return length;
  });
}
// 朝向本房间内最开阔的方向，避免一进漫游就贴着墙、家具或看向门外过道。
export function openYaw(space: ReturnType<typeof walkSpace>, p: Point, elevation: number): number {
  const list = reaches(space, p, elevation);
  return list.indexOf(Math.max(...list)) * Math.PI / 8;
}
export function startWalk(d: Document): WalkPose | null {
  // 起点优先客餐厅，其次其它房间：在该房间离锚点最近的至多 12 个空地里取四周最开阔的一点，最后按全屋网格兜底。
  const space=walkSpace(d), social=["living_dining","living","dining"];
  if (!space.ground.length) return null;
  const b=bounds(space.ground); let step=Math.max(250,Math.sqrt((b.maxX-b.minX)*(b.maxY-b.minY)/2000));
  while(Math.ceil((b.maxX-b.minX)/step)*Math.ceil((b.maxY-b.minY)/step)>2000)step*=1.01;
  const grid:Point[]=[];
  for(let y=b.minY+180;y<b.maxY;y+=step) for(let x=b.minX+180;x<b.maxX;x+=step) grid.push({x,y});
  const elevationAt=(p:Point)=>space.rs.find(r=>contains(r.polygon,p))?.room.floorElevation??0;
  const rooms=[...space.rs.filter(r=>social.includes(r.room.type)),...space.rs.filter(r=>!social.includes(r.room.type))];
  for(const r of rooms){
    const points=[r.room.anchor,...grid.filter(p=>contains(r.polygon,p)).sort((p,q)=>distance(p,r.room.anchor)-distance(q,r.room.anchor))]
      .filter(p=>contains(r.polygon,p)&&space.valid(p,elevationAt(p))).slice(0,12);
    if(!points.length)continue;
    const scored=points.map(p=>{const list=reaches(space,p,elevationAt(p));return {p,list,total:list.reduce((a,v)=>a+v,0)};}).sort((a,b)=>b.total-a.total)[0];
    return {...scored.p,elevation:elevationAt(scored.p),yaw:scored.list.indexOf(Math.max(...scored.list))*Math.PI/8,pitch:0};
  }
  for(const p of grid){const elevation=elevationAt(p);if(space.valid(p,elevation))return {...p,elevation,yaw:openYaw(space,p,elevation),pitch:0};}
  return null;
}
// 逐房间漫游的观察点：站在房间主门（连客厅或过道的门）内侧最近的空地，朝房间中心看；无门时站在离中心最近的空地。
export function roomViewpoint(d: Document, roomId: string, space = walkSpace(d)): WalkPose | null {
  const all = regions(d), r = space.rs.find(x => x.id === roomId);
  if (!r) return null;
  const elevation = r.room.floorElevation ?? 0, doors = passageTopology(d, all).doors.filter(o => o.sides.some(s => s.roomId === r.id));
  const door = doors.find(o => o.sides.some(s => s.roomId !== r.id && ["living", "living_dining", "dining", "hallway"].includes(d.rooms[s.roomId]?.type))) ?? doors[0];
  const entry = door ? door.sides.find(s => s.roomId === r.id)!.point : r.room.anchor, b = bounds(r.polygon), points: Point[] = [r.room.anchor];
  for (let y = b.minY + 75; y < b.maxY; y += 150) for (let x = b.minX + 75; x < b.maxX; x += 150) points.push({ x, y });
  const spot = points.filter(p => contains(r.polygon, p) && space.valid(p, elevation)).sort((p, q) => distance(p, entry) - distance(q, entry))[0];
  if (!spot) return null;
  const yaw = distance(spot, r.room.anchor) > 500 ? Math.atan2(r.room.anchor.x - spot.x, r.room.anchor.y - spot.y) : openYaw(space, spot, elevation);
  return { ...spot, elevation, yaw, pitch: 0 };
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
