import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyDocument, clone, type Document } from "../miniprogram/services/plan-document/model";
import type { LocalPlanRecord } from "../miniprogram/services/plan-document/local";
import { applyRoomConfirmation, roomNameOptions, type RoomConfirmation } from "../miniprogram/pkg-design/lib/plan-editor/core/room-confirmation";

const mocks = vi.hoisted(() => ({ owner: "owner", cached: null as LocalPlanRecord | null,
  get: vi.fn(), save: vi.fn(), snapshot: vi.fn(), source: vi.fn(), restore: vi.fn(), layout: vi.fn(), imported: vi.fn(), register: vi.fn(), seed: vi.fn() }));
vi.mock("../miniprogram/services/api", () => ({
  getSession: () => ({ user_id: mocks.owner }), createFloorplanSnapshot: mocks.snapshot, getStructureSnapshot: mocks.source,
  readPlanLayoutSeed: mocks.seed,
  ApiError: class extends Error { constructor(message: string, public statusCode: number) { super(message); } },
}));
vi.mock("../miniprogram/services/plan-document/local", async importOriginal => ({
  ...await importOriginal<typeof import("../miniprogram/services/plan-document/local")>(),
  uuid: () => "instance-new", planStorage: () => ({ read: () => mocks.cached, save: mocks.save }),
}));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/core/import", () => ({ importStructure: mocks.imported }));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/core/compose-layout", () => ({ composePlanLayout: mocks.layout }));
import { ApiError } from "../miniprogram/services/api";
import { loadPlanConfirmation, openPlan } from "../miniprogram/pkg-design/lib/plan-editor/platform/local";

