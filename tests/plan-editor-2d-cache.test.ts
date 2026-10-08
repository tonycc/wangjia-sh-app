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
