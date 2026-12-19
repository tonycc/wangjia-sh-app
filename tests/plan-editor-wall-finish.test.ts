import { createScopedThreejs, type ThreeObject } from "threejs-miniprogram";
import { expect, it } from "vitest";
import { emptyDocument, type Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { wallFinishMeshes } from "../miniprogram/pkg-design/lib/plan-editor/view3d/wall-finish";

const t = createScopedThreejs({});

/** 左右两间房，中间隔墙的中心线在 x=4000；下方外墙上有一扇窗。 */
function scene(left?: string | null, right?: string | null): Document {
  const d = emptyDocument("finish", "00000000-0000-4000-8000-000000000001", "墙面");
  Object.assign(d.nodes, { a: { x: 0, y: 0 }, b: { x: 4000, y: 0 }, c: { x: 8000, y: 0 }, d: { x: 8000, y: 5000 }, e: { x: 4000, y: 5000 }, f: { x: 0, y: 5000 } });
  for (const [a, b] of ["ab", "bc", "cd", "de", "ef", "fa", "be"]) d.walls[a + b] = { a, b, thickness: 200, bottom: 0, top: 2800, structure: "partition" };
  d.openings.window = { wallId: "ab", offset: 2000, width: 1200, sill: 900, head: 2100, kind: "window" };
  const room = { type: "bedroom", name: "房间", floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.rooms.left = { ...room, anchor: { x: 2000, y: 2500 }, ...(left !== undefined ? { wallMaterialId: left } : {}) };
  d.rooms.right = { ...room, anchor: { x: 6000, y: 2500 }, ...(right !== undefined ? { wallMaterialId: right } : {}) };
  return d;
}
function meshes(d: Document) {
  const group = new t.Group();
  wallFinishMeshes(t, d, regions(d), group);
  return group.children!.map(mesh => {
    const { position, uv } = (mesh as ThreeObject & { geometry: { attributes: Record<string, { array: Float32Array }> } }).geometry.attributes;
    const vertices = Array.from({ length: position.array.length / 3 }, (_, i) => ({
      x: position.array[i * 3], z: position.array[i * 3 + 1], y: position.array[i * 3 + 2], u: uv.array[i * 2], v: uv.array[i * 2 + 1],
    }));
    return { vertices, map: (mesh.material as { map?: unknown }).map };
  });
}

it("未设置、选了默认或不认识的材质都不绘制饰面", () => {
  for (const id of [undefined, null, "wall-future-9"]) expect(meshes(scene(id, id))).toHaveLength(0);
});

it("隔墙两侧各用自己的材质，饰面移出墙面 3mm 并留出窗洞；同材质合并为一个网格", () => {
  const [left, right] = meshes(scene("wall-paint-beige", "wall-tile-1"));
  expect(Math.max(...left.vertices.map(p => p.x))).toBeCloseTo(3900);
  expect(left.vertices.filter(p => Math.abs(p.x - 3897) < 0.01).length).toBeGreaterThan(0);
  expect(right.vertices.filter(p => Math.abs(p.x - 4103) < 0.01).length).toBeGreaterThan(0);
  expect(Math.min(...right.vertices.map(p => p.x))).toBeCloseTo(4100);
  expect([Boolean(left.map), Boolean(right.map)]).toEqual([false, true]);
  const onWindowWall = left.vertices.filter(p => Math.abs(p.y - 103) < 0.01);
  for (let i = 0; i < onWindowWall.length; i += 6) {
    const face = onWindowWall.slice(i, i + 6), xs = face.map(p => p.x), zs = face.map(p => p.z);
    const overlapsWindow = Math.min(...xs) < 2599 && Math.max(...xs) > 1401 && Math.min(...zs) < 2099 && Math.max(...zs) > 901;
    expect(overlapsWindow).toBe(false);
  }
  expect(meshes(scene("wall-tile-1", "wall-tile-1"))).toHaveLength(1);
});

it("纹理按真实毫米铺设：同一面墙拆成的矩形在相接处对齐，竖直方向从房间地面起铺", () => {
  const d = scene("wall-tile-1");
  d.rooms.left.floorElevation = 100;
  const [{ vertices }] = meshes(d), face = vertices.filter(p => Math.abs(p.y - 103) < 0.01);
  const { x, u } = face[0];
  expect(new Set(face.map(p => p.x)).size).toBeGreaterThan(2);
  for (const p of face) {
    expect(Math.abs(p.u - u)).toBeCloseTo(Math.abs(p.x - x) / 300, 3);
    expect(p.v).toBeCloseTo((p.z - 100) / 600, 4);
  }
  expect(Math.min(...vertices.map(p => p.z))).toBe(100);
});
