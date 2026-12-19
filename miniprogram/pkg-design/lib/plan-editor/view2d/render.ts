import { roomView, inRoomView, clipRoomView } from "./room-view";
import { structureDisplay, isDisplayAttachment } from "./structure-display";
import { doorDirections } from "../core/door-directions";
import { isRug, isWallMounted } from "../core/floor-items";
import { handles } from "../core/handles";
import { floorMaterials, WET_ROOM_TYPES } from "../core/materials";
import type { Guide } from "../core/snap";
import type { Document, Furniture, Point } from "../core/model";
import { box, bounds, area, polygon, wallPolygon, add, mul, sub, unit, normal, contains, type MultiPolygon } from "../core/geometry";
import { regions, type Region } from "../core/projection";
import { drawFurniture } from "./symbol";
export type Viewport = {
  x: number;
  y: number;
  scale: number;
  width: number;
  height: number;
};
export function fit(d: Document, width: number, height: number): Viewport {
  const b = bounds(polygon(Object.values(d.nodes))), scale = Math.min((width - 40) / (b.maxX - b.minX), (height - 40) / (b.maxY - b.minY));
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, scale, width, height };
}
// 文档坐标 Y 向上；屏幕坐标 Y 向下。只在投影边界转换，不改写方案。
export function screen(v: Viewport, p: Point): Point { return { x: (p.x - v.x) * v.scale + v.width / 2, y: (v.y - p.y) * v.scale + v.height / 2 }; }
export function world(v: Viewport, p: Point): Point { return { x: (p.x - v.width / 2) / v.scale + v.x, y: (v.height / 2 - p.y) / v.scale + v.y }; }
export function hit(d: Document, p: Point, roomId?: string): string | null { const view = roomView(d, roomId); return inRoomView(view, p) ? layered(d).reverse().find(([, f]) => inRoomView(view, f) && contains(box(f.x, f.y, f.width, f.depth, f.rotation), p))?.[0] ?? null : null; }
// 地毯压在其他家具下方、墙饰挂在家具上方：依次画地毯、家具、墙饰，点选顺序相反。
const layered = (d: Document) => { const entries = Object.entries(d.furniture); const level = (f: Furniture) => isRug(f) ? 0 : isWallMounted(f) ? 2 : 1; return [0, 1, 2].flatMap(n => entries.filter(([, f]) => level(f) === n)); };
function fill(ctx: CanvasRenderingContext2D, p: MultiPolygon, color: string) { ctx.fillStyle = color; ctx.beginPath(); for (const poly of p)
  for (const ring of poly) {
    ring.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.closePath();
  } ctx.fill("evenodd"); }
