import { afterEach, expect, it, vi } from "vitest";
vi.mock("../miniprogram/services/session",()=>({getSession:()=>({user_id:"test",session_token:"test-token"}),clearSession:vi.fn(),saveSession:vi.fn()}));
import { searchFloorplans, listFloorplanAreas, searchFloorplanCommunities, createFloorplanSnapshot, MINIAPP_STORAGE_KEYS } from "../miniprogram/services/api";
afterEach(()=>vi.unstubAllGlobals());
it("三种供应商检索均携带登录凭证",async()=>{
  const requests:WechatMiniprogram.RequestOption[]=[];
  vi.stubGlobal("wx",{request:(o:WechatMiniprogram.RequestOption)=>{requests.push(o);o.success?.({statusCode:200,data:{},header:{},cookies:[],errMsg:"ok"} as unknown as WechatMiniprogram.RequestSuccessCallbackResult);}});
  await searchFloorplans({area_id:440300,keyword:"测试"});await listFloorplanAreas();await searchFloorplanCommunities({area_id:440300,keyword:"测试"});
  expect(requests).toHaveLength(3);expect(requests.every(o=>o.header?.Authorization==="Bearer test-token")).toBe(true);
});
it("创建快照传递所选摘要，其他户型不复用旧摘要或发送空对象",async()=>{
  const requests:WechatMiniprogram.RequestOption[]=[],selected={plan_id:"chosen",city:"测试城市",name:"测试户型",area_square_meters:119,community_name:"测试小区"};
  vi.stubGlobal("wx",{getStorageSync:(key:string)=>key===`${MINIAPP_STORAGE_KEYS.selectedPlan}:test`?selected:"",request:(o:WechatMiniprogram.RequestOption)=>{requests.push(o);o.success?.({statusCode:200,data:{},header:{},cookies:[],errMsg:"ok"} as unknown as WechatMiniprogram.RequestSuccessCallbackResult);}});
  await createFloorplanSnapshot("chosen");await createFloorplanSnapshot("other");
  expect(requests[0].data).toMatchObject(selected);expect(requests[1].data).toBeUndefined();
});
