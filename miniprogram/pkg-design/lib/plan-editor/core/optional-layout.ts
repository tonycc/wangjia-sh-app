// 在已验证的核心组上补充容量；每次改善仍检查本体、使用面、门区和通路。
import { roomOptions } from "./room-options";
import type { Document, Furniture, Point } from "./model";
import type { Region } from "./projection";
import { wallCandidates, sideBedCandidates, catalog, furniture, reducedFurniture, roomWallSpans } from "./layout-candidates";
import { local, entrances, footprint } from "./layout-space";
import { distance, area, add as plus, sub, mul, unit, normal, overlapArea } from "./geometry";
import { backSupport } from "./layout-quality";
import { supportedCounter, kitchenIssues } from "./kitchen-layout";
const BEDROOM_DESK_AREA = 10e6;

export function bedsideCandidates(bed: Furniture, side: number): Furniture[] {
  return catalog.categories.nightstand.sizes.map(size => {
    const p = local(bed, side * (bed.width / 2 + size[0] / 2 + 20), -bed.depth / 2 + size[1] / 2);
    return furniture("nightstand", size, p.x, p.y, bed.rotation);
  });
}

// 边几贴沙发扶手一侧，背面与沙发靠背平齐。
export function sofaSideCandidates(sofa: Furniture, side: number): Furniture[] {
  return catalog.categories["side-table"].sizes.map(size => {
    const p = local(sofa, side * (sofa.width / 2 + size[0] / 2 + 20), -sofa.depth / 2 + size[1] / 2);
    return furniture("side-table", size, p.x, p.y, sofa.rotation);
  });
}
// 地毯与沙发同向，后缘压入沙发前沿 200 mm，覆盖茶几；宽度不超过沙发两侧各 200 mm。
export function rugCandidates(sofa: Furniture, coffee: Furniture): Furniture[] {
  return catalog.categories.rug.sizes.filter(size => size[0] <= sofa.width + 400 && size[0] >= coffee.width + 400).map(size => {
    const p = local(sofa, 0, sofa.depth / 2 - 200 + size[1] / 2);
    return furniture("rug", size, p.x, p.y, sofa.rotation);
  }).filter(rug => overlapArea(footprint(rug), footprint(coffee)) >= coffee.width * coffee.depth - 1);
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

// entry：推定入户门的中心与所在房间；入户收纳只补在入户门旁。
export function optionalFurniture(d:Document,r:Region,base:Furniture[],accept:(f:Furniture,others:Furniture[])=>boolean,passes:(items:Furniture[])=>boolean,preference:(items:Furniture[])=>number=()=>0,entry?:{roomId:string;center:Point}):Furniture[]{
  let items=[...base];
  // 每类附加件使用各自的通路检查配额（默认 8 次），前一类用完不影响后一类。
  // 先过滤几何，再消耗通路配额；非法的前八个墙位不能遮蔽后面的合法位置。
  const add=(candidates:Furniture[],limit=8)=>{
    let evaluations=0;
    for(const f of candidates.slice(0,48)){
      if(evaluations>=limit)return false;
      if(!accept(f,items))continue;
      evaluations++;if(passes([...items,f])){items.push(f);return true;}
    }
    return false;
  };
  // 定制柜按所在墙段的剩余长度加宽（100 mm 取整），贴靠墙段中离原位置较近的一端；
  // 放不下时再在同朝向墙位上比较较大的标准档。每件独立 4 次通路检查。
  const widen=(current:Furniture,max:number,keep:(f:Furniture)=>boolean=()=>true)=>{
    let evaluations=0;
    const rest=items.filter(f=>f!==current),support=backSupport(d,r,current),tried:Furniture[]=[];
    if(support){
      const w=d.walls[support.span.wallId],a=d.nodes[w.a],u=unit(sub(d.nodes[w.b],a));
      const length=support.free[1]-support.free[0]-20,nearStart=support.offset-support.free[0]<=support.free[1]-support.offset;
      for(let width=Math.min(max,Math.floor(length/100)*100);width>current.width;width-=300){
        const t=nearStart?support.free[0]+10+width/2:support.free[1]-10-width/2,shift=t-support.offset;
        tried.push({...current,width,x:current.x+u.x*shift,y:current.y+u.y*shift});
      }
    }
    tried.push(...wallCandidates(d,r,current.categoryId,40).filter(c=>c.item.width>current.width&&c.item.rotation===current.rotation)
      .sort((a,b)=>b.item.width-a.item.width||distance(a.item,current)-distance(b.item,current)).map(c=>c.item));
    for(const item of tried){
      if(evaluations>=4)break;
      if(!keep(item)||!accept(item,rest))continue;
      evaluations++;if(passes([...rest,item])){items=items.map(f=>f===current?item:f);return;}
    }
  };
  if(r.room.type==="bedroom"){
    // 原有双侧床位不足双人容量时，才比较贴墙双人床；换床最多 6 次通路检查。
    const previousBed=items.find(f=>f.categoryId==="bed");
    if(previousBed&&previousBed.width<1500){
      let evaluations=0;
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
      if(!improve(beds,4))improve(sideBedCandidates(d,r,f=>accept(f,rest)),6);
    }
    const bed=items.find(f=>f.categoryId==="bed");
    // 床头柜每侧独立 4 次检查；床头使用优先于附加书桌，只有剩余空间可用时再加书桌。
    if(bed)for(const side of [-1,1])add(bedsideCandidates(bed,side),4);
    // 双人床两侧都放不下床头柜时，改比较床头靠墙、能配至少一个床头柜的床位，衣柜随之换位，独立 6 次通路检查。
    // 10 m² 以下的小卧室可为床头柜把床缩到 1500 mm（2026-10-10 确认：小卧室床头柜优先于 1800 床宽，房间记为减配）；
    // 其余卧室只换同宽床位，仍按「先缩衣柜再缩床」。
    if(bed&&bed.width>=1500&&!items.some(f=>f.categoryId==="nightstand")){
      const rest=items.filter(f=>!["bed","wardrobe"].includes(f.categoryId)),current=items.find(f=>f.categoryId==="wardrobe");
      const beds=[...wallCandidates(d,r,"bed",60),...sideBedCandidates(d,r,f=>accept(f,rest))].filter(c=>c.item.width>=(area(r.polygon)<BEDROOM_DESK_AREA?1500:bed.width)&&!!backSupport(d,r,c.item))
        .sort((a,b)=>b.item.width-a.item.width||b.score-a.score).map(c=>c.item);
      const wardrobes=[...(current?[current]:[]),...wallCandidates(d,r,"wardrobe",40).sort((a,b)=>a.tier-b.tier||b.score-a.score).map(c=>c.item)];
      let evaluations=0;
      search:for(const next of beds){
        if(evaluations>=6)break;
        if(!accept(next,rest))continue;
        for(const side of [-1,1])for(const stand of bedsideCandidates(next,side)){
          if(!accept(stand,[...rest,next]))continue;
          const closet=current?wardrobes.find(w=>accept(w,[...rest,next,stand])):undefined;
          if(current&&!closet)continue;
          const choice=[...rest,next,stand,...(closet?[closet]:[])];
          evaluations++;if(passes(choice)){items=choice;break search;}
          if(evaluations>=6)break search;
        }
      }
    }
    if(area(r.polygon)>=BEDROOM_DESK_AREA)add(wallCandidates(d,r,"desk",24).map(c=>c.item),4);
    // 床头柜、书桌之后，衣柜按所在墙段的剩余长度加宽（最宽 3600 mm）。
    const wardrobe=items.find(f=>f.categoryId==="wardrobe");
    if(wardrobe)widen(wardrobe,3600);
  }
  if(r.room.type==="kitchen"){
    // 厨房按「台面尽量连续、冰箱入链」补件，使用独立的检查配额。
    const doors=entrances(d,r),doorDistance=(p:Point)=>doors.length?Math.min(...doors.map(q=>distance(p,q))):0;
    const modules=["sink","stove","kitchen-cabinet"],quota={left:12};
    const place=(f:Furniture)=>{
      if(quota.left<=0||!supportedCounter(d,r,f)||!accept(f,items))return false;
      quota.left--;if(!passes([...items,f]))return false;
      items.push(f);if(kitchenIssues(items).length){items.pop();return false;}
      return true;
    };
    const fridgeSizes=catalog.categories.refrigerator.sizes;
    let fridge=items.some(f=>f.categoryId==="refrigerator");
    // 1. 主台面未占用的墙上做副台面：冰箱在远离门的一端，后接 600 mm 柜体，形成 L/U 形。
    const spans=roomWallSpans(d,r).filter(span=>span.end-span.start>=1200&&!items.some(f=>modules.includes(f.categoryId)&&backSupport(d,r,f,[span])))
      .sort((a,b)=>(b.end-b.start)-(a.end-a.start));
    for(const span of spans){
      if(fridge||quota.left<=0)break;
      const w=d.walls[span.wallId],a=d.nodes[w.a],u=unit(sub(d.nodes[w.b],a)),n=mul(normal(u),span.side);
      const rotation=Math.atan2(u.y,u.x)*180/Math.PI+(span.side<0?180:0);
      const at=(t:number,depth:number)=>plus(plus(a,mul(u,t)),mul(n,w.thickness/2+depth/2+10));
      const fromStart=doorDistance(at(span.start,600))>=doorDistance(at(span.end,600)),dir=fromStart?1:-1;
      for(const fridgeSize of fridgeSizes){
        let cursor=fromStart?span.start:span.end;const run:Furniture[]=[];
        for(const [category,size] of [["refrigerator",fridgeSize],...Array.from({length:4},()=>["kitchen-cabinet",[600,600,850]])] as [string,number[]][]){
          const t=cursor+dir*size[0]/2;if(t-size[0]/2<span.start-1||t+size[0]/2>span.end+1)break;
          const p=at(t,size[1]),f=furniture(category,size,p.x,p.y,rotation);
          if(!place(f))break;run.push(f);cursor+=dir*size[0];
        }
        if(run.length){fridge=run.some(f=>f.categoryId==="refrigerator");break;}
      }
    }
    // 2. 主台面两端沿墙继续延伸 600 mm 柜体，最多三节。
    for(let step=0;step<3;step++){
      const extras:Furniture[]=[];
      for(const end of items.filter(f=>modules.includes(f.categoryId)&&f.depth===600))for(const side of [-1,1]){
        const p=local(end,side*(end.width+600)/2,0);extras.push(furniture("kitchen-cabinet",[600,600,850],p.x,p.y,end.rotation));
      }
      if(!extras.some(place))break;
    }
    // 3. 冰箱贴主台面一端（背面与柜体平齐）；仍放不下时才按离门最近的墙位放。
    if(!fridge)for(const size of fridgeSizes){
      for(const end of items.filter(f=>modules.includes(f.categoryId)&&f.depth===600))for(const side of [-1,1]){
        if(fridge)break;
        const p=local(end,side*(end.width+size[0])/2,(size[1]-end.depth)/2),f=furniture("refrigerator",size,p.x,p.y,end.rotation);
        fridge=place(f);
      }
      if(fridge)break;
    }
    if(!fridge){
      const candidates=wallCandidates(d,r,"refrigerator",40);
      if(doors.length)candidates.sort((a,b)=>doorDistance(a.item)-doorDistance(b.item));
      const preferred=candidates.filter(c=>!reducedFurniture(c.item));
      add([...preferred,...candidates.filter(c=>!preferred.includes(c))].map(c=>c.item));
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
  // 入户收纳：入户门在客厅、餐厅或玄关/门厅时，在门 1.5 m 内靠墙补鞋柜；过道、走廊及其他房间不放。
  const entryRoom=["living","living_dining","dining"].includes(r.room.type)||r.room.type==="hallway"&&/玄关|门厅/.test(r.room.name);
  if(entry&&entry.roomId===r.id&&entryRoom){
    const near=(f:Furniture)=>distance(f,entry.center)<=1500+f.width/2;
    add(wallCandidates(d,r,"shoe-cabinet",24).filter(c=>near(c.item)).sort((a,b)=>a.tier-b.tier||distance(a.item,entry.center)-distance(b.item,entry.center)).map(c=>c.item));
    // 玄关柜同样按墙段加宽，最宽 1800 mm，且仍须在入户门 1.5 m 范围内。
    const shoe=items.find(f=>f.categoryId==="shoe-cabinet"&&!base.includes(f));
    if(shoe)widen(shoe,1800,near);
  }
  // 会客区最后补边几和地毯：边几一张即可；地毯只与沙发、茶几、单椅、边几重叠，不压电视柜、餐桌和柜体。
  if(r.room.type==="living"||r.room.type==="living_dining"){
    const sofa=items.find(f=>f.categoryId==="sofa"),coffee=items.find(f=>f.categoryId==="coffee-table");
    if(sofa)for(const side of [1,-1])if(add(sofaSideCandidates(sofa,side),2))break;
    if(sofa&&coffee){
      const seating=["sofa","coffee-table","lounge-chair","side-table"];
      add(rugCandidates(sofa,coffee).filter(rug=>items.every(f=>seating.includes(f.categoryId)||overlapArea(footprint(rug),footprint(f))<=1)),3);
    }
  }
  if(r.room.type==="balcony"){
    add(wallCandidates(d,r,"sink",24).map(c=>c.item));
    // 阳台补高柜收纳（不挡窗由墙位候选按窗台高度过滤），有洗衣房时阳台也不只剩一个水槽柜。
    add(wallCandidates(d,r,"storage-cabinet",24).map(c=>c.item));
  }
  return items;
}
