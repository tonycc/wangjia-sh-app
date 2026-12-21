import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { normalize } from "../miniprogram/pkg-design/lib/plan-editor/core/topology";
import { EditorStore } from "../miniprogram/pkg-design/lib/plan-editor/core/store";
import { menuPosition, menuHit, MENU_WIDTH, MENU_HEIGHT } from "../miniprogram/pkg-design/lib/plan-editor/view2d/item-menu";
vi.mock("../miniprogram/pkg-design/lib/plan-editor/view3d/render",()=>({Plan3D:class{}}));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/platform/local",()=>({openPlan:vi.fn()}));
vi.mock("../miniprogram/services/api",()=>({getSelectedPlan:()=>null}));
let definition:Record<string,unknown>={};
beforeAll(async()=>{vi.stubGlobal("Page",(value:Record<string,unknown>)=>{definition=value;});await import("../miniprogram/pkg-design/plan-editor/index");});
afterEach(()=>{vi.clearAllMocks();});
// 画布绘制调用全部记录为空操作，浮窗按真实重绘流程生成。
const ctx=new Proxy({} as Record<string,unknown>,{get:(t,k)=>typeof k==="string"&&k in t?t[k]:k==="canvas"?{toDataURL:()=>""}:()=>({width:10}),set:(t,k,v)=>{t[k as string]=v;return true;}}) as unknown as CanvasRenderingContext2D;
// 点选家具后画布保持可交互：2D 在家具旁的画布上画出旋转、替换、删除浮窗，不打开遮住画布的面板，可接着拖动。
function host(mode:"2d"|"3d"){
  const d=emptyDocument("drag","00000000-0000-4000-8000-000000000001","拖动");
  [[0,0],[6000,0],[6000,5000],[0,5000]].forEach(([x,y],i)=>{d.nodes[`n${i}`]={x,y};d.walls[`w${i}`]={a:`n${i}`,b:`n${(i+1)%4}`,thickness:200,bottom:0,top:2800,structure:"unknown"};});
  d.rooms.r={type:"living",name:"客厅",anchor:{x:3000,y:2500},floorMaterialId:"floor-wood-1",floorElevation:0,ceilingHeight:2800};
  d.furniture.sofa={categoryId:"sofa",presetId:"sofa-1",x:3000,y:2500,width:2000,depth:900,height:850,rotation:0,origin:"auto",locked:false};
  const store=new EditorStore(normalize(d,[]));
  // 视口：世界 (3000,2500) 位于屏幕 (200,300)，0.1 px/mm。
  const viewport={x:3000,y:2500,scale:.1,width:400,height:600};
  const h=Object.assign({},definition,{data:{...(definition.data as object),mode,loading:false},alive:true,store,viewport,ctx,
    three:{busy:false,pickWall:()=>null,pick:()=>"sofa",update:vi.fn()},openDrawer:vi.fn(),setData(patch:object){Object.assign(this.data,patch);}}) as Record<string,any>;
  return {h,store};
}
const tap=(h:Record<string,any>,x:number,y:number)=>{h.touchStart({touches:[{x,y}]});h.touchEnd();};
it("2D 点选家具在画布上显示浮窗，不打开面板，选中后可直接拖动", () => {
  const {h,store}=host("2d");
  tap(h,200,300);
  expect(store.selected).toBe("sofa");expect(h.openDrawer).not.toHaveBeenCalled();expect(h.menu).not.toBeNull();
  const before=store.document.furniture.sofa.x;
  h.touchStart({touches:[{x:200,y:300}]});h.touchMove({touches:[{x:240,y:300}]});
  expect(h.menu).toBeNull(); // 拖动中不画浮窗
  h.touchEnd();
  expect(store.document.furniture.sofa.x).not.toBe(before);expect(h.menu).not.toBeNull();
  tap(h,20,20);expect(store.selected).toBeNull();expect(h.menu).toBeNull();
});
it("浮窗贴在家具下方居中并避开旋转手柄；下方放不下时移到上方", () => {
  const {h}=host("2d"),f={categoryId:"sofa",presetId:"sofa-1",x:3000,y:2500,width:2000,depth:900,height:850,rotation:0,origin:"auto" as const,locked:true};
  // 沙发在屏幕上占 200×90 px，中心 (200,300)：浮窗宽 186，放在下沿 10 px 处。
  expect(menuPosition(h.viewport,f)).toEqual({x:107,y:355});
  // 可旋转时手柄在背侧（屏幕下方）28 px，连同「旋转」字样一起避让。
  expect(menuPosition(h.viewport,{...f,locked:false}).y).toBeGreaterThanOrEqual(345+28+24);
  expect(menuPosition({...h.viewport,y:2500-2600},f).y+MENU_HEIGHT).toBeLessThanOrEqual(600-45);
});
it("点浮窗按钮执行旋转、删除，点浮窗空白处不会改选或拖动", () => {
  const {h,store}=host("2d");
  tap(h,200,300);
  const m=h.menu,col=(i:number)=>m.x+MENU_WIDTH/3*(i+.5);
  tap(h,col(0),m.y+20);
  expect(store.document.furniture.sofa.rotation).toBe(90);expect(store.selected).toBe("sofa");
  expect(menuHit(h.menu,{x:h.menu.x+MENU_WIDTH+5,y:h.menu.y})).toBeNull();
  tap(h,h.menu.x+MENU_WIDTH/3*2.5,h.menu.y+20);
  expect(store.document.furniture.sofa).toBeUndefined();expect(store.selected).toBeNull();expect(h.menu).toBeNull();
  store.undo();expect(store.document.furniture.sofa.rotation).toBe(90);
});
it("锁定家具的浮窗按钮不可用，点到也不改动", () => {
  const {h,store}=host("2d");
  store.setLocked("sofa",true);tap(h,200,300);
  expect(h.menu.actions.every((a:{disabled:boolean})=>a.disabled)).toBe(true);
  tap(h,h.menu.x+MENU_WIDTH/3*2.5,h.menu.y+20);
  expect(store.document.furniture.sofa).toMatchObject({rotation:0,locked:true});expect(store.selected).toBe("sofa");
});
it("替换用系统选项菜单选择款式", () => {
  const {h,store}=host("2d");
  tap(h,200,300);
  const showActionSheet=vi.fn((o:{itemList:string[];success:(r:{tapIndex:number})=>void})=>o.success({tapIndex:1}));vi.stubGlobal("wx",{showActionSheet});
  tap(h,h.menu.x+MENU_WIDTH/2,h.menu.y+20);
  expect(showActionSheet.mock.calls[0][0].itemList).toEqual(["自然浅色","暖木深色"]);
  expect(store.document.furniture.sofa.presetId).toBe("sofa-2");
  vi.unstubAllGlobals();
});
it("3D 点选家具仍打开详情面板", () => {
  const {h}=host("3d");
  tap(h,200,300);
  expect(h.openDrawer).toHaveBeenCalled();
});
it("3D 漫游只查看：点到家具不选中、不弹面板，只尝试瞬移到地面", () => {
  const {h,store}=host("3d");
  const teleport=vi.fn(()=>false);h.three.teleport=teleport;h.data.walking=true;
  tap(h,200,300);
  expect(store.selected).toBeNull();expect(h.openDrawer).not.toHaveBeenCalled();expect(teleport).toHaveBeenCalledWith(200,300);
});
it("目录款式的家具不提供替换：浮窗只有旋转和删除，面板没有可选款式", () => {
  const {h,store}=host("2d");
  store.updateFurniture("sofa",{presetId:"style:sofa-corner"});
  tap(h,200,300);
  expect(h.menu.actions.map((a:{id:string})=>a.id)).toEqual(["rotate","delete"]);expect(h.data.presetChoices).toEqual([]);
  const m=h.menu;
  tap(h,m.x+MENU_WIDTH*.25,m.y+20);
  expect(store.document.furniture.sofa).toMatchObject({rotation:90,presetId:"style:sofa-corner",width:2000,depth:900});
  // 换回默认款后恢复替换入口；两次选中的品类相同，不能沿用上次的空列表。
  store.updateFurniture("sofa",{presetId:"sofa-1"});h.redraw();
  expect(h.menu.actions.map((a:{id:string})=>a.id)).toEqual(["rotate","replace","delete"]);expect(h.data.presetChoices).toHaveLength(2);
  store.updateFurniture("sofa",{presetId:"style:sofa-corner"});h.redraw();
  tap(h,h.menu.x+MENU_WIDTH*.75,h.menu.y+20);
  expect(store.document.furniture.sofa).toBeUndefined();
});
