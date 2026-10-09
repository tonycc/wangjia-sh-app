import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyDocument, clone, type Document } from "../miniprogram/services/plan-document/model";
import type { CachedPlan } from "../miniprogram/services/plan-document/sync";
import { applyRoomConfirmation, roomNameOptions, type RoomConfirmation } from "../miniprogram/pkg-design/lib/plan-editor/core/room-confirmation";

const mocks = vi.hoisted(() => ({ owner: "owner", cached: null as CachedPlan | null,
  get: vi.fn(), save: vi.fn(), snapshot: vi.fn(), source: vi.fn(), restore: vi.fn(), layout: vi.fn(), imported: vi.fn(), register: vi.fn() }));
vi.mock("../miniprogram/services/api", () => ({
  getSession: () => ({ user_id: mocks.owner }), createFloorplanSnapshot: mocks.snapshot, getStructureSnapshot: mocks.source,
  ApiError: class extends Error { constructor(message: string, public statusCode: number) { super(message); } },
}));
vi.mock("../miniprogram/services/plan-document/cloud", () => ({
  uuid: () => "instance-new",
  planCache: () => ({ read: () => mocks.cached, save: mocks.save }),
  syncPorts: () => ({ get: mocks.get, save: mocks.save }),
}));
vi.mock("../miniprogram/services/plan-sync-lifecycle", () => ({ registerPlanSync: mocks.register }));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/core/door-source", () => ({ restoreDoorSources: mocks.restore, refreshImportedStructure: (d: Document) => d }));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/core/import", () => ({ importStructure: mocks.imported }));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/core/layout", () => ({ defaultLayout: mocks.layout }));
import { ApiError } from "../miniprogram/services/api";
import { loadPlanConfirmation, openPlan } from "../miniprogram/pkg-design/lib/plan-editor/platform/cloud";

