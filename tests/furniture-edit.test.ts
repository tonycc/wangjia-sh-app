import { describe, expect, it } from "vitest";

import {
  snapFurnitureAgainstWall,
  validateFurniture,
} from "../miniprogram/pkg-design/lib/floorplan/furniture-edit";
import type { EditableFurniture } from "../miniprogram/pkg-design/lib/floorplan/furniture-edit";

const rectangle = [
  { x: 0, y: 0 },
  { x: 5000, y: 0 },
  { x: 5000, y: 4000 },
  { x: 0, y: 4000 },
];

function sofa(overrides: Partial<EditableFurniture> = {}): EditableFurniture {
  return {
    slotId: "living:primary:0",
    name: "沙发",
    role: "primary",
    xMm: 2500,
    yMm: 2000,
    widthMm: 2200,
    depthMm: 900,
    heightMm: 800,
    orientationDeg: 0,
    ...overrides,
  };
}

describe("家具贴墙编辑", () => {
  it("允许家具后沿精确落在墙线上，但仍拦截真实出界", () => {
    const touching = sofa({ xMm: 450, orientationDeg: 0 });
    const outside = sofa({ xMm: 449, orientationDeg: 0 });

    expect(validateFurniture([touching], rectangle)).toEqual([]);
    expect(validateFurniture([outside], rectangle)).toEqual([
      { slotId: outside.slotId, kind: "out_of_bounds" },
    ]);
  });

  it("松手吸附同时更新中心和朝向，使后沿与最近墙零间隙", () => {
    const segmentedWall = [
      { x: 0, y: 0 },
      { x: 1200, y: 0 },
      { x: 3000, y: 0 },
      { x: 5000, y: 0 },
      { x: 5000, y: 4000 },
      { x: 0, y: 4000 },
    ];
    const item = sofa();
    const snapped = snapFurnitureAgainstWall(item, segmentedWall);

    expect(snapped).not.toBeNull();
    expect(snapped?.orientationDeg).toBeCloseTo(90, 6);
    expect(snapped?.xMm).toBeCloseTo(2500, 6);
    expect(snapped?.yMm).toBeCloseTo(item.depthMm / 2, 6);
    expect(
      validateFurniture(
        [{ ...item, ...snapped }],
        segmentedWall,
      ),
    ).toEqual([]);
  });

  it("最近墙存在门洞时跳过该墙并选择下一条合法墙", () => {
    const item = sofa();
    const snapped = snapFurnitureAgainstWall(item, rectangle, [
      {
        kind: "door",
        p0: { x: 1400, y: 0 },
        p1: { x: 3600, y: 0 },
      },
    ]);

    expect(snapped).not.toBeNull();
    expect(snapped?.orientationDeg).toBeCloseTo(-90, 6);
    expect(snapped?.xMm).toBeCloseTo(2500, 6);
    expect(snapped?.yMm).toBeCloseTo(4000 - item.depthMm / 2, 6);
  });
});
