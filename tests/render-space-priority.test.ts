import { describe, expect, it } from "vitest";

import {
  compareRenderSpaces,
  renderSpacePriority,
  thumbnailBatchProgressPercent,
} from "../miniprogram/pkg-design/lib/render-space/index";

describe("渲染空间排序", () => {
  it("客餐厅优先于卧室，卧室优先于阳台", () => {
    expect(renderSpacePriority("客餐厅")).toBeLessThan(renderSpacePriority("主卧"));
    expect(renderSpacePriority("主卧")).toBeLessThan(renderSpacePriority("阳台"));
    expect(renderSpacePriority("次卧1")).toBeLessThan(renderSpacePriority("厨房"));
  });

  it("同档按面积从大到小", () => {
    const sorted = [
      { label: "次卧", areaText: "7.8㎡" },
      { label: "客餐厅", areaText: "25.1㎡" },
      { label: "阳台", areaText: "4.3㎡" },
      { label: "主卧", areaText: "12.7㎡" },
      { label: "厨房", areaText: "4.2㎡" },
    ].sort(compareRenderSpaces);

    expect(sorted.map((item) => item.label)).toEqual([
      "客餐厅",
      "主卧",
      "次卧",
      "厨房",
      "阳台",
    ]);
  });
});

describe("缩略图批处理进度", () => {
  it("按完成数给出可见进度", () => {
    expect(thumbnailBatchProgressPercent(0, 6)).toBe(4);
    expect(thumbnailBatchProgressPercent(3, 6)).toBe(50);
    expect(thumbnailBatchProgressPercent(6, 6)).toBe(99);
  });
});
