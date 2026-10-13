import { expect, it, vi } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { polygon, contains } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { regions, type Region } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { roomView, fitRoomView, inRoomView } from "../miniprogram/pkg-design/lib/plan-editor/view2d/room-view";
import { render, hit, screen, type BackgroundLayer } from "../miniprogram/pkg-design/lib/plan-editor/view2d/render";
import { drawFurniture } from "../miniprogram/pkg-design/lib/plan-editor/view2d/symbol";
vi.mock("../miniprogram/pkg-design/lib/plan-editor/view2d/symbol",()=>({drawFurniture:vi.fn()}));
function fixture(){
 const d=emptyDocument("rooms","00000000-0000-4000-8000-000000000001","单空间");
 d.nodes={a:{x:0,y:0},b:{x:3000,y:0},c:{x:6000,y:0},d:{x:6000,y:3000},e:{x:3000,y:3000},f:{x:0,y:3000}};
 for(const [id,a,b] of [["ab","a","b"],["bc","b","c"],["cd","c","d"],["de","d","e"],["ef","e","f"],["fa","f","a"],["be","b","e"]]) d.walls[id]={a,b,thickness:100,bottom:0,top:2800,structure:"partition"};
 const room={type:"bedroom",floorMaterialId:"floor-wood-1",floorElevation:0,ceilingHeight:2800};
 d.rooms={left:{...room,name:"左卧室",anchor:{x:1500,y:1500}},right:{...room,name:"右卧室",anchor:{x:4500,y:1500}}};
 d.furniture={leftChair:furniture("chair",[450,500,850],1500,1500,0),rightChair:furniture("chair",[600,600,850],4500,1500,0)};
 return d;
}
function context(){return new Proxy({} as CanvasRenderingContext2D,{get(target,key){const map=target as unknown as Record<PropertyKey,unknown>;return map[key]??(map[key]=vi.fn());}});}
it("单空间仅绘制本房间家具和名称，切回全屋使背景缓存失效并恢复全部内容",()=>{
 const d=fixture(),before=JSON.stringify(d),rs=regions(d),ctx=context(),background=context(),layer:BackgroundLayer={canvas:{} as CanvasImageSource,ctx:background},v={x:3000,y:1500,scale:.05,width:400,height:600};
 vi.mocked(drawFurniture).mockClear();render(ctx,d,v,null,rs,new Set(),[],undefined,layer,{schematic:true,onlyRoom:"left"});
 expect(drawFurniture).toHaveBeenCalledTimes(1);expect(ctx.fillText).toHaveBeenCalledWith("左卧室",0,0);expect(ctx.fillText).not.toHaveBeenCalledWith("右卧室",0,0);expect(background.clip).toHaveBeenCalledWith("evenodd");
 vi.mocked(drawFurniture).mockClear();render(ctx,d,v,null,rs,new Set(),[],undefined,layer,{schematic:true,onlyRoom:"right"});expect(drawFurniture).toHaveBeenCalledTimes(1);expect(background.clearRect).toHaveBeenCalledTimes(2);
 vi.mocked(drawFurniture).mockClear();render(ctx,d,v,null,rs,new Set(),[],undefined,layer,{schematic:true,onlyRoom:""});expect(drawFurniture).toHaveBeenCalledTimes(2);expect(background.clearRect).toHaveBeenCalledTimes(3);expect(JSON.stringify(d)).toBe(before);
});
it("隐藏家具不可点击，全屋恢复点击；相邻房间不属于所选空间",()=>{
 const d=fixture(),view=roomView(d,"left");expect(inRoomView(view,d.furniture.rightChair)).toBe(false);
 expect(hit(d,{x:4500,y:1500},"left")).toBeNull();expect(hit(d,{x:1500,y:1500},"left")).toBe("leftChair");expect(hit(d,{x:4500,y:1500},"")).toBe("rightChair");
});
it("单空间视口避让底部选择面板，关闭后恢复画布中央",()=>{
 const d=fixture(),v={x:0,y:0,scale:.1,width:400,height:600};
 const focused=fitRoomView(d,v,"left",160),point=screen(focused,{x:1500,y:1500});expect(point.x).toBeCloseTo(200);expect(point.y).toBeCloseTo(220);
 const closed=fitRoomView(d,focused,"left");expect(screen(closed,{x:1500,y:1500}).y).toBeCloseTo(300);
 const all=fitRoomView(d,closed,"");expect(all.x).toBe(3000);expect(all.scale).toBeLessThan(closed.scale);
});
it("L 形空间按轮廓裁剪并保留归属飘窗，不纳入缺角处的其他房间",()=>{
 const d=fixture(),room=d.rooms.left;
 const rs:Region[]=[{id:"left",room,polygon:polygon([{x:0,y:0},{x:3000,y:0},{x:3000,y:1000},{x:1000,y:1000},{x:1000,y:3000},{x:0,y:3000}])},
 {id:"recess",parentRoomId:"left",room:{...room,type:"window_recess"},polygon:polygon([{x:100,y:3000},{x:900,y:3000},{x:900,y:3500},{x:100,y:3500}])}];
 const view=roomView(d,"left",rs)!;expect(contains(view.clip,{x:2500,y:2500})).toBe(false);expect(inRoomView(view,{x:500,y:3250})).toBe(true);expect(contains(view.clip,{x:-40,y:500})).toBe(true);
});
