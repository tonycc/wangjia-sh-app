import { furnitureShapes, type Shape, type ShapeStyle } from "./furniture-shapes";
import type { Furniture } from "../core/model";
function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
// 椭圆用折线逼近，不依赖部分基础库缺失的 ctx.ellipse。
function ellipsePath(ctx: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number) {
  for (let i = 0; i <= 48; i++) {
    const angle = i * Math.PI / 24, x = cx + rx * Math.cos(angle), y = cy + ry * Math.sin(angle);
    if (i === 0)
      ctx.moveTo(x, y);
    else
      ctx.lineTo(x, y);
  }
  ctx.closePath();
}
// 线宽按屏幕像素计算：名义线宽（毫米）随视图缩小时，整屋视图里会细到 0.5 px 以下而发虚。
// 换算到屏幕后夹在 [最小, 2 px] 之间；主轮廓最小 1.2 px，细节线最小 0.8 px。pixelsPerUnit 为每毫米对应的屏幕像素。
const MIN_STROKE: Record<string, number> = { outline: 1.2, frame: 1.2 };
export function strokePixels(style: string | undefined, nominalWidth: number, pixelsPerUnit: number): number {
  return Math.min(2, Math.max(MIN_STROKE[style ?? ""] ?? 0.8, nominalWidth * pixelsPerUnit));
}
const INK = "#3a3f3c";
const SHAPE_STYLES: Record<ShapeStyle, { fill?: string; width: number }> = {
  outline: { fill: "#ffffff", width: 20 },
  frame: { width: 20 },
  "detail-fill": { fill: "#ffffff", width: 16 },
  detail: { width: 16 },
  wet: { fill: "#dceaf4", width: 16 },
};
function trace(ctx: CanvasRenderingContext2D, s: Shape) {
  if (s.kind === "rect") roundedRect(ctx, s.x, s.y, s.width, s.height, s.radius);
  else if (s.kind === "line") { ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); }
  else if (s.kind === "circle") { ctx.moveTo(s.cx + s.r, s.cy); ctx.arc(s.cx, s.cy, s.r, 0, Math.PI * 2); ctx.closePath(); }
  else if (s.kind === "ellipse") ellipsePath(ctx, s.cx, s.cy, s.rx, s.ry);
  else {
    s.points.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    if (s.closed) ctx.closePath();
  }
}
// 家具坐标原点在中心；平移到占地角点后按符号局部坐标绘制（y=0 为背侧）。
export function drawFurniture(ctx: CanvasRenderingContext2D, f: Furniture, pixelsPerUnit = 1) {
  ctx.save();
  ctx.translate(-f.width / 2, -f.depth / 2);
  ctx.strokeStyle = INK;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const s of furnitureShapes(f)) {
    const style = SHAPE_STYLES[s.style];
    ctx.beginPath();
    trace(ctx, s);
    ctx.lineWidth = strokePixels(s.style, style.width, pixelsPerUnit) / pixelsPerUnit;
    if (style.fill) { ctx.fillStyle = style.fill; ctx.fill(); }
    ctx.stroke();
  }
  ctx.restore();
}
