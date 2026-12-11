import { afterEach, expect, it, vi } from "vitest";
import {
  isPlanUserEdited,
  LocalPlan,
  planLayoutSeedSignature,
  planStorage,
  type LocalPlanRecord,
} from "../miniprogram/services/plan-document/local";
import { emptyDocument, type Furniture, type PlanLayoutSeed } from "../miniprogram/services/plan-document/model";
vi.mock("../miniprogram/services/api", () => ({ request: vi.fn(), getSession: () => ({ user_id: "owner" }), ApiError: class extends Error {} }));
afterEach(() => vi.unstubAllGlobals());
function filesystem() {
  const directories = new Set<string>();
  const files = new Map<string, string>();
  const fs = {
    accessSync: vi.fn((path: string) => { if (!directories.has(path) && !files.has(path)) throw new Error("ENOENT"); }),
    mkdirSync: vi.fn((path: string) => { if (directories.has(path)) throw new Error("EEXIST"); directories.add(path); }),
    writeFileSync: vi.fn((path: string, data: string) => files.set(path, data)),
    renameSync: vi.fn((source: string, target: string) => { files.set(target, files.get(source)!); files.delete(source); }),
    readFileSync: vi.fn((path: string) => files.get(path)),
    unlinkSync: vi.fn((path: string) => files.delete(path)),
  };
  vi.stubGlobal("wx", { env: { USER_DATA_PATH: "/user" }, getFileSystemManager: () => fs });
  return fs;
}
function fresh() { return { id: "instance", document: emptyDocument("plan", "00000000-0000-4000-8000-000000000001", "方案"), importIssues: [] }; }
it("微信缓存首次创建目录，后续原子写入复用目录且可重新读取", () => {
  const fs = filesystem(), cache = planStorage("owner", "plan"), first = fresh();
  expect(cache.read()).toBeNull();
  cache.save(first);
  const next = { ...first, document: { ...first.document, name: "修改后" } };
  cache.save(next);
  expect(fs.mkdirSync).toHaveBeenCalledTimes(1);
  expect(fs.renameSync).toHaveBeenCalledTimes(2);
  expect(planStorage("owner", "plan").read()).toEqual(next);
});
it("临时文件写入失败时保留上次有效缓存", () => {
  const fs = filesystem(), cache = planStorage("owner", "plan"), first = fresh();
  cache.save(first);
  fs.writeFileSync.mockImplementationOnce(() => { throw new Error("ENOSPC"); });
  expect(() => cache.save({ ...first, document: { ...first.document, name: "保存失败" } })).toThrow("ENOSPC");
  expect(cache.read()).toEqual(first);
  expect(fs.renameSync).toHaveBeenCalledTimes(1);
});

it.each(["pending", "offline", "conflict", "competition", "blocked", "synced"])("迁移旧 %s 缓存时仅保留文档，移除同步元数据", status => {
  filesystem(); const storage=planStorage("owner","plan"), record=fresh();
  storage.save({ ...record, status, revision: 8, localSeq: 5, syncedSeq: 2 } as typeof record);
  expect(storage.read()).toEqual(record);
});
it.each([{status:"deleted"},{status:"deleting",deleting:true}])("旧删除标记不再阻挡新建本地方案：%j", flags => {
  filesystem(); const storage=planStorage("owner","plan"), record=fresh();storage.save({...record,...flags});expect(storage.read()).toBeNull();
  const replacement={...record,id:"new"};storage.save(replacement);expect(storage.read()).toEqual(replacement);
});
it("本地编辑保存、重开、删除后可重建；旧页面不能复活已删方案",()=>{
  filesystem();const storage=planStorage("owner","plan"), record=fresh();storage.save(record);
  const plan=new LocalPlan("owner","plan",record);plan.save({...record.document,name:"编辑后"});expect(storage.read()?.document.name).toBe("编辑后");
  plan.remove();expect(storage.read()).toBeNull();expect(()=>plan.save(record.document)).toThrow("本地方案已更换");
  storage.save({...record,id:"new"});expect(()=>plan.remove()).toThrow("本地方案已更换");
});
it("账号缓存隔离且禁止旧账号页面写入当前账号文件",()=>{
  filesystem();const record=fresh();planStorage("other","plan").save(record);expect(planStorage("owner","plan").read()).toBeNull();
  const plan=new LocalPlan("other","plan",record);expect(()=>plan.save(record.document)).toThrow("账号已切换");
});
it("写盘失败保留当前有效文件和原记录，重试后保存成功",()=>{
  const fs=filesystem(),storage=planStorage("owner","plan"),record=fresh();storage.save(record);
  const plan=new LocalPlan("owner","plan",record),edited={...record.document,name:"新名称"};
  fs.renameSync.mockImplementationOnce(()=>{throw Error("ENOSPC");});expect(()=>plan.save(edited)).toThrow("ENOSPC");
  expect(storage.read()?.document.name).toBe("方案");expect(plan.document.name).toBe("方案");plan.save(edited);expect(storage.read()?.document.name).toBe("新名称");
});

