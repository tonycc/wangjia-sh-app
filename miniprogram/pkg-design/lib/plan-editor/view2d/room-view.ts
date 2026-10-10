// 单空间展示仅裁剪画布，不删除或改写完整方案。
import type { Document, Point } from "../core/model";
import { regions, type Region } from "../core/projection";
import { bounds, contains, polygon, union, wallPolygon, type MultiPolygon } from "../core/geometry";
import type { Viewport } from "./render";
export interface RoomView { ids: Set<string>; floor: MultiPolygon; clip: MultiPolygon }
let cached: { document: Document; id: string; value: RoomView | undefined } | undefined;
export function roomView(d: Document, id?: string, rs?: Region[]): RoomView | undefined {
  if (!id) return undefined;
  const previous = cached?.document;
  if (cached?.id === id && previous?.nodes === d.nodes && previous?.walls === d.walls && previous?.rooms === d.rooms && previous?.openings === d.openings && previous?.structuralElements === d.structuralElements) return cached.value;
  const owned = (rs ?? regions(d)).filter(r => r.id === id || r.parentRoomId === id);
  if (!owned.some(r => r.id === id)) { cached = { document: d, id, value: undefined }; return undefined; }
  const floor = union(owned[0].polygon, ...owned.slice(1).map(r => r.polygon));
  // 地面边界位于墙的内侧；保留一圈墙厚，确保房间外框和门窗完整。
  const margin = Math.max(20, ...Object.values(d.walls).map(w => w.thickness));
  const edges = floor.flat().flatMap(ring => ring.slice(0, -1).map(([x, y], index) => {
    const [bx, by] = ring[index + 1];
    return wallPolygon({ x, y }, { x: bx, y: by }, margin * 2);
  }));
  const value = { ids: new Set(owned.map(r => r.id)), floor, clip: union(floor, ...edges) };
  cached = { document: d, id, value }; return value;
}
export function inRoomView(view: RoomView | undefined, point: Point): boolean { return !view || contains(view.floor, point); }
export function clipRoomView(ctx: CanvasRenderingContext2D, view?: RoomView) {
  if (!view) return;
  ctx.beginPath();
  for (const poly of view.clip) for (const ring of poly) {
    ring.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.closePath();
  }
  ctx.clip("evenodd");
}
export function fitRoomView(d: Document, v: Viewport, id: string, bottomInset = 0, rs?: Region[]): Viewport {
  const view = roomView(d, id, rs), b = bounds(view?.clip ?? polygon(Object.values(d.nodes)));
  const height = Math.max(80, v.height - bottomInset), scale = Math.min(Math.max(40, v.width - 40) / Math.max(1, b.maxX - b.minX), Math.max(40, height - 40) / Math.max(1, b.maxY - b.minY));
  return { ...v, scale, x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 - (v.height - height) / (2 * scale) };
}