export interface BackgroundLayer { canvas:CanvasImageSource; ctx:CanvasRenderingContext2D; key?:string; document?:Document }
function transform(ctx:CanvasRenderingContext2D,v:Viewport){ctx.translate(v.width/2,v.height/2);ctx.scale(v.scale,-v.scale);ctx.translate(-v.x,-v.y);}
// 几何翻转 Y 轴后，文字在锚点局部恢复正向，避免字形倒置。
function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number) {
  ctx.save(); ctx.translate(x, y); ctx.scale(1, -1); ctx.fillText(text, 0, 0); ctx.restore();
}
export interface Presentation { confirmation?: boolean; schematic?: boolean; selectedRoom?: string; onlyRoom?: string }
function structure(ctx:CanvasRenderingContext2D,d:Document,v:Viewport,rs:Region[], presentation: Presentation = {}){
  ctx.clearRect(0, 0, v.width, v.height);
  ctx.fillStyle = (presentation.confirmation || presentation.schematic) ? "#f5f5f4" : "#f7f3ec";
  ctx.fillRect(0, 0, v.width, v.height);
  if (presentation.confirmation || presentation.schematic) {
    ctx.strokeStyle = "#e6e7e5"; ctx.lineWidth = 0.5; ctx.beginPath();
    for (let x = 0; x < v.width; x += 24) { ctx.moveTo(x, 0); ctx.lineTo(x, v.height); }
    for (let y = 0; y < v.height; y += 24) { ctx.moveTo(0, y); ctx.lineTo(v.width, y); }
    ctx.stroke();
  }
  ctx.save();
  ctx.translate(v.width / 2, v.height / 2);
  ctx.scale(v.scale, -v.scale);
  ctx.translate(-v.x, -v.y);
  const view = roomView(d, presentation.onlyRoom, rs);
  clipRoomView(ctx, view);
  const display = structureDisplay(d, rs);
  for (const r of display.regions) {
    if (view && !view.ids.has(r.id)) continue;
    const material=floorMaterials.find(m=>m.id===r.room.floorMaterialId);
    const confirmationColor = r.id === presentation.selectedRoom ? "#ffe9d8"
      : WET_ROOM_TYPES.has(r.room.type) ? "#f1f7f8" : "#fffaf5";
    fill(ctx,r.polygon,(presentation.confirmation || presentation.schematic) ? confirmationColor : material?.color??"#e9e0d4");
    if(material && !presentation.confirmation && !presentation.schematic){
      ctx.save();ctx.clip("evenodd");const b=bounds(r.polygon);ctx.strokeStyle="rgba(90,75,60,.10)";ctx.lineWidth=1/v.scale;
      ctx.beginPath();
      const cols=Math.ceil((b.maxX-b.minX)/material.length),rows=Math.ceil((b.maxY-b.minY)/material.width);
      if(cols+rows<1000){
        for(let x=Math.floor(b.minX/material.length)*material.length;x<=b.maxX;x+=material.length){ctx.moveTo(x,b.minY);ctx.lineTo(x,b.maxY);}
        for(let y=Math.floor(b.minY/material.width)*material.width;y<=b.maxY;y+=material.width){ctx.moveTo(b.minX,y);ctx.lineTo(b.maxX,y);}
      }ctx.stroke();ctx.restore();
    }
  }
  for (const [id, w] of Object.entries(d.walls)) {
    if (display.hiddenWalls.has(id)) continue;
    if (w.structure !== "virtual")
      fill(ctx, wallPolygon(d.nodes[w.a], d.nodes[w.b], w.thickness), w.top <= 900 ? "#bdc0b9" : "#656964");
    else {
      ctx.save();
      ctx.setLineDash([80, 80]);
      ctx.strokeStyle = "#aaa";
      ctx.lineWidth = 1 / v.scale;
      ctx.beginPath();
      ctx.moveTo(d.nodes[w.a].x, d.nodes[w.a].y);
      ctx.lineTo(d.nodes[w.b].x, d.nodes[w.b].y);
      ctx.stroke();
      ctx.restore();
    }
  }
  // 二维省略已确认的小型墙角结构块，其他柱体继续显示。
  for (const [id, e] of Object.entries(d.structuralElements))
    if (!display.hiddenElements.has(id) && e.kind === "pillar" && (e.top == null || e.top > 0)) fill(ctx, polygon(e.polygon), "#656964");
  const directions = doorDirections(d);
  for (const [id, o] of Object.entries(d.openings)) {
    const w = d.walls[o.wallId], u = unit(sub(d.nodes[w.b], d.nodes[w.a])), center = add(d.nodes[w.a], mul(u, o.offset));
    const left = add(center, mul(u, -o.width / 2)), right = add(center, mul(u, o.width / 2));
    fill(ctx, wallPolygon(left, right, w.thickness + 4, false), o.kind === "window" || o.kind === "sliding_door" ? "#ffffff" : "#f7f3ec");
    ctx.strokeStyle = "#959e96";
    ctx.lineWidth = 1 / v.scale;
    ctx.beginPath();
    const swing = directions.get(id)?.swing;
    if (swing) {
      ctx.moveTo(swing.hinge.x, swing.hinge.y); ctx.lineTo(swing.tip.x, swing.tip.y);
      ctx.moveTo(swing.closed.x, swing.closed.y);
      ctx.arc(swing.hinge.x, swing.hinge.y, swing.radius, swing.start, swing.end, swing.anticlockwise);
    }
    else if (o.kind === "window") {
      // 与参考图一致：白底、墙厚范围的细矩形窗框和中间玻璃线。
      const n = normal(u), half = w.thickness / 2;
      // 固定屏幕线宽，避免整户缩小时浅色亚像素线被抗锯齿淡化。
      ctx.strokeStyle = "#808080"; ctx.lineWidth = 1 / v.scale;
      for (const side of [-1, 0, 1]) {
        const a = add(left, mul(n, side * half)), b = add(right, mul(n, side * half));
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      }
      for (const p of [left, right]) {
        const a = add(p, mul(n, -half)), b = add(p, mul(n, half));
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      }
    }
    else if (o.kind === "sliding_door") {
      // 对齐参考图：双轨 + 实心灰扇交错搭接（左下/右上），非整扇空心描边。
      const n = normal(u), half = Math.max(w.thickness / 2, 2 / v.scale), overlap = o.width * .12;
      ctx.strokeStyle = "#808080"; ctx.lineWidth = 1 / v.scale;
      ctx.beginPath();
      for (const side of [-half, half]) {
        const a = add(left, mul(n, side)), b = add(right, mul(n, side));
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      // 左扇贴下轨、右扇贴上轨；实心填充，中部 overlap 搭接。
      ctx.fillStyle = "#808080";
      for (const [lo, hi, bottom, top] of [[-o.width / 2, overlap, -half, 0], [-overlap, o.width / 2, 0, half]] as const) {
        ctx.beginPath();
        ([[lo, bottom], [hi, bottom], [hi, top], [lo, top]] as const).forEach(([x, y], i) => {
          const p = add(center, add(mul(u, x), mul(n, y)));
          if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      ctx.beginPath();
    }
    else if(o.kind === "swing_door") {
      ctx.setLineDash([60,60]);ctx.moveTo(left.x,left.y);ctx.lineTo(right.x,right.y);
    }
    ctx.stroke();ctx.setLineDash([]);
  }
  ctx.restore();
}
export function render(ctx: CanvasRenderingContext2D, d: Document, v: Viewport, selected: string | null, rs: Region[] = regions(d), problems: Set<string> = new Set(), guides: Guide[] = [], walk?: {x:number;y:number;yaw:number}, layer?:BackgroundLayer, presentation: Presentation = {}) {
  if(layer){
    const previous=layer.document,key=JSON.stringify([v, presentation]);
    if(layer.key!==key||!previous||previous.nodes!==d.nodes||previous.walls!==d.walls||previous.openings!==d.openings||previous.rooms!==d.rooms||previous.structuralElements!==d.structuralElements){
      structure(layer.ctx,d,v,rs,presentation);layer.key=key;layer.document=d;
    }
    ctx.clearRect(0,0,v.width,v.height);ctx.drawImage(layer.canvas,0,0,v.width,v.height);
  }else structure(ctx,d,v,rs,presentation);
  const view = roomView(d, presentation.onlyRoom, rs);
  ctx.save();transform(ctx,v);clipRoomView(ctx, view);
  for (const [id, f] of layered(d)) {
    if (!inRoomView(view, f)) continue;
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(f.rotation * Math.PI / 180);
    drawFurniture(ctx, f, v.scale);
    if (id === selected || problems.has(id)) {
      ctx.strokeStyle = problems.has(id) ? "#b54e40" : "#396c52";
      ctx.lineWidth = 2 / v.scale;
      ctx.strokeRect(-f.width / 2, -f.depth / 2, f.width, f.depth);
    }
    ctx.restore();
  }
  if (selected && d.furniture[selected] && inRoomView(view, d.furniture[selected]) && !d.furniture[selected].locked) {
    const f = d.furniture[selected], h = handles(f, v.scale);
    ctx.fillStyle = "#396c52"; ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2 / v.scale;
    for (const p of Object.values(h)) {
      ctx.beginPath(); ctx.arc(p.x, p.y, 7 / v.scale, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#396c52"; ctx.font = `${10 / v.scale}px sans-serif`; ctx.textAlign = "center";
      label(ctx, "旋转", p.x, p.y + 12 / v.scale);
    }
  }
  ctx.save();
  ctx.strokeStyle = "#397a70";
  ctx.lineWidth = 1 / v.scale;
  ctx.setLineDash([6 / v.scale, 4 / v.scale]);
  for (const guide of guides) {
    ctx.beginPath(); ctx.moveTo(guide.a.x, guide.a.y); ctx.lineTo(guide.b.x, guide.b.y); ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = "#515b51";
  ctx.font = `${12 / v.scale}px sans-serif`;
  ctx.textAlign = "center";
  for (const r of rs) {
    if (isDisplayAttachment(r) || (view && !view.ids.has(r.id))) continue;
    if (presentation.confirmation || presentation.schematic) {
      const b = bounds(r.polygon), width = (b.maxX - b.minX) * v.scale, height = (b.maxY - b.minY) * v.scale;
      // 两行标注作为一个整体居中；空间不足时缩小，仍放不下则等用户放大。
      if (width < 30 || height < 24) continue;
      const family = '"PingFang SC", "Microsoft YaHei", sans-serif';
      const areaText = `${(area(r.polygon) / 1e6).toFixed(2)}m²`;
      ctx.save(); ctx.textBaseline = "middle";
      for (let font = presentation.schematic ? 8 : 10; font >= (presentation.schematic ? 7 : 8); font--) {
        const areaFont = font - 1, line = font + 3;
        ctx.font = `500 ${font}px ${family}`;
        const nameWidth = ctx.measureText(r.room.name)?.width ?? r.room.name.length * font;
        ctx.font = `400 ${areaFont}px ${family}`;
        const areaWidth = ctx.measureText(areaText)?.width ?? areaText.length * areaFont * .6;
        const halfWidth = (Math.max(nameWidth, areaWidth) / 2 + 2) / v.scale;
        const halfHeight = (line / 2 + font / 2 + 2) / v.scale;
        // 校验锚点周围的文字范围，避免小卫生间或 L 形空间的标注压在墙线上。
        const center = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
        const position = [r.room.anchor, center, { x: r.room.anchor.x, y: center.y }, { x: center.x, y: r.room.anchor.y }]
          .find(p => [-1, 0, 1].every(x => [-1, 0, 1].every(y => contains(r.polygon,
            { x: p.x + x * halfWidth, y: p.y + y * halfHeight }))));
        if (!position) continue;
        ctx.fillStyle = "#262626"; ctx.font = `500 ${font / v.scale}px ${family}`;
        label(ctx, r.room.name, position.x, position.y + line / 2 / v.scale);
        ctx.fillStyle = "#666666"; ctx.font = `400 ${areaFont / v.scale}px ${family}`;
        label(ctx, areaText, position.x, position.y - line / 2 / v.scale);
        break;
      }
      ctx.restore();
    } else label(ctx, r.room.name, r.room.anchor.x, r.room.anchor.y);
  }
  if(walk){
    ctx.fillStyle="rgba(57,108,82,.18)";ctx.beginPath();ctx.moveTo(walk.x,walk.y);
    const direction=Math.PI/2-walk.yaw;ctx.arc(walk.x,walk.y,50/v.scale,direction-.45,direction+.45);ctx.closePath();ctx.fill();
    ctx.fillStyle="#396c52";ctx.beginPath();ctx.arc(walk.x,walk.y,6/v.scale,0,Math.PI*2);ctx.fill();
  }
  ctx.restore();
}
