import { expect, it, vi } from "vitest";
import { createScopedThreejs } from "threejs-miniprogram";
import { emptyDocument, type Furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { doorZones } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
import { isWallMounted } from "../miniprogram/pkg-design/lib/plan-editor/core/floor-items";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { layoutDiagnostics } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
import { rayPick, walkSpace } from "../miniprogram/pkg-design/lib/plan-editor/core/navigation";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
import { EditorStore } from "../miniprogram/pkg-design/lib/plan-editor/core/store";
import { hit } from "../miniprogram/pkg-design/lib/plan-editor/view2d/render";
import { FurnitureInstances } from "../miniprogram/pkg-design/lib/plan-editor/view3d/instances";
import { Plan3D } from "../miniprogram/pkg-design/lib/plan-editor/view3d/render";
import { planLayoutSeedSignature } from "../miniprogram/services/plan-document/local";

vi.mock("../miniprogram/pkg-design/vendor/threejs", async () => {
  const { createScopedThreejs } = await import("threejs-miniprogram");
  return { createScopedThreejs: () => ({ ...createScopedThreejs({}), WebGLRenderer: class {
    setPixelRatio() {} setSize() {} setClearColor() {} render() {} dispose() {}
  } }) };
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

// 6×5 m 客厅，地面标高 100，南墙中部一扇门。
function room() {
  const d = emptyDocument("wall-decor", "00000000-0000-4000-8000-000000000003", "墙饰");
  [[0, 0], [6000, 0], [6000, 5000], [0, 5000]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y };
    d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "partition" };
  });
  d.rooms.r = { anchor: { x: 3000, y: 2500 }, name: "客厅", type: "living", floorMaterialId: "floor-tile-1", floorElevation: 100, ceilingHeight: 2800 };
  d.openings.door = { wallId: "w0", offset: 3000, width: 900, sill: 0, head: 2100, kind: "swing_door" };
  return d;
}
const wall = (categoryId: string, size: number[], x: number, y: number, elevation?: number): Furniture =>
  ({ ...furniture(categoryId, size, x, y, 0), origin: "user", ...(elevation === undefined ? {} : { elevation }) });

it("墙饰不报重叠、门区和越界，同位置的落地家具仍会报", () => {
  const d = room();
  d.furniture.sofa = furniture("sofa", [2400, 950, 850], 1500, 4400, 180);
  d.furniture.art = wall("wall-art", [900, 40, 600], 1500, 4880, 1300);
  // 门上方的置物架，背面嵌入墙内 25 mm。
  d.furniture.shelf = wall("wall-shelf", [1000, 250, 40], 3000, 200, 2200);
  expect(doorZones(d).length).toBeGreaterThan(0);
  expect(placementProblems(d, regions(d))).toEqual([]);

  const cabinet = { ...d.furniture.shelf, categoryId: "storage-cabinet", presetId: "storage-cabinet-1" };
  const messages = placementProblems({ ...d, furniture: { ...d.furniture, shelf: cabinet } }, regions(d)).map(p => p.message);
  expect(messages.some(m => m.includes("门口通行空间"))).toBe(true);
  expect(messages.some(m => m.includes("超出可用地面"))).toBe(true);
});

it("墙饰中心不在房间内时报告", () => {
  const d = room();
  const check = (x: number, y: number) => {
    d.furniture = { art: wall("wall-art", [900, 40, 600], x, y, 1300) };
    return placementProblems(d, regions(d)).map(p => p.message);
  };
  expect(check(1500, 4880)).toEqual([]);
  expect(check(1500, 5500)).toEqual(["装饰画：不在房间内"]);
});

it("低梁检查计入离地高度", () => {
  const d = room();
  d.structuralElements.beam = { kind: "beam", polygon: [{ x: 1000, y: 4500 }, { x: 2000, y: 4500 }, { x: 2000, y: 5000 }, { x: 1000, y: 5000 }], bottom: 2300, top: 2800 };
  const check = (elevation?: number) => {
    d.furniture = { art: wall("wall-art", [900, 40, 600], 1500, 4880, elevation) };
    return placementProblems(d, regions(d)).map(p => p.message);
  };
  // 房间标高 100：顶部刚好到 2300 时不冲突，再高 1 mm 即冲突。
  expect(check()).toEqual([]);
  expect(check(1600)).toEqual([]);
  expect(check(1601)).toEqual(["装饰画：家具与低梁冲突"]);
  // 墙内的梁与北墙内侧面 y=4900 齐平，取整后略微凸出时不算相碰；真正伸进房间的仍算。
  const inWall = (y: number) => { d.structuralElements.beam.polygon = [{ x: 0, y }, { x: 6000, y }, { x: 6000, y: 5100 }, { x: 0, y: 5100 }]; return check(1601); };
  expect(inWall(4899.99)).toEqual([]);
  expect(inWall(4890)).toEqual(["装饰画：家具与低梁冲突"]);
});

it("通行不合格时只标红地面家具", () => {
  const d = room();
  for (let i = 0; i < 4; i++) d.furniture[`block${i}`] = furniture("storage-cabinet", [1500, 1800, 1800], 750 + i * 1500, 1200, 0);
  d.furniture.art = wall("wall-art", [900, 40, 600], 1500, 4880, 1300);
  const { problemIds } = layoutDiagnostics(d);
  expect(problemIds.has("block0")).toBe(true);
  expect(problemIds.has("art")).toBe(false);
});

it("漫游可以从墙饰下方走过", () => {
  const d = room();
  d.furniture.shelf = wall("wall-shelf", [1000, 250, 40], 3000, 2500, 1500);
  expect(walkSpace(d).valid({ x: 3000, y: 2500 }, 100)).toBe(true);
});

