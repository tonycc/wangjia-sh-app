import { catalog } from "../lib/plan-editor/core/layout";
import { furnitureStyles, stylePresetId } from "../lib/plan-editor/core/presets";

export interface GoodsModel {
  id: string;
  categoryId: string;
  presetId: string;
  label: string;
  group: string;
  width: number;
  depth: number;
  height: number;
  sizeText: string;
  image: string;
}

const CATEGORY_GROUPS: Readonly<Record<string, string>> = {
  sofa: "客厅", "coffee-table": "客厅", "tv-cabinet": "客厅", "lounge-chair": "客厅",
  "side-table": "客厅", rug: "客厅", curtain: "客厅", "floor-lamp": "客厅",
  plant: "客厅", "floor-air-conditioner": "客厅", "air-purifier": "客厅", piano: "客厅", "soft-decor": "客厅",
  bed: "卧室", "kids-bed": "卧室", wardrobe: "卧室", nightstand: "卧室",
  dresser: "卧室", "bay-cushion": "卧室", treadmill: "卧室",
  "dining-set": "餐厅", "dining-table": "餐厅", chair: "餐厅", sideboard: "餐厅",
  "kitchen-cabinet": "厨房", sink: "厨房", stove: "厨房", refrigerator: "厨房",
  "kitchen-island": "厨房", dishwasher: "厨房",
  toilet: "卫浴", shower: "卫浴", bathtub: "卫浴", vanity: "卫浴",
  washbasin: "卫浴", "water-heater": "卫浴",
  desk: "书房", bookshelf: "书房",
  "shoe-cabinet": "玄关阳台", "coat-rack": "玄关阳台", "storage-cabinet": "玄关阳台", "washing-machine": "玄关阳台",
  "wall-art": "墙面装饰", "wall-mirror": "墙面装饰", "wall-tv": "墙面装饰",
  "wall-shelf": "墙面装饰", "wall-lamp": "墙面装饰", "wall-air-conditioner": "墙面装饰",
};

const GROUP_ORDER = ["客厅", "卧室", "餐厅", "厨房", "卫浴", "书房", "玄关阳台", "墙面装饰"];

const formatSize = (width: number, depth: number) => `${width}×${depth} mm`;

/** 系统内置全部家具模型（标准品类 + 目录款式），唯一数据源为 @tonycc/plan-editor。 */
export const builtinGoodsModels: readonly GoodsModel[] = [
  ...Object.entries(catalog.categories).map(([categoryId, meta]) => {
    const [width, depth, height] = meta.sizes[0];
    return {
      id: `cat:${categoryId}`,
      categoryId,
      presetId: `${categoryId}-1`,
      label: meta.label,
      group: CATEGORY_GROUPS[categoryId] ?? "其他",
      width,
      depth,
      height,
      sizeText: formatSize(width, depth),
      image: `../assets/goods/${categoryId}.png`,
    };
  }),
  ...furnitureStyles.map(style => ({
    id: stylePresetId(style.key),
    categoryId: style.categoryId,
    presetId: stylePresetId(style.key),
    label: style.label,
    group: style.group,
    width: style.width,
    depth: style.depth,
    height: style.height,
    sizeText: formatSize(style.width, style.depth),
    image: `../assets/goods/style-${style.key}.png`,
  })),
];

const extraGroups = [...new Set(builtinGoodsModels.map(m => m.group))].filter(g => !GROUP_ORDER.includes(g));
export const goodsGroups: readonly string[] = ["全部", ...GROUP_ORDER.filter(g => builtinGoodsModels.some(m => m.group === g)), ...extraGroups];

export const goodsModelMap: ReadonlyMap<string, GoodsModel> = new Map(builtinGoodsModels.map(m => [m.id, m]));

export function goodsByGroup(group: string): GoodsModel[] {
  return group === "全部" ? [...builtinGoodsModels] : builtinGoodsModels.filter(m => m.group === group);
}
