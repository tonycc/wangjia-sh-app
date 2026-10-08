import { it, expect, vi } from "vitest";
import { PlanSync, type CachedPlan, type SyncPorts } from "../miniprogram/pkg-design/lib/plan-editor/core/sync";
import { emptyDocument, clone } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
const doc = () => emptyDocument("p", "00000000-0000-4000-8000-000000000001", "方案");
function harness() {
  let saved: CachedPlan | undefined;
  let seq = 0;
  const ports: SyncPorts = { uuid: () => `upload-${++seq}`, save: c => { saved = clone(c); }, remove: vi.fn(), get: vi.fn(async () => { throw { statusCode: 404 }; }), put: vi.fn(async (id, b) => ({ id, acknowledged_revision: b.base_revision + 1, current_revision: b.base_revision + 1 })), delete: vi.fn(async () => { }) };
  return { ports, get saved() { return saved!; }, sync: new PlanSync(PlanSync.fresh(doc(), "id"), ports) };
}
it("编辑期间不并发上传，只确认发送时序号", async () => {
  const h = harness();
  let resolve!: (v: {
    id: string;
    acknowledged_revision: number;
    current_revision: number;
  }) => void;
  h.ports.put = vi.fn(() => new Promise<{
    id: string;
    acknowledged_revision: number;
    current_revision: number;
  }>(r => { resolve = r; }));
  const flight = h.sync.flush();
  expect(h.saved.inFlight?.seq).toBe(1);
  h.sync.edit({ ...doc(), name: "第二版" });
  await h.sync.flush();
  expect(h.ports.put).toHaveBeenCalledTimes(1);
  resolve({ id: "id", acknowledged_revision: 1, current_revision: 1 });
  await flight;
  expect(h.sync.cache).toMatchObject({ localSeq: 2, syncedSeq: 1, revision: 1, status: "pending" });
});
it("网络失败后重启原样重放 upload_id 与快照", async () => {
  const h = harness();
  h.ports.put = vi.fn(async () => { throw new Error("离线"); });
  await h.sync.flush();
  const first = clone(h.saved.inFlight);
  h.sync.edit({ ...doc(), name: "离线改动" });
  const resumed = new PlanSync(h.saved, h.ports);
  h.ports.put = vi.fn(async (id, b) => ({ id, acknowledged_revision: b.base_revision + 1, current_revision: b.base_revision + 1 }));
  h.ports.get = vi.fn(async () => ({ id: "id", revision: 1, document: doc(), updated_at: "now" }));
  await resumed.resume();
  expect(vi.mocked(h.ports.put).mock.calls[0][1]).toEqual(first?.request);
  expect(resumed.cache.document.name).toBe("离线改动");
});
it("确认修订与当前修订不同且仍有修改时进入冲突", async () => {
  const h = harness();
  h.ports.put = vi.fn(async (id) => { h.sync.edit({ ...doc(), name: "本机新修改" }); return { id, acknowledged_revision: 1, current_revision: 2 }; });
  await h.sync.flush();
  expect(h.sync.cache).toMatchObject({ revision: 1, syncedSeq: 1, localSeq: 2, status: "conflict" });
  await h.sync.flush();
  expect(h.ports.put).toHaveBeenCalledTimes(1);
});
it("没有未同步修改时读取远端，不把 current_revision 当写入基准", async () => {
  const h = harness();
  h.ports.put = vi.fn(async (id) => ({ id, acknowledged_revision: 1, current_revision: 2 }));
  h.ports.get = vi.fn(async () => ({ id: "id", revision: 2, document: { ...doc(), name: "云端" }, updated_at: "now" }));
  await h.sync.flush();
  expect(h.sync.cache.document.name).toBe("云端");
  expect(h.sync.cache.status).toBe("synced");
});
it("删除标记优先于持久化的在途请求", async () => {
  const h = harness();
  const c = PlanSync.fresh(doc(), "id");
  c.deleting = true;
  c.inFlight = { seq: 1, request: { plan_id: "p", document: doc(), base_revision: 0, upload_id: "u" } };
  const resumed = new PlanSync(c, h.ports);
  await resumed.resume();
  expect(h.ports.put).not.toHaveBeenCalled();
  expect(h.ports.delete).toHaveBeenCalledWith("id");
  expect(h.ports.remove).toHaveBeenCalled();
});
it("在途上传不会让已删除实例在本机恢复", async () => {
  const h = harness();
  let resolve!: (v: {
    id: string;
    acknowledged_revision: number;
    current_revision: number;
  }) => void;
  h.ports.put = vi.fn(() => new Promise<{
    id: string;
    acknowledged_revision: number;
    current_revision: number;
  }>(r => { resolve = r; }));
  const flight = h.sync.flush();
  await h.sync.delete();
  resolve({ id: "id", acknowledged_revision: 1, current_revision: 1 });
  await flight;
  expect(h.sync.cache.status).toBe("deleted");
  expect(h.sync.cache.revision).toBe(0);
});
it("离线删除一次失败就返回，等待外部退避而非无限递归", async () => {
  const h = harness();
  h.ports.delete = vi.fn(async () => { throw new Error("离线"); });
  h.sync.cache.deleting = true;
  await h.sync.flush();
  expect(h.ports.delete).toHaveBeenCalledTimes(1);
  expect(h.sync.cache.deleting).toBe(true);
});
it("创建竞争不能覆盖另一源快照", async () => {
  const h = harness();
  h.ports.get = vi.fn(async () => ({ id: "remote", revision: 3, document: { ...doc(), source: { kujialePlanId: "p", structureSnapshotId: "different" } }, updated_at: "now" }));
  await h.sync.resume();
  expect(h.sync.cache.status).toBe("competition");
  await expect(h.sync.overwrite()).rejects.toThrow("源快照不同");
  expect(h.ports.put).not.toHaveBeenCalled();
});
it("曾被确认的旧实例遇到新实例时视为删除", async () => {
  const h = harness();
  h.sync.cache.revision = 1;
  h.ports.get = vi.fn(async () => ({ id: "remote", revision: 1, document: doc(), updated_at: "now" }));
  await h.sync.resume();
  expect(h.sync.cache.status).toBe("deleted");
});
it("缓存落盘失败不得发送网络写入", async () => {
  const h = harness();
  h.ports.save = () => { throw new Error("磁盘满"); };
  await expect(h.sync.flush()).rejects.toThrow("磁盘满");
  expect(h.ports.put).not.toHaveBeenCalled();
});
it("404 或 410 终止自动上传，另存时必须新 ID", async () => {
  const h = harness();
  h.ports.put = vi.fn(async () => { throw { statusCode: 410 }; });
  await h.sync.flush();
  expect(h.sync.cache.status).toBe("deleted");
  await h.sync.flush();
  expect(h.ports.put).toHaveBeenCalledTimes(1);
  h.ports.put = vi.fn(async (id) => ({ id, acknowledged_revision: 1, current_revision: 1 }));
  await h.sync.saveAsNew();
  expect(h.sync.cache.id).not.toBe("id");
  expect(h.sync.cache.status).toBe("synced");
});

