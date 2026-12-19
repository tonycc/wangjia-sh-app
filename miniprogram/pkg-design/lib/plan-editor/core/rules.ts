import { isOpenShower } from "./shower";
import { clearsFloor, isWallMounted } from "./floor-items";
import { catalog } from "./layout";
import type { Document } from "./model";
import { box, union, contains, bounds, polygon, overlapArea, outsideArea } from "./geometry";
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
    // 墙饰挂在墙上、不占地面：不检查飘窗、地面边界和门区，只要求中心在房间内（允许略微嵌墙）。
    const onFloor=!isWallMounted(item.f);
    if(onFloor&&rs.some(r=>r.parentRoomId&&overlapArea(item.footprint,r.polygon)>1))result.push({id:item.id,message:"家具占用附属飘窗区域"});
    if(!onFloor&&!rs.some(r=>contains(r.polygon,{x:item.f.x,y:item.f.y})))result.push({id:item.id,message:"不在房间内"});
    if(onFloor&&outsideArea(item.footprint,available)>1)result.push({id:item.id,message:"家具超出可用地面或与墙柱重叠"});
    if(onFloor&&!isOpenShower(item.f)&&doorZones.some(p=>overlapArea(p,item.footprint)>1))result.push({id:item.id,message:"家具可能占用门口通行空间"});
    if(isOpenShower(item.f)&&!rs.some(r=>r.room.type==="bathroom"&&outsideArea(item.footprint,r.polygon)<=1))result.push({id:item.id,message:"开放式淋浴区须位于卫生间"});
    const base=rs.find(r=>contains(r.polygon,{x:item.f.x,y:item.f.y}))?.room.floorElevation??0,bottom=base+(item.f.elevation??0);
    // 墙饰四边各收进 2mm（与平台一致），避免墙内与墙面齐平的梁因取整误差被判为相碰。
    const body=onFloor?item.footprint:box(item.f.x,item.f.y,item.f.width-4,item.f.depth-4,item.f.rotation);
    if(Object.values(d.structuralElements).some(e=>e.kind==="beam"&&e.bottom!=null&&e.top!=null&&bottom+item.f.height>e.bottom&&bottom<e.top&&overlapArea(polygon(e.polygon),body)>1))result.push({id:item.id,message:"家具与低梁冲突"});
  }
  for(let i=0;i<entries.length;i++)for(let j=i+1;j<entries.length;j++){
    const a=entries[i],b=entries[j];if(clearsFloor(a.f)||clearsFloor(b.f))continue;if(a.b.maxX<=b.b.minX||b.b.maxX<=a.b.minX||a.b.maxY<=b.b.minY||b.b.maxY<=a.b.minY)continue;
    if(overlapArea(a.footprint,b.footprint)>1){result.push({id:a.id,message:"家具相互重叠"},{id:b.id,message:"家具相互重叠"});}
  }
  return result.filter((p,i)=>result.findIndex(q=>q.id===p.id&&q.message===p.message)===i).map(p=>({...p,message:`${catalog.categories[d.furniture[p.id].categoryId]?.label??"家具"}：${p.message}`}));
}
