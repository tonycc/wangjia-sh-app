import { isOpenShower } from "./shower";
import type { Furniture } from "./model";
// 餐组占地含桌椅；座数随标准宽度派生，旧四座尺寸保持原义。
export function diningSeats(f: Pick<Furniture, "width">): 2 | 4 | 6 {
  return f.width <= 1000 ? 2 : f.width >= 2000 ? 6 : 4;
}
export function furnitureSymbol(f: Furniture): string {
  if(isOpenShower(f))return "shower-open";
  const seats = diningSeats(f);
  return f.categoryId === "dining-set" && seats !== 4 ? `dining-set-${seats}` : f.categoryId;
}