it("确认后的远端读取期间发生新编辑时不丢本机内容", async () => {
  const h=harness();h.ports.put=vi.fn(async id=>({id,acknowledged_revision:1,current_revision:2}));
  h.ports.get=vi.fn(async()=>{h.sync.edit({...doc(),name:"读取期间的修改"});return {id:"id",revision:2,document:{...doc(),name:"云端"},updated_at:"now"};});
  await h.sync.flush();expect(h.sync.cache.document.name).toBe("读取期间的修改");expect(h.sync.cache.status).toBe("conflict");
});
it("确认后的远端读取失败可重试，不重复 PUT",async()=>{
  const h=harness();h.ports.put=vi.fn(async id=>({id,acknowledged_revision:1,current_revision:2}));h.ports.get=vi.fn(async()=>{throw new Error("断网");});
  await h.sync.flush();expect(h.saved.remoteAhead).toBe(true);
  h.ports.get=vi.fn(async()=>({id:"id",revision:2,document:{...doc(),name:"新云端"},updated_at:"now"}));
  await h.sync.flush();expect(h.ports.put).toHaveBeenCalledTimes(1);expect(h.sync.cache.document.name).toBe("新云端");
});

it("确认后发现远端更改，用户选择覆盖能退出冲突",async()=>{
  const h=harness();h.sync.cache.remoteAhead=true;h.sync.cache.status="conflict";h.sync.cache.revision=1;
  h.ports.get=vi.fn(async()=>({id:"id",revision:2,document:doc(),updated_at:"now"}));
  await h.sync.overwrite();expect(h.ports.put).toHaveBeenCalledOnce();expect(h.sync.cache.status).toBe("synced");expect(h.sync.cache.revision).toBe(3);
});
it("导入自检问题在同源重开及另存后保留", async () => {
  const h = harness();
  h.sync.cache.importIssues = ["边界需核对"];
  h.ports.get = vi.fn(async () => ({ id: "id", revision: 2, document: doc(), updated_at: "now" }));
  await h.sync.useCloud();
  expect(h.saved.importIssues).toEqual(["边界需核对"]);
  await h.sync.saveAsNew();
  expect(h.saved.importIssues).toEqual(["边界需核对"]);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
it("恢复读取迟到不能把已删除方案重新写回缓存", async () => {
  const h = harness();
  h.sync.cache.localSeq = h.sync.cache.syncedSeq = 1;
  h.sync.cache.revision = 1;
  const get = deferred<Awaited<ReturnType<SyncPorts["get"]>>>();
  h.ports.get = vi.fn(() => get.promise);
  const reading = h.sync.resume();
  await h.sync.delete();
  const persistedAfterDelete = clone(h.saved);
  get.resolve({ id: "id", revision: 1, document: doc(), updated_at: "now" });
  await reading;
  expect(h.sync.cache.status).toBe("deleted");
  expect(h.saved).toEqual(persistedAfterDelete);
});
it("确认后拉取云端期间删除，迟到读取不能撤销删除", async () => {
  const h = harness();
  const get = deferred<Awaited<ReturnType<SyncPorts["get"]>>>();
  h.ports.put = vi.fn(async id => ({ id, acknowledged_revision: 1, current_revision: 2 }));
  h.ports.get = vi.fn(() => get.promise);
  const sending = h.sync.flush();
  await vi.waitFor(() => expect(h.ports.get).toHaveBeenCalledOnce());
  await h.sync.delete();
  get.resolve({ id: "id", revision: 2, document: doc(), updated_at: "now" });
  await sending;
  expect(h.sync.cache.status).toBe("deleted");
});
it.each(["success", "failure"])("旧删除请求 %s 不得清除另存的新实例", async outcome => {
  const h = harness();
  const remove = deferred<void>();
  h.ports.delete = vi.fn(() => remove.promise);
  const deleting = h.sync.delete();
  await h.sync.saveAsNew();
  const fresh = clone(h.sync.cache);
  if (outcome === "success") remove.resolve();
  else remove.reject(new Error("旧请求断网"));
  await deleting;
  expect(h.sync.cache).toEqual(fresh);
  expect(h.ports.remove).not.toHaveBeenCalled();
});
it("使用云端的读取期间发生新编辑，保留新改动并提示冲突", async () => {
  const h = harness();
  const get = deferred<Awaited<ReturnType<SyncPorts["get"]>>>();
  h.ports.get = vi.fn(() => get.promise);
  const choosing = h.sync.useCloud();
  h.sync.edit({ ...doc(), name: "等待期间的新编辑" });
  get.resolve({ id: "id", revision: 2, document: doc(), updated_at: "now" });
  await choosing;
  expect(h.sync.cache.document.name).toBe("等待期间的新编辑");
  expect(h.sync.cache.status).toBe("conflict");
});
