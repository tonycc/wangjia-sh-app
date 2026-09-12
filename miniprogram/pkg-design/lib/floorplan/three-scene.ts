import type {
  ThreeGeometry,
  ThreeMaterial,
  ThreeNamespace,
  ThreeObject,
  ThreeTexture,
} from "threejs-miniprogram";
import type { StructureLayout, StructureSnapshot } from "../../../services/api";
import type { GeometryBounds, Point2D, Segment2D } from "./geometry";
import {
  buildGeometryBounds,
  expandBounds,
  pointInPolygon,
  toBounds,
  toSegments,
} from "./geometry";
import {
  getNumber,
  getRecord,
  getRecordList,
  getString,
  toOpeningHostIds,
  toOpeningKind as toCanonicalOpeningKind,
  toOpeningPoints,
  toOpeningVerticalRange,
  toRoomPoints,
  toStructureElementPoints,
  toWallPoints,
} from "./parse";
import { resolveWallThicknessMm } from "./wall-thickness";
import { createFloorMaterial, floorPatternForRoom, NEUTRAL_FLOOR_COLOR, type FloorPattern } from "./floor-material";
import { formatAreaText, isAcRoomName, toOpeningSpan } from "./plan-view";

// ---------- 数据层类型 ----------

export type ThreeFloor = {
  areaText: string;
  color: number;
  id: string;
  name: string;
  points: Point2D[];
  roomId: string;
  pattern?: FloorPattern;
  /** 仅普通封闭平顶参与室内补面；复杂或开放顶面保留原始空间形态。 */
  ceiling?: {
    heightMm: number | null;
    status: "closed" | "open" | "unresolved";
    source: "source_snapshot" | "system_default";
    reason: string;
  };
};

export type WallOpeningKind = "door" | "slide" | "window" | "balcony" | "bay" | "pass";

// 归属到墙上的洞口:t0/t1 为沿墙轴(自 p0 起)的距离,z 区间为洞的竖向范围,单位均 mm
export type ThreeWallOpening = {
  bottom: number;
  exterior: boolean; // 门:一侧户外(入户门,深色门扇)
  id: string;
  kind: WallOpeningKind;
  outwardSign: 1 | -1; // 飘窗凸出方向:相对墙轴左法线的正负
  t0: number;
  t1: number;
  top: number;
};

export type ThreeWall = {
  bottom: number;
  id: string;
  /** 结构快照原始墙 ID（不含段后缀），供 compiler 影子对账 */
  sourceId: string;
  openings: ThreeWallOpening[];
  p0: Point2D;
  p1: Point2D;
  thickness: number;
  top: number;
};

export type ThreeElement = {
  bottom: number;
  id: string;
  kind: string;
  points: Point2D[];
  top: number;
};

export type ThreeSceneData = {
  bounds: GeometryBounds;
  /** 不含 2D 门扇开启弧留白的真实结构边界，供 3D 比例与相机适配使用。 */
  contentBounds: GeometryBounds;
  elements: ThreeElement[];
  floors: ThreeFloor[];
  /** 聚焦空间标识；整屋场景为空，用于异步绘制与截图绑定目标场景。 */
  focusRoomId?: string;
  walls: ThreeWall[];
};

export const THREE_CAMERA_WIDTH = 6.2;
export const THREE_CAMERA_HEIGHT = 4.8;
const THREE_FLOOR_THICKNESS = 0.035;

const DEFAULT_WALL_TOP_MM = 2800;

/** 与后端 room-ceiling-v1 一致：字符串、布尔值和反向区间不作为真实标高。 */
function wallVerticalRange(interval: Record<string, unknown> | null): { bottom: number; top: number } {
  const bottom = interval?.s;
  const top = interval?.e;
  return typeof bottom === "number" && Number.isFinite(bottom) && bottom >= 0
    && typeof top === "number" && Number.isFinite(top) && top > bottom
    ? { bottom, top }
    : { bottom: 0, top: DEFAULT_WALL_TOP_MM };
}

/** 顶面由服务端统一解析；旧快照没有该事实时保持开放，避免自行猜测层高和挑空。 */
function roomCeilingForPreview(facts: Map<string, Record<string, unknown>>, roomId: string): ThreeFloor["ceiling"] {
  const fact = facts.get(roomId);
  if (!fact) return undefined;
  const height = fact.height_mm;
  const heightMm = typeof height === "number" && Number.isFinite(height) && height > 0 ? height : null;
  const reason = getString(fact.reason);
  return {
    heightMm,
    reason,
    source: fact.source === "source_snapshot" ? "source_snapshot" : "system_default",
    status: fact.rule_version !== "room-ceiling-v1" ? "unresolved"
      : fact.closed === true && heightMm !== null ? "closed"
      : reason === "explicit_open" || reason === "floor_hole" ? "open" : "unresolved",
  };
}
// 酷家乐 doorType=4 为推拉门、windowType=2 为飘窗(与 2D 视图同口径)
const SLIDE_DOOR_TYPE = 4;
const BAY_WINDOW_TYPE = 2;
const BAY_DEPTH_MM = 600;
const BAY_SILL_TOP_MM = 900;
// 洞口归属墙的几何容差
const HOST_MATCH_SLACK_MM = 80;
const MIN_WALL_CHUNK_MM = 40;

export type OverviewFitPreset = "default" | "dollhouse";

const OVERVIEW_SAFE_FRAME: Record<
  OverviewFitPreset,
  { widthRatio: number; heightRatio: number }
> = {
  // 户型确认页没有右侧旋转工具栏，可使用更大的画布安全框。
  default: { widthRatio: 0.94, heightRatio: 0.88 },
  // 布局页右侧工具栏由构图左偏避让，主体仍应接近满屏而不是缩在中央。
  dollhouse: { widthRatio: 0.93, heightRatio: 0.87 },
};
const MIN_OVERVIEW_FIT_ZOOM = 0.85;
// 竖屏画布对横向或紧凑户型需要更高放大倍率；旧 1.55 上限会使模型只占画布中段。
const MAX_OVERVIEW_FIT_ZOOM = 2.4;

