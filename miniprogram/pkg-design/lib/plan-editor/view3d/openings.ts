import type { Document } from "../core/model";
import type { Surface } from "../core/projection";
import { add, mul, normal, sub, unit, wallPolygon } from "../core/geometry";

// 鸟瞰展示使用关闭的门扇和完整框料；不改文档、开门方向或通行碰撞面。
export function styledOpeningSurfaces(d: Document, structural: Surface[]): Surface[] {
  const replaced = new Set<string>(), details: Surface[] = [];
  const ids = new Set(structural.map(s => s.id));
  for (const [id, o] of Object.entries(d.openings)) {
    if (o.kind === "opening" || !ids.has(`frame-${id}-1`)) continue;
    const wall = d.walls[o.wallId];
    if (!wall) continue;
    const lo = Math.max(wall.bottom, wall.bottom + o.sill);
    const hi = Math.min(wall.top, wall.bottom + o.head);
    if (o.width <= 0 || hi <= lo) continue;
    for (const prefix of ["glass", "leaf"]) replaced.add(`${prefix}-${id}`);
    for (const side of [-1, 1]) replaced.add(`frame-${id}-${side}`);
    const u = unit(sub(d.nodes[wall.b], d.nodes[wall.a])), n = normal(u);
    const center = add(d.nodes[wall.a], mul(u, o.offset));
    const left = -o.width / 2, right = o.width / 2;
    const frame = Math.min(o.kind === "window" ? 60 : 36, o.width / 8, (hi - lo) / 8);
    const depth = Math.min(72, wall.thickness);
    // 外框包住洞口两侧，避免上框被墙体遮住；内分格仍保持细框深度。
    const revealDepth = wall.thickness + 2;
    const frameColor = o.kind === "swing_door" ? 0x716e68 : 0x373a3b;
    const piece = (name: string, x1: number, x2: number, bottom: number, top: number,
      color: number, thickness = depth, offset = 0, opacity?: number) => {
      if (x2 <= x1 || top <= bottom) return;
      const start = add(add(center, mul(u, x1)), mul(n, offset));
      const end = add(add(center, mul(u, x2)), mul(n, offset));
      details.push({ id: `opening-${id}-${name}`, polygon: wallPolygon(start, end, thickness, false), bottom, top, color, ...(opacity == null ? {} : { opacity }) });
    };
    piece("jamb-left", left, left + frame, lo, hi, frameColor, revealDepth);
    piece("jamb-right", right - frame, right, lo, hi, frameColor, revealDepth);
    piece("head", left + frame, right - frame, hi - frame, hi, frameColor, revealDepth);
    if (o.kind === "swing_door") {
      // 中性灰门板、细门框、双面横向把手；不再用米色整块表示敞开的门。
      piece("panel", left + frame, right - frame, lo + 12, hi - frame, 0xaaa69f, 38);
      const handleX = (o.hinge === "end" ? left + frame : right - frame) + (o.hinge === "end" ? 1 : -1) * Math.min(100, o.width / 5);
      const handleY = Math.min(hi - frame - 20, lo + (hi - lo) * 0.45);
      const handleLength = Math.min(110, o.width / 6);
      for (const side of [-1, 1]) piece(`handle-${side}`, handleX - handleLength / 2, handleX + handleLength / 2, handleY, handleY + 16, 0x464747, 14, side * 26);
      continue;
    }
    piece("sill", left + frame, right - frame, lo, lo + frame, frameColor, revealDepth);
    // 宽窗与推拉门等距竖向分格，窄窗保留单扇；玻璃使用低透明度中性色。
    const count = Math.min(8, Math.max(o.kind === "sliding_door" ? 2 : 1, Math.ceil(o.width / 900)));
    const span = (o.width - frame * 2) / count, mullion = frame * 0.65;
    for (let i = 1; i < count; i++) {
      const x = left + frame + span * i;
      piece(`mullion-${i}`, x - mullion / 2, x + mullion / 2, lo + frame, hi - frame, frameColor);
    }
    for (let i = 0; i < count; i++) {
      const start = left + frame + span * i + (i ? mullion / 2 : 0);
      const end = left + frame + span * (i + 1) - (i < count - 1 ? mullion / 2 : 0);
      piece(`glass-${i}`, start, end, lo + frame, hi - frame, 0xe5e9e8, 5, o.kind === "sliding_door" ? (i % 2 ? 8 : -8) : 0, 0.12);
    }
  }
  return [...structural.filter(s => !replaced.has(s.id)), ...details];
}
