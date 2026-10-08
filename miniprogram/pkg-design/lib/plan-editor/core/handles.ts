import type { Furniture, Point } from "./model";
import { local } from "./layout-space";
import { snapAngle } from "./editing";
import { distance } from "./geometry";
export function handles(f: Furniture, scale: number) {
  return { rotate: local(f, 0, -f.depth / 2 - 28 / scale) };
}
export function hitHandle(f: Furniture, p: Point, scale: number): "rotate" | null {
  return !f.locked && distance(handles(f, scale).rotate, p) <= 16 / scale ? "rotate" : null;
}
export function dragHandle(f: Furniture, p: Point): Furniture {
  if (f.locked) return f;
  return { ...f, rotation: snapAngle(Math.atan2(p.y - f.y, p.x - f.x) * 180 / Math.PI + 90) };
}
