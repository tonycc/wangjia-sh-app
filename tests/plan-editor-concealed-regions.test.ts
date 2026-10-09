import { afterEach, expect, it, vi } from "vitest";
import sample from "./fixtures/kujiale-structure-edge-cases.json";
import { importStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/import";
import { isConcealedRegion, regions, structuralSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { area, contains } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { clone } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { walkSpace } from "../miniprogram/pkg-design/lib/plan-editor/core/navigation";
import { render, fit } from "../miniprogram/pkg-design/lib/plan-editor/view2d/render";
import { editorControls, controlData } from "../miniprogram/pkg-design/plan-editor/editor-controls";
const imported = () => importStructure(sample, "concealed", "脱敏结构").document;
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
it("只隐藏已确认附属关系的小型封闭区，飘窗和普通卫生间保持显示", () => {
  const d = imported(), rs = regions(d), hidden = rs.filter(isConcealedRegion);
  expect(hidden).toHaveLength(2);
  expect(hidden.every(r => area(r.polygon) <= 500000 && !!r.parentRoomId)).toBe(true);
  expect(rs.filter(r => r.room.type === "bathroom" && !isConcealedRegion(r))).toHaveLength(2);
  expect(rs.filter(r => r.room.type === "window_recess" && !isConcealedRegion(r))).toHaveLength(1);
  expect(regions(clone(d)).filter(isConcealedRegion).map(r => r.id)).toEqual(hidden.map(r => r.id));
  d.rooms[hidden[0].id].type = "bathroom";
  expect(regions(d).find(r => r.id === hidden[0].id)?.parentRoomId).toBeUndefined();
});
it("来源明确独立的小房间不会按面积隐藏", () => {
  const rs = regions(imported()), child = rs.find(isConcealedRegion)!;
  const parent = rs.find(r => r.id === child.parentRoomId)!;
  const source = JSON.parse(JSON.stringify(sample));
  const contour = (r: typeof child) => ({ curves: r.polygon[0][0].slice(0, -1).map(([x, y], i, points) => ({
    p0: { x, y }, p1: { x: points[(i + 1) % points.length][0], y: points[(i + 1) % points.length][1] }, tp: "LS2",
  })) });
  const sourceRoom = source.rooms.find((r: {roomContour: {curves: {p0: {x:number;y:number}}[]}}) => {
    const ring = r.roomContour.curves.map(c => [c.p0.x,c.p0.y] as [number, number]); ring.push(ring[0]);
    return contains([[ring]], child.room.anchor);
  });
  sourceRoom.roomContour = contour(parent);
  source.rooms.push({ roomId: "independent", name: "独立储藏间", roomType: "其他", roomContour: contour(child) });
  const small = regions(importStructure(source, "independent", "测试").document).find(r => r.room.name === "独立储藏间")!;
  expect(small).toBeDefined(); expect(isConcealedRegion(small)).toBe(false);
});
it("超过面积阈值或增加通行开口后不再隐藏", () => {
  const d = imported(), hidden = regions(d).find(isConcealedRegion)!;
  const enlarged = clone(d);
  for (const n of Object.values(enlarged.nodes)) { n.x *= 4; n.y *= 4; }
  for (const r of Object.values(enlarged.rooms)) { r.anchor.x *= 4; r.anchor.y *= 4; }
  expect(regions(enlarged).filter(isConcealedRegion)).toHaveLength(0);
  const ring = hidden.polygon[0][0], minX = Math.min(...ring.map(p => p[0]));
  const host = Object.entries(d.walls).find(([, w]) => w.thickness === 60
    && Math.abs(d.nodes[w.a].x - (minX - 30)) < 1 && Math.abs(d.nodes[w.b].x - (minX - 30)) < 1)!;
  expect(host).toBeDefined();
  const [wallId, w] = host, a = d.nodes[w.a], b = d.nodes[w.b];
  d.openings.access = { kind: "opening", wallId, offset: Math.hypot(b.x-a.x,b.y-a.y)/2,
    width: 200, sill: 0, head: 2000, hinge: null, swingSide: null };
  expect(regions(d).find(r => r.id === hidden.id)?.parentRoomId).toBeUndefined();
});
it.each([false, true])("2D 确认模式 %s：封闭区不单独显示名称面积或高亮", confirmation => {
  const d = imported(), rs = regions(d), hidden = rs.filter(isConcealedRegion), before = JSON.stringify(d);
  const colors: string[] = [], ctx = new Proxy({} as CanvasRenderingContext2D, { get(target, key) {
    const m = target as unknown as Record<PropertyKey, unknown>; return m[key] ?? (m[key] = vi.fn());
  } });
  ctx.fill = vi.fn(() => colors.push(ctx.fillStyle as string));
  render(ctx, d, { ...fit(d, 4000, 5000), scale: .3 }, null, rs, new Set(), [], undefined, undefined,
    { confirmation, selectedRoom: hidden[0].id });
  const texts = vi.mocked(ctx.fillText).mock.calls.map(c => c[0]);
  for (const r of hidden) { expect(texts).not.toContain(r.room.name); expect(texts).not.toContain(`${(area(r.polygon)/1e6).toFixed(2)}m²`); }
  expect(texts).toContain("卫生间"); expect(colors).not.toContain("#ffe9d8");
  expect(colors.filter(c => c === "#656964").length).toBeGreaterThan(hidden.length);
  expect(JSON.stringify(d)).toBe(before);
});
it("鸟瞰使用结构灰且不铺材质，漫游不能进入附属封闭区", () => {
  const d = imported(), rs = regions(d), surfaces = structuralSurfaces(d, rs), walk = walkSpace(d, rs);
  for (const r of rs.filter(isConcealedRegion)) {
    expect(surfaces.find(s => s.id === r.id)).toMatchObject({ color: 0x656964, materialId: undefined });
    expect(walk.valid(r.room.anchor, r.room.floorElevation)).toBe(false);
  }
});
it("编辑页空间列表和点击入口排除封闭区", () => {
  const d = imported(), hidden = regions(d).find(isConcealedRegion)!;
  const host = { ...editorControls, data: { ...controlData, roomId: hidden.id, mode: "2d", readonly: false },
    store: { document: d, selected: null }, setData(p: object) { Object.assign(this.data, p); },
    redraw: vi.fn(), reportError: vi.fn(), touchCancel: vi.fn(), viewport: null };
  // 方法通过 this 接收页面上下文。
  editorControls.refreshControls.call(host as never);
  expect(host.data.roomChoices.some(r => r.id === hidden.id)).toBe(false);
  expect(host.data.roomId).not.toBe(hidden.id);
  const selected = host.data.roomId;
  editorControls.toolTap.call({ ...host, data: { ...host.data, tool: "room" } } as never, hidden.room.anchor);
  editorControls.loadRoom.call(host as never, hidden.id);
  expect(host.data.roomId).toBe(selected);
});
