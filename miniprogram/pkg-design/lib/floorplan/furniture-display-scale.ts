import type { FurnitureItemView } from "../../../services/api";
import { planCategory } from "./basic-plan-policy";
import { furnitureCorners, toEditable, validateFurniture, type FurnitureWallSegment } from "./furniture-edit";
import { polygonArea, type Point2D } from "./geometry";

export type FurnitureDisplayContext = {
  polygon: Point2D[];
  items: readonly FurnitureItemView[];
  walls: readonly FurnitureWallSegment[];
};

const PROFILES: Record<string, [number, number]> = {
  sofa: [24, 1.25], coffee_table: [24, 1.65], dining_set: [14, 1.55],
  dining_table: [14, 1.55], chair: [24, 1.45], dining_chair: [14, 1.3],
  bed: [12, 1.15], children_bed: [10, 1.15],
};
const ROOTS = new Set(["sofa", "dining_set", "dining_table", "bed", "children_bed"]);
const GROUP_GAP_MM = 200;

function nearest(item: FurnitureItemView, candidates: readonly FurnitureItemView[]) {
  return [...candidates].sort((a, b) =>
    Math.hypot(a.x_mm - item.x_mm, a.y_mm - item.y_mm)
      - Math.hypot(b.x_mm - item.x_mm, b.y_mm - item.y_mm)
      || a.slot_id.localeCompare(b.slot_id),
  )[0];
}

/** 用各功能组中心的中垂线切分面积，避免把整块客餐厅面积重复分给每一组。 */
function functionalArea(root: FurnitureItemView, roots: readonly FurnitureItemView[], polygon: Point2D[]) {
  let region = polygon;
  for (const other of roots) {
    if (other.slot_id === root.slot_id) continue;
    const nx = other.x_mm - root.x_mm, ny = other.y_mm - root.y_mm;
    if (Math.hypot(nx, ny) < 1) continue;
    const mid = { x: (other.x_mm + root.x_mm) / 2, y: (other.y_mm + root.y_mm) / 2 };
    const distance = (p: Point2D) => (p.x - mid.x) * nx + (p.y - mid.y) * ny;
    const clipped: Point2D[] = [];
    for (let i = 0; i < region.length; i += 1) {
      const a = region[i], b = region[(i + 1) % region.length];
      const da = distance(a), db = distance(b);
      if (da <= 0) clipped.push(a);
      if ((da <= 0) !== (db <= 0)) {
        const t = da / (da - db);
        clipped.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    region = clipped;
  }
  return Math.abs(polygonArea(region)) / 1e6;
}

function desiredScale(item: FurnitureItemView, area: number, sofa?: FurnitureItemView): number {
  if (item.sofa_geometry || item.parent_slot_id) return 1;
  const category = planCategory(item);
  if (sofa) {
    // 主沙发已按真实模型求解；以它为尺度基准，协调茶几和座椅，而非继续放大主件。
    if (category === "sofa") return 1;
    if (category === "coffee_table") return Math.max(1, Math.min(2.2, sofa.width_mm * 0.5 / item.width_mm));
    if (category === "chair") return Math.max(1, Math.min(1.35, sofa.width_mm * 0.24 / item.width_mm));
  }
  const profile = PROFILES[category];
  return profile ? Math.min(profile[1], Math.max(1, Math.sqrt(area / profile[0]))) : 1;
}

function bounds(item: FurnitureItemView, scale: number) {
  const points = furnitureCorners(item.x_mm, item.y_mm, item.width_mm * scale,
    item.depth_mm * scale, item.orientation_deg);
  return { points, x0: Math.min(...points.map(p => p.x)), x1: Math.max(...points.map(p => p.x)),
    y0: Math.min(...points.map(p => p.y)), y1: Math.max(...points.map(p => p.y)) };
}
function overlaps(a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>): boolean {
  return a.x0 < b.x1 - 1 && a.x1 > b.x0 + 1 && a.y0 < b.y1 - 1 && a.y1 > b.y0 + 1;
}
function distance(a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>): number {
  return Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.y0 - b.y1, b.y0 - a.y1));
}

function wallFootprint(wall: FurnitureWallSegment): Point2D[] {
  const dx = wall.p1.x - wall.p0.x, dy = wall.p1.y - wall.p0.y;
  const length = Math.hypot(dx, dy);
  if (length < 1e-6 || !Number.isFinite(wall.thicknessMm) || wall.thicknessMm <= 0) return [];
  const nx = -dy / length * wall.thicknessMm / 2, ny = dx / length * wall.thicknessMm / 2;
  return [
    { x: wall.p0.x + nx, y: wall.p0.y + ny }, { x: wall.p1.x + nx, y: wall.p1.y + ny },
    { x: wall.p1.x - nx, y: wall.p1.y - ny }, { x: wall.p0.x - nx, y: wall.p0.y - ny },
  ];
}

