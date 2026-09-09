import { describe, expect, it } from "vitest";
import { sofaFootprint, type SofaGeometry } from "../miniprogram/pkg-design/lib/floorplan/sofa-geometry";
import { pointInPolygon } from "../miniprogram/pkg-design/lib/floorplan/geometry";
import { furnitureCorners, toEditable, toOverrideItem } from "../miniprogram/pkg-design/lib/floorplan/furniture-edit";
import { isUserCameraSafe } from "../miniprogram/pkg-design/lib/floorplan/camera-navigation";

const shape: SofaGeometry = { version: "sofa-geometry-v1", shape: "l_shaped", chaise_side: "left",
  source_ref: "fixture:sofa-review", revision: "1", confirmed: true, width_mm: 2800,
  depth_mm: 1700, height_mm: 900, main_depth_mm: 900, chaise_width_mm: 900, default_orientation_deg: 0 };

describe("L 型沙发真实轮廓", () => {
  it.each([0, 90, 180, 270])("朝向 %i 的凹口不占用", (yaw) => {
    const theta = yaw * Math.PI / 180;
    for (const side of ["left", "right"] as const) {
      const geometry = { ...shape, chaise_side: side };
      const u = side === "left" ? -700 : 700;
      const p = { x: -Math.sin(theta) * u + Math.cos(theta) * 450,
        y: Math.cos(theta) * u + Math.sin(theta) * 450 };
      const corners = furnitureCorners(0, 0, 2800, 1700, yaw, geometry);
      expect(corners).toHaveLength(6);
      expect(corners).toEqual(sofaFootprint(geometry, 0, 0, yaw));
      expect(pointInPolygon(p, corners)).toBe(false);
    }
  });
  it("编辑保存保留来源与左右形态", () => {
    const source = { slot_id: "sofa", name: "沙发", role: "primary", required_category: "sofa",
      width_mm: 2800, depth_mm: 1700, height_mm: 900, x_mm: 3000, y_mm: 3000,
      orientation_deg: 0, sofa_geometry: shape };
    expect(toOverrideItem(toEditable(source))).toEqual(source);
  });
  it("相机可站在 L 型凹口，但不能站在实体或普通矩形沙发上", () => {
    const room = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 6000 }, { x: 0, y: 6000 }];
    const camera = { eyeXMm: 3450, eyeYMm: 2300, targetXMm: 4500, targetYMm: 2300,
      fovHorizontalDeg: 65, eyeHeightMm: 1600, targetHeightMm: 1600 };
    const sofa = { xMm: 3000, yMm: 3000, widthMm: 2800, depthMm: 1700, heightMm: 900,
      areaMm2: 2800 * 1700, frontDeg: 0, name: "沙发", sofaGeometry: shape };
    expect(isUserCameraSafe(camera, room, [sofa])).toBe(true);
    expect(isUserCameraSafe(camera, room, [{ ...sofa, sofaGeometry: null }])).toBe(false);
  });
  it("薄地毯不阻止相机站位，厚物件不能借类别豁免", () => {
    const room = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 6000 }, { x: 0, y: 6000 }];
    const camera = { eyeXMm: 3000, eyeYMm: 3000, targetXMm: 4500, targetYMm: 3000, fovHorizontalDeg: 65 };
    const rug = { xMm: 3000, yMm: 3000, widthMm: 1800, depthMm: 1400, heightMm: 10,
      areaMm2: 1800 * 1400, requiredCategory: "rug" };
    expect(isUserCameraSafe(camera, room, [rug])).toBe(true);
    expect(isUserCameraSafe(camera, room, [{ ...rug, heightMm: 100 }])).toBe(false);
  });
});
