import { describe, expect, it } from "vitest";

import {
  furnitureFitScale,
  furnitureModelYawDeg,
} from "../miniprogram/pkg-design/lib/gltf/furniture-models";

describe("furnitureModelYawDeg", () => {
  it("maps layout 0° (+X) so canonical +Z faces Three +X", () => {
    expect(furnitureModelYawDeg(0)).toBe(90);
  });

  it("maps layout -90° (sofa against +Y wall) so front faces Three +Z", () => {
    // plan -Y 经 toThreePoint 翻成 Three +Z；若误用 90-ori 会得到 180°（背朝房间）
    expect(furnitureModelYawDeg(-90)).toBe(0);
  });

  it("maps layout 90° so canonical +Z faces Three -Z (plan +Y)", () => {
    expect(furnitureModelYawDeg(90)).toBe(180);
  });

  it("adds default_orientation_deg after the +Z baseline", () => {
    expect(furnitureModelYawDeg(0, 15)).toBe(105);
    expect(furnitureModelYawDeg(-90, -10)).toBe(-10);
  });
});

describe("furnitureFitScale", () => {
  it("分轴贴合：进深偏大的模型不会被 max 边均匀放大而穿墙", () => {
    // 布局足迹 2000×900；模型 bbox 宽 2、深 1.2（比足迹更深）
    const fit = furnitureFitScale(
      { x: 2, y: 1, z: 1.2 },
      { widthMm: 2000, depthMm: 900, heightMm: 800 },
      0.001,
    );
    expect(fit.x).toBeCloseTo(1, 6); // 2000*0.001/2
    expect(fit.z).toBeCloseTo(0.75, 6); // 900*0.001/1.2 —— 比均匀 max 缩放更小
    expect(fit.y).toBeCloseTo(0.8, 6);

    // 旧算法 max/max 会得到 ratio=1，进深变成 1.2 > 0.9 穿墙
    const legacyUniform = (2000 * 0.001) / 2;
    expect(1.2 * legacyUniform).toBeGreaterThan(900 * 0.001);
    expect(1.2 * fit.z).toBeCloseTo(900 * 0.001, 6);
  });
});