// 家具与墙体都是凸矩形，按双方边法线精确分离；保留原有 1mm 接触容差。
function overlapsWall(furniture: Point2D[], wall: Point2D[]): boolean {
  if (wall.length < 3) return false;
  for (const polygon of [furniture, wall]) {
    for (let index = 0; index < polygon.length; index += 1) {
      const a = polygon[index], b = polygon[(index + 1) % polygon.length];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length < 1e-6) continue;
      const nx = -(b.y - a.y) / length, ny = (b.x - a.x) / length;
      const project = (points: Point2D[]) => points.map(point => point.x * nx + point.y * ny);
      const first = project(furniture), second = project(wall);
      if (Math.max(...first) <= Math.min(...second) + 1
        || Math.max(...second) <= Math.min(...first) + 1) return false;
    }
  }
  return true;
}

/** 联合求解整组展示倍率，保留图面间隙；原始尺寸、位置和朝向均不变。 */
export function furnitureDisplayScales(context: FurnitureDisplayContext): ReadonlyMap<string, number> {
  const items = [...context.items].sort((a, b) => a.slot_id.localeCompare(b.slot_id));
  const scales = new Map(items.map(item => [item.slot_id, 1]));
  if (context.polygon.length < 3) return scales;
  const roots = items.filter(item => ROOTS.has(planCategory(item)) && !item.parent_slot_id);
  const sofas = roots.filter(item => planCategory(item) === "sofa");
  const inMeetingZone = (item: FurnitureItemView) => !item.zone_type_code
    || item.zone_type_code === "meeting" || item.zone_type_code === "living";
  const sameZone = (item: FurnitureItemView, others: readonly FurnitureItemView[]) => item.zone_id
    ? others.filter(other => other.zone_id === item.zone_id) : others;
  const tables = items.filter(item => planCategory(item) === "coffee_table" && inMeetingZone(item));
  const groups = new Map<string, FurnitureItemView[]>();
  const rootById = new Map(roots.map(item => [item.slot_id, item]));
  for (const item of items) {
    const category = planCategory(item);
    const table = category === "chair" && inMeetingZone(item) ? nearest(item, sameZone(item, tables)) : undefined;
    const sofa = category === "coffee_table" && inMeetingZone(item)
      ? nearest(item, sameZone(item, sofas)) : table ? nearest(table, sameZone(table, sofas)) : undefined;
    const id = sofa?.slot_id ?? item.slot_id;
    groups.set(id, [...(groups.get(id) ?? []), item]);
  }
  const originals = new Map(items.map(item => [item.slot_id, bounds(item, 1)]));
  const wallPolygons = context.walls.map(wallFootprint);
  for (const [id, members] of groups) {
    const root = rootById.get(id) ?? members[0];
    const sofa = planCategory(root) === "sofa" ? root : undefined;
    const area = functionalArea(root, roots, context.polygon);
    const desired = new Map(members.map(item => [item.slot_id, desiredScale(item, area, sofa)]));
    const changing = members.filter(item => Number.isFinite(desired.get(item.slot_id)) && desired.get(item.slot_id)! > 1);
    if (!changing.length) continue;
    const scaleAt = (item: FurnitureItemView, t: number) => desired.has(item.slot_id)
      ? 1 + (desired.get(item.slot_id)! - 1) * t : scales.get(item.slot_id)!;
    const fits = (t: number) => changing.every(item => {
      const scale = scaleAt(item, t), shape = bounds(item, scale);
      const editable = toEditable(item);
      editable.widthMm *= scale; editable.depthMm *= scale;
      // validateFurniture 保留房界与边界墙校验；独立内墙也必须按实际厚度检测。
      if (validateFurniture([editable], context.polygon, context.walls).length
        || wallPolygons.some(wall => overlapsWall(shape.points, wall))) return false;
      return items.every(other => {
        if (item.slot_id === other.slot_id) return true;
        const otherShape = bounds(other, scaleAt(other, t));
        const gap = Math.min(GROUP_GAP_MM, distance(originals.get(item.slot_id)!, originals.get(other.slot_id)!));
        return !overlaps(shape, otherShape) && distance(shape, otherShape) + 1 >= gap;
      });
    });
    if (!fits(0)) continue;
    let low = 0, high = 1;
    for (let step = 0; step < 10; step += 1) {
      const middle = (low + high) / 2;
      if (fits(middle)) low = middle; else high = middle;
    }
    for (const item of changing) scales.set(item.slot_id, Math.floor(scaleAt(item, low) * 100) / 100);
  }
  return scales;
}

export function furnitureDisplayScale(item: FurnitureItemView, context?: FurnitureDisplayContext): number {
  if (!context) return 1;
  // 拖拽热路径可携带当前件的新位置；以当前件覆盖上下文中的同 slot 快照。
  const current = { ...context, items: context.items.map(other => other.slot_id === item.slot_id ? item : other) };
  return furnitureDisplayScales(current).get(item.slot_id) ?? 1;
}
