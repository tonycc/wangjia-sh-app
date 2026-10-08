import { afterEach, expect, it, vi } from "vitest";
import { flushPlansBeforeLogout, registerPlanSync } from "../miniprogram/services/plan-sync-lifecycle";
import { emptyDocument } from "../miniprogram/services/plan-document/model";
import { PlanSync } from "../miniprogram/services/plan-document/sync";
const api = vi.hoisted(() => ({ request: vi.fn(), owner: "" }));
vi.mock("../miniprogram/services/api", () => ({
  request: api.request, getSession: () => ({ user_id: api.owner }),
  ApiError: class extends Error {},
}));
afterEach(() => { vi.unstubAllGlobals(); api.request.mockReset(); });
function filesystem(files: Record<string, unknown>) {
  const fs = {
    accessSync: vi.fn(),
    readdirSync: vi.fn(() => Object.keys(files)),
    readFileSync: vi.fn((path: string) => JSON.stringify(files[path.split("/").pop()!])),
    mkdirSync: vi.fn(), writeFileSync: vi.fn(), renameSync: vi.fn(), unlinkSync: vi.fn(),
  };
  vi.stubGlobal("wx", { env: { USER_DATA_PATH: "/user" }, getFileSystemManager: () => fs });
  return fs;
}
function fresh(planId = "p") { return PlanSync.fresh(emptyDocument(planId, "00000000-0000-4000-8000-000000000001", "方案"), "id"); }
it("冷启动退出会恢复未打开的待同步方案并上传", async () => {
  api.owner = "cold-owner";
  const fs = filesystem({ "p.json": fresh() });
  api.request.mockImplementation(async ({ method, body }) => {
    if (method === "GET") throw { statusCode: 404 };
    return { id: "id", acknowledged_revision: body.base_revision + 1, current_revision: body.base_revision + 1 };
  });
  expect(await flushPlansBeforeLogout(api.owner)).toBe(true);
  expect(api.request.mock.calls.map(([arg]) => arg.method)).toEqual(["GET", "PUT"]);
  expect(fs.readdirSync).toHaveBeenCalledWith("/user/plan-cache/system_default/cold-owner");
  expect(fs.renameSync).toHaveBeenCalled();
});
it("退出前尝试上传已打开方案且保持账号隔离", async () => {
  filesystem({});
  let pending = true;
  const flush = vi.fn(async () => { pending = false; });
  const foreign = vi.fn();
  registerPlanSync("current-owner", "p", { pending: () => pending, flush });
  registerPlanSync("foreign-owner", "p", { pending: () => true, flush: foreign });
  expect(await flushPlansBeforeLogout("current-owner")).toBe(true);
  expect(flush).toHaveBeenCalledOnce();
  expect(foreign).not.toHaveBeenCalled();
});
it("冷缓存删除优先于在途上传，离线保留并提示", async () => {
  api.owner = "delete-owner";
  const cache = fresh();
  cache.deleting = true;
  cache.inFlight = { seq: 1, request: { plan_id: "p", document: cache.document, base_revision: 0, upload_id: "upload" } };
  const fs = filesystem({ "p.json": cache });
  api.request.mockRejectedValue(new Error("离线"));
  expect(await flushPlansBeforeLogout(api.owner)).toBe(false);
  expect(api.request.mock.calls.every(([arg]) => arg.method === "DELETE")).toBe(true);
  expect(fs.unlinkSync).not.toHaveBeenCalled();
});
it("损坏文件不能误报已同步，也不能覆盖原文件", async () => {
  const fs = filesystem({ "p.json": {} });
  fs.readFileSync.mockReturnValue("broken");
  expect(await flushPlansBeforeLogout("broken-owner")).toBe(false);
  expect(api.request).not.toHaveBeenCalled();
  expect(fs.writeFileSync).not.toHaveBeenCalled();
});
