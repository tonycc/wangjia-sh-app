import { afterEach, expect, it, vi } from "vitest";
const api=vi.hoisted(()=>({saveSelectedStyleTemplate:vi.fn(),getSelectedPlan:vi.fn(()=>({plan_id:"p",thumbnail_url:""})),getSelectedStyleTemplate:vi.fn(()=>({id:"b"})),
  listStyleTemplates:vi.fn(async()=>[{id:"a",code:"modern_minimal",name:"现代",description:""},{id:"b",code:"warm_wood",name:"原木",description:""}]),
  getTodayQuota:vi.fn(async()=>({remaining:1,daily_limit:1})),getErrorMessage:vi.fn((e:unknown)=>String(e))}));
vi.mock("../miniprogram/services/api",()=>api);
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();});
it("从编辑器进入风格页：开始渲染保存风格并进入渲染页，不循环进入编辑器",async()=>{
 let definition:Record<string,unknown>={};vi.stubGlobal("Page",(v:Record<string,unknown>)=>{definition=v;});
 const navigateTo=vi.fn(),showToast=vi.fn();vi.stubGlobal("wx",{navigateTo,showToast});
 await import("../miniprogram/pages/style-select/index");
 const style={id:"modern"};const h={...definition,data:{...(definition.data as object),fromEditor:true,loading:false,plan:{plan_id:"plan"},selectedStyleId:"modern",styles:[style]},setData:vi.fn()};
 (definition.handleConfirmStyle as ()=>void).call(h);expect(api.saveSelectedStyleTemplate).toHaveBeenCalledWith(style);expect(navigateTo).toHaveBeenCalledWith(expect.objectContaining({url:"/pages/render-result/index?mode=plan"}));expect(showToast).not.toHaveBeenCalled();
 navigateTo.mockClear();(h as Record<string,any>).navigationPending=false;
 h.data.fromEditor=false;(definition.handleConfirmStyle as ()=>void).call(h);expect(navigateTo).toHaveBeenCalledWith(expect.objectContaining({url:"/pkg-design/plan-editor/index"}));
});
it("封面加载失败改用本地示意图，返回本页沿用上次确认的风格",async()=>{
 let definition:Record<string,unknown>={};vi.stubGlobal("Page",(v:Record<string,unknown>)=>{definition=v;});
 vi.stubGlobal("wx",{navigateTo:vi.fn(),showToast:vi.fn()});
 vi.resetModules();await import("../miniprogram/pages/style-select/index");
 const styles=[{id:"a",code:"modern_minimal",imageUrl:"https://cos.example/a.jpg"},{id:"b",code:"warm_wood",imageUrl:"/assets/images/interior-natural.jpg"}];
 const h={...definition,data:{...(definition.data as object),styles,selectedStyleId:"a"},setData(p:object){Object.assign(this.data,p);}} as Record<string,any>;
 h.handleCoverError({currentTarget:{dataset:{styleId:"a"}}});
 expect(h.data.styles[0].imageUrl).toBe("/assets/images/interior-modern.jpg");expect(h.data.selectedStyle.imageUrl).toBe("/assets/images/interior-modern.jpg");
 const g={...definition,data:{...(definition.data as object)},setData(p:object){Object.assign(this.data,p);}} as Record<string,any>;
 await g.loadStyleData();expect(g.data.selectedStyleId).toBe("b");
});
