// 家具轮廓使用真实毫米尺寸；内部构件重新排布，不拉伸固定比例位图。
export type IconDetail = "simple" | "full";

export function svgDataUri(text: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let result = "";
  for (let i = 0; i < text.length; i += 3) {
    const bits = (text.charCodeAt(i) << 16) | ((text.charCodeAt(i + 1) || 0) << 8)
      | (text.charCodeAt(i + 2) || 0);
    result += alphabet[(bits >> 18) & 63] + alphabet[(bits >> 12) & 63]
      + (i + 1 < text.length ? alphabet[(bits >> 6) & 63] : "=")
      + (i + 2 < text.length ? alphabet[bits & 63] : "=");
  }
  return `data:image/svg+xml;base64,${result}`;
}

const CACHE_LIMIT = 192;
const cache = new Map<string, string>();
const n = (value: number) => Number(value.toFixed(3));

export function parametricFurnitureSvg(category: string, width: number, depth: number, detail: IconDetail = "full"): string {
  if (![width, depth].every(v => Number.isFinite(v) && v > 0)) return "";
  const stroke = Math.min(width, depth) * 0.02;
  const inset = stroke / 2;
  const w = width - stroke, d = depth - stroke;
  const unit = Math.min(w, d);
  const radius = Math.min(45, unit * 0.06);
  const rect = (x: number, y: number, rw: number, rh: number, fill = "#f0f2ef", r = radius) =>
    `<rect x="${n(x)}" y="${n(y)}" width="${n(Math.max(0, rw))}" height="${n(Math.max(0, rh))}" rx="${n(r)}" fill="${fill}"/>`;
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    `<path fill="none" d="M${n(x1)} ${n(y1)}L${n(x2)} ${n(y2)}"/>`;
  const ellipse = (cx: number, cy: number, rx: number, ry: number, fill = "#fafbf9") =>
    `<ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${n(rx)}" ry="${n(ry)}" fill="${fill}"/>`;
  const outline = rect(inset, inset, w, d, "#fafbf9");
  let body = outline;
  let details = "";
  const cabinet = ["tv_stand", "nightstand", "wardrobe", "bookshelf", "sideboard", "kitchen_cabinet", "shoe_cabinet", "storage_cabinet"];
  if (cabinet.includes(category)) {
    const count = Math.max(1, Math.min(8, Math.round(w / 600)));
    for (let i = 1; i < count; i++) body += line(inset + w * i / count, inset, inset + w * i / count, depth - inset);
    for (let i = 0; i < count; i++) details += line(inset + w * (i + 0.4) / count, depth * 0.75, inset + w * (i + 0.6) / count, depth * 0.75);
  } else if (category === "sofa" || category === "chair" || category === "dining_chair") {
    const arm = Math.min(160, w * 0.13), back = Math.min(190, d * 0.24);
    body += rect(inset, inset, w, back, "#e6e9e6");
    body += rect(inset, inset + back, arm, d - back, "#e6e9e6");
    body += rect(width - inset - arm, inset + back, arm, d - back, "#e6e9e6");
    const seats = category === "sofa" ? Math.max(1, Math.min(5, Math.round((w - 2 * arm) / 650))) : 1;
    for (let i = 1; i < seats; i++) body += line(inset + arm + (w - 2 * arm) * i / seats, inset + back, inset + arm + (w - 2 * arm) * i / seats, depth - inset);
    details += rect(inset + arm + 25 * unit / 500, inset + back + 25 * unit / 500, Math.min(350, (w - 2 * arm) * 0.3), Math.min(350, (d - back) * 0.55));
  } else if (category === "bed" || category === "children_bed") {
    const head = Math.min(140, d * 0.1), margin = Math.min(80, unit * 0.08);
    body += rect(inset, inset, w, head, "#e6e9e6");
    const pillows = category === "children_bed" || w < 1250 ? 1 : 2;
    const pw = Math.min(600, (w - margin * (pillows + 1)) / pillows);
    const ph = Math.min(400, d * 0.2);
    for (let i = 0; i < pillows; i++) body += rect(width / 2 - (pw * pillows + margin * (pillows - 1)) / 2 + i * (pw + margin), inset + head + margin, pw, ph);
    body += line(inset + margin, depth * 0.4, width - inset - margin, depth * 0.4);
    details += line(width * 0.2, depth * 0.65, width * 0.5, depth * 0.7) + line(width * 0.5, depth * 0.7, width * 0.8, depth * 0.65);
  } else if (category === "coffee_table" || category === "dining_table") {
    // 没有明确圆形契约时使用标准桌面，不根据名称或长宽相等猜测圆桌。
    details += ellipse(width / 2, depth / 2, unit * 0.08, unit * 0.08, "#e6e9e6");
  } else if (category === "dining_set") {
    // 历史组合资产的宽深是整组占地，桌面不能填满包含座椅的整组边界。
    body = rect(width * 0.2, depth * 0.2, width * 0.6, depth * 0.6);
    body += rect(inset, depth * 0.36, width * 0.2 - inset, depth * 0.28);
    body += rect(width * 0.8, depth * 0.36, width * 0.2 - inset, depth * 0.28);
    body += rect(width * 0.36, inset, width * 0.28, depth * 0.2 - inset);
    body += rect(width * 0.36, depth * 0.8, width * 0.28, depth * 0.2 - inset);
  } else if (category === "desk") {
    details += rect(width * 0.3, depth * 0.15, width * 0.4, depth * 0.15, "#e6e9e6");
    details += line(width * 0.5, depth * 0.3, width * 0.5, depth * 0.4);
  } else if (["kitchen_sink", "washbasin", "vanity"].includes(category)) {
    const margin = unit * 0.12;
    body += rect(inset + margin, inset + margin, w - margin * 2, d - margin * 2);
    details += ellipse(width / 2, depth / 2, unit * 0.04, unit * 0.04);
    if (category === "vanity") details += line(inset, depth * 0.8, width - inset, depth * 0.8);
  } else if (category === "cooktop") {
    const count = w > d * 1.6 ? 2 : 4;
    for (let i = 0; i < count; i++) {
      const x = width * (i % 2 ? 0.72 : 0.28), y = depth * (count === 2 ? 0.5 : i < 2 ? 0.28 : 0.72);
      body += ellipse(x, y, unit * 0.16, unit * 0.16);
      details += line(x - unit * 0.12, y, x + unit * 0.12, y);
    }
  } else if (category === "toilet") {
    body = rect(inset, inset, w, d * 0.25, "#e6e9e6") + ellipse(width / 2, inset + d * 0.6, w / 2, d * 0.4);
    details += ellipse(width / 2, inset + d * 0.6, w * 0.32, d * 0.27);
  } else if (category === "shower") {
    body += line(inset, inset, width - inset, depth - inset) + line(width - inset, inset, inset, depth - inset);
    details += ellipse(width / 2, depth / 2, unit * 0.055, unit * 0.055);
  } else if (category === "washing_machine") {
    body += line(inset, depth * 0.2, width - inset, depth * 0.2);
    body += ellipse(width / 2, depth * 0.58, unit * 0.3, unit * 0.3);
    details += ellipse(width * 0.8, depth * 0.1, unit * 0.035, unit * 0.035);
  } else if (category === "clothes_rack") {
    body = line(width / 2, inset, width / 2, depth - inset) + line(inset, inset, width - inset, inset)
      + line(inset, depth - inset, width - inset, depth - inset);
    details += line(width * 0.25, depth * 0.5, width * 0.75, depth * 0.5);
  } else return "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${depth}" viewBox="0 0 ${width} ${depth}">`
    + `<g stroke="#777e79" stroke-width="${n(stroke)}" stroke-linejoin="round">${body}`
    + (detail === "full" ? `<g stroke="#a9afab">${details}</g>` : "") + "</g></svg>";
}

export function parametricFurnitureIcon(category: string, width: number, depth: number, detail: IconDetail = "full"): string {
  const key = `${category}:${width}:${depth}:${detail}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const svg = parametricFurnitureSvg(category, width, depth, detail);
  if (!svg) return "";
  const uri = svgDataUri(svg);
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(key, uri);
  return uri;
}
