import { describe, expect, it, vi } from "vitest";
import { createScopedThreejs } from "threejs-miniprogram";
import type { ThreeNamespace, ThreeObject } from "threejs-miniprogram";
import type { StructureSnapshot } from "../miniprogram/services/api";
import {
  buildStructureModelGroup,
  getThreeWorldScale,
  toThreePoint,
  toThreeSceneData,
} from "../miniprogram/pkg-design/lib/floorplan/three-scene";

const points = [
  { x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 2000 },
  { x: 2000, y: 2000 }, { x: 2000, y: 4000 }, { x: 0, y: 4000 },
];
const room = {
  roomId: "r1", name: "客厅",
  roomContour: { curves: points.map((p0, index) => ({ p0, p1: points[(index + 1) % points.length] })) },
};
const fact = {
  room_id: "r1", closed: true, height_mm: 3200,
  source: "source_snapshot", reason: "boundary_walls", rule_version: "room-ceiling-v1",
};

function snapshot(roomCeilings?: Array<Record<string, unknown>>): StructureSnapshot {
  return {
    id: "ceiling-test", edit_revision: 0, floor_plan_snapshot_id: "plan-test",
    rooms: [room], walls: [], openings: [], element_mesh_summary: [],
    ...(roomCeilings ? { room_ceilings: roomCeilings } : {}),
  // 刻意输入损坏或未来版本数据，验证运行时防护。
  } as unknown as StructureSnapshot;
}

// 使用实际 Three r108 的三角剖分和射线；只补充测试所需的公开几何接口。
type Vector = { x: number; y: number; z: number };
type RayThree = ThreeNamespace & {
  Vector3: new (x: number, y: number, z: number) => Vector;
  Raycaster: new (origin: Vector, direction: Vector) => {
    intersectObject(object: ThreeObject, recursive: boolean): Array<{ distance: number }>;
  };
};
const THREE = createScopedThreejs({} as WechatMiniprogram.Canvas) as RayThree;

describe("室内顶面与权威层高", () => {
  it("按房间 ID 消费服务端事实，缺少或未知规则不会误封顶", () => {
    for (const facts of [undefined, [{ ...fact, room_id: "other" }], [{ ...fact, rule_version: "future-v2" }]]) {
      const scene = toThreeSceneData(snapshot(facts))!;
      expect(buildStructureModelGroup(THREE, scene).ceilingGroup.children).toHaveLength(0);
    }
  });

  it.each([
    { closed: false, reason: "explicit_open" },
    { closed: false, reason: "floor_hole" },
    { closed: false, reason: "ambiguous_height" },
    { closed: false, reason: "invalid_boundary", height_mm: null },
    { height_mm: "3200" }, { height_mm: -100 }, { height_mm: Number.NaN },
  ])("开放或不可信顶面保持原始空间：%j", (override) => {
    const scene = toThreeSceneData(snapshot([{ ...fact, ...override }]))!;
    expect(buildStructureModelGroup(THREE, scene).ceilingGroup.children).toHaveLength(0);
  });

  it("默认层高必须由服务端明确给出，且保留默认来源", () => {
    const scene = toThreeSceneData(snapshot([{ ...fact, height_mm: 2800, source: "system_default", reason: "missing_height" }]))!;
    expect(scene.floors[0].ceiling).toMatchObject({ heightMm: 2800, source: "system_default", status: "closed" });
    expect(buildStructureModelGroup(THREE, scene).ceilingGroup.children).toHaveLength(1);
  });

  it("使用真实凹轮廓和 3200mm 标高，朝向室内且不填补凹角", () => {
    const scene = toThreeSceneData(snapshot([fact]))!;
    const model = buildStructureModelGroup(THREE, scene);
    const mesh = model.ceilingGroup.children![0];
    const scale = getThreeWorldScale(scene.contentBounds);
    expect(mesh.position.y).toBeCloseTo(3200 * scale);
    expect(mesh.userData).toMatchObject({ roomId: "r1", surfaceKind: "ceiling", heightMm: 3200 });
    expect(mesh.castShadow).toBe(false);
    expect(model.ceilingGroup.visible).toBe(false);
    model.ceilingGroup.visible = true;
    model.modelGroup.updateMatrixWorld(true);
    const cast = (x: number, y: number, height: number, direction: number) => {
      const point = toThreePoint({ x, y }, scene.bounds, scale);
      return new THREE.Raycaster(
        new THREE.Vector3(point.x, height * scale, point.z),
        new THREE.Vector3(0, direction, 0),
      ).intersectObject(model.ceilingGroup, true);
    };
    expect(cast(1000, 1000, 1500, 1)[0].distance).toBeCloseTo(1700 * scale);
    expect(cast(3000, 3000, 1500, 1)).toHaveLength(0);
    expect(cast(1000, 1000, 3500, -1)).toHaveLength(0);
    // 俯瞰切换仅隐藏现有顶面，不重建几何和家具。
    model.ceilingGroup.visible = false;
    expect(model.ceilingGroup.children![0]).toBe(mesh);
    expect(model.geometries).toContain(mesh.geometry);
    expect(model.materials).toContain(mesh.material);
    const geometryDispose = vi.spyOn(mesh.geometry!, "dispose");
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material!;
    const materialDispose = vi.spyOn(material, "dispose");
    model.geometries.forEach((geometry) => geometry.dispose());
    model.materials.forEach((value) => value.dispose());
    expect(geometryDispose).toHaveBeenCalledOnce();
    expect(materialDispose).toHaveBeenCalledOnce();
  });

  it.each([
    [{ s: 0, e: 3200 }, 0, 3200],
    [{ s: 200, e: 3000 }, 200, 3000],
    [{ s: "0", e: "3200" }, 0, 2800],
    [{ s: 3200, e: 0 }, 0, 2800],
    [{ s: -1, e: 3200 }, 0, 2800],
    [{ s: 0, e: Number.POSITIVE_INFINITY }, 0, 2800],
  ])("墙体区间与后端解析口径一致：%j", (interval, bottom, top) => {
    const input = snapshot([fact]);
    const scene = toThreeSceneData({ ...input, walls: [{ wallId: "w1", location: room.roomContour.curves[0], thickness: 200, interval }] })!;
    expect(scene.walls[0]).toMatchObject({ bottom, top });
  });
});