/**
 * 按旋转后模型在正交相机平面的投影尺寸，计算整屋鸟瞰的 contain 缩放。
 * 不同页面使用各自的安全框；竖屏同时限制宽高，避免户型缩成画布中央的小块。
 */
export function overviewFitZoom(
  projectedWidth: number,
  projectedHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  preset: OverviewFitPreset,
): number {
  if (
    !Number.isFinite(projectedWidth)
    || !Number.isFinite(projectedHeight)
    || projectedWidth <= 0
    || projectedHeight <= 0
    || !Number.isFinite(canvasWidth)
    || !Number.isFinite(canvasHeight)
    || canvasWidth <= 0
    || canvasHeight <= 0
  ) {
    return 1;
  }
  const aspect = canvasWidth / canvasHeight;
  const baseAspect = THREE_CAMERA_WIDTH / THREE_CAMERA_HEIGHT;
  const viewportWidth = aspect < baseAspect
    ? THREE_CAMERA_WIDTH
    : THREE_CAMERA_HEIGHT * aspect;
  const viewportHeight = viewportWidth / aspect;
  const safeFrame = OVERVIEW_SAFE_FRAME[preset];
  const fit = Math.min(
    (viewportWidth * safeFrame.widthRatio) / projectedWidth,
    (viewportHeight * safeFrame.heightRatio) / projectedHeight,
  );
  return Math.max(MIN_OVERVIEW_FIT_ZOOM, Math.min(MAX_OVERVIEW_FIT_ZOOM, fit));
}

// ---------- 世界坐标语义判定(与 2D 视图同规则,坐标系为 mm) ----------

type WorldShape = Point2D[];

function shapeHit(point: Point2D, shapes: WorldShape[]): boolean {
  return shapes.some((shape) => pointInPolygon(point, shape));
}

function sideProbes(segment: Segment2D, offset: number): [Point2D, Point2D] | null {
  const deltaX = segment.p1.x - segment.p0.x;
  const deltaY = segment.p1.y - segment.p0.y;
  const length = Math.sqrt(deltaX * deltaX + deltaY * deltaY);

  if (length < 1) {
    return null;
  }

  const perpX = (-deltaY / length) * offset;
  const perpY = (deltaX / length) * offset;
  const midX = (segment.p0.x + segment.p1.x) / 2;
  const midY = (segment.p0.y + segment.p1.y) / 2;
  return [
    { x: midX + perpX, y: midY + perpY },
    { x: midX - perpX, y: midY - perpY },
  ];
}

// 空调机位围墙:一侧在 AC 空间内、另一侧不属于任何室内房间 → 机位整体不入模
function isAcEnclosureWall(
  segment: Segment2D,
  thickness: number,
  roomShapes: WorldShape[],
  acShapes: WorldShape[],
): boolean {
  if (acShapes.length === 0) {
    return false;
  }

  const probes = sideProbes(segment, thickness / 2 + 100);

  if (!probes) {
    return false;
  }

  const [plus, minus] = probes;
  const plusInAc = shapeHit(plus, acShapes);
  const minusInAc = shapeHit(minus, acShapes);
  const plusInRoom = shapeHit(plus, roomShapes);
  const minusInRoom = shapeHit(minus, roomShapes);
  return (plusInAc && !minusInRoom) || (minusInAc && !plusInRoom);
}

function isAcOpeningSpan(
  span: Segment2D,
  thickness: number,
  acShapes: WorldShape[],
): boolean {
  if (acShapes.length === 0) {
    return false;
  }

  const probes = sideProbes(span, thickness / 2 + 100);
  return probes !== null && (shapeHit(probes[0], acShapes) || shapeHit(probes[1], acShapes));
}

// 飘窗凸出方向:朝不在任何室内房间的一侧。返回符号相对墙轴(p0→p1)的世界左法线:
// +1 = 左法线侧,-1 = 右法线侧
function bayOutwardSignForWall(
  wall: { p0: Point2D; p1: Point2D },
  tMid: number,
  roomShapes: WorldShape[],
): 1 | -1 {
  const length = wallLength(wall);

  if (length < 1) {
    return 1;
  }

  const axisX = (wall.p1.x - wall.p0.x) / length;
  const axisY = (wall.p1.y - wall.p0.y) / length;
  const probe = BAY_DEPTH_MM * 0.6;
  const midX = wall.p0.x + axisX * tMid;
  const midY = wall.p0.y + axisY * tMid;
  const plus = { x: midX - axisY * probe, y: midY + axisX * probe };
  const minus = { x: midX + axisY * probe, y: midY - axisX * probe };
  return shapeHit(plus, roomShapes) && !shapeHit(minus, roomShapes) ? -1 : 1;
}

// ---------- 数据组装 ----------

function roomDisplayName(room: Record<string, unknown>): string {
  return getString(room.name) || getString(room.roomName);
}

function toOpeningKind(opening: Record<string, unknown>): WallOpeningKind {
  const kind = toCanonicalOpeningKind(opening);
  if (kind === "door") {
    return getNumber(opening.doorType) === SLIDE_DOOR_TYPE ? "slide" : "door";
  }
  if (kind === "window") {
    return getNumber(opening.windowType) === BAY_WINDOW_TYPE ? "bay" : "window";
  }
  return "pass";
}

