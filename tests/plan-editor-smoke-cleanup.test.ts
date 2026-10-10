import { afterEach, describe, expect, it, vi } from "vitest";
const clearTemporaryEditor = require("../scripts/lib/plan-editor-smoke-cleanup.cjs") as (token:string,data:Record<string,unknown>)=>{cleared:boolean;reason?:string};
function editor() {
  return { route:"pkg-design/plan-editor/index",__planEditorSmokeToken:"this-run",planId:"",localPlan:null as unknown,
    store:{document:{source:{kujialePlanId:"redacted-sample-runtime-only"}}},
    stopTransition:vi.fn(),stopJoystick:vi.fn(),timer:undefined,three:{dispose:vi.fn()},
    ctx:{canvas:{width:300,height:200},clearRect:vi.fn()},setData:vi.fn(),
    roomRegions:[],preview:{},validatedDocument:{},background:{},guides:[{}],problemIds:new Set(["problem"]),panelKey:"selected",importIssues:["old"] };
}
afterEach(()=>vi.unstubAllGlobals());
describe("微信临时验收文档清理",()=>{
  it("导航不可用时也先释放本次未保存样本并恢复空页数据",()=>{
    const p=editor(),dispose=p.three.dispose,clear=p.ctx.clearRect,data={error:"请先选择户型",loading:false};
    vi.stubGlobal("getCurrentPages",()=>[p]);
    expect(clearTemporaryEditor("this-run",data)).toEqual({cleared:true});
    expect(dispose).toHaveBeenCalledOnce();expect(clear).toHaveBeenCalledWith(0,0,300,200);
    expect(p.store).toBeNull();expect(p.three).toBeNull();expect(p.ctx).toBeNull();
    expect(p.setData).toHaveBeenCalledWith(data);expect(p.__planEditorSmokeToken).toBeUndefined();
    expect(p.problemIds.size).toBe(0);expect(p.importIssues).toEqual([]);
  });
  it.each(["other-token","real-plan","local-plan","other-source","other-page"])("%s 时不释放或覆盖当前页",scenario=>{
    const p=editor();
    if(scenario==="real-plan")p.planId="user-plan";
    if(scenario==="local-plan")p.localPlan={};
    if(scenario==="other-source")p.store.document.source.kujialePlanId="real-source";
    if(scenario==="other-page")p.route="pages/home/index";
    vi.stubGlobal("getCurrentPages",()=>[p]);
    expect(clearTemporaryEditor(scenario==="other-token"?"old-run":"this-run",{}).cleared).toBe(false);
    expect(p.three.dispose).not.toHaveBeenCalled();expect(p.setData).not.toHaveBeenCalled();expect(p.store).not.toBeNull();
  });
  it("页面已销毁时明确报告未清理而非冒充成功",()=>{
    vi.stubGlobal("getCurrentPages",()=>[]);
    expect(clearTemporaryEditor("this-run",{}).cleared).toBe(false);
  });
});
