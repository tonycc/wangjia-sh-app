import { afterEach, expect, it, vi } from "vitest";
import { emptyDocument } from "../miniprogram/services/plan-document/model";
const mocks = vi.hoisted(() => ({ open: vi.fn(), owner: "owner" }));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/platform/local", () => ({ openPlan: mocks.open, loadPlanConfirmation: vi.fn() }));
vi.mock("../miniprogram/services/api", () => ({ getSelectedPlan: vi.fn(), getSession: () => ({ user_id: mocks.owner }) }));
async function setup() {
  mocks.owner = "owner";
  let page!: Record<string, any>;
  vi.stubGlobal("Page", (value: Record<string, any>) => { page = value; });
  const redirectTo = vi.fn(); vi.stubGlobal("wx", { redirectTo });
  await import("../miniprogram/pkg-design/plan-confirm/index");
  const document = emptyDocument("plan", "snapshot", "测试");
  document.rooms.r = { name: "主卧", type: "bedroom", anchor: { x: 1000, y: 1000 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  mocks.open.mockResolvedValue({ plan: { document } });
  page.alive = true; page.planId = "plan"; page.planName = "测试";
  page.store = { document }; page.confirmation = { owner: "owner", original: document, edited: document, issues: [] };
  page.data = { ...page.data, loading: false };
  page.setData = vi.fn(patch => Object.assign(page.data, patch));
  return { page, redirectTo };
}
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); vi.clearAllMocks(); });
it("本地布局完成后进入编辑器；处理中重复点击不创建第二份方案", async () => {
  const { page, redirectTo } = await setup();let finish!: () => void;
  mocks.open.mockImplementation(()=>new Promise<void>(resolve=>{finish=resolve;}));
  const pending=page.confirm();expect(redirectTo).not.toHaveBeenCalled();await page.confirm();expect(mocks.open).toHaveBeenCalledTimes(1);
  finish();await pending;expect(redirectTo).toHaveBeenCalledTimes(1);
});
it("本地写盘失败保留确认草稿，重试成功后进入编辑器", async () => {
  const { page, redirectTo } = await setup();mocks.open.mockRejectedValueOnce(Error("存储空间不足"));
  await page.confirm();expect(redirectTo).not.toHaveBeenCalled();expect(page.data).toMatchObject({busy:false,error:"存储空间不足"});expect(page.store.document.rooms.r.name).toBe("主卧");
  await page.confirm();expect(redirectTo).toHaveBeenCalledTimes(1);
});
it("确认期间换账号不进入旧账号方案", async () => {
  const {page,redirectTo}=await setup();mocks.open.mockImplementationOnce(async()=>{mocks.owner="other";});await page.confirm();expect(redirectTo).not.toHaveBeenCalled();expect(page.data.error).toContain("账号已切换");
});
it("确认期间退出页面不迟到跳转", async () => {
  const {page,redirectTo}=await setup();mocks.open.mockImplementationOnce(async()=>{page.alive=false;});await page.confirm();expect(redirectTo).not.toHaveBeenCalled();
});
