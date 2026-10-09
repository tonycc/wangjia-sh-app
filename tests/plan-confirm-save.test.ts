import { afterEach, expect, it, vi } from "vitest";
import { PlanSync } from "../miniprogram/services/plan-document/sync";
import { emptyDocument } from "../miniprogram/services/plan-document/model";
const mocks = vi.hoisted(() => ({ open: vi.fn(), owner: "owner" }));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/platform/cloud", () => ({ openPlan: mocks.open, loadPlanConfirmation: vi.fn() }));
vi.mock("../miniprogram/services/api", () => ({ getSelectedPlan: vi.fn(), getSession: () => ({ user_id: mocks.owner }) }));
async function setup() {
  mocks.owner = "owner";
  let page!: Record<string, any>;
  vi.stubGlobal("Page", (value: Record<string, any>) => { page = value; });
  const redirectTo = vi.fn(); vi.stubGlobal("wx", { redirectTo });
  await import("../miniprogram/pkg-design/plan-confirm/index");
  const document = emptyDocument("plan", "snapshot", "测试");
  document.rooms.r = { name: "主卧", type: "bedroom", anchor: { x: 1000, y: 1000 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  const put = vi.fn().mockResolvedValue({ acknowledged_revision: 1, current_revision: 1 });
  const save = vi.fn();
  const sync = new PlanSync(PlanSync.fresh(document, "instance"), { uuid: () => "upload", put, save, get: vi.fn(), remove: vi.fn(), delete: vi.fn() });
  const detach = vi.spyOn(sync, "detach");
  mocks.open.mockResolvedValue({ sync });
  page.alive = true; page.planId = "plan"; page.planName = "测试";
  page.store = { document }; page.confirmation = { owner: "owner", original: document, edited: document, issues: [] };
  page.data = { ...page.data, loading: false };
  page.setData = vi.fn(patch => Object.assign(page.data, patch));
  return { page, sync, put, save, redirectTo, detach };
}
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); vi.clearAllMocks(); });
it("等待云端确认才跳转，上传期间重复点击不再创建同步实例", async () => {
  const { page, put, redirectTo, detach } = await setup();
  let acknowledge!: (value: unknown) => void;
  put.mockImplementation(() => new Promise(resolve => { acknowledge = resolve; }));
  const pending = page.confirm();
  await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
  expect(redirectTo).not.toHaveBeenCalled(); expect(page.data.busy).toBe(true);
  await page.confirm(); expect(mocks.open).toHaveBeenCalledTimes(1);
  acknowledge({ acknowledged_revision: 1, current_revision: 1 }); await pending;
  expect(redirectTo).toHaveBeenCalledTimes(1); expect(detach).toHaveBeenCalledTimes(1);
});
it("flush 吞掉网络错误时保留草稿、不跳转，重试成功后才能进入编辑器", async () => {
  const { page, sync, put, redirectTo, save } = await setup();
  put.mockRejectedValueOnce(new Error("offline")); await page.confirm();
  expect(sync.cache.status).toBe("offline"); expect(save).toHaveBeenCalled();
  expect(page.data).toMatchObject({ busy: false }); expect(page.data.error).toContain("尚未保存");
  expect(page.store.document.rooms.r.name).toBe("主卧"); expect(redirectTo).not.toHaveBeenCalled();
  await page.confirm(); expect(redirectTo).toHaveBeenCalledTimes(1);
});
it.each(["conflict", "competition", "deleted", "blocked"] as const)("%s 状态使 flush 提前返回时不得误报成功", async status => {
  const { page, sync, redirectTo } = await setup(); sync.cache.status = status;
  await page.confirm(); expect(redirectTo).not.toHaveBeenCalled(); expect(page.data.busy).toBe(false); expect(page.data.error).not.toBe("");
});
it("已有在途上传时 flush 返回也不能提前跳转", async () => {
  const { page, sync, put, redirectTo } = await setup();
  let acknowledge!: (value: unknown) => void;
  put.mockImplementation(() => new Promise(resolve => { acknowledge = resolve; }));
  const first = sync.flush(); await page.confirm();
  expect(redirectTo).not.toHaveBeenCalled();
  acknowledge({ acknowledged_revision: 1, current_revision: 1 }); await first;
});
it("保存期间换账号不能进入旧账号方案", async () => {
  const { page, put, redirectTo } = await setup();
  put.mockImplementation(async () => { mocks.owner = "other"; return { acknowledged_revision: 1, current_revision: 1 }; });
  await page.confirm(); expect(redirectTo).not.toHaveBeenCalled(); expect(page.data.error).toContain("账号已切换");
});
it("保存期间退出页面时不迟到跳转", async () => {
  const { page, put, redirectTo, detach } = await setup();
  put.mockImplementation(async () => { page.alive = false; return { acknowledged_revision: 1, current_revision: 1 }; });
  await page.confirm(); expect(redirectTo).not.toHaveBeenCalled(); expect(detach).toHaveBeenCalled();
});
