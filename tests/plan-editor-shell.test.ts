import { afterEach, expect, it, vi } from "vitest";
import { shellControls, shellData } from "../miniprogram/pkg-design/plan-editor/editor-shell";
const api=vi.hoisted(()=>({getSelectedPlan:vi.fn(()=>({plan_id:"plan"}))}));
vi.mock("../miniprogram/services/api",()=>api);
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();});
function host(){
 return { ...shellControls,data:{...shellData,mode:"2d",loading:false,readonly:false,transitioning:false},planId:"plan",alive:true,
 store:{document:{},selected:null},persistPlan:vi.fn(),reportError:vi.fn(),
 setData(patch:object,callback?:()=>void){Object.assign(this.data,patch);callback?.();} };
}
const next=(h:ReturnType<typeof host>)=>shellControls.nextStep.call(h as unknown as ThisParameterType<typeof shellControls.nextStep>);
it("下一步本地保存后进入风格页，不等待上传且阻止重复点击",async()=>{
 const h=host();let done=()=>{};const navigateTo=vi.fn(o=>{done=o.success;});vi.stubGlobal("wx",{navigateTo});
 const pending=next(h);expect(h.persistPlan).toHaveBeenCalledTimes(1);expect(navigateTo).toHaveBeenCalledWith(expect.objectContaining({url:"/pages/style-select/index?fromEditor=1"}));
 await next(h);expect(h.persistPlan).toHaveBeenCalledTimes(1);done();await pending;expect(h.data.advancing).toBe(false);
});
it("本地保存失败时保留页面，不跳转并恢复按钮",async()=>{
 const h=host();h.persistPlan.mockImplementation(()=>{throw Error("存储空间不足");});const navigateTo=vi.fn();vi.stubGlobal("wx",{navigateTo});await next(h);
 expect(navigateTo).not.toHaveBeenCalled();expect(h.reportError).toHaveBeenCalledWith(Error("存储空间不足"));expect(h.data.advancing).toBe(false);
});
it("家具面板先截取新帧，再隐藏原生 3D 画布",()=>{
 const events:string[]=[];
 const h={...host(),data:{...host().data,mode:"3d"},store:{document:{furniture:{}}},touchCancel:vi.fn(),stopJoystick:vi.fn(),refreshControls:vi.fn(),
 three:{draw:()=>events.push("draw"),setVisible:()=>events.push("hide")},canvas3d:{toDataURL:()=>{events.push("snapshot");return "data:image/png;base64,test";}}};
 shellControls.openDrawer.call(h as unknown as ThisParameterType<typeof shellControls.openDrawer>,{currentTarget:{dataset:{drawer:"more"}}} as unknown as WechatMiniprogram.BaseEvent);
 expect(events).toEqual(["draw","snapshot","hide"]);expect(h.data.drawer).toBe("more");
});
it("空间选择只改变展示状态，全屋清除高亮，无效房间不生效",()=>{
 const document={rooms:{living:{name:"客餐厅"}},furniture:{}};
 const h={...host(),focusSpace(){this.redraw();},data:{...host().data,drawer:"room",spaceChoices:[{id:"living",label:"客餐厅"}]},store:{document,selected:"sofa" as string|null},redraw:vi.fn()};
 const select=(id:string)=>shellControls.selectSpace.call(h as unknown as ThisParameterType<typeof shellControls.selectSpace>,{currentTarget:{dataset:{id}}} as unknown as WechatMiniprogram.BaseEvent);
 select("living");expect(h.data.selectedSpace).toBe("living");expect(h.store.selected).toBeNull();expect(h.store.document).toBe(document);expect(h.redraw).toHaveBeenCalledTimes(1);
 select("missing");expect(h.data.selectedSpace).toBe("living");expect(h.redraw).toHaveBeenCalledTimes(1);
 select("");expect(h.data.selectedSpace).toBe("");expect(h.redraw).toHaveBeenCalledTimes(2);
 h.data.mode="3d";select("living");expect(h.data.selectedSpace).toBe("");
});
