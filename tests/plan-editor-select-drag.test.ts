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
    three:{pickWall:()=>null,pick:()=>"sofa",update:vi.fn(),setVisible:vi.fn()},openDrawer:vi.fn(),setData(patch:object,cb?:()=>void){Object.assign(this.data,patch);cb?.();}}) as Record<string,any>;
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
it("点击替换弹出商品抽屉，不再调用系统选项菜单", () => {
  const {h,store}=host("2d");
  h.ctx = new Proxy({} as Record<string,unknown>,{get:(t,k)=>typeof k==="string"&&k in t?t[k]:k==="canvas"?{toDataURL:()=>"data:image/png;base64,ok"}:()=>({width:10}),set:(t,k,v)=>{t[k as string]=v;return true;}});
  tap(h,200,300);
  const showActionSheet=vi.fn();vi.stubGlobal("wx",{showActionSheet});
  tap(h,h.menu.x+MENU_WIDTH/2,h.menu.y+20);
  expect(showActionSheet).not.toHaveBeenCalled();
  expect(h.data.drawer).toBe("goods");
  expect(h.data.replacingFurnitureId).toBe("sofa");
  expect(h.data.furnitureChoices).toHaveLength(64);
  h.selectGoods({ currentTarget: { dataset: { id: "style:sofa-corner" } } });
  expect(h.data.drawer).toBe("");
  expect(h.data.replacingFurnitureId).toBe("");
  expect(store.document.furniture.sofa).toMatchObject({ categoryId: "sofa", presetId: "style:sofa-corner", width: 2800, depth: 1700, x: 3000, y: 2500 });
  vi.unstubAllGlobals();
});
it("3D 点选家具改为与 2D 相同的交互：画布直接绘制操作浮窗并按坐标命中旋转、替换、删除，支持直接拖动", () => {
  const {h,store}=host("3d");
  const orbit=vi.fn(), setMenu=vi.fn();
  h.canvas3d={toDataURL:()=>"data:image/png;base64,3dok"};
  h.three={
    pickWall:()=>null,
    pick:()=>"sofa",
    update:vi.fn(),
    draw:vi.fn(),
    setVisible:vi.fn(),
    setMenu,
    orbit,
    view2d:{x:3000,y:2500,scale:0.1},
    groundPoint:(x:number,y:number)=>({x:3000+(x-200)*10,y:2500-(y-300)*10}),
    furnitureMenuPosition:()=>({x:107,y:355}),
  };

  // 1. 点选家具：选中并在 3D 画布直接绘制浮窗，不打开底部详情面板
  tap(h,200,300);
  expect(store.selected).toBe("sofa");
  expect(h.openDrawer).not.toHaveBeenCalled();
  expect(h.data.drawer).toBe("");
  expect(h.menu).toMatchObject({x:107,y:355});
  expect(h.menu.actions.map((a:{id:string})=>a.id)).toEqual(["rotate","replace","delete"]);
  expect(setMenu).toHaveBeenLastCalledWith(h.menu);

  // 2. 3D 按住已选中家具拖动：沿水平面移动家具（不旋转视角），touchStart 不触发冗余 3D 重绘，拖动中隐藏浮窗，松手后恢复浮窗
  const beforeX=store.document.furniture.sofa.x;
  h.three.update.mockClear();
  h.touchStart({touches:[{x:200,y:300}]});
  expect(h.three.update).not.toHaveBeenCalled();
  h.touchMove({touches:[{x:240,y:300}]});
  expect(h.menu).toBeNull();
  expect(setMenu).toHaveBeenLastCalledWith(null);
  expect(orbit).not.toHaveBeenCalled();
  h.touchEnd();
  expect(store.document.furniture.sofa.x).not.toBe(beforeX);
  expect(h.menu).toMatchObject({x:107,y:355});

  // 3. 3D 直接点击画布浮窗按钮：旋转 90°
  const col=(i:number)=>h.menu.x+MENU_WIDTH/3*(i+.5), my=h.menu.y+20;
  tap(h,col(0),my);
  expect(store.document.furniture.sofa.rotation).toBe(90);

  // 4. 3D 直接点击画布浮窗按钮：替换弹出商品抽屉并原地替换
  tap(h,col(1),my);
  expect(h.data.drawer).toBe("goods");
  expect(h.data.replacingFurnitureId).toBe("sofa");
  h.selectGoods({currentTarget:{dataset:{id:"style:sofa-corner"}}});
  expect(h.data.drawer).toBe("");
  expect(store.document.furniture.sofa).toMatchObject({categoryId:"sofa",presetId:"style:sofa-corner",rotation:90});

  // 5. 3D 直接点击画布浮窗按钮：删除家具并隐藏浮窗
  tap(h,col(2),my);
  expect(store.document.furniture.sofa).toBeUndefined();
  expect(store.selected).toBeNull();
  expect(h.menu).toBeNull();
  expect(setMenu).toHaveBeenLastCalledWith(null);
});
it("目录款式的家具同样提供旋转、替换、删除三个浮窗按钮", () => {
  const {h,store}=host("2d");
  store.updateFurniture("sofa",{presetId:"style:sofa-corner"});
  tap(h,200,300);
  expect(h.menu.actions.map((a:{id:string})=>a.id)).toEqual(["rotate","replace","delete"]);
  const m=h.menu;
  tap(h,m.x+MENU_WIDTH/3*0.5,m.y+20);
  expect(store.document.furniture.sofa).toMatchObject({rotation:90,presetId:"style:sofa-corner",width:2000,depth:900});
  tap(h,m.x+MENU_WIDTH/3*2.5,m.y+20);
  expect(store.document.furniture.sofa).toBeUndefined();
});
