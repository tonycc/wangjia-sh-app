import { describe, expect, it, vi } from "vitest";
import {
  AI_BASE_FRAME_HEIGHT,
  AI_BASE_FRAME_WIDTH,
  recommendRoomCameraViews,
} from "../miniprogram/pkg-design/lib/plan-editor/view3d/thumbnails";
import { Plan3D } from "../miniprogram/pkg-design/lib/plan-editor/view3d/render";
import type { Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";

function makeSampleDocument(): Document {
  return {
    schemaVersion: 1,
    catalogVersion: 1,
    source: { kujialePlanId: "plan-1", structureSnapshotId: "snap-1" },
    nodes: {
      n1: { x: 0, y: 0 },
      n2: { x: 6000, y: 0 },
      n3: { x: 6000, y: 4000 },
      n4: { x: 0, y: 4000 },
    },
    walls: {
      w1: { a: "n1", b: "n2", thickness: 240, bottom: 0, top: 2800, structure: "bearing" },
      w2: { a: "n2", b: "n3", thickness: 240, bottom: 0, top: 2800, structure: "bearing" },
      w3: { a: "n3", b: "n4", thickness: 240, bottom: 0, top: 2800, structure: "bearing" },
      w4: { a: "n4", b: "n1", thickness: 240, bottom: 0, top: 2800, structure: "bearing" },
    },
    openings: {},
    rooms: {
      r1: {
        type: "living_dining",
        name: "客餐厅",
        floorMaterialId: "oak",
        wallMaterialId: null,
        floorElevation: 0,
        ceilingHeight: 2800,
        anchor: { x: 3000, y: 2000 },
      },
    },
    structuralElements: {},
    furniture: {
      f1: {
        id: "f1",
        categoryId: "sofa",
        x: 2000,
        y: 1200,
        width: 2200,
        depth: 900,
        height: 850,
        rotation: 0,
        elevation: 0,
      },
      f2: {
        id: "f2",
        categoryId: "coffee-table",
        x: 2000,
        y: 2200,
        width: 1200,
        depth: 600,
        height: 450,
        rotation: 0,
        elevation: 0,
      },
      f3: {
        id: "f3",
        categoryId: "dining-set",
        x: 4600,
        y: 2000,
        width: 1400,
        depth: 900,
        height: 750,
        rotation: 0,
        elevation: 0,
      },
    },
  } as unknown as Document;
}

describe("3:4 竖幅本地焦点机位与素模底图能力", () => {
  it("recommendRoomCameraViews 本地为 living_dining 生成看客厅与看餐厅双焦点 3:4 竖幅机位", () => {
    const doc = makeSampleDocument();
    const presets = recommendRoomCameraViews(doc);

    expect(AI_BASE_FRAME_WIDTH).toBe(960);
    expect(AI_BASE_FRAME_HEIGHT).toBe(1280);
    expect(presets).toHaveLength(2);
    expect(presets.map(p => [p.id, p.focalZone, p.label])).toEqual([
      ["r1:living", "living", "客餐厅 · 看客厅"],
      ["r1:dining", "dining", "客餐厅 · 看餐厅"],
    ]);
    for (const preset of presets) {
      expect(preset.camera.eye_height_mm).toBe(1350);
      expect(preset.camera.target_height_mm).toBe(880);
      expect(preset.camera.fov_horizontal_deg).toBeGreaterThanOrEqual(56);
      expect(preset.camera.fov_horizontal_deg).toBeLessThanOrEqual(72);
    }
  });

  it("Plan3D.extractVisibleClayCategories 提取视锥内可见素模家具中文品类并去重", () => {
    const doc = makeSampleDocument();
    const camera = recommendRoomCameraViews(doc)[0].camera;
    const fakePlan3D = Object.create(Plan3D.prototype) as {
      document: Document;
      entities: Map<string, { isRealGlb?: boolean }>;
      extractVisibleClayCategories: typeof Plan3D.prototype.extractVisibleClayCategories;
    };
    fakePlan3D.document = doc;
    fakePlan3D.entities = new Map([
      ["f1", { isRealGlb: false }],
      ["f2", { isRealGlb: false }],
      ["f3", { isRealGlb: true }],
    ]);

    const categories = fakePlan3D.extractVisibleClayCategories(camera, 0, 3 / 4, 20);
    expect(categories.length).toBeGreaterThan(0);
    expect(new Set(categories).size).toBe(categories.length);
    // f3 被标记为真实 .glb 模型，不应进入素模品类数组
    expect(categories).not.toContain("餐桌椅");
    expect(vi.isMockFunction(recommendRoomCameraViews)).toBe(false);
  });
});
