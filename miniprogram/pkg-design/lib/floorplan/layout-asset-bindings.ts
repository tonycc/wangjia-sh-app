// layout / preview-artifact 资产绑定：签名 URL 供 3D LOD；C 端平面图用品类 PNG，缺图才色块。
import type { components } from "@tonycc/api-client";

export type LayoutAssetBinding = components["schemas"]["LayoutAssetBinding"];
export type LayoutAssetLod = components["schemas"]["LayoutAssetLod"];

/** 家具名 → 色块；仅品类 PNG 缺失时作无字占位。 */
const CATEGORY_COLORS: Record<string, string> = {
  bed: "#D9C4A8",
  sofa: "#C9B8A6",
  table: "#C4A882",
  chair: "#B8A990",
  cabinet: "#A89078",
  storage: "#A89078",
  desk: "#C4A882",
  toilet: "#D8D4CE",
  bath: "#C5CDD1",
  kitchen: "#B7BDC2",
  appliance: "#9AA1A7",
  default: "#C9BEB0",
};

const NAME_HINTS: { keyword: string; key: keyof typeof CATEGORY_COLORS }[] = [
  { keyword: "床", key: "bed" },
  { keyword: "沙发", key: "sofa" },
  { keyword: "茶几", key: "table" },
  { keyword: "餐桌", key: "table" },
  { keyword: "桌", key: "desk" },
  { keyword: "椅", key: "chair" },
  { keyword: "柜", key: "cabinet" },
  { keyword: "马桶", key: "toilet" },
  { keyword: "淋浴", key: "bath" },
  { keyword: "洗手", key: "bath" },
  { keyword: "水槽", key: "kitchen" },
  { keyword: "灶", key: "kitchen" },
  { keyword: "洗衣", key: "appliance" },
];

export function furnitureBlockColor(
  name: string,
  semanticCategory?: string | null,
): string {
  const category = (semanticCategory || "").toLowerCase();
  if (category && CATEGORY_COLORS[category]) {
    return CATEGORY_COLORS[category];
  }
  for (const hint of NAME_HINTS) {
    if (name.indexOf(hint.keyword) >= 0) {
      return CATEGORY_COLORS[hint.key];
    }
  }
  return CATEGORY_COLORS.default;
}

export function layoutBindingsBySlot(
  bindings: readonly LayoutAssetBinding[] | null | undefined,
): Map<string, LayoutAssetBinding> {
  const map = new Map<string, LayoutAssetBinding>();
  for (const binding of bindings ?? []) {
    if (binding.slot_id) {
      map.set(binding.slot_id, binding);
    }
  }
  return map;
}
