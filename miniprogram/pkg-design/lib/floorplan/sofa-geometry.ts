import type { components } from "@tonycc/api-client";
import type { Point2D } from "./geometry";

export type SofaGeometry = components["schemas"]["SofaGeometry"];

/** 与服务端审核合同同轴：u 为面宽，v 朝前；从正面看左贵妃在 +u。 */
export function sofaFootprint(shape: SofaGeometry, x: number, y: number, yaw: number): Point2D[] {
  const w = shape.width_mm / 2;
  const d = shape.depth_mm / 2;
  const sign = shape.chaise_side === "left" ? 1 : -1;
  const local = [[-w, -d], [w, -d], [w, d], [w - shape.chaise_width_mm, d],
    [w - shape.chaise_width_mm, -d + shape.main_depth_mm], [-w, -d + shape.main_depth_mm]];
  const theta = yaw * Math.PI / 180;
  return local.map(([u, v]) => ({
    x: x - Math.sin(theta) * u * sign + Math.cos(theta) * v,
    y: y + Math.cos(theta) * u * sign + Math.sin(theta) * v,
  }));
}
