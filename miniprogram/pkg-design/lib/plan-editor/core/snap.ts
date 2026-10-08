import type { Document, Furniture, Point } from "./model";
import { add, sub, mul, unit, normal, dot, distance, box, bounds, signedArea } from "./geometry";
export type Guide = { a: Point; b: Point };
export type SnapResult = { furniture: Furniture; guides: Guide[]; kind: "wall" | "furniture" | "grid" };
const angleDistance = (a: number, b: number) => Math.abs(((a - b + 540) % 360 + 360) % 360 - 180);
// 物理距离和屏幕距离同时限幅，缩小时不会把家具吸到远处。
export function snap(input: Furniture, document: Document, id: string, scale: number): SnapResult {
  const threshold = Math.min(120, 12 / Math.max(0.005, scale));
  const edges: { a: Point; b: Point; thickness: number; exterior?: number }[] = Object.values(document.walls).filter(w => w.structure !== "virtual")
    .map(w => ({ a: document.nodes[w.a], b: document.nodes[w.b], thickness: w.thickness }));
  for (const e of Object.values(document.structuralElements)) if (e.kind === "pillar")
    e.polygon.forEach((a, i) => edges.push({ a, b: e.polygon[(i + 1) % e.polygon.length], thickness: 0, exterior: signedArea(e.polygon) > 0 ? -1 : 1 }));
  let closest: { furniture: Furniture; guide: Guide; gap: number } | undefined;
  for (const edge of edges) {
    const len = distance(edge.a, edge.b), u = unit(sub(edge.b, edge.a)), n = normal(u);
    if (len < input.width) continue;
    const along = dot(sub(input, edge.a), u), signed = dot(sub(input, edge.a), n), side = signed < 0 ? -1 : 1;
    if (edge.exterior != null && side !== edge.exterior) continue;
    const rotation = (Math.atan2(u.y, u.x) * 180 / Math.PI + (side < 0 ? 180 : 0) + 360) % 360;
    if (angleDistance(input.rotation, rotation) >= 20 || along < input.width / 2 || along > len - input.width / 2) continue;
    const offset = side * (edge.thickness / 2 + input.depth / 2), gap = Math.abs(signed - offset);
    if (gap <= threshold && (!closest || gap < closest.gap)) {
      const center = add(edge.a, add(mul(u, along), mul(n, offset)));
      closest = { furniture: { ...input, ...center, rotation }, gap,
        guide: { a: add(edge.a, mul(n, side * edge.thickness / 2)), b: add(edge.b, mul(n, side * edge.thickness / 2)) } };
    }
  }
  if (closest) return { furniture: closest.furniture, guides: [closest.guide], kind: "wall" };
  const own = bounds(box(input.x, input.y, input.width, input.depth, input.rotation));
  const matches: Partial<Record<"x" | "y", { delta: number; guide: Guide }>> = {};
  for (const [otherId, f] of Object.entries(document.furniture)) {
    if (id === otherId) continue;
    const b = bounds(box(f.x, f.y, f.width, f.depth, f.rotation));
    // 只查附近家具，避免远端共线物体抢占吸附。
    if (own.minX > b.maxX + 1500 || b.minX > own.maxX + 1500 || own.minY > b.maxY + 1500 || b.minY > own.maxY + 1500) continue;
    for (const axis of ["x", "y"] as const) {
      const mine = axis === "x" ? [own.minX, input.x, own.maxX] : [own.minY, input.y, own.maxY];
      const targets = axis === "x" ? [b.minX, f.x, b.maxX] : [b.minY, f.y, b.maxY];
      for (const value of mine) for (const target of targets) {
        const delta = target - value;
        if (Math.abs(delta) > threshold || (matches[axis] && Math.abs(delta) >= Math.abs(matches[axis]!.delta))) continue;
        const guide = axis === "x" ? { a: { x: target, y: Math.min(own.minY, b.minY) }, b: { x: target, y: Math.max(own.maxY, b.maxY) } }
          : { a: { x: Math.min(own.minX, b.minX), y: target }, b: { x: Math.max(own.maxX, b.maxX), y: target } };
        matches[axis] = { delta, guide };
      }
    }
  }
  if (matches.x || matches.y) return { furniture: { ...input, x: input.x + (matches.x?.delta ?? 0), y: input.y + (matches.y?.delta ?? 0) },
    guides: Object.values(matches).map(m => m.guide), kind: "furniture" };
  const grid = (v: number) => Math.abs(Math.round(v / 50) * 50 - v) <= threshold ? Math.round(v / 50) * 50 : v;
  return { furniture: { ...input, x: grid(input.x), y: grid(input.y) }, guides: [], kind: "grid" };
}