it("3D 点选按房间标高加离地高度命中", () => {
  const d = room();
  d.furniture.art = wall("wall-art", [900, 40, 600], 1500, 4880, 1300);
  const pick = (y: number) => rayPick(d, { origin: { x: 1500, y, z: 2500 }, direction: { x: 0, y: 0, z: 1 } });
  expect(pick(1300)).toBeNull();
  expect(pick(1450)).toBe("art");
  expect(pick(1950)).toBe("art");
  expect(pick(2050)).toBeNull();
});

it("2D 点选时墙饰优先于下方家具，与保存顺序无关", () => {
  const d = room();
  d.furniture.art = wall("wall-art", [900, 40, 600], 1500, 4880, 1300);
  d.furniture.sofa = furniture("sofa", [2400, 950, 850], 1500, 4425, 180);
  expect(hit(d, { x: 1500, y: 4880 })).toBe("art");
  expect(hit(d, { x: 1500, y: 4425 })).toBe("sofa");
});

it("离地高度不同的同款墙饰不共用实例，相同的仍合批并处在正确高度", () => {
  const t = createScopedThreejs({}) as Any, target = new t.Group(), d = room();
  const instances = new FurnitureInstances(t, target, g => { g.parent?.remove(g); }, true);
  d.furniture = { a: wall("wall-art", [900, 40, 600], 1500, 4880, 1300), b: wall("wall-art", [900, 40, 600], 4500, 4880, 1500) };
  expect(instances.update(d, regions(d), null, 1).size).toBe(0);
  d.furniture.b.elevation = 1300;
  expect(instances.update(d, regions(d), null, 1).size).toBe(2);
  const heights = target.children[0].children.flatMap((m: Any) => Array.from(m.geometry.attributes.position.array as Float32Array).filter((_, i) => i % 3 === 1));
  expect(Math.min(...heights)).toBeCloseTo(1400);
  expect(Math.max(...heights)).toBeCloseTo(2000);
});

it("真实模型按离地高度摆放", async () => {
  vi.useFakeTimers();
  try {
    const t = createScopedThreejs({}) as Any, d = room(), ready = new t.Group();
    ready.add(new t.Mesh(new t.BoxGeometry(1, 1, 1), new t.MeshLambertMaterial({ color: 0xffffff })));
    d.furniture.art = wall("wall-art", [900, 40, 600], 1500, 4880, 1300);
    const scene = new Plan3D({} as Any, 400, 600, 1), internal = scene as unknown as { modelGroup: Any };
    scene.enableModels(async items => ({ url_expires_in_seconds: 900, models: items.map(i => ({ key: i.key, status: "resolved" as const, url: "https://x/art.glb", content_hash: "art", default_orientation_deg: 0 })) }) as Any,
      { get: () => ready, request: () => {}, busy: false, dispose: () => {} });
    scene.update(d, null);
    await vi.advanceTimersByTimeAsync(300);
    scene.update(d, null);
    expect(internal.modelGroup.children).toHaveLength(1);
    internal.modelGroup.updateMatrixWorld(true);
    const box = new t.Box3().setFromObject(internal.modelGroup.children[0]);
    expect(box.min.y).toBeCloseTo(1400);
    expect(box.max.y).toBeCloseTo(2000);
    scene.dispose();
  } finally { vi.useRealTimers(); }
});

it("移动、复制墙饰保留离地高度", () => {
  const d = room();
  d.furniture.art = wall("wall-art", [900, 40, 600], 1500, 4880, 1300);
  const store = new EditorStore(d);
  store.move("art", 1800, 4880);
  store.duplicate("art", "copy");
  expect(store.document.furniture.art.elevation).toBe(1300);
  expect(store.document.furniture.copy.elevation).toBe(1300);
});

it("种子签名识别离地高度变化，落地家具的签名与旧版一致", () => {
  const seed = (elevation?: number | null) => ({ schemaVersion: 1 as const, catalogVersion: "1", generatorVersion: "1",
    furniture: { art: { ...wall("wall-art", [900, 40, 600], 1500, 4880), ...(elevation === undefined ? {} : { elevation }) } } });
  expect(planLayoutSeedSignature(seed(1300))).not.toBe(planLayoutSeedSignature(seed(1500)));
  expect(planLayoutSeedSignature(seed(0))).not.toBe(planLayoutSeedSignature(seed()));
  expect(planLayoutSeedSignature(seed(null))).toBe(planLayoutSeedSignature(seed()));
  expect(planLayoutSeedSignature(seed())).toBe("v1:e1c8deb2acd87a56");
});

it("自动布局的墙饰通过小程序检查，重新布置和单间重排不重复，删除后不补回", () => {
  const empty = room();
  empty.openings.door.offset = 900;
  const decor = (d: typeof empty) => Object.values(d.furniture).filter(isWallMounted);
  const d = defaultLayout(empty).document, [art] = decor(d);
  expect(decor(d)).toHaveLength(1);
  expect(art).toMatchObject({ categoryId: "wall-art", origin: "auto", elevation: 1300 });
  expect(placementProblems(d, regions(d))).toEqual([]);

  const store = new EditorStore(d);
  store.resetRoom("r");
  expect(decor(store.document)).toEqual([art]);
  store.regenerateLayout();
  expect(decor(store.document)).toEqual([art]);
  store.remove(Object.keys(store.document.furniture).find(id => isWallMounted(store.document.furniture[id]))!);
  expect(decor(defaultLayout(store.document).document)).toEqual([]);
});
