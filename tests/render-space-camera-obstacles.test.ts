import { describe, expect, it } from "vitest";
import type { StructureSnapshot } from "../miniprogram/services/api";
import { isUserCameraSafe, type UserCamera } from "../miniprogram/pkg-design/lib/floorplan/camera-navigation";
import { pointInPolygon } from "../miniprogram/pkg-design/lib/floorplan/geometry";
import { toThreeSceneData, wallSolidSections } from "../miniprogram/pkg-design/lib/floorplan/three-scene";
import { buildSpaceCores, type StructureLayoutResult } from "../miniprogram/pkg-design/lib/render-space";

const polygon = [[0, 0], [5000, 0], [5000, 4000], [0, 4000]];
const layout = {
  structure_snapshot_id: "s", structure_hash: "h", layout_revision: 0,
  rooms: [{ room_id: "r", room_label: "卧室", origin_world_x: 0, origin_world_y: 0,
    polygon, items: [{ slot_id: "r:primary:0", name: "床", role: "primary",
      width_mm: 1800, depth_mm: 2000, height_mm: 500, x_mm: 2500, y_mm: 1400,
      orientation_deg: 90 }],
  }],
} as StructureLayoutResult;

function snapshot(walls: Record<string, unknown>[], openings: Record<string, unknown>[] = []): StructureSnapshot {
  return {
    id: "s", edit_revision: 0, floor_plan_snapshot_id: "fp", walls, openings,
    element_mesh_summary: [], rooms: [{ roomId: "r", name: "卧室", roomContour: {
      curves: polygon.map((point, index) => ({
        p0: { x: point[0], y: point[1] },
        p1: { x: polygon[(index + 1) % polygon.length][0], y: polygon[(index + 1) % polygon.length][1] },
      })),
    } }],
  };
}

const wall = { id: "wall", thickness: 240,
  location: { p0: { x: 1000, y: 2000 }, p1: { x: 4000, y: 2000 } } };
const camera: UserCamera = { eyeXMm: 2500, eyeYMm: 3500, eyeHeightMm: 1600,
  targetXMm: 2500, targetYMm: 500, targetHeightMm: 600, fovHorizontalDeg: 60 };

function safeCamera(structure: StructureSnapshot, candidate = camera): boolean {
  const scene = toThreeSceneData(structure)!;
  return isUserCameraSafe(candidate, polygon.map(([x, y]) => ({ x, y })), [],
    scene.walls.flatMap(wallSolidSections));
}

function opening(kind: string, start = 2000, end = 3000) {
  return { id: "hole", opening_kind: kind, host_ids: ["wall"],
    plan_span: [{ x: start, y: 2000 }, { x: end, y: 2000 }] };
}

