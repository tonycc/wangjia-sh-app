import { describe, expect, it } from "vitest";

import { furnitureLoadProgressPercent } from "../miniprogram/pkg-design/lib/render-space";

describe("furnitureLoadProgressPercent", () => {
  it("artifact 未完成时给一个较小的起步进度", () => {
    expect(
      furnitureLoadProgressPercent({ artifactDone: false, loaded: 0, total: 5 }),
    ).toBe(8);
  });

  it("artifact 完成但还没有模型件数时停在 20%", () => {
    expect(
      furnitureLoadProgressPercent({ artifactDone: true, loaded: 0, total: 0 }),
    ).toBe(20);
  });

  it("按已加载模型件数从 20% 走到 99%", () => {
    expect(
      furnitureLoadProgressPercent({ artifactDone: true, loaded: 0, total: 4 }),
    ).toBe(20);
    expect(
      furnitureLoadProgressPercent({ artifactDone: true, loaded: 2, total: 4 }),
    ).toBe(60);
    expect(
      furnitureLoadProgressPercent({ artifactDone: true, loaded: 4, total: 4 }),
    ).toBe(99);
  });
});
