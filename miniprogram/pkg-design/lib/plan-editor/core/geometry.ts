import { clip } from "../../../vendor/polygon-clipping";
import type { MultiPolygon, Pair } from "polygon-clipping";
import type { Point } from "./model";
export type { MultiPolygon } from "polygon-clipping";
export const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
export const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
export const mul = (a: Point, k: number): Point => ({ x: a.x * k, y: a.y * k });
export const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
export const cross = (a: Point, b: Point): number => a.x * b.y - a.y * b.x;
export const length = (a: Point): number => Math.hypot(a.x, a.y);
export const distance = (a: Point, b: Point): number => length(sub(a, b));
export const unit = (a: Point): Point => mul(a, 1 / (length(a) || 1));
export const lerp = (a: Point, b: Point, t: number): Point => add(a, mul(sub(b, a), t));
export const normal = (a: Point): Point => ({ x: -a.y, y: a.x });
export function projection(p: Point, a: Point, b: Point): number {
  const v = sub(b, a);
  return dot(sub(p, a), v) / (dot(v, v) || 1);
}
export function segmentDistance(p: Point, a: Point, b: Point): number {
  return distance(p, lerp(a, b, Math.max(0, Math.min(1, projection(p, a, b)))));
}
export function signedArea(points: Point[]): number {
  return points.reduce((s, p, i) => s + cross(p, points[(i + 1) % points.length]), 0) / 2;
}
export function polygon(points: Point[]): MultiPolygon {
  return [[points.map(p => [p.x, p.y] as Pair)]];
}
export function area(p: MultiPolygon): number {
  return p.reduce((s, rings) => s + rings.reduce((v, ring, i) => v
    + (i === 0 ? 1 : -1) * Math.abs(signedArea(ring.map(([x, y]) => ({ x, y })))), 0), 0);
}
// 门洞阈值与裁剪使用相同数值精度；仅计算时取整，不改写文档尺寸。
export const millimeterPrecision = (value: number): number => Math.round(value * 1000) / 1000;
// 仅统一裁剪副本到 0.001mm，消除近重合边的浮点噪声；文档坐标不变。
// 所有布尔运算使用同一精度，避免扣墙、相交和合并对边界的判断不一致。
function clippingInput(p: MultiPolygon): MultiPolygon {
  return p.map(rings => rings.map(ring => ring.map(([x, y]): Pair => [millimeterPrecision(x), millimeterPrecision(y)])));
}
export const intersection = (a: MultiPolygon, b: MultiPolygon): MultiPolygon => clip.intersection(clippingInput(a), clippingInput(b));
export const difference = (a: MultiPolygon, ...b: MultiPolygon[]): MultiPolygon => b.length ? clip.difference(clippingInput(a), ...b.map(clippingInput)) : a;
export const union = (a: MultiPolygon, ...b: MultiPolygon[]): MultiPolygon => clip.union(clippingInput(a), ...b.map(clippingInput));
export function contains(p: MultiPolygon, point: Point): boolean {
  const inRing = (ring: Pair[]): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [x, y] = ring[i], [u, v] = ring[j];
      if ((y > point.y) !== (v > point.y) && point.x < (u - x) * (point.y - y) / (v - y) + x)
        inside = !inside;
    }
    return inside;
  };
  return p.some(r => inRing(r[0]) && !r.slice(1).some(inRing));
}
export function box(x: number, y: number, width: number, depth: number, rotation = 0): MultiPolygon {
  const a = rotation * Math.PI / 180, u = { x: Math.cos(a), y: Math.sin(a) }, v = normal(u);
  return polygon([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => add({ x, y }, add(mul(u, i * width / 2), mul(v, j * depth / 2)))));
}
export function wallPolygon(a: Point, b: Point, thickness: number, extend = true): MultiPolygon {
  const u = unit(sub(b, a)), v = normal(u), h = thickness / 2;
  const start = add(a, mul(u, extend ? -h : 0)), end = add(b, mul(u, extend ? h : 0));
  return polygon([add(start, mul(v, -h)), add(end, mul(v, -h)), add(end, mul(v, h)), add(start, mul(v, h))]);
}
export function bounds(p: MultiPolygon) {
  const points = p.flat(2);
  const xs = points.map(v => v[0]), ys = points.map(v => v[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}
export function anchor(p: MultiPolygon): Point {
  const b = bounds(p), w = b.maxX - b.minX, h = b.maxY - b.minY;
  let cell = Math.max(50, Math.sqrt(w * h / 40000));
  while (Math.ceil(w / cell) * Math.ceil(h / cell) > 40000)
    cell *= 1.01;
  let best: Point | undefined, score = -1;
  const edges = p.flat().flatMap(r => r.slice(0, -1).map((a, i) => [a, r[i + 1]]));
  for (let x = b.minX + cell / 2; x < b.maxX; x += cell)
    for (let y = b.minY + cell / 2; y < b.maxY; y += cell) {
      const point = { x, y };
      if (!contains(p, point))
        continue;
      const d = Math.min(...edges.map(([a, b]) => segmentDistance(point, { x: a[0], y: a[1] }, { x: b[0], y: b[1] })));
      if (d > score) {
        best = point;
        score = d;
      }
    }
  if (!best)
    throw new Error("房间内没有可用锚点，请检查户型结构");
  return best;
}