// 点到墙轴的投影参数与距离(mm)
function projectToWall(point: Point2D, wall: { p0: Point2D; p1: Point2D }): {
  distance: number;
  t: number;
} {
  const axisX = wall.p1.x - wall.p0.x;
  const axisY = wall.p1.y - wall.p0.y;
  const lengthSq = axisX * axisX + axisY * axisY;

  if (lengthSq < 1) {
    return { distance: Number.POSITIVE_INFINITY, t: 0 };
  }

  const relX = point.x - wall.p0.x;
  const relY = point.y - wall.p0.y;
  const t = (relX * axisX + relY * axisY) / lengthSq;
  const projX = wall.p0.x + axisX * t;
  const projY = wall.p0.y + axisY * t;
  const length = Math.sqrt(lengthSq);
  return {
    distance: Math.hypot(point.x - projX, point.y - projY),
    t: t * length,
  };
}

function wallLength(wall: { p0: Point2D; p1: Point2D }): number {
  return Math.hypot(wall.p1.x - wall.p0.x, wall.p1.y - wall.p0.y);
}

// 洞口归属:优先 host id 匹配,失败时按几何(中点贴近墙轴且投影落在墙段内)
function attachOpeningToWalls(
  opening: Record<string, unknown>,
  span: Segment2D,
  walls: ThreeWall[],
): ThreeWall[] {
  const hostIds = toOpeningHostIds(opening);
  const mid = { x: (span.p0.x + span.p1.x) / 2, y: (span.p0.y + span.p1.y) / 2 };
  const hosted = walls.filter((wall) => {
    if (!hostIds.includes(wall.sourceId)) {
      return false;
    }
    const ends = [projectToWall(span.p0, wall).t, projectToWall(span.p1, wall).t];
    return projectToWall(mid, wall).distance <= Math.max(wall.thickness, 200)
      && Math.min(wallLength(wall), Math.max(...ends)) > Math.max(0, Math.min(...ends));
  });
  if (hosted.length > 0) {
    return hosted;
  }
  if (hostIds.length > 0) {
    return [];
  }
  let best: ThreeWall | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const wall of walls) {
    const { distance, t } = projectToWall(mid, wall);
    if (
      distance <= Math.max(wall.thickness, 200) &&
      t > -HOST_MATCH_SLACK_MM &&
      t < wallLength(wall) + HOST_MATCH_SLACK_MM &&
      distance < bestDistance
    ) {
      bestDistance = distance;
      best = wall;
    }
  }
  return best ? [best] : [];
}

/** 从已解析的墙/开口恢复相机用实体带，保持门洞、窗台和过梁的竖向范围。 */
export function wallSolidSections(wall: ThreeWall): Array<{
  bottomMm: number; topMm: number; points: Point2D[];
}> {
  const length = wallLength(wall);
  if (length < 1 || wall.top <= wall.bottom) {
    return [];
  }
  const half = wall.thickness / 2;
  const axis = { x: (wall.p1.x - wall.p0.x) / length, y: (wall.p1.y - wall.p0.y) / length };
  const holes = wall.openings.filter((hole) => hole.top > hole.bottom).map((hole) => ({
    ...hole,
    // 洞跨越采样接缝时同时切掉该段端帽，不能让相邻段延伸把开口重新堵住。
    t0: hole.t0 <= 1e-6 ? -half : hole.t0,
    t1: hole.t1 >= length - 1e-6 ? length + half : hole.t1,
  }));
  const cuts = [...new Set([-half, length + half, ...holes.flatMap((hole) => [hole.t0, hole.t1])])]
    .sort((left, right) => left - right);
  const sections: Array<{ bottomMm: number; topMm: number; points: Point2D[] }> = [];
  for (let index = 0; index < cuts.length - 1; index += 1) {
    const start = cuts[index];
    const end = cuts[index + 1];
    const midpoint = (start + end) / 2;
    const vertical = holes.filter((hole) => hole.t0 <= midpoint && hole.t1 >= midpoint)
      .sort((left, right) => left.bottom - right.bottom);
    const bands: Array<[number, number]> = [];
    let bottom = wall.bottom;
    for (const hole of vertical) {
      if (hole.bottom > bottom) {
        bands.push([bottom, Math.min(hole.bottom, wall.top)]);
      }
      bottom = Math.max(bottom, hole.top);
    }
    if (bottom < wall.top) {
      bands.push([bottom, wall.top]);
    }
    const point = (along: number, normal: number): Point2D => ({
      x: wall.p0.x + axis.x * along - axis.y * normal,
      y: wall.p0.y + axis.y * along + axis.x * normal,
    });
    for (const [bottomMm, topMm] of bands) {
      if (topMm > bottomMm && end > start) {
        sections.push({ bottomMm, topMm, points: [
          point(start, -half), point(end, -half), point(end, half), point(start, half),
        ] });
      }
    }
  }
  return sections;
}

