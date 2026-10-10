import { afterEach, expect, it, vi } from "vitest";
const api=vi.hoisted(()=>({saveSelectedStyleTemplate:vi.fn()}));
vi.mock("../miniprogram/services/api",()=>api);
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();});
it("从编辑器进入风格页只保存风格，不循环进入编辑器",async()=>{
 let definition:Record<string,unknown>={};vi.stubGlobal("Page",(v:Record<string,unknown>)=>{definition=v;});
 const navigateTo=vi.fn(),showToast=vi.fn();vi.stubGlobal("wx",{navigateTo,showToast});
 await import("../miniprogram/pages/style-select/index");
 const style={id:"modern"};const h={...definition,data:{...(definition.data as object),fromEditor:true,loading:false,plan:{plan_id:"plan"},selectedStyleId:"modern",styles:[style]},setData:vi.fn()};
 (definition.handleConfirmStyle as ()=>void).call(h);expect(api.saveSelectedStyleTemplate).toHaveBeenCalledWith(style);expect(navigateTo).not.toHaveBeenCalled();expect(showToast).toHaveBeenCalledWith({title:"风格已保存",icon:"success"});
 h.data.fromEditor=false;(definition.handleConfirmStyle as ()=>void).call(h);expect(navigateTo).toHaveBeenCalledWith(expect.objectContaining({url:"/pkg-design/plan-editor/index"}));
});
