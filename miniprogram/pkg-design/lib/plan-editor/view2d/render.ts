import { furnitureSymbol } from "../core/dining";
import { handles } from "../core/handles";
import { floorMaterials } from "../core/materials";
import type { Guide } from "../core/snap";
import type { Document, Point } from "../core/model";
import { box, bounds, polygon, wallPolygon, add, mul, sub, unit, normal, contains, type MultiPolygon } from "../core/geometry";
import { regions, type Region } from "../core/projection";
import { drawSymbol } from "./symbol";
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
export function world(v: Viewport, p: Point): Point { return { x: (p.x - v.width / 2) / v.scale + v.x, y: (p.y - v.height / 2) / v.scale + v.y }; }
export function hit(d: Document, p: Point): string | null { return Object.entries(d.furniture).reverse().find(([, f]) => contains(box(f.x, f.y, f.width, f.depth, f.rotation), p))?.[0] ?? null; }
function fill(ctx: CanvasRenderingContext2D, p: MultiPolygon, color: string) { ctx.fillStyle = color; ctx.beginPath(); for (const poly of p)
  for (const ring of poly) {
    ring.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.closePath();
  } ctx.fill("evenodd"); }
export interface BackgroundLayer { canvas:CanvasImageSource; ctx:CanvasRenderingContext2D; key?:string; document?:Document }
function transform(ctx:CanvasRenderingContext2D,v:Viewport){ctx.translate(v.width/2,v.height/2);ctx.scale(v.scale,v.scale);ctx.translate(-v.x,-v.y);}
function structure(ctx:CanvasRenderingContext2D,d:Document,v:Viewport,rs:Region[]){
  ctx.clearRect(0, 0, v.width, v.height);
  ctx.fillStyle = "#f7f3ec";
  ctx.fillRect(0, 0, v.width, v.height);
  ctx.save();
  ctx.translate(v.width / 2, v.height / 2);
  ctx.scale(v.scale, v.scale);
  ctx.translate(-v.x, -v.y);
  for (const r of rs) {
    const material=floorMaterials.find(m=>m.id===r.room.floorMaterialId);
    fill(ctx,r.polygon,material?.color??"#e9e0d4");
    if(material){
      ctx.save();ctx.clip("evenodd");const b=bounds(r.polygon);ctx.strokeStyle="rgba(90,75,60,.10)";ctx.lineWidth=1/v.scale;
      ctx.beginPath();
      const cols=Math.ceil((b.maxX-b.minX)/material.length),rows=Math.ceil((b.maxY-b.minY)/material.width);
      if(cols+rows<1000){
        for(let x=Math.floor(b.minX/material.length)*material.length;x<=b.maxX;x+=material.length){ctx.moveTo(x,b.minY);ctx.lineTo(x,b.maxY);}
        for(let y=Math.floor(b.minY/material.width)*material.width;y<=b.maxY;y+=material.width){ctx.moveTo(b.minX,y);ctx.lineTo(b.maxX,y);}
      }ctx.stroke();ctx.restore();
    }
  }
  for (const w of Object.values(d.walls)) {
    if (w.structure !== "virtual")
      fill(ctx, wallPolygon(d.nodes[w.a], d.nodes[w.b], w.thickness), "#656964");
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
  for (const o of Object.values(d.openings)) {
    const w = d.walls[o.wallId], u = unit(sub(d.nodes[w.b], d.nodes[w.a])), center = add(d.nodes[w.a], mul(u, o.offset));
    const left = add(center, mul(u, -o.width / 2)), right = add(center, mul(u, o.width / 2));
    fill(ctx, wallPolygon(left, right, w.thickness + 4, false), "#f7f3ec");
    ctx.strokeStyle = "#959e96";
    ctx.lineWidth = 1 / v.scale;
    ctx.beginPath();
    if (o.kind === "swing_door") {
      const hinge = o.hinge === "end" ? right : left, leaf = mul(u, o.hinge === "end" ? -1 : 1), side = o.swingSide === "right" ? -1 : 1;
      const tip = add(hinge, mul(normal(u), side * o.width));
      ctx.moveTo(hinge.x, hinge.y);
      ctx.lineTo(tip.x, tip.y);
      const start = Math.atan2(leaf.y, leaf.x), end = Math.atan2(tip.y - hinge.y, tip.x - hinge.x);
      ctx.moveTo(hinge.x + leaf.x * o.width, hinge.y + leaf.y * o.width);
      ctx.arc(hinge.x, hinge.y, o.width, start, end, (o.hinge === "end" ? -side : side) < 0);
    }
    else {
      ctx.moveTo(left.x, left.y);
      ctx.lineTo(right.x, right.y);
    }
    ctx.stroke();
  }
  ctx.restore();
}
export function render(ctx: CanvasRenderingContext2D, d: Document, v: Viewport, selected: string | null, rs: Region[] = regions(d), problems: Set<string> = new Set(), guides: Guide[] = [], walk?: {x:number;y:number;yaw:number}, layer?:BackgroundLayer) {
  if(layer){
    const previous=layer.document,key=JSON.stringify(v);
    if(layer.key!==key||!previous||previous.nodes!==d.nodes||previous.walls!==d.walls||previous.openings!==d.openings||previous.rooms!==d.rooms||previous.structuralElements!==d.structuralElements){
      structure(layer.ctx,d,v,rs);layer.key=key;layer.document=d;
    }
    ctx.clearRect(0,0,v.width,v.height);ctx.drawImage(layer.canvas,0,0,v.width,v.height);
  }else structure(ctx,d,v,rs);
  ctx.save();transform(ctx,v);
  for (const [id, f] of Object.entries(d.furniture)) {
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(f.rotation * Math.PI / 180);
    drawSymbol(ctx, furnitureSymbol(f), f.width, f.depth);
    if (id === selected || problems.has(id)) {
      ctx.strokeStyle = problems.has(id) ? "#b54e40" : "#396c52";
      ctx.lineWidth = 2 / v.scale;
      ctx.strokeRect(-f.width / 2, -f.depth / 2, f.width, f.depth);
    }
    ctx.restore();
  }
  if (selected && d.furniture[selected] && !d.furniture[selected].locked) {
    const f = d.furniture[selected], h = handles(f, v.scale);
    ctx.fillStyle = "#396c52"; ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2 / v.scale;
    for (const p of Object.values(h)) {
      ctx.beginPath(); ctx.arc(p.x, p.y, 7 / v.scale, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#396c52"; ctx.font = `${10 / v.scale}px sans-serif`; ctx.textAlign = "center";
      ctx.fillText("旋转", p.x, p.y - 12 / v.scale);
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
  for (const r of rs)
    ctx.fillText(r.room.name, r.room.anchor.x, r.room.anchor.y);
  if(walk){
    ctx.fillStyle="rgba(57,108,82,.18)";ctx.beginPath();ctx.moveTo(walk.x,walk.y);
    const direction=Math.PI/2-walk.yaw;ctx.arc(walk.x,walk.y,50/v.scale,direction-.45,direction+.45);ctx.closePath();ctx.fill();
    ctx.fillStyle="#396c52";ctx.beginPath();ctx.arc(walk.x,walk.y,6/v.scale,0,Math.PI*2);ctx.fill();
  }
  ctx.restore();
}