function bed(x: number, origin: "auto" | "user" = "auto"): Furniture {
  return { categoryId: "bed", presetId: "bed-1", x, y: 2000, width: 1500, depth: 2000, height: 900, rotation: 0, locked: false, origin };
}

it("planLayoutSeedSignature 忽略家具键顺序并对任意字段改动敏感", () => {
  expect(planLayoutSeedSignature(null)).toBeNull();
  const a: PlanLayoutSeed = {
    schemaVersion: 1, catalogVersion: "1", generatorVersion: "1",
    furniture: { b: bed(2000), a: bed(1000) },
  };
  const b: PlanLayoutSeed = {
    schemaVersion: 1, catalogVersion: "1", generatorVersion: "1",
    furniture: { a: bed(1000), b: bed(2000) },
  };
  const c: PlanLayoutSeed = {
    schemaVersion: 1, catalogVersion: "1", generatorVersion: "1",
    furniture: { a: bed(1001), b: bed(2000) },
  };
  expect(planLayoutSeedSignature(a)).toBe(planLayoutSeedSignature(b));
  expect(planLayoutSeedSignature(a)).not.toBe(planLayoutSeedSignature(c));
});

it("isPlanUserEdited 优先读取显式标记，旧缓存按是否存在 user 家具回退", () => {
  const autoDoc = emptyDocument("plan", "00000000-0000-4000-8000-000000000001", "自动");
  autoDoc.furniture.f1 = bed(1000, "auto");
  const userDoc = emptyDocument("plan", "00000000-0000-4000-8000-000000000001", "手动");
  userDoc.furniture.f1 = bed(1000, "user");
  expect(isPlanUserEdited({ document: autoDoc })).toBe(false);
  expect(isPlanUserEdited({ document: userDoc })).toBe(true);
  expect(isPlanUserEdited({ document: autoDoc, userEdited: true })).toBe(true);
  expect(isPlanUserEdited({ document: userDoc, userEdited: false })).toBe(false);
});

it("LocalPlan.save 未改文档时不污染 userEdited，改动后自动标为已编辑且支持重置与忽略种子", () => {
  filesystem();
  const storage = planStorage("owner", "plan");
  const record: LocalPlanRecord = {
    ...fresh(),
    userEdited: false,
    seedSynced: true,
    seedSignature: "v1:old",
  };
  storage.save(record);
  const plan = new LocalPlan("owner", "plan", record);

  // 退出或下一步时文档未变化，不把未编辑方案标成已编辑
  plan.save({ ...record.document });
  expect(storage.read()?.userEdited).toBe(false);

  // 文档实际变更后自动标记为已编辑
  plan.save({ ...record.document, name: "手动改名" });
  expect(storage.read()?.userEdited).toBe(true);

  // 忽略某版平台种子更新时，只写 dismissedSeedSignature，不改文档和 userEdited
  plan.dismissSeedUpdate("v1:new");
  expect(storage.read()).toMatchObject({
    userEdited: true,
    seedSignature: "v1:old",
    dismissedSeedSignature: "v1:new",
  });

  // 应用最新平台种子后重置 userEdited 并清除忽略标记
  plan.save({ ...record.document, name: "应用新种子" }, {
    userEdited: false,
    seedSynced: true,
    seedSignature: "v1:new",
    dismissedSeedSignature: null,
  });
  expect(storage.read()).toMatchObject({
    userEdited: false,
    seedSynced: true,
    seedSignature: "v1:new",
  });
  expect(storage.read()?.dismissedSeedSignature).toBeUndefined();
});
