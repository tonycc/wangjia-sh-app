// 可选家具只在核心功能和通路已通过后补充；不挤掉已有核心件。
import type { Document, Furniture } from "./model";
import type { Region } from "./projection";
import { wallCandidates, catalog, furniture } from "./layout-candidates";
import { local, entrances } from "./layout-space";
import { distance } from "./geometry";
export function optionalFurniture(d:Document,r:Region,base:Furniture[],accept:(f:Furniture,others:Furniture[])=>boolean,passes:(items:Furniture[])=>boolean):Furniture[]{
  const items=[...base];let evaluations=0;
  const add=(candidates:Furniture[])=>{
    for(const f of candidates.slice(0,8)){
      if(evaluations>=8)return;
      if(!accept(f,items))continue;
      evaluations++;if(passes([...items,f])){items.push(f);return;}
    }
  };
  if(r.room.type==="bedroom"){
    const bed=items.find(f=>f.categoryId==="bed");
    if(bed)for(const side of [-1,1])add(catalog.categories.nightstand.sizes.map(size=>{
      const p=local(bed,side*(bed.width/2+size[0]/2+20),-bed.depth/2+size[1]/2);return furniture("nightstand",size,p.x,p.y,bed.rotation);
    }));
  }
  const category=r.room.type==="kitchen"?"refrigerator":r.room.type==="study"?"bookshelf":null;
  if(category){
    const candidates=wallCandidates(d,r,category,24),doors=entrances(d,r);
    if(category==="refrigerator"&&doors.length)candidates.sort((a,b)=>Math.min(...doors.map(p=>distance(a.item,p)))-Math.min(...doors.map(p=>distance(b.item,p))));
    add(candidates.map(c=>c.item));
  }
  return items;
}