export function toThreeSceneData(
  structureSnapshot: StructureSnapshot,
  focusRoomId?: string,
): ThreeSceneData | null {
  const sourceRooms = getRecordList(structureSnapshot.rooms);
  const sourceWalls = getRecordList(structureSnapshot.walls);
  const sourceOpenings = getRecordList(structureSnapshot.openings);
  const sourceElements = getRecordList(structureSnapshot.element_mesh_summary);
  const ceilingFacts = new Map(getRecordList(structureSnapshot.room_ceilings)
    .map((fact) => [getString(fact.room_id), fact]));

  // 聚焦单空间:只渲染该空间的地板/贴边墙体/家具(与 2D 聚焦视图同口径);
  // roomShapes 等分类集合始终用全量房间,保证门窗/阳台/AC 判定不失真
  let focusShape: WorldShape | null = null;
  if (focusRoomId) {
    for (const [index, room] of sourceRooms.entries()) {
      const id = getString(room.roomId) || getString(room.id) || `room-${index + 1}`;
      if (id === focusRoomId) {
        const points = toRoomPoints(room);
        focusShape = points.length >= 3 ? points : null;
        break;
      }
    }
  }

  const globalBounds = buildGeometryBounds([
    ...sourceRooms.map(toRoomPoints),
    ...sourceWalls.map(toWallPoints),
    ...sourceOpenings.map(toOpeningPoints),
    ...sourceElements.map(toStructureElementPoints),
  ]);

  if (!globalBounds) {
    return null;
  }

  const roomShapes: WorldShape[] = [];
  const acShapes: WorldShape[] = [];
  const balconyShapes: WorldShape[] = [];
  const floors: ThreeFloor[] = [];
  for (const [index, room] of sourceRooms.entries()) {
    const points = toRoomPoints(room);

    if (points.length < 3) {
      continue;
    }

    const name = roomDisplayName(room);
    if (isAcRoomName(name)) {
      acShapes.push(points);
      continue;
    }
    roomShapes.push(points);
    if (name.includes("阳台")) {
      balconyShapes.push(points);
    }

    const roomId = getString(room.roomId) || getString(room.id) || `room-${index + 1}`;
    if (focusShape && roomId !== focusRoomId) {
      continue;
    }
    floors.push({
      areaText: formatAreaText(
        getNumber(room.area) ??
          getNumber(room.areaSquareMeters) ??
          getNumber(room.area_square_meters),
      ),
      color: NEUTRAL_FLOOR_COLOR,
      pattern: floorPatternForRoom(getString(room.room_type_code) || getString(room.roomType) || name),
      id: `${roomId}-floor`,
      name: name || "未命名空间",
      points,
      roomId,
      ceiling: roomCeilingForPreview(ceilingFacts, roomId),
    });
  }

  const walls: ThreeWall[] = [];
  const seenWallLocations = new Set<string>();
  for (const wall of sourceWalls) {
    const location = getRecord(wall.location);
    const locationKey = location ? JSON.stringify(location) : "";

    if (!location || seenWallLocations.has(locationKey)) {
      continue;
    }
    seenWallLocations.add(locationKey);

    const wallId = getString(wall.wallId) || getString(wall.id) || `wall-${walls.length + 1}`;
    const thickness = resolveWallThicknessMm(wall.thickness);
    const interval = getRecord(wall.interval);
    const { bottom, top } = wallVerticalRange(interval);
    for (const segment of toSegments(toWallPoints(wall))) {
      if (isAcEnclosureWall(segment, thickness, roomShapes, acShapes)) {
        continue;
      }

      // 聚焦单空间:只保留贴着该空间的墙(两侧探针至少一侧命中,与 2D 同口径)
      if (focusShape) {
        const probes = sideProbes(segment, thickness / 2 + 100);
        if (
          !probes ||
          (!shapeHit(probes[0], [focusShape]) && !shapeHit(probes[1], [focusShape]))
        ) {
          continue;
        }
      }

      walls.push({
        bottom,
        id: `${wallId}-${walls.length}`,
        sourceId: wallId,
        openings: [],
        p0: segment.p0,
        p1: segment.p1,
        thickness,
        top,
      });
    }
  }

  // 与 2D 户型图共用宿主墙方向。酷家乐部分洞口返回穿墙深度线,
  // 必须按宿主墙方向重建门宽后再投影到墙轴,否则 3D 洞口宽度会变成 0。
  for (const opening of sourceOpenings) {
    const hostIds = toOpeningHostIds(opening);
    const rawPoints = toOpeningPoints(opening);
    const rawSpan = toOpeningSpan(rawPoints);
    const midpoint = rawSpan ? {
      x: (rawSpan.p0.x + rawSpan.p1.x) / 2, y: (rawSpan.p0.y + rawSpan.p1.y) / 2,
    } : null;
    // 曲墙宿主有多个采样段，按洞口附近的墙轴纠正朝向，不能固定使用首段。
    const hostSegment = midpoint ? walls.filter((wall) => hostIds.includes(wall.sourceId))
      .sort((left, right) => {
        const distance = (wall: ThreeWall): number => {
          const projected = projectToWall(midpoint, wall);
          return projected.distance + Math.max(0, -projected.t, projected.t - wallLength(wall));
        };
        return distance(left) - distance(right);
      })[0] : undefined;
    const span = toOpeningSpan(rawPoints, hostSegment);

    if (!span) {
      continue;
    }

    let kind = toOpeningKind(opening);
    const thicknessGuess = resolveWallThicknessMm(null);
    if (isAcOpeningSpan(span, thicknessGuess, acShapes)) {
      continue;
    }

    for (const wall of attachOpeningToWalls(opening, span, walls)) {

      // 普通窗贴着阳台空间的一侧 → 阳台护栏窗(黑框大玻璃 + 密竖梃)
      if (kind === "window") {
        const probes = sideProbes(span, wall.thickness / 2 + 150);
        if (probes && (shapeHit(probes[0], balconyShapes) || shapeHit(probes[1], balconyShapes))) {
          kind = "balcony";
        }
      }

      // 入户门:洞口恰有一侧不属于任何室内空间
      let exterior = false;
      if (kind === "door" || kind === "slide") {
        const probes = sideProbes(span, wall.thickness / 2 + 150);
        if (probes) {
          exterior = shapeHit(probes[0], roomShapes) !== shapeHit(probes[1], roomShapes);
        }
      }

      const projected = [projectToWall(span.p0, wall).t, projectToWall(span.p1, wall).t];
      const length = wallLength(wall);
      const t0 = Math.max(0, Math.min(projected[0], projected[1]));
      const t1 = Math.min(length, Math.max(projected[0], projected[1]));

      if (t1 - t0 < 100) {
        continue;
      }

      const zRange = toOpeningVerticalRange(opening);
      wall.openings.push({
        bottom: Math.max(wall.bottom, zRange.bottom),
        exterior,
        id: getString(opening.holeId) || getString(opening.id) || `opening-${t0.toFixed(0)}`,
        kind,
        outwardSign: kind === "bay"
          ? bayOutwardSignForWall(wall, (t0 + t1) / 2, roomShapes)
          : 1,
        t0,
        t1,
        top: Math.min(wall.top, zRange.top),
      });
    }
  }

  for (const wall of walls) {
    wall.openings.sort((left, right) => left.t0 - right.t0);
  }

  const elements = sourceElements
    .map((element, index): ThreeElement | null => {
      const points = toStructureElementPoints(element);

      if (points.length < 3) {
        return null;
      }

      // 聚焦单空间:结构件中心不在该空间内的不渲染(与 2D 同口径)
      if (focusShape) {
        const elementBounds = buildGeometryBounds([points]);
        const center = elementBounds
          ? {
              x: (elementBounds.minX + elementBounds.maxX) / 2,
              y: (elementBounds.minY + elementBounds.maxY) / 2,
            }
          : null;
        if (!center || !pointInPolygon(center, focusShape)) {
          return null;
        }
      }

      const interval = getRecord(element.interval);
      const bottom = Math.max(0, getNumber(interval?.s) ?? 0);
      const top = Math.max(bottom, getNumber(interval?.e) ?? 0);
      const kind = getString(element.type) || getString(element.elementType) ||
        getString(element.tp) || "element";
      return {
        bottom,
        id: getString(element.elementId) || getString(element.id) || `element-${index + 1}`,
        kind,
        points,
        top,
      };
    })
    .filter((element): element is ThreeElement => element !== null);

  // 聚焦时视野收拢到该空间(房间轮廓 + 贴边墙体),整屋时用全量几何
  const bounds = focusShape
    ? buildGeometryBounds([
        focusShape,
        ...walls.map((wall) => [wall.p0, wall.p1]),
        ...elements.map((element) => element.points),
      ]) ?? globalBounds
    : globalBounds;

  return {
    bounds: expandBounds(bounds),
    contentBounds: bounds,
    elements,
    floors,
    focusRoomId: focusRoomId ?? "",
    walls,
  };
}

