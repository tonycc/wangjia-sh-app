import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clone, emptyDocument } from "../miniprogram/services/plan-document/model";
const mocks=vi.hoisted(()=>({snapshot:vi.fn(),request:vi.fn(),layout:vi.fn(),owner:"owner"}));
vi.mock("../miniprogram/services/api",()=>({getSession:()=>({user_id:mocks.owner}),createFloorplanSnapshot:mocks.snapshot,request:mocks.request,readPlanLayoutSeed:vi.fn().mockResolvedValue(null)}));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/core/import",()=>({importStructure:()=>({document:emptyDocument("plan","00000000-0000-4000-8000-000000000001","新户型"),issues:[]})}));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/core/compose-layout",()=>({composePlanLayout:mocks.layout}));
import { planStorage } from "../miniprogram/services/plan-document/local";
import { loadPlanConfirmation, openPlan } from "../miniprogram/pkg-design/lib/plan-editor/platform/local";
beforeEach(()=>{
 vi.clearAllMocks();mocks.owner="owner";const files=new Map<string,string>(),dirs=new Set<string>();
 vi.stubGlobal("wx",{env:{USER_DATA_PATH:"/local"},getFileSystemManager:()=>({
 accessSync(p:string){if(!files.has(p)&&!dirs.has(p))throw Error("ENOENT");},mkdirSync(p:string){dirs.add(p);},
 readFileSync(p:string){return files.get(p);},writeFileSync(p:string,s:string){files.set(p,s);},
 renameSync(a:string,b:string){files.set(b,files.get(a)!);files.delete(a);},unlinkSync(p:string){files.delete(p);},
 })});
 mocks.snapshot.mockReset().mockResolvedValue({structure_snapshot:{}});
 mocks.request.mockImplementation(()=>{throw Error("禁止调用云端方案接口");});
 mocks.layout.mockImplementation(d=>({document:clone(d),results:[{roomId:"r",grade:"完整",reasons:[],checks:40,combinations:4}],house:{passed:true}}));
});
afterEach(()=>vi.unstubAllGlobals());
it.each(["deleted","deleting"])("旧 %s 标记可重新确认、保存、离线重开及删除重建，全程不访问云端方案",async(status)=>{
 const storage=planStorage("owner","plan"),old=emptyDocument("plan","old-snapshot","已删除方案");
 storage.save({id:"old",document:old,importIssues:[],status,deleting:status==="deleting"} as Parameters<typeof storage.save>[0]);
 const draft=await loadPlanConfirmation("plan","户型");expect(draft.instanceId).toBeUndefined();expect(draft.original.source.structureSnapshotId).not.toBe("old-snapshot");
 const {plan}=await openPlan("plan","户型",draft);plan.save({...plan.document,name:"编辑完成"});
 expect(storage.read()?.generation).toEqual({version:1,rooms:[{roomId:"r",grade:"完整",reasons:[],checks:40,combinations:4}],housePassed:true});
 const id=storage.read()!.id;expect(id).not.toBe("old");mocks.snapshot.mockRejectedValueOnce(Error("offline"));
 const reopened=await openPlan("plan","户型");expect(reopened.plan.document.name).toBe("编辑完成");expect(storage.read()?.generation?.rooms[0].checks).toBe(40);expect(mocks.snapshot).toHaveBeenCalledTimes(1);expect(mocks.layout).toHaveBeenCalledTimes(1);
 reopened.plan.remove();expect(storage.read()).toBeNull();mocks.snapshot.mockReset().mockResolvedValue({structure_snapshot:{}});
 const replacement=await loadPlanConfirmation("plan","户型");await openPlan("plan","户型",replacement);expect(storage.read()!.id).not.toBe(id);
 expect(mocks.request).not.toHaveBeenCalled();
});
