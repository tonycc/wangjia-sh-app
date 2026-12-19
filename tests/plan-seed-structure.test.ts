import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLayoutDraft } from "@tonycc/plan-editor";
import { importStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/import";
import { composePlanLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/compose-layout";
import { EditorStore } from "../miniprogram/pkg-design/lib/plan-editor/core/store";
import { matchesSeedStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/seed-structure";
import { canonicalJson, clone, type Document, type PlanLayoutSeed } from "../miniprogram/services/plan-document/model";

const mocks = vi.hoisted(() => ({ seed: vi.fn(), create: vi.fn(), source: vi.fn() }));
vi.mock("../miniprogram/services/api", () => ({
  getSession: () => ({ user_id: "owner" }), getSelectedPlan: () => ({ plan_id: "plan", name: "户型" }),
  createFloorplanSnapshot: mocks.create, getStructureSnapshot: mocks.source, readPlanLayoutSeed: mocks.seed,
}));
vi.mock("../miniprogram/pkg-design/lib/plan-editor/view3d/render", () => ({ Plan3D: class {} }));
import { planLayoutSeedSignature, planStorage, type LocalPlanRecord } from "../miniprogram/services/plan-document/local";
import { loadPlanConfirmation, openPlan } from "../miniprogram/pkg-design/lib/plan-editor/platform/local";

const id = "00000000-0000-4000-8000-000000000001";
const loop = (points: number[][]) => ({ curves: points.map(([x, y], i) => {
  const [nx, ny] = points[(i + 1) % points.length];
  return { p0: { x, y }, p1: { x: nx, y: ny } };
}) });
const wall = (key: string, a: number[], b: number[]) => ({ id: key, location: { p0: { x: a[0], y: a[1] }, p1: { x: b[0], y: b[1] } }, thickness: 200 });
const room = (key: string, name: string, x0: number, x1: number) => ({ id: key, roomName: name, roomType: "bedroom",
  roomContour: loop([[x0 + 100, 100], [x1 - 100, 100], [x1 - 100, 4900], [x0 + 100, 4900]]) });
const snapshot = () => ({ id, floor_plan_snapshot_id: id, edit_revision: 0, openings: [], element_mesh_summary: [],
  rooms: [room("left", "左室", 0, 4000), room("right", "右室", 4000, 9000)],
  walls: [wall("s", [0, 0], [9000, 0]), wall("e", [9000, 0], [9000, 5000]), wall("n", [9000, 5000], [0, 5000]), wall("w", [0, 5000], [0, 0]), wall("split", [4000, 0], [4000, 5000])] });
const base = () => importStructure(snapshot(), "plan", "户型").document;
const draftOf = (saved: PlanLayoutSeed | null) => createLayoutDraft({ snapshot: snapshot(), planId: "plan", name: "户型", saved, version: null, structureSnapshotId: id });
const roomId = (d: Document, name: string) => Object.keys(d.rooms).find(key => d.rooms[key].name === name)!;
const geometry = (d: Pick<Document, "nodes" | "walls" | "openings">) => canonicalJson([d.nodes, d.walls, d.openings]);
const left = roomId(base(), "左室"), right = roomId(base(), "右室");

/** 用管理端草稿真实平移隔墙、改空间名并保存。 */
function opsSeed(offset: number, names: Record<string, string> = {}): PlanLayoutSeed {
  const draft = draftOf(null), split = draft.wallAt({ x: 4000, y: 2500 });
  if (offset && !draft.moveWall(split!, offset)) throw Error("样本隔墙未能移动");
  for (const [key, name] of Object.entries(names)) draft.renameRoom(key, name, "study");
  return clone(draft.seed()) as PlanLayoutSeed;
}
const storage = () => planStorage("owner", "plan");
function saveRecord(extra: Partial<LocalPlanRecord> = {}) {
  storage().save({ id: "existing", document: composePlanLayout(base(), null).document, importIssues: [], userEdited: false, seedSynced: true, seedSignature: null, ...extra });
}

beforeEach(() => {
  vi.clearAllMocks();
  const files = new Map<string, string>(), dirs = new Set<string>();
  vi.stubGlobal("wx", { env: { USER_DATA_PATH: "/local" }, showLoading: vi.fn(), hideLoading: vi.fn(), getFileSystemManager: () => ({
    accessSync(p: string) { if (!files.has(p) && !dirs.has(p)) throw Error("ENOENT"); }, mkdirSync(p: string) { dirs.add(p); },
    readFileSync(p: string) { return files.get(p); }, writeFileSync(p: string, s: string) { files.set(p, s); },
    renameSync(a: string, b: string) { files.set(b, files.get(a)!); files.delete(a); }, unlinkSync(p: string) { files.delete(p); },
  }) });
  mocks.create.mockReset().mockResolvedValue({ structure_snapshot: snapshot() });
  mocks.source.mockReset().mockResolvedValue(snapshot());
  mocks.seed.mockReset().mockResolvedValue(null);
});
afterEach(() => vi.unstubAllGlobals());

it("样本中的运营墙体确实不同于原始户型", () => {
  expect(opsSeed(500).structure).toBeTruthy();
  expect(geometry(opsSeed(500).structure!)).not.toBe(geometry(base()));
});

it("新户型在确认页就显示运营墙体和空间名，与管理端结果一致，确认后只读取一次种子", async () => {
  const seed = opsSeed(500, { [left]: "书房" });
  mocks.seed.mockResolvedValue(seed);
  const draft = await loadPlanConfirmation("plan", "户型"), expected = draftOf(seed).document;
  expect(geometry(draft.original)).toBe(geometry(expected));
  expect(draft.original.rooms).toEqual(expected.rooms);
  draft.edited.rooms[right].name = "主卧";
  const { plan } = await openPlan("plan", "户型", draft);
  expect(geometry(plan.document)).toBe(geometry(expected));
  expect(plan.document.rooms[left].name).toBe("书房");
  expect(plan.document.rooms[right].name).toBe("主卧");
  expect(plan.document.furniture).toEqual(composePlanLayout({ ...expected, furniture: {} }, seed).document.furniture);
  expect(mocks.seed).toHaveBeenCalledTimes(1);
});

it("未编辑方案随运营更新墙体；用户改过的空间名保留，其余空间跟随；运营撤销后还原原始墙体", async () => {
  const draft = await loadPlanConfirmation("plan", "户型");
  draft.edited.rooms[right] = { ...draft.edited.rooms[right], name: "儿童房" };
  await openPlan("plan", "户型", draft);

  mocks.seed.mockResolvedValue(opsSeed(500, { [left]: "书房", [right]: "客房" }));
  const updated = (await openPlan("plan", "户型")).plan.document;
  expect(geometry(updated)).not.toBe(geometry(base()));
  expect(updated.rooms[left]).toMatchObject({ name: "书房", type: "study" });
  expect(updated.rooms[right]).toMatchObject({ name: "儿童房", type: "bedroom" });

  // 再次改名仍以用户为准。
  mocks.seed.mockResolvedValue(opsSeed(300, { [right]: "衣帽间" }));
  const again = (await openPlan("plan", "户型")).plan.document;
  expect(again.rooms[left].name).toBe("左室");
  expect(again.rooms[right].name).toBe("儿童房");

  mocks.seed.mockResolvedValue(null);
  const restored = (await openPlan("plan", "户型")).plan.document;
  expect(geometry(restored)).toBe(geometry(base()));
  expect(restored.rooms[right].name).toBe("儿童房");
  expect(mocks.source).not.toHaveBeenCalled();
});

it("确认页没取到种子时按所见的原始墙体保存，下次打开再换用运营墙体并保留确认名称", async () => {
  const seed = opsSeed(500, { [left]: "书房", [right]: "客房" });
  mocks.seed.mockRejectedValueOnce(Error("timeout")).mockResolvedValue(seed);
  const draft = await loadPlanConfirmation("plan", "户型");
  draft.edited.rooms[right].name = "儿童房";
  const first = (await openPlan("plan", "户型", draft)).plan.document;
  expect(mocks.seed).toHaveBeenCalledTimes(1);
  expect(geometry(first)).toBe(geometry(base()));
  const next = (await openPlan("plan", "户型")).plan.document;
  expect(geometry(next)).toBe(geometry(draftOf(seed).document));
  expect([next.rooms[left].name, next.rooms[right].name]).toEqual(["书房", "儿童房"]);
});

it("用户选择与运营恰好相同，运营再次改名后仍保留用户选择", async () => {
  const draft = await loadPlanConfirmation("plan", "户型");
  draft.edited.rooms[left] = { ...draft.edited.rooms[left], name: "书房", type: "study" };
  await openPlan("plan", "户型", draft);
  for (const name of ["书房", "客房"]) {
    mocks.seed.mockResolvedValue(opsSeed(0, { [left]: name }));
    expect((await openPlan("plan", "户型")).plan.document.rooms[left].name).toBe("书房");
  }
});

it("升级前的方案与原始户型对比识别用户改过的空间；取不到原始户型时本次不更新", async () => {
  const legacy = composePlanLayout(base(), null).document;
  legacy.rooms[right].name = "儿童房";
  saveRecord({ document: legacy });
  const seed = opsSeed(500, { [left]: "书房", [right]: "客房" });
  mocks.seed.mockResolvedValue(seed);

  mocks.source.mockRejectedValueOnce(Error("offline"));
  expect((await openPlan("plan", "户型")).plan.document).toEqual(legacy);
  expect(storage().read()).toMatchObject({ seedSignature: null });

  const { plan } = await openPlan("plan", "户型");
  expect(geometry(plan.document)).toBe(geometry(draftOf(seed).document));
  expect(plan.document.rooms[left].name).toBe("书房");
  expect(plan.document.rooms[right].name).toBe("儿童房");
  expect(storage().read()!.seedSignature).toBe(planLayoutSeedSignature(seed));
});

it("自动布局不改写空间信息，否则会误判为用户改动", () => {
  expect(composePlanLayout(base(), null).document.rooms).toEqual(base().rooms);
});

it("只有家具的种子不读取原始户型", async () => {
  saveRecord();
  mocks.seed.mockResolvedValue({ ...opsSeed(0), structure: undefined, rooms: undefined });
  await openPlan("plan", "户型");
  expect(mocks.source).not.toHaveBeenCalled();
});

it("摘要仅在墙体或空间名存在时变化，且不受键顺序影响", () => {
  const seed = opsSeed(500, { [left]: "书房", [right]: "客房" });
  const { structure, rooms, ...plain } = seed;
  const reversed = { ...seed, rooms: Object.fromEntries(Object.entries(rooms!).reverse()), structure: { ...structure!, walls: Object.fromEntries(Object.entries(structure!.walls).reverse()) } };
  expect(planLayoutSeedSignature(reversed)).toBe(planLayoutSeedSignature(seed));
  const all = [plain, { ...plain, rooms }, { ...plain, structure }, seed].map(value => planLayoutSeedSignature(value as PlanLayoutSeed));
  expect(new Set(all).size).toBe(4);
});

async function editorHost(confirm: boolean) {
  let definition: Record<string, unknown> = {};
  vi.stubGlobal("Page", (value: Record<string, unknown>) => { definition = value; });
  (wx as any).showModal = vi.fn((o: { success(r: { confirm: boolean }): void }) => o.success({ confirm }));
  vi.resetModules();
  await import("../miniprogram/pkg-design/plan-editor/index");
  const host = Object.assign({}, definition, { data: { ...(definition.data as object) },
    setData(patch: object, done?: () => void) { Object.assign(this.data, patch); done?.(); },
    createCanvas: vi.fn(), redraw: vi.fn(), refreshControls: vi.fn(),
  }) as Record<string, any>;
  await host.onLoad({ planId: "plan" });
  await vi.waitFor(() => expect((wx as any).showModal).toHaveBeenCalledTimes(1));
  return host;
}

it("已编辑的旧方案接受更新后换用运营墙体并保留空间名，撤销可整体恢复", async () => {
  const legacy = composePlanLayout(base(), null).document;
  legacy.rooms[right].name = "儿童房";
  saveRecord({ document: legacy, userEdited: true });
  const seed = opsSeed(500, { [right]: "客房" });
  mocks.seed.mockResolvedValue(seed);
  const host = await editorHost(true);
  await vi.waitFor(() => expect(storage().read()!.seedSignature).toBe(planLayoutSeedSignature(seed)));
  const saved = storage().read()!;
  expect(geometry(saved.document)).toBe(geometry(draftOf(seed).document));
  expect(saved.document.rooms[right].name).toBe("儿童房");
  expect(saved).toMatchObject({ userEdited: false });
  expect(saved.structureSync!.userRooms[right].name).toBe("儿童房");
  host.store.undo();
  expect(host.store.document).toEqual(legacy);
  host.store.redo();
  expect(geometry(host.store.document)).toBe(geometry(saved.document));
});

it("已编辑方案拒绝更新后保持旧墙体，单间重新布置不使用按新墙体摆放的家具", async () => {
  saveRecord({ userEdited: true });
  const seed = opsSeed(500);
  mocks.seed.mockResolvedValue(seed);
  const host = await editorHost(false);
  expect(geometry(host.store.document)).toBe(geometry(base()));
  expect(matchesSeedStructure(host.store.document, undefined, seed)).toBe(false);
  expect(matchesSeedStructure(draftOf(seed).document as Document, undefined, seed)).toBe(true);
  expect(matchesSeedStructure(base(), undefined, null)).toBe(true);
  const reset = vi.spyOn(host.store as EditorStore, "resetRoom");
  Object.assign(host.data, { roomId: left });
  (wx as any).showModal = (o: { success(r: { confirm: boolean }): void }) => o.success({ confirm: true });
  await host.resetRoom();
  expect(reset).toHaveBeenCalledWith(left, null);
});
