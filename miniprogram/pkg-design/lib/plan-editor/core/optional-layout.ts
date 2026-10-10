// 在已验证的核心组上补充容量；每次改善仍检查本体、使用面、门区和通路。
import { roomOptions } from "./room-options";
import type { Document, Furniture } from "./model";
import type { Region } from "./projection";
import { wallCandidates, sideBedCandidates, catalog, furniture, reducedFurniture } from "./layout-candidates";
import { local, entrances } from "./layout-space";
import { distance, area } from "./geometry";
import { supportedCounter, kitchenIssues } from "./kitchen-layout";
const BEDROOM_DESK_AREA = 10e6;

export function bedsideCandidates(bed: Furniture, side: number): Furniture[] {
  return catalog.categories.nightstand.sizes.map(size => {
    const p = local(bed, side * (bed.width / 2 + size[0] / 2 + 20), -bed.depth / 2 + size[1] / 2);
    return furniture("nightstand", size, p.x, p.y, bed.rotation);
  });
}

// 单椅靠近沙发端部、向会客中心斜转；不能把茶几正下方的主通道当成座位。
export function conversationSeats(items: Furniture[]): Furniture[] {
  const coffee=items.find(f=>f.categoryId==="coffee-table"),sofa=items.find(f=>f.categoryId==="sofa");
  if(!coffee||!sofa)return [];
  const result:Furniture[]=[];
  for(const size of catalog.categories["lounge-chair"].sizes)for(const side of [1,-1])
    for(const gap of [650,750,850])for(const inset of [650,500,350]){
      const p=local(coffee,side*(coffee.width/2+gap+size[1]/2),-inset);
      const rotation=Math.atan2(coffee.y-p.y,coffee.x-p.x)*180/Math.PI-90;
      result.push(furniture("lounge-chair",size,p.x,p.y,rotation));
    }
  return result;
}

export function optionalFurniture(d:Document,r:Region,base:Furniture[],accept:(f:Furniture,others:Furniture[])=>boolean,passes:(items:Furniture[])=>boolean,preference:(items:Furniture[])=>number=()=>0):Furniture[]{
  let items=[...base], evaluations=0;
  // 先过滤几何，再消耗通路配额；非法的前八个墙位不能遮蔽后面的合法位置。
  const add=(candidates:Furniture[])=>{
    for(const f of candidates.slice(0,48)){
      if(evaluations>=8)return false;
      if(!accept(f,items))continue;
      evaluations++;if(passes([...items,f])){items.push(f);return true;}
    }
    return false;
  };
  if(r.room.type==="bedroom"){
    // 原有双侧床位不足双人容量时，才在同一有界改善配额内比较贴墙双人床。
    const previousBed=items.find(f=>f.categoryId==="bed");
    if(previousBed&&previousBed.width<1500){
      const rest=items.filter(f=>!["bed","wardrobe"].includes(f.categoryId));
      const beds=wallCandidates(d,r,"bed",60).filter(c=>c.item.width>=1500);
      const wardrobes=wallCandidates(d,r,"wardrobe",40);
      const improve = (candidates: typeof beds, limit: number) => {
        const choices=roomOptions([candidates,wardrobes],(f,others)=>accept(f,[...rest,...others]),undefined,()=>0,"bed",preference)
          .filter(o=>o.items.some(f=>f.categoryId==="bed")&&o.items.some(f=>f.categoryId==="wardrobe"))
          .sort((a,b)=>preference(b.items)-preference(a.items)||a.reduced-b.reduced||b.score-a.score);
        for(const choice of choices){
          if(evaluations>=limit)break;
          evaluations++;if(passes([...rest,...choice.items])){items=[...rest,...choice.items];return true;}
        }
        return false;
      };
      // 先保留原有床头靠墙解；失败后联合比较长边贴墙的床和换位衣柜。
      // 使用同一几何检查配额，最多再用到第六次通路检查，给附加件保留两次。
      if(!improve(beds,4))improve(sideBedCandidates(d,r,f=>accept(f,rest)),6);
    }
    const bed=items.find(f=>f.categoryId==="bed"),wardrobe=items.find(f=>f.categoryId==="wardrobe");
    // 保持已验证的床位；在同朝向墙位上比较较大衣柜，避免早期剪枝留下不必要的小档。
    if(wardrobe){
      const rest=items.filter(f=>f!==wardrobe);
      const candidates=wallCandidates(d,r,"wardrobe",40).filter(c=>c.item.width>wardrobe.width&&c.item.rotation===wardrobe.rotation)
        .sort((a,b)=>b.item.width-a.item.width||distance(a.item,wardrobe)-distance(b.item,wardrobe));
      for(const {item} of candidates){
        if(evaluations>=4)break;
        if(!accept(item,rest))continue;
        evaluations++;if(passes([...rest,item])){items=items.map(f=>f===wardrobe?item:f);break;}
      }
    }
    // 床头使用优先于附加书桌；只有剩余空间可用时再加书桌。
    if(bed)for(const side of [-1,1])add(bedsideCandidates(bed,side));
    if(area(r.polygon)>=BEDROOM_DESK_AREA)add(wallCandidates(d,r,"desk",24).map(c=>c.item));
  }
  if(r.room.type==="kitchen"){
    const candidates=wallCandidates(d,r,"refrigerator",40),doors=entrances(d,r);
    if(doors.length)candidates.sort((a,b)=>Math.min(...doors.map(p=>distance(a.item,p)))-Math.min(...doors.map(p=>distance(b.item,p))));
    const preferred=candidates.filter(c=>!reducedFurniture(c.item));
    add([...preferred,...candidates.filter(c=>!preferred.includes(c))].map(c=>c.item));
    // 给冰箱保留位置后，沿已有柜链端部补备餐柜；不以塞满地面作为目标。
    // 普通备餐面目标 1200 mm，最多补两节，转角柜不代替直线操作台。
    for(let step=0;step<2;step++){
      const width=items.filter(f=>f.categoryId==="kitchen-cabinet"&&f.depth===600).reduce((n,f)=>n+f.width,0);
      if(width>=1200||kitchenIssues(items).length)break;
      const extras:Furniture[]=[];
      for(const size of catalog.categories["kitchen-cabinet"].sizes.filter(s=>s[1]===600&&s[0]<=1200-width))
        for(const end of items.filter(f=>["sink","stove","kitchen-cabinet"].includes(f.categoryId)&&f.depth===600))
          for(const side of [-1,1]){
            const p=local(end,side*(end.width+size[0])/2,0),f=furniture("kitchen-cabinet",size,p.x,p.y,end.rotation);
            if(supportedCounter(d,r,f)&&!kitchenIssues([...items,f]).length)extras.push(f);
          }
      if(!add(extras))break;
    }
  }
  if(r.room.type==="study")add(wallCandidates(d,r,"bookshelf",24).map(c=>c.item));
  if(r.room.type==="living"||r.room.type==="living_dining"){
    add(conversationSeats(items));
    const dining=items.find(f=>f.categoryId==="dining-set");
    // 餐边柜服务餐区，过远的空墙不应生成孤立柜子。
    if(dining)add(wallCandidates(d,r,"sideboard",24).filter(c=>distance(c.item,dining)<=3000)
      .sort((a,b)=>distance(a.item,dining)-distance(b.item,dining)).map(c=>c.item));
  }
  if(r.room.type==="hallway")add(wallCandidates(d,r,"shoe-cabinet",24).map(c=>c.item));
  if(r.room.type==="balcony")add(wallCandidates(d,r,"sink",24).map(c=>c.item));
  return items;
}
