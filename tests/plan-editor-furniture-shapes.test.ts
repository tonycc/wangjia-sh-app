import { expect, it, vi } from "vitest";
import { catalog, furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { presets } from "../miniprogram/pkg-design/lib/plan-editor/core/presets";
import { diningSeats } from "../miniprogram/pkg-design/lib/plan-editor/core/dining";
import { furnitureShapes, shapeCategories, bedPillows, sofaSeats, type Shape } from "../miniprogram/pkg-design/lib/plan-editor/view2d/furniture-shapes";
import { drawFurniture } from "../miniprogram/pkg-design/lib/plan-editor/view2d/symbol";

const extent = (s: Shape): number[] => s.kind === "rect" ? [s.x, s.y, s.x + s.width, s.y + s.height]
  : s.kind === "line" ? [Math.min(s.x1, s.x2), Math.min(s.y1, s.y2), Math.max(s.x1, s.x2), Math.max(s.y1, s.y2)]
  : s.kind === "circle" ? [s.cx - s.r, s.cy - s.r, s.cx + s.r, s.cy + s.r]
  : s.kind === "ellipse" ? [s.cx - s.rx, s.cy - s.ry, s.cx + s.rx, s.cy + s.ry]
  : [Math.min(...s.points.map(p => p[0])), Math.min(...s.points.map(p => p[1])), Math.max(...s.points.map(p => p[0])), Math.max(...s.points.map(p => p[1]))];
const shapesOf = (category: string, size: number[]) => furnitureShapes(furniture(category, size, 0, 0, 0));
const isRect = (s: Shape): s is Extract<Shape, { kind: "rect" }> => s.kind === "rect";

it("除软装摆件外，目录类别都登记了现算规则，不落入占地外框兜底", () => {
  // 软装摆件没有固定形态，平台侧同样只画占地外框。
  expect(Object.keys(catalog.categories).filter(c => !shapeCategories.includes(c))).toEqual(["soft-decor"]);
});

it("全部类别、标准档与款式下图元不越出家具占地，尺寸均为正数", () => {
  for (const [category, spec] of Object.entries(catalog.categories)) for (const size of spec.sizes) for (const preset of presets(category)) {
    const [w, d] = size, shapes = furnitureShapes({ ...furniture(category, size, 0, 0, 0), presetId: preset.id });
    expect(shapes.length).toBeGreaterThan(0);
    for (const s of shapes) {
      const [minX, minY, maxX, maxY] = extent(s);
      expect(Math.min(minX, minY)).toBeGreaterThanOrEqual(-1e-9);
      expect(maxX).toBeLessThanOrEqual(w + 1e-9); expect(maxY).toBeLessThanOrEqual(d + 1e-9);
      if (isRect(s)) { expect(s.width).toBeGreaterThan(0); expect(s.height).toBeGreaterThan(0); }
      if (s.kind === "circle") expect(s.r).toBeGreaterThan(0);
      if (s.kind === "ellipse") { expect(s.rx).toBeGreaterThan(0); expect(s.ry).toBeGreaterThan(0); }
    }
  }
});

it("床头、沙发靠背与靠墙柜体从 y=0 起画满宽，贴墙后无视觉空隙", () => {
  for (const category of ["bed", "kids-bed", "sofa", "wardrobe", "tv-cabinet", "kitchen-cabinet", "bookshelf", "refrigerator"])
    for (const size of catalog.categories[category].sizes)
      expect(shapesOf(category, size).some(s => isRect(s) && s.style === "outline" && s.y === 0 && s.width === size[0]), category).toBe(true);
});

it("独立餐桌不含餐椅；餐桌椅组含桌体与按座数排布的独立餐椅", () => {
  for (const size of catalog.categories["dining-table"].sizes) expect(shapesOf("dining-table", size).filter(s => s.style === "detail-fill")).toEqual([]);
  for (const size of catalog.categories["dining-set"].sizes) {
    const shapes = shapesOf("dining-set", size);
    expect(shapes.filter(s => s.style === "outline")).toHaveLength(1);
    expect(shapes.filter(s => s.style === "detail-fill")).toHaveLength(diningSeats({ width: size[0] }));
    // 桌面最后绘制，压住插入桌下的椅子。
    expect(shapes[shapes.length - 1].style).toBe("outline");
  }
});

it("细节随真实尺寸变化：枕头数、坐垫数", () => {
  expect([1800, 1500, 1200, 900].map(bedPillows)).toEqual([2, 2, 1, 1]);
  expect([2400, 2000, 1600].map(sofaSeats)).toEqual([3, 2, 2]);
  for (const size of catalog.categories.bed.sizes)
    expect(shapesOf("bed", size).filter(s => isRect(s) && s.style === "detail-fill").length - 2).toBe(bedPillows(size[0]));
});

it("细节件为固定毫米尺寸：不同宽度的床，床头板厚度一致", () => {
  const head = (w: number) => shapesOf("bed", [w, 2000, 900]).find(s => s.style === "detail-fill")!;
  expect(head(1800)).toMatchObject({ height: 100 }); expect(head(900)).toMatchObject({ height: 100 });
});

it("圆形件为正圆：灶眼、洗衣机滚筒不随长宽比变形", () => {
  for (const size of [[800, 600, 850], [600, 900, 850]]) expect(shapesOf("stove", size).filter(s => s.kind === "circle")).toHaveLength(4);
  for (const size of catalog.categories["washing-machine"].sizes) {
    expect(shapesOf("washing-machine", size).some(s => s.kind === "ellipse")).toBe(false);
    expect(shapesOf("washing-machine", size).filter(s => s.kind === "circle")).toHaveLength(2);
  }
});

it("未登记类别兜底画占地外框；绘制端圆形走 arc", () => {
  expect(furnitureShapes(furniture("unknown", [600, 400, 500], 0, 0, 0))).toEqual([{ kind: "rect", style: "outline", x: 0, y: 0, width: 600, height: 400, radius: 0 }]);
  const ctx = new Proxy({} as Record<string, unknown>, { get: (t, k) => typeof k === "string" && k in t ? t[k] : (t[k as string] = vi.fn()) }) as unknown as CanvasRenderingContext2D;
  drawFurniture(ctx, furniture("stove", [800, 600, 850], 0, 0, 0), .05);
  expect(ctx.arc).toHaveBeenCalledTimes(4); expect(ctx.stroke).toHaveBeenCalledTimes(5);
});
