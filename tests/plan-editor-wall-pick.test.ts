import { wallFinishes } from "@tonycc/plan-editor";
import { beforeAll, expect, it, vi } from "vitest";
import { emptyDocument, type Document, type Opening } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { wallPick, type Ray } from "../miniprogram/pkg-design/lib/plan-editor/core/navigation";
import { regions, structuralSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { EditorStore } from "../miniprogram/pkg-design/lib/plan-editor/core/store";
import { styledOpeningSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/view3d/openings";
import { Plan3D } from "../miniprogram/pkg-design/lib/plan-editor/view3d/render";

vi.mock("../miniprogram/pkg-design/vendor/threejs", async () => {
  const { createScopedThreejs } = await import("threejs-miniprogram");
  return { createScopedThreejs: () => ({ ...createScopedThreejs({}), WebGLRenderer: class { setPixelRatio() {} setSize() {} setClearColor() {} render() {} dispose() {} } }) };
});
vi.mock("../miniprogram/pkg-design/lib/plan-editor/platform/local", () => ({ openPlan: vi.fn() }));
vi.mock("../miniprogram/services/api", () => ({ getSelectedPlan: () => null }));
let definition: Record<string, unknown> = {};
beforeAll(async () => {
  vi.stubGlobal("Page", (value: Record<string, unknown>) => { definition = value; });
  await import("../miniprogram/pkg-design/plan-editor/index");
});

/** 左右两间房，隔墙中心线在 x=4000。 */
function plan(): Document {
  const d = emptyDocument("pick", "00000000-0000-4000-8000-000000000001", "点墙");
  Object.assign(d.nodes, { a: { x: 0, y: 0 }, b: { x: 4000, y: 0 }, c: { x: 8000, y: 0 }, d: { x: 8000, y: 5000 }, e: { x: 4000, y: 5000 }, f: { x: 0, y: 5000 } });
  for (const [a, b] of ["ab", "bc", "cd", "de", "ef", "fa", "be"]) d.walls[a + b] = { a, b, thickness: 200, bottom: 0, top: 2800, structure: "partition" };
  const room = { type: "bedroom", floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.rooms.left = { ...room, name: "左室", anchor: { x: 2000, y: 2500 } };
  d.rooms.right = { ...room, name: "右室", anchor: { x: 6000, y: 2500 } };
  return d;
}
function pick(d: Document, origin: [number, number, number], to: [number, number, number]) {
  const [x, z, y] = origin, length = Math.hypot(to[0] - x, to[1] - z, to[2] - y), rs = regions(d);
  const ray: Ray = { origin: { x, y, z }, direction: { x: (to[0] - x) / length, y: (to[2] - y) / length, z: (to[1] - z) / length } };
  return wallPick(d, ray, rs, wallFinishes(d, rs), styledOpeningSurfaces(d, structuralSurfaces(d, rs)));
}
const opening = (kind: Opening["kind"]): Opening => ({ wallId: "be", offset: 2500, width: 1000, sill: kind === "window" ? 900 : 0, head: 2100, kind });

it("隔墙两侧各选中自己的房间，并返回具体墙面", () => {
  expect(pick(plan(), [2000, 2500, 1600], [4000, 2500, 1600])).toMatchObject({ roomId: "left", wallId: "be" });
  expect(pick(plan(), [6000, 2500, 1600], [4000, 2500, 1600])).toMatchObject({ roomId: "right", wallId: "be" });
});

it("鸟瞰时点室内墙面能选中，点墙顶、外墙外侧和地面不选中", () => {
  const eye: [number, number, number] = [2000, -8000, 9000];
  expect(pick(plan(), eye, [2000, 4900, 1500])?.roomId).toBe("left");
  expect(pick(plan(), eye, [2000, 5000, 2800])).toBeNull();
  expect(pick(plan(), eye, [2000, -100, 1000])).toBeNull();
  expect(pick(plan(), eye, [2000, 2500, 0])).toBeNull();
});

it.each(["swing_door", "sliding_door", "window"] as const)("正对关闭的 %s 不选中后面房间的墙，空门洞可以", kind => {
  const d = plan();
  d.openings.o = opening(kind);
  expect(pick(d, [2000, 2400, 1500], [7900, 2400, 1500])).toBeNull();
  d.openings.o = opening("opening");
  expect(pick(d, [2000, 2400, 1500], [7900, 2400, 1500])).toMatchObject({ roomId: "right", wallId: "cd" });
});

it("家具和墙饰挡住墙面时不选中；虚拟分区不算遮挡", () => {
  const d = plan();
  d.furniture.wardrobe = furniture("wardrobe", [1200, 600, 2200], 3500, 2500, 90);
  expect(pick(d, [2000, 2500, 1600], [4000, 2500, 1600])).toBeNull();
  expect(pick(d, [2000, 2500, 1600], [4000, 2500, 2700])?.roomId).toBe("left");
  const open = plan();
  Object.assign(open.walls.be, { structure: "virtual", thickness: 0 });
  expect(pick(open, [2000, 2500, 1600], [8000, 2500, 1600])).toMatchObject({ roomId: "right", wallId: "cd" });
});

function editor(d = plan()) {
  const frames: string[] = [], changed = vi.fn();
  const three = new Plan3D({}, 400, 600, 1);
  const h = Object.assign({}, definition, {
    data: { ...(definition.data as object), mode: "3d", loading: false }, alive: true, viewport: { x: 4000, y: 2500, scale: 0.05, width: 400, height: 600 },
    three, canvas3d: { toDataURL: () => { frames.push(JSON.stringify(h.store.document.rooms)); return `data:image/png;base64,${frames.length}`; } },
    setData(patch: object, done?: () => void) { Object.assign(this.data, patch); done?.(); },
  }) as Record<string, any>;
  h.store = new EditorStore(d, next => { changed(next); h.redraw(); });
  h.redraw();
  return { h, three, frames, changed };
}
const tap = (h: Record<string, any>) => { h.touchStart({ touches: [{ x: 200, y: 300 }] }); h.touchEnd(); };
const choose = (h: Record<string, any>, id: string) => h.chooseWall({ currentTarget: { dataset: { id } } });
const walkTo = (three: Plan3D, pose: object) => { (three as any).walk = { x: 2000, y: 2500, elevation: 0, yaw: Math.PI / 2, pitch: 0, ...pose }; three.draw(); };

it("漫游时点墙打开该房间的面板，每次更换都保存并刷新截图，关闭后位置和视角不变", () => {
  const { h, three, frames, changed } = editor();
  h.data.walking = true; h.store.selected = null; walkTo(three, {});
  const pose = three.walkPose;
  tap(h);
  expect(h.data).toMatchObject({ drawer: "wall", wallRoom: "left", wallRoomName: "左室", wallMaterial: "" });
  expect(frames).toHaveLength(1);
  for (const id of ["wall-tile-1", "wall-wood-1", ""]) {
    choose(h, id);
    expect(h.store.document.rooms.left.wallMaterialId).toBe(id || null);
    expect(h.data).toMatchObject({ drawer: "wall", wallMaterial: id, drawerPreview: `data:image/png;base64,${frames.length}` });
    expect(frames[frames.length - 1]).toBe(JSON.stringify(h.store.document.rooms));
  }
  expect([frames.length, changed.mock.calls.length]).toEqual([4, 3]);
  expect(h.store.document.rooms.right).not.toHaveProperty("wallMaterialId");
  h.closeDrawer();
  expect(h.data).toMatchObject({ drawer: "", drawerPreview: "", walking: true });
  expect(three.walkPose).toEqual(pose);
  // 换过材质后墙面仍可点选。
  tap(h); expect(h.data.drawer).toBe("wall");
  three.dispose();
});

it("漫游时点地面仍为移动，不打开面板", () => {
  const { h, three } = editor();
  h.data.walking = true;
  three.setWalk(true); (three as any).stopFlight(); walkTo(three, { pitch: -1 });
  const before = three.walkPose!;
  tap(h);
  expect(h.data.drawer).toBe(""); expect(three.walkPose!.x).toBeGreaterThan(before.x);
  three.dispose();
});

it("点墙会取消家具选中；不认识的材质在面板中按默认标出；未知色块不生效", () => {
  const d = plan(); d.rooms.left.wallMaterialId = "wall-future-9";
  d.furniture.bed = furniture("bed", [1500, 2000, 900], 1200, 1500, 0);
  const { h, three } = editor(d);
  h.store.selected = "bed"; walkTo(three, {}); tap(h);
  expect(h.store.selected).toBeNull();
  expect(h.data).toMatchObject({ drawer: "wall", wallMaterial: "" });
  choose(h, "wall-unknown");
  expect(h.store.document.rooms.left.wallMaterialId).toBe("wall-future-9");
  three.dispose();
});

it("只读方案点墙不打开面板", () => {
  const { h, three } = editor();
  h.data.readonly = true; walkTo(three, {}); tap(h);
  expect(h.data.drawer).toBe("");
  three.dispose();
});

it("慢慢转动视角、双指缩放后松手不打开面板，手指轻微抖动仍算点击", () => {
  const { h, three } = editor(), at = (...points: number[][]) => ({ touches: points.map(([x, y]) => ({ x, y })) });
  h.data.walking = true; walkTo(three, {});
  h.touchStart(at([200, 300]));
  for (let i = 1; i <= 30; i++) h.touchMove(at([200 + i * 1.5, 300]));
  for (let i = 29; i >= 0; i--) h.touchMove(at([200 + i * 1.5, 300]));
  h.touchEnd(); expect(h.data.drawer).toBe("");
  // 第一根手指不动，只移动第二根；或双指按下后直接松开。
  h.touchStart(at([200, 300])); h.touchStart(at([200, 300], [260, 300])); h.touchMove(at([200, 300], [300, 300]));
  h.touchEnd(); expect(h.data.drawer).toBe("");
  h.touchStart(at([200, 300], [260, 300])); h.touchEnd(); expect(h.data.drawer).toBe("");
  h.touchStart(at([200, 300])); h.touchMove(at([202, 301])); h.touchEnd();
  expect(h.data.drawer).toBe("wall");
  three.dispose();
});

it("开放淋浴区只有贴地湿区，不挡后面的墙；有隔断的淋浴房仍会挡住", () => {
  const d = plan(), shower = furniture("shower", [900, 900, 2100], 3400, 2500, 0);
  d.furniture.shower = { ...shower, presetId: "shower-open-1" };
  expect(pick(d, [2000, 2500, 1600], [4000, 2500, 1600])?.roomId).toBe("left");
  d.furniture.shower = { ...shower, presetId: "shower-1" };
  expect(pick(d, [2000, 2500, 1600], [4000, 2500, 1600])).toBeNull();
});

it.each([["", "未命名房间"], ["  ", "未命名房间"], ["长".repeat(129), "长".repeat(129)]])("房间名为空或超长时也能更换墙面（%#）", (name, title) => {
  const d = plan(); d.rooms.left.name = name;
  const { h, three } = editor(d);
  walkTo(three, {}); tap(h);
  expect(h.data.wallRoomName).toBe(title);
  choose(h, "wall-tile-1");
  expect(h.store.document.rooms.left).toMatchObject({ name, wallMaterialId: "wall-tile-1" });
  expect(() => h.store.updateRoom("left", { name: " " + name })).toThrow("房间属性无效");
  three.dispose();
});