// ---------- 几何构建 ----------

export type StructureModel = {
  /** 顶面单独分组，切换室内/俯瞰时直接显隐，不重新构建房间或家具。 */
  ceilingGroup: ThreeObject;
  geometries: ThreeGeometry[];
  materials: ThreeMaterial[];
  modelGroup: ThreeObject;
};

export function getThreeWorldScale(bounds: GeometryBounds): number {
  const width = Math.max(bounds.maxX - bounds.minX, 1);
  const height = Math.max(bounds.maxY - bounds.minY, 1);
  return 5.2 / Math.max(width, height);
}

export function toThreePoint(point: Point2D, bounds: GeometryBounds, scale: number): { x: number; z: number } {
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  // 世界 y 向北、three.js z 朝向相机:取反使俯视朝向与 2D 户型图(北朝上)一致
  return {
    x: (point.x - centerX) * scale,
    z: (centerY - point.y) * scale,
  };
}

export type BuildStructureOptions = {
  // 木纹只提供轻微明暗，按世界尺度平铺；加载前后共用中性底色及受光材质。
  floorTexture?: ThreeTexture | null;
  floorTileTexture?: ThreeTexture | null;
};

// 构建 3D 结构模型组,返回创建的全部 geometry/material 供调用方统一 dispose
export function buildStructureModelGroup(
  THREE: ThreeNamespace,
  sceneData: ThreeSceneData,
  options?: BuildStructureOptions,
): StructureModel {
  const geometries: ThreeGeometry[] = [];
  const materials: ThreeMaterial[] = [];
  const trackGeometry = (geometry: ThreeGeometry): ThreeGeometry => {
    geometries.push(geometry);
    return geometry;
  };
  const trackMaterial = (material: ThreeMaterial): ThreeMaterial => {
    materials.push(material);
    return material;
  };

  const modelGroup = new THREE.Group();
  const ceilingGroup = new THREE.Group();
  ceilingGroup.visible = false;
  modelGroup.add(ceilingGroup);
  const scale = getThreeWorldScale(sceneData.contentBounds);
  const mm = (value: number): number => value * scale;

  // 材质:白墙 + 顶面剖切灰;木色门;深灰窗框;半透明玻璃
  const wallSide = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xf7f3ec }));
  // 白色剖切顶面在深灰舞台上形成清晰轮廓，与参考娃娃屋视觉一致。
  const wallTop = trackMaterial(new THREE.MeshBasicMaterial({ color: 0xfaf9f5 }));
  const wallFaces = [wallSide, wallSide, wallTop, wallSide, wallSide, wallSide];
  const doorFrame = trackMaterial(new THREE.MeshLambertMaterial({ color: 0x8a6f4e }));
  const doorLeaf = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xb08d5e }));
  // 入户门:深色门扇(参考主流 3D 户型的入户门表达)
  const exteriorDoorFrame = trackMaterial(new THREE.MeshLambertMaterial({ color: 0x3c3e40 }));
  const exteriorDoorLeaf = trackMaterial(new THREE.MeshLambertMaterial({ color: 0x54575a }));
  const windowFrame = trackMaterial(new THREE.MeshLambertMaterial({ color: 0x4a504b }));
  // 阳台护栏窗:近黑框架,与普通窗区分
  const balconyFrame = trackMaterial(new THREE.MeshLambertMaterial({ color: 0x2f3335 }));
  const glass = trackMaterial(new THREE.MeshBasicMaterial({
    color: 0xaed2e6,
    opacity: 0.42,
    side: THREE.DoubleSide,
    transparent: true,
  }));
  const balconyGlass = trackMaterial(new THREE.MeshBasicMaterial({
    color: 0xc8dfeb,
    opacity: 0.28,
    side: THREE.DoubleSide,
    transparent: true,
  }));
  const elementSolid = trackMaterial(new THREE.MeshLambertMaterial({ color: 0x9ba09a }));
  const beam = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xd8c3a4 }));
  const floorHole = trackMaterial(new THREE.MeshBasicMaterial({
    color: 0xffffff,
    opacity: 0.54,
    transparent: true,
  }));
  // 保持统一中性底色，按用途区分木地板与瓷砖；每类材质在当前场景中共享。
  const floorMaterialByPattern = new Map<FloorPattern, ThreeMaterial>();
  const floorMaterial = (pattern: FloorPattern): ThreeMaterial => {
    let material = floorMaterialByPattern.get(pattern);
    if (!material) {
      const texture = pattern === "wood" ? options?.floorTexture : options?.floorTileTexture;
      material = trackMaterial(createFloorMaterial(THREE, texture ?? null, pattern, {
        worldScale: scale,
        originXMm: (sceneData.bounds.minX + sceneData.bounds.maxX) / 2,
        originYMm: (sceneData.bounds.minY + sceneData.bounds.maxY) / 2,
      }));
      floorMaterialByPattern.set(pattern, material);
    }
    return material;
  };

  // 沿墙轴放置盒子:t 为沿轴中心(mm)、offset 为法向偏移(mm)
  type WallFrame = {
    axisX: number;
    axisZ: number;
    origin: { x: number; z: number };
    perpX: number;
    perpZ: number;
  };
  const toWallFrame = (wall: ThreeWall): WallFrame | null => {
    const start = toThreePoint(wall.p0, sceneData.bounds, scale);
    const end = toThreePoint(wall.p1, sceneData.bounds, scale);
    const deltaX = end.x - start.x;
    const deltaZ = end.z - start.z;
    const length = Math.sqrt(deltaX * deltaX + deltaZ * deltaZ);

    if (length < 0.001) {
      return null;
    }

    return {
      axisX: deltaX / length,
      axisZ: deltaZ / length,
      origin: start,
      perpX: -deltaZ / length,
      perpZ: deltaX / length,
    };
  };

  const addWallBox = (
    frame: WallFrame,
    material: ThreeMaterial | ThreeMaterial[],
    tCenter: number,
    length: number,
    zBottom: number,
    zTop: number,
    thickness: number,
    offset = 0,
  ) => {
    if (length < MIN_WALL_CHUNK_MM || zTop - zBottom < MIN_WALL_CHUNK_MM) {
      return;
    }

    const geometry = trackGeometry(
      new THREE.BoxGeometry(mm(length), mm(zTop - zBottom), mm(thickness)),
    );
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(
      frame.origin.x + frame.axisX * mm(tCenter) + frame.perpX * mm(offset),
      mm(zBottom + (zTop - zBottom) / 2),
      frame.origin.z + frame.axisZ * mm(tCenter) + frame.perpZ * mm(offset),
    );
    mesh.rotation.set(0, -Math.atan2(frame.axisZ, frame.axisX), 0);
    // 玻璃不投影(透明),其余墙体/门框/构件投影并接收
    const isGlass = material === glass || material === balconyGlass;
    mesh.castShadow = !isGlass;
    mesh.receiveShadow = true;
    modelGroup.add(mesh);
  };

  // 门:门框三边 + 居中门扇(入户门用深色)
  const addDoorFill = (frame: WallFrame, wall: ThreeWall, hole: ThreeWallOpening) => {
    const width = hole.t1 - hole.t0;
    const center = (hole.t0 + hole.t1) / 2;
    const jamb = 55;
    const frameDepth = Math.min(wall.thickness, 200);
    const frameMaterial = hole.exterior ? exteriorDoorFrame : doorFrame;
    const leafMaterial = hole.exterior ? exteriorDoorLeaf : doorLeaf;
    addWallBox(frame, frameMaterial, hole.t0 + jamb / 2, jamb, hole.bottom, hole.top, frameDepth);
    addWallBox(frame, frameMaterial, hole.t1 - jamb / 2, jamb, hole.bottom, hole.top, frameDepth);
    addWallBox(frame, frameMaterial, center, width, hole.top - jamb, hole.top, frameDepth);
    addWallBox(
      frame,
      leafMaterial,
      center,
      width - jamb * 2,
      hole.bottom,
      hole.top - jamb,
      45,
    );
  };

  // 推拉门(阳台玻璃移门):每扇近黑边框 + 大面玻璃,两扇前后错位、各占一半略带搭接
  const addSlideFill = (frame: WallFrame, wall: ThreeWall, hole: ThreeWallOpening) => {
    const width = hole.t1 - hole.t0;
    const leaf = width * 0.54;
    const bar = 50;
    const addLeaf = (tCenter: number, offset: number) => {
      const left = tCenter - leaf / 2;
      const right = tCenter + leaf / 2;
      addWallBox(frame, balconyFrame, tCenter, leaf, hole.bottom, hole.bottom + bar, 40, offset);
      addWallBox(frame, balconyFrame, tCenter, leaf, hole.top - bar, hole.top, 40, offset);
      addWallBox(frame, balconyFrame, left + bar / 2, bar, hole.bottom, hole.top, 40, offset);
      addWallBox(frame, balconyFrame, right - bar / 2, bar, hole.bottom, hole.top, 40, offset);
      addWallBox(
        frame,
        balconyGlass,
        tCenter,
        leaf - bar * 2,
        hole.bottom + bar,
        hole.top - bar,
        14,
        offset,
      );
    };
    addLeaf(hole.t0 + leaf / 2, 40);
    addLeaf(hole.t1 - leaf / 2, -40);
  };

  // 阳台护栏窗:近黑框 + 密集竖梃 + 通透玻璃(参考图的阳台格栅观感)
  const addBalconyFill = (frame: WallFrame, wall: ThreeWall, hole: ThreeWallOpening) => {
    const width = hole.t1 - hole.t0;
    const center = (hole.t0 + hole.t1) / 2;
    const bar = 55;
    const frameDepth = Math.min(wall.thickness * 0.7, 140);
    addWallBox(frame, balconyFrame, center, width, hole.bottom, hole.bottom + bar, frameDepth);
    addWallBox(frame, balconyFrame, center, width, hole.top - bar, hole.top, frameDepth);
    addWallBox(frame, balconyFrame, hole.t0 + bar / 2, bar, hole.bottom, hole.top, frameDepth);
    addWallBox(frame, balconyFrame, hole.t1 - bar / 2, bar, hole.bottom, hole.top, frameDepth);
    // 竖梃:约每 550mm 一根
    const bays = Math.max(1, Math.round(width / 550));
    for (let index = 1; index < bays; index += 1) {
      addWallBox(
        frame,
        balconyFrame,
        hole.t0 + (width * index) / bays,
        40,
        hole.bottom,
        hole.top,
        frameDepth,
      );
    }
    addWallBox(frame, balconyGlass, center, width - bar * 2, hole.bottom + bar, hole.top - bar, 14);
  };

  // 窗:四边框 + 玻璃;宽窗加一根中梃
  const addWindowFill = (frame: WallFrame, wall: ThreeWall, hole: ThreeWallOpening) => {
    const width = hole.t1 - hole.t0;
    const center = (hole.t0 + hole.t1) / 2;
    const bar = 50;
    const frameDepth = Math.min(wall.thickness * 0.7, 160);
    addWallBox(frame, windowFrame, hole.t0 + bar / 2, bar, hole.bottom, hole.top, frameDepth);
    addWallBox(frame, windowFrame, hole.t1 - bar / 2, bar, hole.bottom, hole.top, frameDepth);
    addWallBox(frame, windowFrame, center, width, hole.bottom, hole.bottom + bar, frameDepth);
    addWallBox(frame, windowFrame, center, width, hole.top - bar, hole.top, frameDepth);
    if (width > 1400) {
      addWallBox(frame, windowFrame, center, bar, hole.bottom, hole.top, frameDepth);
    }
    addWallBox(frame, glass, center, width - bar * 2, hole.bottom + bar, hole.top - bar, 18);
  };

  // 飘窗:实心窗台凸台(顶面即台面)+ 外缘窗框与玻璃
  const addBayFill = (frame: WallFrame, wall: ThreeWall, hole: ThreeWallOpening) => {
    const width = hole.t1 - hole.t0;
    const center = (hole.t0 + hole.t1) / 2;
    // 世界左法线与 three 左法线因 y 轴翻转互为相反,使用时取反
    const sign = -hole.outwardSign;
    const depth = BAY_DEPTH_MM;
    const sillTop = Math.max(hole.bottom, BAY_SILL_TOP_MM);
    const half = wall.thickness / 2;
    const bar = 50;
    const outerOffset = sign * (half + depth - 40);

    // 实心台体:从墙外皮凸出,顶面(剖切灰)即窗台面
    addWallBox(frame, wallFaces, center, width, 0, sillTop, depth, sign * (half + depth / 2));
    // 外缘窗:上下框 + 左右框 + 玻璃
    addWallBox(frame, balconyFrame, center, width, sillTop, sillTop + bar, 60, outerOffset);
    addWallBox(frame, balconyFrame, center, width, hole.top - bar, hole.top, 60, outerOffset);
    addWallBox(
      frame,
      balconyFrame,
      hole.t0 + bar / 2,
      bar,
      sillTop,
      hole.top,
      60,
      outerOffset,
    );
    addWallBox(
      frame,
      balconyFrame,
      hole.t1 - bar / 2,
      bar,
      sillTop,
      hole.top,
      60,
      outerOffset,
    );
    addWallBox(
      frame,
      glass,
      center,
      width - bar * 2,
      sillTop + bar,
      hole.top - bar,
      16,
      outerOffset,
    );
  };

  // 地板
  for (const floor of sceneData.floors) {
    const firstPoint = floor.points[0];

    if (!firstPoint) {
      continue;
    }

    // ShapeGeometry 画在 XY 平面,绕 X 轴 -90° 后 shape 的 y 会映射到 -z,
    // 这里预先取反,使地板与墙体(toThreePoint)朝向一致
    const firstWorldPoint = toThreePoint(firstPoint, sceneData.bounds, scale);
    const shape = new THREE.Shape();
    shape.moveTo(firstWorldPoint.x, -firstWorldPoint.z);
    for (const point of floor.points.slice(1)) {
      const worldPoint = toThreePoint(point, sceneData.bounds, scale);
      shape.lineTo(worldPoint.x, -worldPoint.z);
    }
    shape.lineTo(firstWorldPoint.x, -firstWorldPoint.z);

    const geometry = trackGeometry(new THREE.ShapeGeometry(shape));
    const floorMesh = new THREE.Mesh(geometry, floorMaterial(floor.pattern ?? floorPatternForRoom(floor.name)));
    floorMesh.rotation.set(-Math.PI / 2, 0, 0);
    floorMesh.position.set(0, THREE_FLOOR_THICKNESS, 0);
    floorMesh.userData = { roomId: floor.roomId };
    floorMesh.receiveShadow = true; // 家具/墙体阴影落到地板
    modelGroup.add(floorMesh);
  }

  // 室内顶面朝下；使用真实房间轮廓，不能用包围盒封住凹角或相邻空间。
  // 不向上方环境光投影，避免补顶后将现有室内照明完全遮黑。
  let ceilingMaterial: ThreeMaterial | null = null;
  for (const floor of sceneData.floors) {
    const ceiling = floor.ceiling;
    if (ceiling?.status !== "closed" || ceiling.heightMm === null
      || !Number.isFinite(ceiling.heightMm) || ceiling.heightMm <= 0
      || floor.points.length < 3) continue;
    const shape = new THREE.Shape();
    const points = floor.points.map((point) => toThreePoint(point, sceneData.bounds, scale));
    shape.moveTo(points[0].x, points[0].z);
    for (const point of points.slice(1)) shape.lineTo(point.x, point.z);
    shape.lineTo(points[0].x, points[0].z);
    const geometry = trackGeometry(new THREE.ShapeGeometry(shape));
    ceilingMaterial ??= trackMaterial(new THREE.MeshLambertMaterial({ color: 0xf7f3ec }));
    const mesh = new THREE.Mesh(geometry, ceilingMaterial);
    mesh.rotation.set(Math.PI / 2, 0, 0);
    mesh.position.set(0, mm(ceiling.heightMm), 0);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.userData = { roomId: floor.roomId, surfaceKind: "ceiling", heightMm: ceiling.heightMm };
    ceilingGroup.add(mesh);
  }

  // 墙体:按洞口切分为实体段 + 洞上过梁 + 窗下矮墙,洞内按类型放构件
  for (const wall of sceneData.walls) {
    const frame = toWallFrame(wall);

    if (!frame) {
      continue;
    }

    const length = wallLength(wall);
    const extend = wall.thickness / 2; // 端头延伸半厚,转角咬合
    let cursor = -extend;
    for (const hole of wall.openings) {
      const holeStart = hole.t0 <= 1e-6 ? -extend : hole.t0;
      const holeEnd = hole.t1 >= length - 1e-6 ? length + extend : hole.t1;
      addWallBox(
        frame,
        wallFaces,
        (cursor + holeStart) / 2,
        holeStart - cursor,
        wall.bottom,
        wall.top,
        wall.thickness,
      );
      const holeCenter = (holeStart + holeEnd) / 2;
      const holeWidth = holeEnd - holeStart;
      // 洞上过梁与窗下矮墙
      addWallBox(frame, wallFaces, holeCenter, holeWidth, hole.top, wall.top, wall.thickness);
      if (hole.kind !== "bay" && hole.bottom > wall.bottom) {
        addWallBox(
          frame,
          wallFaces,
          holeCenter,
          holeWidth,
          wall.bottom,
          hole.bottom,
          wall.thickness,
        );
      }

      if (hole.kind === "door") {
        addDoorFill(frame, wall, hole);
      } else if (hole.kind === "slide") {
        addSlideFill(frame, wall, hole);
      } else if (hole.kind === "window") {
        addWindowFill(frame, wall, hole);
      } else if (hole.kind === "balcony") {
        addBalconyFill(frame, wall, hole);
      } else if (hole.kind === "bay") {
        addBayFill(frame, wall, hole);
      }
      cursor = holeEnd;
    }
    addWallBox(
      frame,
      wallFaces,
      (cursor + length + extend) / 2,
      length + extend - cursor,
      wall.bottom,
      wall.top,
      wall.thickness,
    );
  }

  // 结构件(梁/柱/烟道/楼板洞)
  for (const element of sceneData.elements) {
    const rawBounds = toBounds(element.points);

    if (!rawBounds) {
      continue;
    }

    const min = toThreePoint({ x: rawBounds.minX, y: rawBounds.minY }, sceneData.bounds, scale);
    const max = toThreePoint({ x: rawBounds.maxX, y: rawBounds.maxY }, sceneData.bounds, scale);
    const width = Math.max(Math.abs(max.x - min.x), 0.06);
    const depth = Math.max(Math.abs(max.z - min.z), 0.06);
    const isFloorHole = element.kind === "floorHole";
    const rawTop = element.top > element.bottom ? element.top : DEFAULT_WALL_TOP_MM;
    const height = isFloorHole ? THREE_FLOOR_THICKNESS : Math.max(mm(rawTop - element.bottom), 0.12);
    const geometry = trackGeometry(new THREE.BoxGeometry(width, height, depth));
    const material = isFloorHole
      ? floorHole
      : element.kind === "beam"
        ? beam
        : elementSolid;
    const mesh = new THREE.Mesh(geometry, material);
    const bottom = isFloorHole ? THREE_FLOOR_THICKNESS * 1.6 : mm(element.bottom);
    mesh.position.set(
      (min.x + max.x) / 2,
      bottom + height / 2,
      (min.z + max.z) / 2,
    );
    mesh.castShadow = !isFloorHole;
    mesh.receiveShadow = true;
    modelGroup.add(mesh);
  }

  return { ceilingGroup, geometries, materials, modelGroup };
}