describe("渲染空间相机的墙体障碍", () => {
  it("默认相机避开房间内部墙体，旧穿墙站位不再通过校验", () => {
    const structure = snapshot([{ id: "inside", thickness: 240,
      location: { p0: { x: 3000, y: 3000 }, p1: { x: 5000, y: 3000 } } }]);
    const space = buildSpaceCores(layout, structure)[0];
    const oldCamera = { ...camera, eyeXMm: 4400, eyeYMm: 3000,
      targetXMm: 2500, targetYMm: 1400, targetHeightMm: 900 };
    expect(space.cameraObstacles.length).toBeGreaterThan(0);
    expect(isUserCameraSafe(oldCamera, space.worldPolygon, space.furniturePoints,
      space.cameraObstacles)).toBe(false);
    expect(space.initialCamera).not.toBeNull();
    expect(isUserCameraSafe(space.initialCamera!, space.worldPolygon, space.furniturePoints,
      space.cameraObstacles)).toBe(true);
  });

  it("净房间轮廓与墙内表面相隔20毫米时仍限制贴墙站位", () => {
    // 墙体实体为x=-260..-20，位于房间净轮廓之外；eye距墙面仅120毫米。
    const structure = snapshot([{ id: "boundary", thickness: 240,
      location: { p0: { x: -140, y: 0 }, p1: { x: -140, y: 4000 } } }]);
    const space = buildSpaceCores(layout, structure)[0];
    const nearWall = { ...camera, eyeXMm: 100, eyeYMm: 3000,
      targetXMm: 1000, targetYMm: 3000, targetHeightMm: 1200 };
    expect(space.cameraObstacles).toHaveLength(1);
    expect(isUserCameraSafe(nearWall, space.worldPolygon, [], [])).toBe(true);
    expect(isUserCameraSafe(nearWall, space.worldPolygon, [], space.cameraObstacles)).toBe(false);
    expect(isUserCameraSafe({ ...nearWall, eyeXMm: 200 }, space.worldPolygon, [],
      space.cameraObstacles)).toBe(true);
  });

  it("缺省墙厚为240毫米，墙端帽也属于站位障碍", () => {
    const scene = toThreeSceneData(snapshot([{ ...wall, thickness: undefined }]))!;
    const bands = scene.walls.flatMap(wallSolidSections);
    expect(bands).toHaveLength(1);
    expect(bands[0].bottomMm).toBe(0);
    expect(bands[0].topMm).toBe(2800);
    expect(pointInPolygon({ x: 950, y: 2000 }, bands[0].points)).toBe(true);
    expect(Math.min(...bands[0].points.map((point) => point.y))).toBe(1880);
  });

  it("按高度切洞：门洞可站可穿视线，窗台阻止站位但允许高于窗台的视线", () => {
    expect(safeCamera(snapshot([wall]))).toBe(false);
    expect(safeCamera(snapshot([wall], [opening("door")]))).toBe(true);
    expect(safeCamera(snapshot([wall], [opening("door")]), {
      ...camera, eyeYMm: 2000, targetHeightMm: 1200,
    })).toBe(true);
    expect(safeCamera(snapshot([wall], [opening("window")]))).toBe(true);
    expect(safeCamera(snapshot([wall], [opening("window")]), {
      ...camera, eyeYMm: 2000, targetHeightMm: 1200,
    })).toBe(false);
    expect(safeCamera(snapshot([wall], [opening("window")]), {
      ...camera, eyeHeightMm: 1200, targetHeightMm: 300,
    })).toBe(false);
  });

  it("实际高墙/过梁保留其竖向区间，低于过梁的视线不会被平面投影误拦", () => {
    const structure = snapshot([{ ...wall, interval: { s: 1800, e: 2400 } }]);
    const bands = toThreeSceneData(structure)!.walls.flatMap(wallSolidSections);
    expect(bands.map((band) => [band.bottomMm, band.topMm])).toEqual([[1800, 2400]]);
    expect(safeCamera(structure)).toBe(true);
  });

  it("重叠洞口先取并集，不在重叠处补回实体墙", () => {
    const structure = snapshot([wall], [opening("door", 1800, 2700),
      { ...opening("window", 2300, 3200), id: "second" }]);
    const bands = toThreeSceneData(structure)!.walls.flatMap(wallSolidSections);
    expect(bands.some((band) => band.bottomMm < 1600 && band.topMm > 1600
      && pointInPolygon({ x: 2500, y: 2000 }, band.points))).toBe(false);
  });

  it("明确宿主不匹配时不能给另一堵墙开洞；无宿主才按几何归属", () => {
    expect(safeCamera(snapshot([wall], [{ ...opening("door"), host_ids: ["other"] }]))).toBe(false);
    expect(safeCamera(snapshot([wall], [{ ...opening("door"), host_ids: [] }]))).toBe(true);
  });

  it("采样折线宿主的开口归属相关段，跨接缝洞口不会被端帽堵塞", () => {
    const arc = { id: "wall", thickness: 240,
      location: { tp: "ARC2", circle: { c: { x: 2500, y: 0 }, r: 2000 },
        s: Math.PI / 4, e: Math.PI * 3 / 4 } };
    const structure = snapshot([arc], [opening("door", 1800, 3200)]);
    const scene = toThreeSceneData(structure)!;
    expect(scene.walls.length).toBeGreaterThan(1);
    const withHoles = scene.walls.filter((segment) => segment.openings.length > 0);
    expect(withHoles.length).toBeGreaterThan(1);
    const bands = scene.walls.flatMap(wallSolidSections);
    expect(bands.some((band) => band.bottomMm < 1600 && band.topMm > 1600
      && pointInPolygon({ x: 2500, y: 2000 }, band.points))).toBe(false);
  });

  it("长墙穿过房间时即使中心与顶点均在房外也纳入校验", () => {
    const structure = snapshot([{ id: "long", thickness: 240,
      location: { p0: { x: -10000, y: 2500 }, p1: { x: 6000, y: 2500 } } }]);
    const space = buildSpaceCores(layout, structure)[0];
    expect(space.cameraObstacles.length).toBeGreaterThan(0);
    expect(isUserCameraSafe(camera, space.worldPolygon, [], space.cameraObstacles)).toBe(false);
  });
});
