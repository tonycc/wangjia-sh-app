import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { emptyDocument, type Document, type Furniture, type PlanLayoutSeed } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { normalize } from "../miniprogram/pkg-design/lib/plan-editor/core/topology";
import { planLayoutSeedSignature, type SavePlanOptions } from "../miniprogram/services/plan-document/local";

const mocks = vi.hoisted(() => ({
  openPlan: vi.fn(),
  readPlanLayoutSeed: vi.fn(),
}));

vi.mock("../miniprogram/pkg-design/lib/plan-editor/view3d/render", () => ({ Plan3D: class {} }));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/platform/local", () => ({ openPlan: mocks.openPlan }));
vi.mock("../miniprogram/services/api", () => ({
  getSelectedPlan: () => ({ plan_id: "plan-1", name: "测试户型" }),
  readPlanLayoutSeed: mocks.readPlanLayoutSeed,
}));

let definition: Record<string, unknown> = {};
beforeAll(async () => {
  vi.stubGlobal("Page", (value: Record<string, unknown>) => { definition = value; });
  await import("../miniprogram/pkg-design/plan-editor/index");
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function sampleDocument(): Document {
  const d = emptyDocument("plan-1", "00000000-0000-4000-8000-000000000001", "测试户型");
  [[0, 0], [6000, 0], [6000, 5000], [0, 5000]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y };
    d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "unknown" };
  });
  d.rooms.r = {
    type: "bedroom",
    name: "主卧",
    anchor: { x: 3000, y: 2500 },
    floorMaterialId: "floor-wood-1",
    floorElevation: 0,
    ceilingHeight: 2800,
  };
  d.furniture.userBed = {
    categoryId: "bed",
    presetId: "bed-1",
    x: 2400,
    y: 2500,
    width: 1500,
    depth: 2000,
    height: 900,
    rotation: 0,
    origin: "user",
    locked: false,
  };
  return normalize(d, []);
}

function sampleSeed(x: number): PlanLayoutSeed {
  const piece: Furniture = {
    categoryId: "bed",
    presetId: "bed-1",
    x,
    y: 2500,
    width: 1500,
    depth: 2000,
    height: 900,
    rotation: 0,
    origin: "auto",
    locked: false,
  };
  return { schemaVersion: 1, catalogVersion: "1", generatorVersion: "1", furniture: { "seed-bed": piece } };
}

function createHost() {
  return Object.assign({}, definition, {
    data: { ...(definition.data as Record<string, unknown>) },
    setData(patch: Record<string, unknown>) { Object.assign(this.data, patch); },
    createCanvas: vi.fn(),
    redraw: vi.fn(),
  }) as Record<string, any>;
}

function mockLocalPlan(doc: Document) {
  return {
    document: doc,
    save: vi.fn((_d: Document, _opts?: SavePlanOptions) => {}),
    dismissSeedUpdate: vi.fn(),
    remove: vi.fn(),
  };
}

it("打开已编辑方案收到平台更新提示：确认后应用新布局并重置 userEdited，取消后记录忽略签名", async () => {
  const seed = sampleSeed(3200);
  const signature = planLayoutSeedSignature(seed)!;

  // 分支 1：用户确认使用新布局
  const planConfirm = mockLocalPlan(sampleDocument());
  mocks.openPlan.mockResolvedValueOnce({ plan: planConfirm, issues: [], pendingSeedUpdate: { seed, signature } });
  const showModalConfirm = vi.fn((opts: { success?: (r: { confirm: boolean }) => void }) => opts.success?.({ confirm: true }));
  vi.stubGlobal("wx", { showModal: showModalConfirm, showLoading: vi.fn(), hideLoading: vi.fn() });

  const host1 = createHost();
  await host1.onLoad({ planId: "plan-1" });
  await Promise.resolve();
  expect(showModalConfirm).toHaveBeenCalledTimes(1);
  expect(host1.store.document.furniture["seed-bed"]?.x).toBe(3200);
  expect(host1.store.document.furniture.userBed).toBeUndefined();
  expect(planConfirm.save).toHaveBeenCalledWith(expect.anything(), {
    userEdited: false,
    seedSynced: true,
    seedSignature: signature,
    dismissedSeedSignature: null,
  });
  expect(planConfirm.dismissSeedUpdate).not.toHaveBeenCalled();

  // 分支 2：用户选择保留当前
  const planCancel = mockLocalPlan(sampleDocument());
  mocks.openPlan.mockResolvedValueOnce({ plan: planCancel, issues: [], pendingSeedUpdate: { seed, signature } });
  const showModalCancel = vi.fn((opts: { success?: (r: { confirm: boolean }) => void }) => opts.success?.({ confirm: false }));
  vi.stubGlobal("wx", { showModal: showModalCancel, showLoading: vi.fn(), hideLoading: vi.fn() });

  const host2 = createHost();
  await host2.onLoad({ planId: "plan-1" });
  await Promise.resolve();
  expect(showModalCancel).toHaveBeenCalledTimes(1);
  expect(host2.store.document.furniture.userBed?.x).toBe(2400);
  expect(planCancel.dismissSeedUpdate).toHaveBeenCalledWith(signature);
  expect(planCancel.save).not.toHaveBeenCalled();
});

it("手动点击重新生成布局会重置 userEdited 并同步最新种子签名，后续编辑再次回到默认保存语义", async () => {
  const seed = sampleSeed(3400);
  const signature = planLayoutSeedSignature(seed)!;
  const plan = mockLocalPlan(sampleDocument());
  mocks.openPlan.mockResolvedValueOnce({ plan, issues: [] });
  mocks.readPlanLayoutSeed.mockResolvedValueOnce(seed);
  vi.stubGlobal("wx", {
    showModal: vi.fn((opts: { success?: (r: { confirm: boolean }) => void }) => opts.success?.({ confirm: true })),
    showLoading: vi.fn(),
    hideLoading: vi.fn(),
  });

  const host = createHost();
  await host.onLoad({ planId: "plan-1" });
  await host.regenerateLayout();

  expect(plan.save).toHaveBeenCalledTimes(1);
  expect(plan.save).toHaveBeenLastCalledWith(expect.anything(), {
    userEdited: false,
    seedSynced: true,
    seedSignature: signature,
    dismissedSeedSignature: null,
  });

  // 后续用户再次手动旋转家具时，不再携带重置选项（由 LocalPlan.save 自动标记 userEdited: true）
  host.store.rotate("seed-bed", 90);
  expect(plan.save).toHaveBeenCalledTimes(2);
  expect(plan.save.mock.calls[1][1]).toBeUndefined();
});