// ---------- 家具 3D 输入(仅真实 glTF；无 modelUrl 不渲染) ----------

export type ThreeFurnitureItem = {
  baseElevationMm?: number;
  depthMm: number;
  heightMm: number;
  name: string;
  orientationDeg: number; // 正面法向,世界坐标 0=+x 逆时针(与布局求解器一致)
  slotId?: string;
  widthMm: number;
  worldX: number; // 家具中心,世界 mm(origin_world + 房间局部)
  worldY: number;
  /** preview-artifact 签名 URL；有值才加载真实模型 */
  modelUrl?: string;
  /** 与 modelUrl 配套的内容 hash，作下载缓存键（勿缓存 URL） */
  modelContentHash?: string;
  /** 模型原生朝向偏移；artifact LOD 一般为 0 */
  modelOffsetDeg?: number;
};

// 布局(含用户覆盖)→ 家具输入:房间局部坐标叠加 origin_world,AC 机位剔除
export function toThreeFurnitureItems(
  layout: StructureLayout,
  focusRoomId?: string,
): ThreeFurnitureItem[] {
  const items: ThreeFurnitureItem[] = [];

  for (const room of layout.rooms) {
    if (isAcRoomName(room.room_label)) {
      continue;
    }
    // 聚焦单空间:只渲染该空间的家具(与 2D 同口径)
    if (focusRoomId && room.room_id !== focusRoomId) {
      continue;
    }
    for (const item of room.items) {
      items.push({
        depthMm: item.depth_mm,
        heightMm: item.height_mm,
        baseElevationMm: item.base_elevation_mm ?? 0,
        name: item.name,
        orientationDeg: item.orientation_deg,
        slotId: item.slot_id,
        widthMm: item.width_mm,
        worldX: room.origin_world_x + item.x_mm,
        worldY: room.origin_world_y + item.y_mm,
      });
    }
  }

  return items;
}
