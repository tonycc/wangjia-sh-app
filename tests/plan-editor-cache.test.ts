import { afterEach, expect, it, vi } from "vitest";
import { planCache } from "../miniprogram/services/plan-document/cloud";
import { PlanSync } from "../miniprogram/services/plan-document/sync";
import { emptyDocument } from "../miniprogram/services/plan-document/model";
vi.mock("../miniprogram/services/api", () => ({ request: vi.fn(), getSession: vi.fn(), ApiError: class extends Error {} }));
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
function fresh() { return PlanSync.fresh(emptyDocument("plan", "00000000-0000-4000-8000-000000000001", "方案"), "instance"); }
it("微信缓存首次创建目录，后续原子写入复用目录且可重新读取", () => {
  const fs = filesystem(), cache = planCache("owner", "plan"), first = fresh();
  expect(cache.read()).toBeNull();
  cache.save(first);
  const next = { ...first, revision: 2, localSeq: 3 };
  cache.save(next);
  expect(fs.mkdirSync).toHaveBeenCalledTimes(1);
  expect(fs.renameSync).toHaveBeenCalledTimes(2);
  expect(planCache("owner", "plan").read()).toEqual(next);
});
it("临时文件写入失败时保留上次有效缓存", () => {
  const fs = filesystem(), cache = planCache("owner", "plan"), first = fresh();
  cache.save(first);
  fs.writeFileSync.mockImplementationOnce(() => { throw new Error("ENOSPC"); });
  expect(() => cache.save({ ...first, revision: 2 })).toThrow("ENOSPC");
  expect(cache.read()).toEqual(first);
  expect(fs.renameSync).toHaveBeenCalledTimes(1);
});
