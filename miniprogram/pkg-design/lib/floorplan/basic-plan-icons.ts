import type { FurnitureItemView } from "../../../services/api";
import { planCategory } from "./basic-plan-policy";
import { furnitureIconForName } from "./furniture-icons";

export const BASIC_ICON_NAMES: Record<string, string> = {
  sofa: "沙发", coffee_table: "茶几", tv_stand: "电视柜", bed: "床", children_bed: "儿童床",
  nightstand: "床头柜", wardrobe: "衣柜", desk: "书桌", chair: "座椅", dining_chair: "座椅",
  bookshelf: "书架", dining_table: "餐桌", sideboard: "餐边柜", kitchen_cabinet: "橱柜",
  cooktop: "灶台", kitchen_sink: "水槽", toilet: "马桶", washbasin: "洗手台", vanity: "浴室柜",
  shower: "淋浴", washing_machine: "洗衣机", shoe_cabinet: "鞋柜", clothes_rack: "挂衣架",
  storage_cabinet: "储物柜", dining_set: "餐桌",
};

// 内容全为 ASCII；生成 data URI，不调用网络或写入临时文件。
function base64Ascii(text: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let result = "";
  for (let i = 0; i < text.length; i += 3) {
    const bits = (text.charCodeAt(i) << 16) | ((text.charCodeAt(i + 1) || 0) << 8)
      | (text.charCodeAt(i + 2) || 0);
    result += alphabet[(bits >> 18) & 63] + alphabet[(bits >> 12) & 63]
      + (i + 1 < text.length ? alphabet[(bits >> 6) & 63] : "=")
      + (i + 2 < text.length ? alphabet[bits & 63] : "=");
  }
  return result;
}

export function lSofaSvg(item: FurnitureItemView): string {
  const s = item.sofa_geometry;
  if (!s) return "";
  const w = s.width_mm, d = s.depth_mm, m = s.main_depth_mm, c = s.chaise_width_mm;
  if (![w, d, m, c].every(v => Number.isFinite(v) && v > 0) || m >= d || c >= w) return "";
  const stroke = Math.min(w, d) * 0.012;
  // 与 sofaFootprint 同一正面约定；屏幕右侧对应局部 +u，左贵妃在右侧。
  const transform = s.chaise_side === "left" ? "" : `translate(${w} 0) scale(-1 1)`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${d}">`
    + `<g transform="${transform}" stroke="#777e79" stroke-width="${stroke}" stroke-linejoin="round">`
    + `<path fill="#fafbf9" d="M0 0H${w}V${d}H${w-c}V${m}H0Z"/>`
    + `<path fill="#e6e9e6" d="M0 0H${w}V${m*0.2}H0Z"/>`
    + `<rect x="${stroke}" y="${m*0.2}" width="${c*0.12}" height="${m*0.78}" rx="${stroke}" fill="#e6e9e6"/>`
    + `<rect x="${w-c*0.12-stroke}" y="${m*0.2}" width="${c*0.12}" height="${d-m*0.2-stroke}" rx="${stroke}" fill="#e6e9e6"/>`
    + `<rect x="${c*0.25}" y="${m*0.4}" width="${c*0.32}" height="${m*0.35}" rx="${stroke*2}" fill="#f0f2ef" stroke="#a9afab"/>`
    + `<path fill="none" stroke="#a9afab" d="M${w-c} ${m*0.2}V${m}M${(w-c)/2} ${m*0.2}V${m}M${w-c} ${m}H${w}"/>`
    + "</g></svg>";
}

export function basicPlanIcon(item: FurnitureItemView): { icon: string; name: string } {
  const name = BASIC_ICON_NAMES[planCategory(item)] ?? "";
  if (planCategory(item) === "sofa" && item.sofa_geometry) {
    const svg = lSofaSvg(item);
    return { icon: svg ? `data:image/svg+xml;base64,${base64Ascii(svg)}` : "", name };
  }
  return { icon: furnitureIconForName(name), name };
}
