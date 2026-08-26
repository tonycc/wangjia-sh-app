import { describe, expect, it } from "vitest";

import { hasMoreFloorplanPages } from "../miniprogram/services/api";

describe("户型搜索分页", () => {
  it("首页未满 total 时仍有下一页", () => {
    expect(hasMoreFloorplanPages({ total: 3770, start: 0, num: 20 })).toBe(true);
  });

  it("最后一页后无更多", () => {
    expect(hasMoreFloorplanPages({ total: 40, start: 20, num: 20 })).toBe(false);
    expect(hasMoreFloorplanPages({ total: 15, start: 0, num: 20 })).toBe(false);
  });
});