function document(): Document {
  const d = emptyDocument("plan", "00000000-0000-4000-8000-000000000001", "确认测试");
  d.rooms.r = { name: "空间", type: "unknown", anchor: { x: 2000, y: 2000 },
    floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  return d;
}
function saved(): LocalPlanRecord {
  return { id: "existing", document: document(), importIssues: [] };
}
beforeEach(() => {
  vi.clearAllMocks(); mocks.owner = "owner"; mocks.cached = null; mocks.save.mockReset();
  mocks.get.mockReset().mockRejectedValue(new ApiError("不存在", 404));
  mocks.source.mockReset().mockResolvedValue({ id: "00000000-0000-4000-8000-000000000001" });
  mocks.restore.mockImplementation((d: Document) => {
    const result = clone(d);
    for (const o of Object.values(result.openings)) { o.hinge = null; o.swingSide = null; }
    return result;
  });
  mocks.snapshot.mockReset().mockResolvedValue({ structure_snapshot: {} });
  mocks.seed.mockReset().mockResolvedValue(null);
  mocks.imported.mockReturnValue({ document: document(), issues: [] });
  mocks.layout.mockImplementation((d: Document) => ({ document: clone(d), results: [], house: { passed: true } }));
});

describe("户型确认与布局交接", () => {
  it("查看和退出确认页不会提前布局、写本地文件", async () => {
    const draft = await loadPlanConfirmation("plan", "确认测试");
    expect(draft.original.rooms.r.name).toBe("空间");
    expect(mocks.layout).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.register).not.toHaveBeenCalled();
  });
  it("首次打开读取运营种子，失败时仍默认布局，已有方案不再读取", async () => {
    const draft = await loadPlanConfirmation("plan", "确认测试");
    expect(mocks.seed).not.toHaveBeenCalled();
    await openPlan("plan", "确认测试", draft);
    expect(mocks.seed).toHaveBeenCalledTimes(1);
    expect(mocks.seed).toHaveBeenCalledWith(draft.original.source.structureSnapshotId);
    expect(mocks.layout).toHaveBeenCalledTimes(1);
    mocks.layout.mockClear();
    mocks.seed.mockRejectedValueOnce(new Error("seed down"));
    await expect(openPlan("plan", "确认测试", draft)).resolves.toBeTruthy();
    expect(mocks.layout).toHaveBeenCalledTimes(1);
    mocks.cached = saved();
    mocks.seed.mockClear();
    await openPlan("plan", "本地方案");
    expect(mocks.seed).not.toHaveBeenCalled();
    expect(mocks.layout).toHaveBeenCalledTimes(1);
  });
  it("确认时先应用名称和用途，再布局；沿用已导入快照", async () => {
    const draft = await loadPlanConfirmation("plan", "确认测试");
    draft.edited.rooms.r = { ...draft.edited.rooms.r, name: "主卧", type: "bedroom" };
    const result = await openPlan("plan", "确认测试", draft);
    expect(mocks.snapshot).toHaveBeenCalledTimes(1);
    expect(mocks.layout).toHaveBeenCalledTimes(1);
    expect(mocks.layout.mock.calls[0][0].rooms.r).toMatchObject({ name: "主卧", type: "bedroom" });
    expect(result.plan.document.rooms.r.name).toBe("主卧");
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
    const result = await openPlan("plan", "确认测试", draft);
    expect(result.plan.document.furniture.f.x).toBe(1700);
    expect(result.plan.document.rooms.r).toMatchObject({ name: "次卧", floorMaterialId: "floor-tile-1" });
    expect(mocks.layout).not.toHaveBeenCalled();
  });
  it("确认期间同一空间被改名时不覆盖", async () => {
    mocks.cached = saved(); const draft = await loadPlanConfirmation("plan", "确认测试");
    draft.edited.rooms.r.name = "主卧"; mocks.cached.document.rooms.r.name = "书房";
    await expect(openPlan("plan", "确认测试", draft)).rejects.toThrow("其他位置修改");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("账号切换时拒绝提交确认结果", async () => {
    const draft = await loadPlanConfirmation("plan", "确认测试"); mocks.owner = "other";
    await expect(openPlan("plan", "确认测试", draft)).rejects.toThrow("账号或户型已切换");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("旧方案在确认期间删除时不得复活为新实例", async () => {
    mocks.cached = saved(); const draft = await loadPlanConfirmation("plan", "确认测试"); mocks.cached = null;
    await expect(openPlan("plan", "确认测试", draft)).rejects.toThrow("原方案已删除");
    expect(mocks.layout).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
  });
  it("旧方案实例更换时不得把确认结果写入新实例", async () => {
    mocks.cached = saved(); const draft = await loadPlanConfirmation("plan", "确认测试"); mocks.cached.id = "replacement";
    await expect(openPlan("plan", "确认测试", draft)).rejects.toThrow("方案已更换");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("导入期间退出账号时不保留其他账号的草稿", async () => {
    mocks.snapshot.mockImplementationOnce(async () => { mocks.owner = "other"; return { structure_snapshot: {} }; });
    await expect(loadPlanConfirmation("plan", "确认测试")).rejects.toThrow("账号已切换");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("参考图预设含洗衣房映射阳台，卧室别名映射为同一布局用途", () => {
    expect(roomNameOptions).toHaveLength(15);
    expect(roomNameOptions.find(o => o.name === "洗衣房")?.type).toBe("balcony");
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

it("已有本地方案离线打开，不请求云端方案或结构快照", async () => {
  mocks.cached = saved(); mocks.snapshot.mockRejectedValueOnce(new Error("offline"));
  const result = await openPlan("plan", "本地方案");
  expect(result.plan.document).toEqual(mocks.cached.document);
  expect(mocks.get).not.toHaveBeenCalled(); expect(mocks.snapshot).not.toHaveBeenCalled(); expect(mocks.source).not.toHaveBeenCalled();
  expect(mocks.layout).not.toHaveBeenCalled();
});
it("本地文件写入失败时确认失败并保留草稿", async () => {
  const draft = await loadPlanConfirmation("plan", "确认测试");
  mocks.save.mockImplementationOnce(() => { throw Error("ENOSPC"); });
  await expect(openPlan("plan", "确认测试", draft)).rejects.toThrow("ENOSPC");
  expect(draft.edited.rooms.r.name).toBe("空间");
});
