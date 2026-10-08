// 紧凑卫浴以当前标准候选的剩余可用空间判定，不按面积缩小家具。
import type { Document, Furniture } from "./model";
import { regions, type Region } from "./projection";
import { contains } from "./geometry";
import { catalog, wallCandidates } from "./layout-candidates";
import { placementChecker, doorZones } from "./layout-space";
import { passageTopology } from "./circulation-topology";
export const SHOWER_OMISSION_REASON = "紧凑卫浴未找到独立淋浴的标准位置，已省略淋浴";
export function roomRequirements(d: Document, r: Region, items: Furniture[], accept?: (f: Furniture, others: Furniture[]) => boolean) {
  const preferred = catalog.templates[r.room.type] ?? [];
  const has = (category: string) => items.some(f => f.categoryId === category);
  let omitted: string[] = [];
  if (r.room.type === "bathroom" && has("toilet") && has("washbasin") && !has("shower")) {
    if (!accept) {
      const group = passageTopology(d, regions(d)).byRoom.get(r.id)!;
      const neighbors = Object.values(d.furniture).filter(f => contains(group.polygon, f) && !contains(r.polygon, f));
      const check = placementChecker(d, r, doorZones(d), group.polygon);
      accept = (f, others) => check(f, [...neighbors, ...others]);
    }
    // 最多 40 个标准候选；候选耗尽只表示当前布置的有界减配，不是全局无解证明。
    const candidates = wallCandidates(d, r, "shower", 40);
    if (!candidates.some(c => accept!(c.item, items))) omitted = ["shower"];
  }
  const required = preferred.filter(c => !omitted.includes(c));
  return { preferred, required, omitted, missing: required.filter(c => !has(c)), reasons: omitted.length ? [SHOWER_OMISSION_REASON] : [] };
}
