// 家具布局编辑(布局页编辑模式):客户端即时校验 + 自动吸附朝向。
// 几何逻辑与后端 furniture_layout.py 对齐(itemAabb/校验/吸附),客户端只做即时反馈。
// 拦截家具出房间或进入墙体；压门/家具重叠仍允许用户自由调整，后端保存时同口径复核。
// 渲染与坐标映射统一在 plan-view.toFurnitureOverlay(与结构层同一 mapper)。
import type { FurnitureItemView } from "../../../services/api";
import type { Point2D } from "./geometry";
import { sofaFootprint, type SofaGeometry } from "./sofa-geometry";
import { DEFAULT_WALL_THICKNESS_MM } from "./wall-thickness";

export interface EditableFurniture {
  /** 保留服务端合同，编辑仅覆盖坐标/尺寸，不丢失安装、空间或桌椅关系。 */
  sourceItem?: FurnitureItemView;
  slotId: string;
  name: string;
  role: string;
  xMm: number; // 房间局部中心(相对 origin_world)
  yMm: number;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  orientationDeg: number; // 正面法向(0=+x),靠墙家具朝房间内
}

export interface EditViolation {
  slotId: string;
  kind: "out_of_bounds" | "wall_overlap";
}

export interface FurnitureWallOpening {
  kind: "door" | "pass" | "window";
  p0: Point2D;
  p1: Point2D;
}

export interface FurnitureWallSegment {
  p0: Point2D;
  p1: Point2D;
  thicknessMm: number;
}

const WALL_ATTACHED_ROLES = new Set(["primary", "desk", "storage", "fixture"]);

export function furnitureRequiresWallAttachment(item: EditableFurniture): boolean {
  const mode = item.sourceItem?.mounting_mode;
  if (mode === "wall") return true;
  if (mode === "ceiling" || mode === "tabletop") return false;
  return WALL_ATTACHED_ROLES.has(item.role);
}

export function toEditable(item: FurnitureItemView): EditableFurniture {
  return {
    sourceItem: { ...item },
    slotId: item.slot_id,
    name: item.name,
    role: item.role,
    xMm: item.x_mm,
    yMm: item.y_mm,
    widthMm: item.width_mm,
    depthMm: item.depth_mm,
    heightMm: item.height_mm,
    orientationDeg: item.orientation_deg,
  };
}

export function toOverrideItem(item: EditableFurniture): FurnitureItemView {
  return {
    ...item.sourceItem,
    slot_id: item.slotId,
    name: item.name,
    role: item.role,
    x_mm: item.xMm,
    y_mm: item.yMm,
    width_mm: item.widthMm,
    depth_mm: item.depthMm,
    height_mm: item.heightMm,
    orientation_deg: item.orientationDeg,
  };
}

// 旋转矩形 4 角(orientation=正面法向、面宽沿切向,与后端 _item_aabb 一致)
export function furnitureCorners(
  cx: number,
  cy: number,
  widthMm: number,
  depthMm: number,
  orientationDeg: number,
  sofaGeometry?: SofaGeometry | null,
): Point2D[] {
  if (sofaGeometry) return sofaFootprint(sofaGeometry, cx, cy, orientationDeg);
  const theta = (orientationDeg * Math.PI) / 180;
  const nx = Math.cos(theta);
  const ny = Math.sin(theta);
  const tx = -ny;
  const ty = nx;
  const hw = widthMm / 2;
  const hd = depthMm / 2;
  return [
    { x: cx + tx * hw + nx * hd, y: cy + ty * hw + ny * hd },
    { x: cx - tx * hw + nx * hd, y: cy - ty * hw + ny * hd },
    { x: cx - tx * hw - nx * hd, y: cy - ty * hw - ny * hd },
    { x: cx + tx * hw - nx * hd, y: cy + ty * hw - ny * hd },
  ];
}

const GEOMETRY_EPSILON_MM = 0.01;

