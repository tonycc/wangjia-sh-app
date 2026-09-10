// 仅控制二维表达，不参与三维选模、生成或保存集合。
import type { FurnitureItemView } from "../../../services/api";

export const BASIC_PLAN_CATEGORIES: Record<string, readonly string[]> = {
  living: ["sofa", "coffee_table", "tv_stand"],
  living_dining: ["sofa", "coffee_table", "tv_stand", "dining_set", "dining_table", "dining_chair", "chair", "sideboard"],
  bedroom: ["bed", "children_bed", "nightstand", "wardrobe"],
  study: ["desk", "chair", "bookshelf"],
  dining: ["dining_set", "dining_table", "dining_chair", "chair", "sideboard"],
  kitchen: ["kitchen_cabinet", "cooktop", "kitchen_sink"],
  bathroom: ["toilet", "washbasin", "vanity", "shower"],
  entrance: ["shoe_cabinet", "clothes_rack"],
  balcony: ["washing_machine", "storage_cabinet", "clothes_rack"],
  laundry: ["washing_machine", "storage_cabinet", "clothes_rack"],
  cloakroom: ["wardrobe", "clothes_rack"],
  storage: ["storage_cabinet", "bookshelf"],
};

const LEGACY_CATEGORIES: Record<string, string> = {
  餐桌椅组合: "dining_set",
  沙发: "sofa", 茶几: "coffee_table", 电视柜: "tv_stand", 床: "bed", 儿童床: "children_bed",
  床头柜: "nightstand", 衣柜: "wardrobe", 书桌: "desk", 书架: "bookshelf", 座椅: "chair",
  椅子: "chair", 餐椅: "dining_chair", 餐桌: "dining_table", 餐边柜: "sideboard",
  橱柜: "kitchen_cabinet", 灶台: "cooktop", 水槽: "kitchen_sink", 马桶: "toilet",
  洗手台: "washbasin", 浴室柜: "vanity", 淋浴: "shower", 洗衣机: "washing_machine",
  鞋柜: "shoe_cabinet", 挂衣架: "clothes_rack", 储物柜: "storage_cabinet",
};

export function planCategory(item: FurnitureItemView): string {
  // 有稳定编码时绝不根据名称改写身份；仅无编码历史数据回退名称。
  return item.required_category || LEGACY_CATEGORIES[item.name] || "";
}

export function basicRoomType(code: string | null | undefined, label: string): string {
  if (code) {
    if (["master_bedroom", "guest_bedroom", "children_room"].includes(code)) return "bedroom";
    return code;
  }
  if (/客餐厅|客厅.*餐厅/.test(label)) return "living_dining";
  if (/客厅|起居室/.test(label)) return "living";
  if (/卧|儿童房|客房/.test(label)) return "bedroom";
  if (/书房/.test(label)) return "study";
  if (/餐厅/.test(label)) return "dining";
  if (/厨房/.test(label)) return "kitchen";
  if (/卫生间|洗手间|浴室/.test(label)) return "bathroom";
  if (/玄关|门厅/.test(label)) return "entrance";
  if (/阳台/.test(label)) return "balcony";
  if (/洗衣|家政/.test(label)) return "laundry";
  if (/衣帽/.test(label)) return "cloakroom";
  if (/储物|储藏/.test(label)) return "storage";
  return "";
}

export function isBasicPlanItem(item: FurnitureItemView, roomLabel: string): boolean {
  return (BASIC_PLAN_CATEGORIES[basicRoomType(item.room_type_code, roomLabel)] ?? [])
    .includes(planCategory(item));
}
