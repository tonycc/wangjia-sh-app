import { expect, it, vi } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { render, fit } from "../miniprogram/pkg-design/lib/plan-editor/view2d/render";
import { importStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/import";
import sample from "./fixtures/kujiale-structure-edge-cases.json";
it.each([false, true])("横竖窗统一白底细框与中线，竖窗=%s", vertical => {
  const d = emptyDocument("test", "snapshot", "窗符号");
  d.nodes.a = { x: 0, y: 0 }; d.nodes.b = vertical ? { x: 0, y: 3000 } : { x: 3000, y: 0 };
  d.walls.w = { a: "a", b: "b", thickness: 240, bottom: 0, top: 2800, structure: "partition" };
  d.openings.o = { kind: "window", wallId: "w", offset: 1500, width: 1000, sill: 900, head: 2200 };
  const viewport = { ...fit(d, 400, 600), scale: .03376422921088173 };
  const before = JSON.stringify(d), colors: string[] = [], paths: number[][][] = [], widths: number[] = [];
  let path: number[][] = [];
  const ctx = new Proxy({} as CanvasRenderingContext2D, { get(target, key) {
    const m = target as unknown as Record<PropertyKey, unknown>; return m[key] ?? (m[key] = vi.fn());
  } });
  ctx.beginPath = vi.fn(() => { path = []; });
  ctx.moveTo = vi.fn((x,y) => { path.push([x,y]); }); ctx.lineTo = vi.fn((x,y) => { path.push([x,y]); });
  ctx.stroke = vi.fn(() => { if (ctx.strokeStyle === "#808080") { paths.push(path); widths.push(ctx.lineWidth * viewport.scale); } });
  ctx.fill = vi.fn(() => { colors.push(ctx.fillStyle as string); });
  render(ctx, d, viewport, null, []);
  expect(colors).toContain("#ffffff"); expect(paths).toHaveLength(1);
  expect(widths[0]).toBeCloseTo(1);
  const expected = [[1000,-120],[2000,-120],[1000,0],[2000,0],[1000,120],[2000,120],
    [1000,-120],[1000,120],[2000,-120],[2000,120]];
  expect(paths[0]).toEqual(vertical ? expected.map(([x,y]) => [-y || 0,x]) : expected);
  expect(JSON.stringify(d)).toBe(before);
});
it("当前阳台来源为门加高窗，导入不擅自合并成推拉门", () => {
  const d = importStructure(sample,"source","脱敏样本").document;
  const items = Object.values(d.openings).filter(o => {
    const w = d.walls[o.wallId]; return d.nodes[w.a].y === -6368 && d.nodes[w.b].y === -6368;
  });
  const door = items.find(o => Math.abs(o.width - 888.553) < 1)!;
  const window = items.find(o => Math.abs(o.width - 2107.349) < 1)!;
  expect(door.kind).toBe("swing_door"); expect(window.kind).toBe("window");
  expect(d.walls[door.wallId].bottom + door.sill).toBe(0);
  expect(d.walls[door.wallId].bottom + door.head).toBe(2200);
  expect(d.walls[window.wallId].bottom + window.sill).toBe(900);
  expect(d.walls[window.wallId].bottom + window.head).toBe(2300);
});

it.each([false, true])("推拉门为双轨加实心错位搭接双扇，竖向=%s", vertical => {
  const d = emptyDocument("test", "snapshot", "推拉门符号");
  d.nodes.a = { x: 0, y: 0 }; d.nodes.b = vertical ? { x: 0, y: 3000 } : { x: 3000, y: 0 };
  d.walls.w = { a: "a", b: "b", thickness: 240, bottom: 0, top: 2800, structure: "partition" };
  d.openings.o = { kind: "sliding_door", wallId: "w", offset: 1500, width: 1000, sill: 0, head: 2200 };
  const viewport = { ...fit(d, 400, 600), scale: .03376422921088173 };
  const before = JSON.stringify(d), paths: number[][][] = [], widths: number[] = [], fills: string[] = [];
  let path: number[][] = [];
  const ctx = new Proxy({} as CanvasRenderingContext2D, { get(target, key) {
    const m = target as unknown as Record<PropertyKey, unknown>; return m[key] ?? (m[key] = vi.fn());
  } });
  ctx.beginPath = vi.fn(() => { path = []; });
  ctx.moveTo = vi.fn((x, y) => { path.push([x, y]); });
  ctx.lineTo = vi.fn((x, y) => { path.push([x, y]); });
  ctx.stroke = vi.fn(() => {
    if (ctx.strokeStyle === "#808080" && path.length) {
      paths.push(path);
      widths.push(ctx.lineWidth * viewport.scale);
    }
  });
  ctx.fill = vi.fn(() => { fills.push(String(ctx.fillStyle)); });
  render(ctx, d, viewport, null, []);
  // 轨一段 + 两扇各描边一次；两扇实心灰填充（另有洞口白底 fill，不计入 #808080）。
  expect(paths).toHaveLength(3);
  expect(widths.every(w => Math.abs(w - 1) < 1e-6)).toBe(true);
  expect(fills.filter(c => c === "#808080")).toHaveLength(2);
  // half=120, overlap=120：下轨/上轨全长；左下扇、右上扇实心搭接。
  const map = (pts: number[][]) => vertical ? pts.map(([x, y]) => [-y || 0, x]) : pts;
  expect(paths[0]).toEqual(map([[1000, -120], [2000, -120], [1000, 120], [2000, 120]]));
  expect(paths[1]).toEqual(map([[1000, -120], [1620, -120], [1620, 0], [1000, 0]]));
  expect(paths[2]).toEqual(map([[1380, 0], [2000, 0], [2000, 120], [1380, 120]]));
  expect(JSON.stringify(d)).toBe(before);
});