function pointInPolygon(point: Point2D, polygon: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    if (
      yi > point.y !== yj > point.y &&
      point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function cross(first: Point2D, second: Point2D, third: Point2D): number {
  return (
    (second.x - first.x) * (third.y - first.y) -
    (second.y - first.y) * (third.x - first.x)
  );
}

function pointOnSegment(point: Point2D, first: Point2D, second: Point2D): boolean {
  const length = Math.hypot(second.x - first.x, second.y - first.y);
  if (
    Math.abs(cross(first, second, point)) >
    GEOMETRY_EPSILON_MM * Math.max(1, length)
  ) {
    return false;
  }
  return (
    point.x >= Math.min(first.x, second.x) - GEOMETRY_EPSILON_MM &&
    point.x <= Math.max(first.x, second.x) + GEOMETRY_EPSILON_MM &&
    point.y >= Math.min(first.y, second.y) - GEOMETRY_EPSILON_MM &&
    point.y <= Math.max(first.y, second.y) + GEOMETRY_EPSILON_MM
  );
}

function pointInOrOnPolygon(point: Point2D, polygon: Point2D[]): boolean {
  for (let index = 0; index < polygon.length; index += 1) {
    if (pointOnSegment(point, polygon[index], polygon[(index + 1) % polygon.length])) {
      return true;
    }
  }
  return pointInPolygon(point, polygon);
}

function segmentsProperlyIntersect(
  firstStart: Point2D,
  firstEnd: Point2D,
  secondStart: Point2D,
  secondEnd: Point2D,
): boolean {
  const firstSideA = cross(firstStart, firstEnd, secondStart);
  const firstSideB = cross(firstStart, firstEnd, secondEnd);
  const secondSideA = cross(secondStart, secondEnd, firstStart);
  const secondSideB = cross(secondStart, secondEnd, firstEnd);
  return (
    firstSideA * firstSideB < -GEOMETRY_EPSILON_MM &&
    secondSideA * secondSideB < -GEOMETRY_EPSILON_MM
  );
}

function polygonContainsFurniture(corners: Point2D[], polygon: Point2D[]): boolean {
  if (corners.length !== 4 || polygon.length < 3) {
    return false;
  }
  const center = corners.reduce(
    (result, point) => ({ x: result.x + point.x / 4, y: result.y + point.y / 4 }),
    { x: 0, y: 0 },
  );
  const edgeMidpoints = corners.map((point, index) => {
    const next = corners[(index + 1) % corners.length];
    return { x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 };
  });
  if (![...corners, center, ...edgeMidpoints].every((point) => pointInOrOnPolygon(point, polygon))) {
    return false;
  }
  for (let furnitureIndex = 0; furnitureIndex < corners.length; furnitureIndex += 1) {
    const furnitureStart = corners[furnitureIndex];
    const furnitureEnd = corners[(furnitureIndex + 1) % corners.length];
    for (let roomIndex = 0; roomIndex < polygon.length; roomIndex += 1) {
      if (
        segmentsProperlyIntersect(
          furnitureStart,
          furnitureEnd,
          polygon[roomIndex],
          polygon[(roomIndex + 1) % polygon.length],
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

// 客户端即时校验(局部坐标):家具不得出房间或进入墙体；后端保存时同口径权威复核
export function validateFurniture(
  items: EditableFurniture[],
  polygonLocal: Point2D[],
  sourceWalls: readonly FurnitureWallSegment[] = [],
): EditViolation[] {
  const violations: EditViolation[] = [];
  for (const item of items) {
    const corners = furnitureCorners(
      item.xMm,
      item.yMm,
      item.widthMm,
      item.depthMm,
      item.orientationDeg,
      item.sourceItem?.sofa_geometry,
    );
    if (!polygonContainsFurniture(corners, polygonLocal)) {
      violations.push({ slotId: item.slotId, kind: "out_of_bounds" });
    } else if (furnitureOverlapsWallBody(corners, polygonLocal, sourceWalls)) {
      violations.push({ slotId: item.slotId, kind: "wall_overlap" });
    }
  }
  return violations;
}

function pointSegmentDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const seg2 = dx * dx + dy * dy;
  if (seg2 < 1e-9) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / seg2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function wallSurfaceInsetMm(
  wallStart: Point2D,
  wallEnd: Point2D,
  inward: Point2D,
  sourceWalls: readonly FurnitureWallSegment[],
): number {
  const dx = wallEnd.x - wallStart.x;
  const dy = wallEnd.y - wallStart.y;
  const length = Math.hypot(dx, dy);
  if (length < GEOMETRY_EPSILON_MM) {
    return 0;
  }
  const tangent = { x: dx / length, y: dy / length };
  let best: { distance: number; insetMm: number } | null = null;
  for (const source of sourceWalls) {
    const sourceDx = source.p1.x - source.p0.x;
    const sourceDy = source.p1.y - source.p0.y;
    const sourceLength = Math.hypot(sourceDx, sourceDy);
    if (sourceLength < GEOMETRY_EPSILON_MM) {
      continue;
    }
    const alignmentCross = Math.abs(
      tangent.x * sourceDy / sourceLength - tangent.y * sourceDx / sourceLength,
    );
    if (alignmentCross > 0.08) {
      continue;
    }
    const projections = [source.p0, source.p1].map(
      (point) =>
        (point.x - wallStart.x) * tangent.x +
        (point.y - wallStart.y) * tangent.y,
    );
    const overlap =
      Math.min(length, Math.max(...projections)) -
      Math.max(0, Math.min(...projections));
    if (overlap <= 1) {
      continue;
    }
    const midpoint = {
      x: (source.p0.x + source.p1.x) / 2,
      y: (source.p0.y + source.p1.y) / 2,
    };
    const signedOffset =
      (midpoint.x - wallStart.x) * inward.x +
      (midpoint.y - wallStart.y) * inward.y;
    const thickness =
      Number.isFinite(source.thicknessMm) && source.thicknessMm > 0
        ? source.thicknessMm
        : DEFAULT_WALL_THICKNESS_MM;
    if (Math.abs(signedOffset) > Math.max(thickness, 400)) {
      continue;
    }
    const match = {
      distance: Math.abs(signedOffset),
      insetMm: Math.min(thickness, Math.max(0, signedOffset + thickness / 2)),
    };
    if (best === null || match.distance < best.distance) {
      best = match;
    }
  }
  return best?.insetMm ?? 0;
}

function convexPolygonsHaveAreaOverlap(
  first: readonly Point2D[],
  second: readonly Point2D[],
): boolean {
  for (const polygon of [first, second]) {
    for (let index = 0; index < polygon.length; index += 1) {
      const start = polygon[index];
      const end = polygon[(index + 1) % polygon.length];
      const axis = { x: -(end.y - start.y), y: end.x - start.x };
      const length = Math.hypot(axis.x, axis.y);
      if (length < GEOMETRY_EPSILON_MM) {
        continue;
      }
      axis.x /= length;
      axis.y /= length;
      const firstProjection = first.map((point) => point.x * axis.x + point.y * axis.y);
      const secondProjection = second.map((point) => point.x * axis.x + point.y * axis.y);
      if (
        Math.max(...firstProjection) <= Math.min(...secondProjection) + GEOMETRY_EPSILON_MM ||
        Math.max(...secondProjection) <= Math.min(...firstProjection) + GEOMETRY_EPSILON_MM
      ) {
        return false;
      }
    }
  }
  return true;
}

function furnitureOverlapsWallBody(
  corners: Point2D[],
  polygonLocal: Point2D[],
  sourceWalls: readonly FurnitureWallSegment[],
): boolean {
  if (sourceWalls.length === 0) {
    return false;
  }
  const wallVertices = collapseCollinearVertices(polygonLocal);
  const centroid = polygonLocal.reduce(
    (result, point) => ({
      x: result.x + point.x / polygonLocal.length,
      y: result.y + point.y / polygonLocal.length,
    }),
    { x: 0, y: 0 },
  );
  for (let index = 0; index < wallVertices.length; index += 1) {
    const first = wallVertices[index];
    const second = wallVertices[(index + 1) % wallVertices.length];
    const normal = inwardNormal(first, second, polygonLocal, centroid);
    const inset = wallSurfaceInsetMm(first, second, normal, sourceWalls);
    if (inset <= GEOMETRY_EPSILON_MM) {
      continue;
    }
    const wallBody = [
      first,
      second,
      { x: second.x + normal.x * inset, y: second.y + normal.y * inset },
      { x: first.x + normal.x * inset, y: first.y + normal.y * inset },
    ];
    if (convexPolygonsHaveAreaOverlap(corners, wallBody)) {
      return true;
    }
  }
  return false;
}

function collapseCollinearVertices(polygon: Point2D[]): Point2D[] {
  const points = polygon.map((point) => ({ ...point }));
  let changed = true;
  while (changed && points.length > 3) {
    changed = false;
    for (let index = 0; index < points.length; index += 1) {
      const previous = points[(index - 1 + points.length) % points.length];
      const current = points[index];
      const following = points[(index + 1) % points.length];
      const first = { x: current.x - previous.x, y: current.y - previous.y };
      const second = { x: following.x - current.x, y: following.y - current.y };
      const firstLength = Math.hypot(first.x, first.y);
      const secondLength = Math.hypot(second.x, second.y);
      const directionDot = first.x * second.x + first.y * second.y;
      const directionCross = first.x * second.y - first.y * second.x;
      if (
        firstLength <= GEOMETRY_EPSILON_MM ||
        secondLength <= GEOMETRY_EPSILON_MM ||
        (
          Math.abs(directionCross) <= firstLength * secondLength * 1e-8 &&
          directionDot > 0
        )
      ) {
        points.splice(index, 1);
        changed = true;
        break;
      }
    }
  }
  return points;
}

function inwardNormal(
  first: Point2D,
  second: Point2D,
  polygon: Point2D[],
  centroid: Point2D,
): Point2D {
  const dx = second.x - first.x;
  const dy = second.y - first.y;
  const length = Math.hypot(dx, dy) || 1;
  let normal = { x: -dy / length, y: dx / length };
  const midpoint = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
  for (const probeMm of [1, 10, 50]) {
    const positive = {
      x: midpoint.x + normal.x * probeMm,
      y: midpoint.y + normal.y * probeMm,
    };
    const negative = {
      x: midpoint.x - normal.x * probeMm,
      y: midpoint.y - normal.y * probeMm,
    };
    const positiveInside = pointInPolygon(positive, polygon);
    const negativeInside = pointInPolygon(negative, polygon);
    if (positiveInside !== negativeInside) {
      return positiveInside ? normal : { x: -normal.x, y: -normal.y };
    }
  }
  if (
    (centroid.x - midpoint.x) * normal.x +
      (centroid.y - midpoint.y) * normal.y <
    0
  ) {
    normal = { x: -normal.x, y: -normal.y };
  }
  return normal;
}

export type WallSnapPose = {
  orientationDeg: number;
  xMm: number;
  yMm: number;
};

const OPENING_HOST_TOLERANCE_MM = 350;

function openingClearanceMm(kind: FurnitureWallOpening["kind"]): number {
  if (kind === "door") {
    return 450;
  }
  if (kind === "pass") {
    return 300;
  }
  return 100;
}

function wallPlacementBlocksOpening(
  wallStart: Point2D,
  wallEnd: Point2D,
  tangent: Point2D,
  along: number,
  furnitureWidthMm: number,
  openings: readonly FurnitureWallOpening[],
): boolean {
  const furnitureStart = along - furnitureWidthMm / 2;
  const furnitureEnd = along + furnitureWidthMm / 2;
  for (const opening of openings) {
    const midpoint = {
      x: (opening.p0.x + opening.p1.x) / 2,
      y: (opening.p0.y + opening.p1.y) / 2,
    };
    if (
      pointSegmentDistance(midpoint, wallStart, wallEnd) >
      OPENING_HOST_TOLERANCE_MM
    ) {
      continue;
    }
    const firstAlong =
      (opening.p0.x - wallStart.x) * tangent.x +
      (opening.p0.y - wallStart.y) * tangent.y;
    const secondAlong =
      (opening.p1.x - wallStart.x) * tangent.x +
      (opening.p1.y - wallStart.y) * tangent.y;
    const clearance = openingClearanceMm(opening.kind);
    const openingStart = Math.min(firstAlong, secondAlong) - clearance;
    const openingEnd = Math.max(firstAlong, secondAlong) + clearance;
    if (
      furnitureStart < openingEnd - GEOMETRY_EPSILON_MM &&
      furnitureEnd > openingStart + GEOMETRY_EPSILON_MM
    ) {
      return true;
    }
  }
  return false;
}

// 把家具后沿吸附到最近墙体的内表面；连续共线节点先合并，并排除门窗及其使用净空。
export function snapFurnitureAgainstWall(
  item: EditableFurniture,
  polygonLocal: Point2D[],
  openings: readonly FurnitureWallOpening[] = [],
  sourceWalls: readonly FurnitureWallSegment[] = [],
  maxDistanceMm = Number.POSITIVE_INFINITY,
): WallSnapPose | null {
  if (polygonLocal.length < 3) {
    return null;
  }
  const wallVertices = collapseCollinearVertices(polygonLocal);
  const centroid = polygonLocal.reduce(
    (result, point) => ({
      x: result.x + point.x / polygonLocal.length,
      y: result.y + point.y / polygonLocal.length,
    }),
    { x: 0, y: 0 },
  );
  let best: (WallSnapPose & { distance: number }) | null = null;
  for (let index = 0; index < wallVertices.length; index += 1) {
    const first = wallVertices[index];
    const second = wallVertices[(index + 1) % wallVertices.length];
    const dx = second.x - first.x;
    const dy = second.y - first.y;
    const length = Math.hypot(dx, dy);
    if (length + GEOMETRY_EPSILON_MM < item.widthMm) {
      continue;
    }
    const tangent = { x: dx / length, y: dy / length };
    const normal = inwardNormal(first, second, polygonLocal, centroid);
    const projected =
      (item.xMm - first.x) * tangent.x + (item.yMm - first.y) * tangent.y;
    const availableEndClearance = Math.max(0, (length - item.widthMm) / 2);
    const endClearance = Math.min(
      item.role === "fixture" ? 0 : 80,
      availableEndClearance,
    );
    const minimumAlong = item.widthMm / 2 + endClearance;
    const maximumAlong = length - item.widthMm / 2 - endClearance;
    const along = Math.min(Math.max(projected, minimumAlong), maximumAlong);
    if (
      wallPlacementBlocksOpening(
        first,
        second,
        tangent,
        along,
        item.widthMm,
        openings,
      )
    ) {
      continue;
    }
    const wallPoint = {
      x: first.x + tangent.x * along,
      y: first.y + tangent.y * along,
    };
    const surfaceInset = wallSurfaceInsetMm(first, second, normal, sourceWalls);
    const pose: WallSnapPose = {
      orientationDeg: (Math.atan2(normal.y, normal.x) * 180) / Math.PI,
      xMm: wallPoint.x + normal.x * (item.depthMm / 2 + surfaceInset),
      yMm: wallPoint.y + normal.y * (item.depthMm / 2 + surfaceInset),
    };
    const corners = furnitureCorners(
      pose.xMm,
      pose.yMm,
      item.widthMm,
      item.depthMm,
      pose.orientationDeg,
      item.sourceItem?.sofa_geometry,
    );
    if (!polygonContainsFurniture(corners, polygonLocal)) {
      continue;
    }
    const distance = Math.hypot(pose.xMm - item.xMm, pose.yMm - item.yMm);
    if (best === null || distance < best.distance) {
      best = { ...pose, distance };
    }
  }
  return best && best.distance <= Math.max(0, maxDistanceMm) ? best : null;
}

// 自动吸附朝向:家具中心 → 最近墙的内法向(落位后背靠墙、正面朝房间内)
export function snapOrientation(cx: number, cy: number, polygonLocal: Point2D[]): number {
  const n = polygonLocal.length;
  if (n < 3) {
    return 0;
  }
  const centroid = polygonLocal.reduce(
    (acc, p) => ({ x: acc.x + p.x / n, y: acc.y + p.y / n }),
    { x: 0, y: 0 },
  );
  let bestOrientation = 0;
  let bestDist = Infinity;
  for (let i = 0; i < n; i += 1) {
    const a = polygonLocal[i];
    const b = polygonLocal[(i + 1) % n];
    const dist = pointSegmentDistance({ x: cx, y: cy }, a, b);
    if (dist < bestDist) {
      bestDist = dist;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      let nx = -dy / len;
      let ny = dx / len;
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      if ((centroid.x - midX) * nx + (centroid.y - midY) * ny < 0) {
        nx = -nx;
        ny = -ny;
      }
      bestOrientation = (Math.atan2(ny, nx) * 180) / Math.PI;
    }
  }
  return bestOrientation;
}
