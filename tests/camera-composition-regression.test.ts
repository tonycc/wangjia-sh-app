import { describe, expect, it } from "vitest";
import { cameraCompositionAssessment, defaultCameraFraming, foregroundWallCoverage, furnitureViewportProjection, roomDefaultRenderCamera } from "../miniprogram/pkg-design/lib/floorplan/camera-navigation";

const polygon = [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 8000 }, { x: 0, y: 8000 }];
const sofa = { name: "三人沙发", xMm: 9000, yMm: 6000, widthMm: 2400, depthMm: 900,
  heightMm: 900, frontDeg: 180, areaMm2: 2160000 };
const items = [sofa,
  { name: "茶几", xMm: 7500, yMm: 6000, widthMm: 1000, depthMm: 600, heightMm: 450, frontDeg: 180, areaMm2: 600000 },
  { name: "餐桌", xMm: 1800, yMm: 1600, widthMm: 1600, depthMm: 800, heightMm: 800, frontDeg: 0, areaMm2: 1280000 },
  { name: "餐边柜", xMm: 1000, yMm: 5000, widthMm: 1600, depthMm: 500, heightMm: 1200, frontDeg: 0, areaMm2: 800000 },
];
const walls = [{ bottomMm: 0, topMm: 2800, points: [
  { x: 9800, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 8000 }, { x: 9800, y: 8000 },
] }];

describe("大空间单主体构图", () => {
  it("远处餐区不会把相机拉回整屋远景，沙发占据画面中心的足够宽度", () => {
    const camera = roomDefaultRenderCamera(polygon, items, walls)!;
    const projected = furnitureViewportProjection(camera, sofa)!;
    expect(projected.fullyVisible).toBe(true);
    expect(Math.abs(projected.centerX)).toBeLessThanOrEqual(0.2);
    expect(projected.width / 2).toBeGreaterThanOrEqual(0.6);
    expect(foregroundWallCoverage(camera, walls)).toBeLessThanOrEqual(0.1);
  });
});


describe("主体突出程度", () => {
  it("画面里看得到小沙发，但主体太小的远景不能被判为合格默认构图", () => {
    const far = { eyeXMm: 1500, eyeYMm: 3000, eyeHeightMm: 1400,
      targetXMm: sofa.xMm, targetYMm: sofa.yMm, targetHeightMm: 900, fovHorizontalDeg: 60 };
    expect(furnitureViewportProjection(far, sofa)?.fullyVisible).toBe(true);
    expect(defaultCameraFraming(far, items).acceptable).toBe(false);
    expect(defaultCameraFraming(far, items).subjectWidthRatio).toBeLessThan(0.6);
  });

  it("软评价将主体过小与安全可用分开，并记录顶地留白", () => {
    const far = { eyeXMm: 1500, eyeYMm: 3000, eyeHeightMm: 1400,
      targetXMm: sofa.xMm, targetYMm: sofa.yMm, targetHeightMm: 900, fovHorizontalDeg: 60 };
    const assessment = cameraCompositionAssessment(far, items);
    expect(assessment.acceptable).toBe(false);
    expect(assessment.reasons).toContain("subject_too_small");
    expect(assessment.topSpaceRatio).toBeGreaterThanOrEqual(0);
    expect(assessment.floorSpaceRatio).toBeGreaterThanOrEqual(0);
  });

  it("边缘次要家具裁切单独记录，不改变主体身份", () => {
    const camera = { eyeXMm: 0, eyeYMm: 0, eyeHeightMm: 1400,
      targetXMm: 0, targetYMm: 3000, targetHeightMm: 850, fovHorizontalDeg: 60 };
    const centeredSofa = { ...sofa, xMm: 0, yMm: 3000, frontDeg: -90 };
    const edgeTable = { name: "餐桌", xMm: 2740, yMm: 5000, widthMm: 800,
      depthMm: 1200, heightMm: 800, frontDeg: 0, areaMm2: 960000 };
    expect(furnitureViewportProjection(camera, edgeTable)?.fullyVisible).toBe(false);
    const assessment = cameraCompositionAssessment(camera, [centeredSofa, edgeTable]);
    expect(assessment.secondaryCropRatio).toBe(1);
    expect(assessment.reasons).toContain("secondary_furniture_cropped");
  });
});
