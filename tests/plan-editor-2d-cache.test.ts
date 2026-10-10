import { expect, it, vi } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { render, type BackgroundLayer } from "../miniprogram/pkg-design/lib/plan-editor/view2d/render";
function context(){return new Proxy({} as CanvasRenderingContext2D,{get(target,key){const map=target as unknown as Record<PropertyKey,unknown>;return map[key]??(map[key]=vi.fn());}});}
it("家具预览复用结构层，视口或房间属性变化才重绘背景",()=>{
 const d=emptyDocument("cache","00000000-0000-4000-8000-000000000001","缓存回归"),v={x:0,y:0,scale:.1,width:400,height:600},ctx=context(),background=context(),layer:BackgroundLayer={canvas:{} as CanvasImageSource,ctx:background};
 d.furniture.a=furniture("chair",[450,500,850],1000,1000,0);
 render(ctx,d,v,null,[],new Set(),[],undefined,layer);expect(background.clearRect).toHaveBeenCalledTimes(1);
 render(ctx,{...d,furniture:{a:{...d.furniture.a,x:1500}}},v,"a",[],new Set(),[],undefined,layer);expect(background.clearRect).toHaveBeenCalledTimes(1);expect(ctx.drawImage).toHaveBeenCalledTimes(2);
 const changed={...d,rooms:{...d.rooms}};render(ctx,changed,v,null,[],new Set(),[],undefined,layer);expect(background.clearRect).toHaveBeenCalledTimes(2);
 render(ctx,changed,{...v,x:100},null,[],new Set(),[],undefined,layer);expect(background.clearRect).toHaveBeenCalledTimes(3);
});
it("确认缩略图省略极小空间文字，放大后显示名称和面积",()=>{
 const d=emptyDocument("labels","00000000-0000-4000-8000-000000000001","确认标注"),ctx=context();
 const room={name:"小空间",type:"unknown",anchor:{x:50,y:50},floorMaterialId:"floor-wood-1",floorElevation:0,ceilingHeight:2800};
 const rs=[{id:"tiny",room,polygon:[[[[0,0],[100,0],[100,100],[0,100],[0,0]]]] as import("../miniprogram/pkg-design/lib/plan-editor/core/geometry").MultiPolygon}];
 const v={x:50,y:50,scale:.1,width:400,height:600};
 render(ctx,d,v,null,rs,new Set(),[],undefined,undefined,{confirmation:true});
 expect(ctx.fillText).not.toHaveBeenCalled();
 render(ctx,d,{...v,scale:1},null,rs,new Set(),[],undefined,undefined,{confirmation:true});
 expect(ctx.fillText).toHaveBeenCalledWith("小空间",0,0);
 expect(ctx.fillText).toHaveBeenCalledWith("0.01m²",0,0);
});
it("平面示意风格切换会使结构缓存失效，后续家具移动仍复用背景",()=>{
 const d=emptyDocument("style","00000000-0000-4000-8000-000000000001","样式缓存"),v={x:0,y:0,scale:.1,width:400,height:600},ctx=context(),background=context(),layer:BackgroundLayer={canvas:{} as CanvasImageSource,ctx:background};
 render(ctx,d,v,null,[],new Set(),[],undefined,layer);
 render(ctx,d,v,null,[],new Set(),[],undefined,layer,{schematic:true});expect(background.clearRect).toHaveBeenCalledTimes(2);
 render(ctx,d,v,null,[],new Set(),[],undefined,layer,{schematic:true});expect(background.clearRect).toHaveBeenCalledTimes(2);
});
