import type { Furniture, Point } from "../core/model";
import { screen, type Viewport } from "./render";
import { handles } from "../core/handles";
// 选中家具的操作浮窗直接画在 2D 画布上：画布是原生组件，普通 view / cover-view 在部分环境会被它盖住。
// 浮窗随每次重绘一起绘制，点击由画布 touchstart 按矩形命中判断。坐标均为画布 CSS 像素。
export type MenuActionId = "rotate" | "replace" | "delete";
export interface MenuAction { id: MenuActionId; label: string; disabled: boolean }
export interface ItemMenu { x: number; y: number; actions: MenuAction[] }
export const MENU_WIDTH = 186, MENU_HEIGHT = 58, MENU_MARGIN = 8;
const GAP = 10;
// 贴在家具下方居中；下方放不下时放到上方；仍放不下则限制在画布内。
// 可旋转的家具连同旋转手柄（圆点与「旋转」字样）一起避让，浮窗不盖住手柄。
export function menuPosition(v: Viewport, f: Furniture, withHandle = !f.locked): Point {
  const a = f.rotation * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => screen(v, { x: f.x + c * i * f.width / 2 - s * j * f.depth / 2, y: f.y + s * i * f.width / 2 + c * j * f.depth / 2 }));
  if (withHandle) { const h = screen(v, handles(f, v.scale).rotate); corners.push({ x: h.x - 16, y: h.y - 16 }, { x: h.x + 16, y: h.y + 24 }); }
  const left = Math.min(...corners.map(p => p.x)), right = Math.max(...corners.map(p => p.x));
  const top = Math.min(...corners.map(p => p.y)), bottom = Math.max(...corners.map(p => p.y));
  const x = Math.round(Math.max(MENU_MARGIN, Math.min(v.width - MENU_WIDTH - MENU_MARGIN, (left + right) / 2 - MENU_WIDTH / 2)));
  const below = bottom + GAP, above = top - GAP - MENU_HEIGHT;
  const y = Math.round(below + MENU_HEIGHT + MENU_MARGIN <= v.height ? below : above >= MENU_MARGIN ? above
    : Math.max(MENU_MARGIN, Math.min(v.height - MENU_HEIGHT - MENU_MARGIN, below)));
  return { x, y };
}
// 返回命中的操作；点在浮窗内但不在可用按钮上时返回 "inside"，调用方据此吞掉这次触摸。
export function menuHit(menu: ItemMenu | null, p: Point): MenuAction | "inside" | null {
  if (!menu || p.x < menu.x || p.x > menu.x + MENU_WIDTH || p.y < menu.y || p.y > menu.y + MENU_HEIGHT) return null;
  const action = menu.actions[Math.min(menu.actions.length - 1, Math.floor((p.x - menu.x) / (MENU_WIDTH / menu.actions.length)))];
  return action && !action.disabled ? action : "inside";
}
type Draw = (ctx: CanvasRenderingContext2D) => void;
function line(ctx: CanvasRenderingContext2D, points: number[][]) {
  ctx.beginPath(); points.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.stroke();
}
// 图标为 24×24 线稿，与编辑器底栏图标同风格。
const icons: Record<MenuActionId, Draw> = {
  rotate: ctx => { ctx.beginPath(); ctx.arc(12, 12, 7.5, 0, Math.PI * 1.75); ctx.stroke(); line(ctx, [[19.5, 4], [19.5, 8.5], [15, 8.5]]); },
  replace: ctx => { line(ctx, [[4, 8.5], [19, 8.5]]); line(ctx, [[15.5, 5], [19, 8.5], [15.5, 12]]); line(ctx, [[20, 15.5], [5, 15.5]]); line(ctx, [[8.5, 12], [5, 15.5], [8.5, 19]]); },
  delete: ctx => { line(ctx, [[4, 6.5], [20, 6.5]]); line(ctx, [[9.5, 6.5], [9.5, 4.5], [14.5, 4.5], [14.5, 6.5]]); line(ctx, [[6.5, 6.5], [7.3, 19.5], [16.7, 19.5], [17.5, 6.5]]); line(ctx, [[10.2, 10.5], [10.2, 16]]); line(ctx, [[13.8, 10.5], [13.8, 16]]); },
};
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r); ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r); ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r); ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r); ctx.closePath();
}
// 在当前（仅含像素比缩放的）画布坐标系中绘制浮窗。
export function drawItemMenu(ctx: CanvasRenderingContext2D, menu: ItemMenu) {
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.12)"; ctx.shadowBlur = 16; ctx.shadowOffsetY = 4;
  ctx.fillStyle = "#ffffff"; roundRect(ctx, menu.x, menu.y, MENU_WIDTH, MENU_HEIGHT, 12); ctx.fill();
  ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  const width = MENU_WIDTH / menu.actions.length;
  menu.actions.forEach((action, i) => {
    const cx = menu.x + width * i + width / 2;
    ctx.globalAlpha = action.disabled ? 0.35 : 1;
    ctx.save(); ctx.translate(cx - 10, menu.y + 9); ctx.scale(20 / 24, 20 / 24);
    ctx.strokeStyle = "#373b3a"; ctx.lineWidth = 1.7; ctx.lineCap = "round"; ctx.lineJoin = "round"; icons[action.id](ctx); ctx.restore();
    ctx.fillStyle = "#303030"; ctx.font = "12px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(action.label, cx, menu.y + 42);
  });
  ctx.restore();
}
