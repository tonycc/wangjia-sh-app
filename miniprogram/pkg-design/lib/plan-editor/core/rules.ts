import { isOpenShower } from "./shower";
import { isRug } from "./floor-items";
import { catalog } from "./layout";
import type { Document } from "./model";
import { box, union, area, difference, intersection, contains, bounds, polygon } from "./geometry";
import type { Region } from "./projection";
import { doorZones as layoutDoorZones } from "./layout-space";
export interface PlacementProblem {id:string;message:string}
export function placementProblems(d:Document,rs:Region[]):PlacementProblem[]{
  if(!rs.length)return [];
  const available=union(rs[0].polygon,...rs.slice(1).map(r=>r.polygon));
  const entries=Object.entries(d.furniture).map(([id,f])=>{const footprint=box(f.x,f.y,f.width,f.depth,f.rotation);return {id,f,footprint,b:bounds(footprint)};});
  const result:PlacementProblem[]=[];
  const doorZones=layoutDoorZones(d);
  for(const item of entries){
    if(rs.some(r=>r.parentRoomId&&area(intersection(item.footprint,r.polygon))>1))result.push({id:item.id,message:"家具占用附属飘窗区域"});
    if(area(difference(item.footprint,available))>1)result.push({id:item.id,message:"家具超出可用地面或与墙柱重叠"});
    if(!isOpenShower(item.f)&&doorZones.some(p=>area(intersection(p,item.footprint))>1))result.push({id:item.id,message:"家具可能占用门口通行空间"});
    if(isOpenShower(item.f)&&!rs.some(r=>r.room.type==="bathroom"&&area(difference(item.footprint,r.polygon))<=1))result.push({id:item.id,message:"开放式淋浴区须位于卫生间"});
    const base=rs.find(r=>contains(r.polygon,{x:item.f.x,y:item.f.y}))?.room.floorElevation??0;
    if(Object.values(d.structuralElements).some(e=>e.kind==="beam"&&e.bottom!=null&&e.top!=null&&base+item.f.height>e.bottom&&base<e.top&&area(intersection(polygon(e.polygon),item.footprint))>1))result.push({id:item.id,message:"家具与低梁冲突"});
  }
  for(let i=0;i<entries.length;i++)for(let j=i+1;j<entries.length;j++){
    const a=entries[i],b=entries[j];if(isRug(a.f)||isRug(b.f))continue;if(a.b.maxX<=b.b.minX||b.b.maxX<=a.b.minX||a.b.maxY<=b.b.minY||b.b.maxY<=a.b.minY)continue;
    if(area(intersection(a.footprint,b.footprint))>1){result.push({id:a.id,message:"家具相互重叠"},{id:b.id,message:"家具相互重叠"});}
  }
  return result.filter((p,i)=>result.findIndex(q=>q.id===p.id&&q.message===p.message)===i).map(p=>({...p,message:`${catalog.categories[d.furniture[p.id].categoryId]?.label??"家具"}：${p.message}`}));
}
