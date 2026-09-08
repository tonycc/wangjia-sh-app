import { describe, expect, it, vi } from "vitest";
import { createScopedThreejs } from "../miniprogram/pkg-design/vendor/threejs";
import { defaultCameraFraming, foregroundOcclusionCoverage, foregroundWallCoverage, furnitureViewportProjection, isUserCameraSafe, roomDefaultRenderCamera } from "../miniprogram/pkg-design/lib/floorplan/camera-navigation";
import { placeFurnitureModel } from "../miniprogram/pkg-design/lib/gltf/furniture-models";
import type { FurnitureModelMeasurement } from "../miniprogram/pkg-design/lib/gltf/furniture-models";
import { getThreeWorldScale, toThreePoint } from "../miniprogram/pkg-design/lib/floorplan/three-scene";
import { realCameraRooms } from "./fixtures/render-camera-real-rooms";

describe("真实房间的模型构图校准", () => {
  for (const sample of realCameraRooms) {
    it(`${sample.label}：缺失家具不能撑大主体外框，校准机位仍遵守完整布局`, () => {
      expect(defaultCameraFraming(sample.previousCamera, sample.measurements).acceptable).toBe(false);
      const camera = roomDefaultRenderCamera(sample.polygon, sample.furniture,
        sample.obstacles, sample.measurements)!;
      expect(camera).not.toEqual(sample.previousCamera);
      expect(isUserCameraSafe(camera, sample.polygon, sample.furniture, sample.obstacles)).toBe(true);
      expect(defaultCameraFraming(camera, sample.measurements).acceptable).toBe(true);
      expect(foregroundWallCoverage(camera, sample.obstacles)).toBeLessThanOrEqual(0.08);
      expect(foregroundOcclusionCoverage(camera, sample.measurements, sample.obstacles)).toBeLessThanOrEqual(0.08);
    });
  }

  it("截图机位两米外的侧墙仍在主体前方，不能因超出 1.2 米被忽略", () => {
    const sample = realCameraRooms[0];
    expect(foregroundWallCoverage(sample.previousCamera, sample.obstacles)).toBeGreaterThan(0.08);
  });

  it("主卧高柜侧板计入前景遮挡，不因床大部分仍可见而忽略画面边缘", () => {
    const sample = realCameraRooms[2];
    const wallsOnly = foregroundWallCoverage(sample.previousCamera, sample.obstacles);
    const allOcclusion = foregroundOcclusionCoverage(sample.previousCamera,
      sample.measurements, sample.obstacles);
    expect(allOcclusion).toBeGreaterThan(0.3);
    expect(allOcclusion - wallsOnly).toBeGreaterThan(0.1);
  });

  it("只有柜子的空间仍以柜子为主体，不因其高度而丢失拍摄目标", () => {
    const sample = realCameraRooms[2];
    const wardrobe = sample.measurements.find((item) => item.name === "衣柜")!;
    const projected = furnitureViewportProjection(sample.previousCamera, wardrobe)!;
    expect(defaultCameraFraming(sample.previousCamera, [wardrobe]).subjectWidthRatio)
      .toBeCloseTo(projected.width / 2, 6);
  });

  it.each([0, 1800])("底高 %i 的三维外框与真实 Three.js 投影一致，包括画面左右方向", (bottom) => {
    vi.stubGlobal("wx", { getSystemInfoSync: () => ({ pixelRatio: 1 }) });
    try {
      // 使用项目实际 Three r108，而非复制投影公式的 mock。
      const three = createScopedThreejs({ width: 300, height: 400 }) as any;
      const sceneData = {
        bounds: { minX: -5000, maxX: 5000, minY: -5000, maxY: 5000, width: 10000, height: 10000 },
        contentBounds: { minX: -5000, maxX: 5000, minY: -5000, maxY: 5000, width: 10000, height: 10000 },
        walls: [], floors: [], elements: [],
      };
      const item = { worldX: 700, worldY: 800, orientationDeg: 37, widthMm: 1853,
        depthMm: 1350, heightMm: 506, baseElevationMm: bottom, name: "沙发", slotId: "sofa" };
      const model = new three.Group();
      const mesh = new three.Mesh(new three.BoxGeometry(3.51537, 0.96264, 2.56616),
        new three.MeshBasicMaterial());
      model.add(mesh);
      const placed = placeFurnitureModel(three, model, item, sceneData, 0);
      placed.updateMatrixWorld(true);
      const measured = placed.userData.furnitureMeasurement as FurnitureModelMeasurement;
      expect(measured.heightMm).toBeCloseTo(506, 6);
      expect(measured.layoutFitRatio).toBeCloseTo(0.52564, 4);
      const camera = { eyeXMm: 2800, eyeYMm: -2400, eyeHeightMm: 1400,
        targetXMm: 400, targetYMm: 700, targetHeightMm: 730, fovHorizontalDeg: 68 };
      const worldScale = getThreeWorldScale(sceneData.contentBounds);
      const eye = toThreePoint({ x: camera.eyeXMm, y: camera.eyeYMm }, sceneData.bounds, worldScale);
      const target = toThreePoint({ x: camera.targetXMm, y: camera.targetYMm }, sceneData.bounds, worldScale);
      const actualCamera = new three.PerspectiveCamera(
        2 * Math.atan(Math.tan(camera.fovHorizontalDeg * Math.PI / 360) / 0.75) * 180 / Math.PI,
        0.75, 50 * worldScale, 50000 * worldScale,
      );
      actualCamera.position.set(eye.x, camera.eyeHeightMm * worldScale, eye.z);
      actualCamera.lookAt(target.x, camera.targetHeightMm * worldScale, target.z);
      actualCamera.updateMatrixWorld(true);
      const vertices = mesh.geometry.vertices.map((point: any) =>
        point.clone().applyMatrix4(mesh.matrixWorld).project(actualCamera));
      const expected = furnitureViewportProjection(camera, measured)!;
      for (const axis of ["X", "Y"] as const) {
        const values = vertices.map((point: any) => point[axis.toLowerCase()]);
        expect(expected[`min${axis}`]).toBeCloseTo(Math.min(...values), 6);
        expect(expected[`max${axis}`]).toBeCloseTo(Math.max(...values), 6);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