function document(): Document {
  const d = emptyDocument("plan", "00000000-0000-4000-8000-000000000001", "确认测试");
  d.rooms.r = { name: "空间", type: "unknown", anchor: { x: 2000, y: 2000 },
    floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  return d;
}
function saved(): CachedPlan {
  return { id: "existing", document: document(), localSeq: 0, syncedSeq: 0, revision: 3, deleting: false, status: "synced" };
}
beforeEach(() => {
  vi.clearAllMocks(); mocks.owner = "owner"; mocks.cached = null;
  mocks.get.mockReset().mockRejectedValue(new ApiError("不存在", 404));
  mocks.source.mockReset().mockResolvedValue({ id: "00000000-0000-4000-8000-000000000001" });
  mocks.restore.mockImplementation((d: Document) => {
    const result = clone(d);
    for (const o of Object.values(result.openings)) { o.hinge = null; o.swingSide = null; }
    return result;
  });
  mocks.snapshot.mockResolvedValue({ structure_snapshot: {} });
  mocks.imported.mockReturnValue({ document: document(), issues: [] });
  mocks.layout.mockImplementation((d: Document) => ({ document: clone(d) }));
});

describe("户型确认与布局交接", () => {
  it("查看和退出确认页不会提前布局、写缓存或注册上传", async () => {
    const draft = await loadPlanConfirmation("plan", "确认测试");
    expect(draft.original.rooms.r.name).toBe("空间");
    expect(mocks.layout).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.register).not.toHaveBeenCalled();
  });
  it("确认时先应用名称和用途，再布局；沿用已导入快照", async () => {
    const draft = await loadPlanConfirmation("plan", "确认测试");
    draft.edited.rooms.r = { ...draft.edited.rooms.r, name: "主卧", type: "bedroom" };
    const result = await openPlan("plan", "确认测试", () => {}, draft);
    expect(mocks.snapshot).toHaveBeenCalledTimes(1);
    expect(mocks.layout).toHaveBeenCalledTimes(1);
    expect(mocks.layout.mock.calls[0][0].rooms.r).toMatchObject({ name: "主卧", type: "bedroom" });
    expect(result.sync.cache.document.rooms.r.name).toBe("主卧");
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
  it("已有方案只合并空间修改，保留确认期间移动的家具和地面", async () => {
    mocks.cached = saved();
    mocks.cached.document.furniture.f = { categoryId: "bed", presetId: "bed-1", x: 1000, y: 2000,
      width: 1500, depth: 2000, height: 900, rotation: 90, origin: "user", locked: false };
    const draft = await loadPlanConfirmation("plan", "确认测试");
    draft.edited.rooms.r.name = "次卧";
    mocks.cached.document.furniture.f.x = 1700;
    mocks.cached.document.rooms.r.floorMaterialId = "floor-tile-1";
    const result = await openPlan("plan", "确认测试", () => {}, draft);
    expect(result.sync.cache.document.furniture.f.x).toBe(1700);
    expect(result.sync.cache.document.rooms.r).toMatchObject({ name: "次卧", floorMaterialId: "floor-tile-1" });
    expect(mocks.layout).not.toHaveBeenCalled(); expect(result.sync.cache.revision).toBe(3);
  });
  it("确认期间同一空间被改名时不覆盖", async () => {
    mocks.cached = saved(); const draft = await loadPlanConfirmation("plan", "确认测试");
    draft.edited.rooms.r.name = "主卧"; mocks.cached.document.rooms.r.name = "书房";
    await expect(openPlan("plan", "确认测试", () => {}, draft)).rejects.toThrow("其他位置修改");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("账号切换时拒绝提交确认结果", async () => {
    const draft = await loadPlanConfirmation("plan", "确认测试"); mocks.owner = "other";
    await expect(openPlan("plan", "确认测试", () => {}, draft)).rejects.toThrow("账号或户型已切换");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("旧方案在确认期间删除时不得复活为新实例", async () => {
    mocks.cached = saved(); const draft = await loadPlanConfirmation("plan", "确认测试"); mocks.cached = null;
    await expect(openPlan("plan", "确认测试", () => {}, draft)).rejects.toThrow("原方案已删除");
    expect(mocks.layout).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
  });
  it("旧方案实例更换时不得把确认结果写入新实例", async () => {
    mocks.cached = saved(); const draft = await loadPlanConfirmation("plan", "确认测试"); mocks.cached.id = "replacement";
    await expect(openPlan("plan", "确认测试", () => {}, draft)).rejects.toThrow("方案已更换");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("导入期间退出账号时不保留其他账号的草稿", async () => {
    mocks.snapshot.mockImplementationOnce(async () => { mocks.owner = "other"; return { structure_snapshot: {} }; });
    await expect(loadPlanConfirmation("plan", "确认测试")).rejects.toThrow("账号已切换");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("参考图预设保持十四项，卧室别名映射为同一布局用途", () => {
    expect(roomNameOptions).toHaveLength(14);
    for (const name of ["主卧", "次卧", "儿童房", "长辈房"]) expect(roomNameOptions.find(o => o.name === name)?.type).toBe("bedroom");
    expect(roomNameOptions.find(o => o.name === "客餐厅")?.type).toBe("living_dining");
  });
  it("快照已更换时拒绝应用旧空间标识", () => {
    const original = document(), edited = clone(original), current = clone(original);
    current.source.structureSnapshotId = "replacement";
    const draft: RoomConfirmation = { owner: "owner", original, edited, issues: [] };
    expect(() => applyRoomConfirmation(current, draft)).toThrow("户型已更新");
  });
});

function legacyDoors() {
  const cached = saved();
  cached.document.openings.d = { kind: "swing_door", wallId: "w", offset: 1000, width: 900, sill: 0, head: 2100, hinge: "start", swingSide: "left" };
  cached.document.furniture.f = { categoryId: "chair", presetId: "chair-1", x: 1000, y: 1000, width: 500, depth: 500, height: 850, rotation: 0, origin: "user", locked: false };
  return cached;
}
it("旧门向只在确认后进入同步，核对来源不提前保存或重排家具", async () => {
  mocks.cached = legacyDoors();
  const draft = await loadPlanConfirmation("plan", "旧方案");
  expect(draft.edited.openings.d.hinge).toBeNull();expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.source).toHaveBeenCalledWith(mocks.cached.document.source.structureSnapshotId);
  const result = await openPlan("plan", "旧方案", () => {}, draft);
  expect(result.sync.cache.document.openings.d.hinge).toBeNull();
  expect(result.sync.cache.document.furniture).toEqual(mocks.cached.document.furniture);
  expect(result.sync.cache.localSeq).toBe(1);expect(mocks.layout).not.toHaveBeenCalled();
});
it("方向来源请求期间的家具编辑必须保留", async () => {
  mocks.cached = legacyDoors();
  mocks.source.mockImplementationOnce(async () => { mocks.cached!.document.furniture.f.x = 2200; return {}; });
  const result = await openPlan("plan", "旧方案", () => {});
  expect(result.sync.cache.document.furniture.f.x).toBe(2200);
});
it("方向来源请求期间删除方案不能复活旧缓存", async () => {
  mocks.cached = legacyDoors();
  mocks.source.mockImplementationOnce(async () => { mocks.cached = null; return {}; });
  await expect(openPlan("plan", "旧方案", () => {})).rejects.toThrow("已删除");
  expect(mocks.save).not.toHaveBeenCalled();
});
it("方向来源请求期间更换实例，旧确认不得覆盖新方案", async () => {
  mocks.cached = legacyDoors();const draft = await loadPlanConfirmation("plan", "旧方案");
  mocks.source.mockImplementationOnce(async () => { mocks.cached!.id = "replacement"; return {}; });
  await expect(openPlan("plan", "旧方案", () => {}, draft)).rejects.toThrow("方案已更换");
  expect(mocks.save).not.toHaveBeenCalled();
});
it("无法读取来源时保留原方向并提示，不把网络失败当作缺失方向", async () => {
  mocks.cached = legacyDoors();mocks.cached.importIssues = [];
  mocks.source.mockRejectedValueOnce(new Error("offline"));
  const result = await openPlan("plan", "旧方案", () => {});
  expect(result.sync.cache.document.openings.d).toMatchObject({ hinge: "start", swingSide: "left" });
  expect(result.issues.some(note => note.startsWith("旧方案门"))).toBe(true);
  expect(mocks.restore).not.toHaveBeenCalled();expect(result.sync.cache.localSeq).toBe(0);
});
it("来源请求期间换账号，拒绝使用旧账号的核对结果", async () => {
  mocks.cached = legacyDoors();mocks.source.mockImplementationOnce(async () => { mocks.owner = "other"; return {}; });
  await expect(openPlan("plan", "旧方案", () => {})).rejects.toThrow("账号已切换");
  expect(mocks.save).not.toHaveBeenCalled();
});
