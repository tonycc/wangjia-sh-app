import type { Furniture } from "./model";
import { catalog } from "./layout";
export type SizeMode = "fixed" | "preset" | "width" | "free";
export function sizeMode(category: string): SizeMode {
  if (["wardrobe", "sofa", "kitchen-cabinet", "tv-cabinet"].includes(category)) return "width";
  if (["desk", "coffee-table", "dining-table"].includes(category)) return "free";
  return (catalog.categories[category]?.sizes.length ?? 0) > 1 ? "preset" : "fixed";
}
export function snapAngle(angle: number): number {
  if (!Number.isFinite(angle)) throw new Error("请输入有效角度");
  return ((Math.round(angle / 15) * 15) % 360 + 360) % 360;
}
export function resize(item: Furniture, width: number, depth = item.depth): Furniture {
  const spec = catalog.categories[item.categoryId], mode = sizeMode(item.categoryId);
  if (!spec || mode === "fixed") throw new Error("这类家具使用固定尺寸");
  if (mode === "preset") {
    const chosen = spec.sizes.find(s => s[0] === width && s[1] === depth);
    if (!chosen) throw new Error("请选择标准尺寸档");
    return { ...item, width: chosen[0], depth: chosen[1], height: chosen[2] };
  }
  const within = (value: number, axis: number) => Number.isFinite(value)
    && value >= Math.min(...spec.sizes.map(s => s[axis])) && value <= Math.max(...spec.sizes.map(s => s[axis]));
  if (!within(width, 0) || (mode === "free" && !within(depth, 1))) throw new Error("尺寸超出此类别允许范围");
  if (mode === "width" && depth !== item.depth) throw new Error("这类家具仅允许修改宽度");
  return { ...item, width, depth };
}
