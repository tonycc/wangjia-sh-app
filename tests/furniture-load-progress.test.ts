import { describe, expect, it } from "vitest";

import {
  furnitureLoadProgressPercent,
  nextFurnitureArtifactProgressPercent,
  nextFurnitureDisplayProgress,
} from "../miniprogram/pkg-design/lib/render-space";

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

  it("异常模型计数会被限制在有效范围", () => {
    expect(
      furnitureLoadProgressPercent({ artifactDone: true, loaded: -1, total: 4 }),
    ).toBe(20);
    expect(
      furnitureLoadProgressPercent({ artifactDone: true, loaded: 8, total: 4 }),
    ).toBe(99);
  });
});

describe("设计效果页家具进度平滑", () => {
  it("artifact 等待阶段逐步前进但不超过 19%", () => {
    expect(nextFurnitureArtifactProgressPercent(0)).toBe(8);
    expect(nextFurnitureArtifactProgressPercent(8)).toBe(9);
    expect(nextFurnitureArtifactProgressPercent(18)).toBe(19);
    expect(nextFurnitureArtifactProgressPercent(19)).toBe(19);
  });

  it("模型目标每次最多前进 3%，且目标倒退时保持当前值", () => {
    expect(nextFurnitureDisplayProgress(20, 60)).toBe(23);
    expect(nextFurnitureDisplayProgress(58, 60)).toBe(60);
    expect(nextFurnitureDisplayProgress(60, 20)).toBe(60);
  });
});
