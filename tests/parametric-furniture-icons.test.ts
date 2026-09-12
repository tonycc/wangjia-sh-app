import { describe, expect, it } from "vitest";
import { BASIC_ICON_NAMES } from "../miniprogram/pkg-design/lib/floorplan/basic-plan-icons";
import { parametricFurnitureIcon, parametricFurnitureSvg } from "../miniprogram/pkg-design/lib/floorplan/parametric-furniture-icons";

function rectangles(svg: string) {
  return [...svg.matchAll(/<rect ([^>]+)\/>/g)].map(match => {
    const attributes = Object.fromEntries([...match[1].matchAll(/([a-z]+)="([^"]+)"/g)].map(value => [value[1], value[2]]));
    return { x: +attributes.x, y: +attributes.y, width: +attributes.width, height: +attributes.height };
  });
}

describe("按毫米尺寸绘制家具", () => {
  it.each(Object.keys(BASIC_ICON_NAMES))("%s 模板适配不同宽深且不产生无效几何", category => {
    for (const [width, depth] of [[700, 900], [2400, 950], [1800, 2200]]) {
      const svg = parametricFurnitureSvg(category, width, depth);
      expect(svg).toContain(`viewBox="0 0 ${width} ${depth}"`);
      expect(svg).not.toMatch(/NaN|Infinity|scale\(/);
      for (const rect of rectangles(svg)) {
        expect(rect.width).toBeGreaterThanOrEqual(0);
        expect(rect.height).toBeGreaterThanOrEqual(0);
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.y).toBeGreaterThanOrEqual(0);
        expect(rect.x + rect.width).toBeLessThanOrEqual(width + 0.001);
        expect(rect.y + rect.height).toBeLessThanOrEqual(depth + 0.001);
      }
    }
  });

  it.each(["sofa", "bed", "wardrobe", "dining_table"])("%s 外轮廓含描边精确覆盖占地", category => {
    const svg = parametricFurnitureSvg(category, 1853, 1350);
    const outline = rectangles(svg)[0];
    const stroke = +svg.match(/stroke-width="([\d.]+)"/)![1];
    expect(outline.x - stroke / 2).toBeCloseTo(0, 3);
    expect(outline.y - stroke / 2).toBeCloseTo(0, 3);
    expect(outline.x + outline.width + stroke / 2).toBeCloseTo(1853, 3);
    expect(outline.y + outline.height + stroke / 2).toBeCloseTo(1350, 3);
  });

  it("沙发变宽时扶手不跟着横向拉粗", () => {
    const narrow = rectangles(parametricFurnitureSvg("sofa", 1800, 950));
    const wide = rectangles(parametricFurnitureSvg("sofa", 3000, 950));
    expect(narrow[2].width).toBe(160);
    expect(wide[2].width).toBe(160);
    expect(wide[3].x - narrow[3].x).toBeCloseTo(1200);
  });

  it("单人和双人床重排枕头，枕头有物理尺寸上限", () => {
    const narrow = rectangles(parametricFurnitureSvg("bed", 1000, 2100, "simple"));
    const wide = rectangles(parametricFurnitureSvg("bed", 2400, 2100, "simple"));
    expect(narrow).toHaveLength(3);
    expect(wide).toHaveLength(4);
    expect(wide.slice(2).every(rect => rect.width <= 600 && rect.height <= 400)).toBe(true);
  });

  it("细节级别只增减装饰，不改变外轮廓、尺寸或坐标", () => {
    for (const category of Object.keys(BASIC_ICON_NAMES)) {
      const full = parametricFurnitureSvg(category, 1800, 950);
      const simple = parametricFurnitureSvg(category, 1800, 950, "simple");
      expect(full.split('<g stroke="#a9afab">')[0]).toBe(simple.replace('</g></svg>', ''));
    }
  });

  it("未知品类与无效尺寸不生成通用占位块", () => {
    expect(parametricFurnitureSvg("unknown", 1000, 1000)).toBe("");
    for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(parametricFurnitureIcon("bed", value, 2000)).toBe("");
    }
  });

  it("尺寸变化更新图标，位置变化无需重新编码；输出可直接解码", () => {
    const uri = parametricFurnitureIcon("sofa", 1853, 1350);
    expect(parametricFurnitureIcon("sofa", 1853, 1350)).toBe(uri);
    expect(parametricFurnitureIcon("sofa", 2400, 950)).not.toBe(uri);
    const decode = (globalThis as unknown as { atob: (value: string) => string }).atob;
    expect(decode(uri.split(",")[1])).toBe(parametricFurnitureSvg("sofa", 1853, 1350));
  });
});
