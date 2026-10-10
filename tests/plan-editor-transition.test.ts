import { afterEach, expect, it, vi } from "vitest";
vi.mock("../miniprogram/pkg-design/lib/plan-editor/view3d/render",()=>({Plan3D:class{}}));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/platform/local",()=>({openPlan:vi.fn()}));
vi.mock("../miniprogram/services/api",()=>({getSelectedPlan:()=>null}));
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
it("切换中反向播放会回到原视图并恢复编辑，不启动第二个动画",async()=>{
  vi.useFakeTimers();let definition:Record<string,unknown>={};vi.stubGlobal("Page",(value:Record<string,unknown>)=>{definition=value;});
  await import("../miniprogram/pkg-design/plan-editor/index");
  const three={prepareTransition:vi.fn(),setVisible:vi.fn(),transition:vi.fn(),update:vi.fn(),walkPose:null,busy:false};
  const host=Object.assign({},definition,{data:{...(definition.data as object)},alive:true,store:{document:{},selected:null},viewport:{x:3000,y:3000,scale:.1,width:400,height:600},three,redraw:vi.fn(),setData(patch:object,callback?:()=>void){Object.assign(this.data,patch);callback?.();}}) as unknown as {switchMode():Promise<void>;editFurniture(action:()=>void):void;stopTransition():void;data:{mode:string;transitioning:boolean};viewProgress:number;transitionTimer:unknown};
  await host.switchMode();expect(host.data.transitioning).toBe(true);const timer=host.transitionTimer;
  await vi.advanceTimersByTimeAsync(160);expect(host.viewProgress).toBeGreaterThan(0);
  const action=vi.fn();host.editFurniture(action);expect(action).not.toHaveBeenCalled();
  await host.switchMode();expect(host.transitionTimer).toBe(timer);
  await vi.advanceTimersByTimeAsync(800);expect(host.data.mode).toBe("2d");expect(host.data.transitioning).toBe(false);expect(host.transitionTimer).toBeNull();
  expect(three.setVisible).toHaveBeenLastCalledWith(false);
});
