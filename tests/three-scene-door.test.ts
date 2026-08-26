import { describe, expect, it } from "vitest";

import {
  getThreeWorldScale,
  overviewFitZoom,
  toThreeSceneData,
} from "../miniprogram/pkg-design/lib/floorplan/three-scene";

function rectangle(x0: number, y0: number, x1: number, y1: number) {
  return {
    curves: [
      { p0: { x: x0, y: y0 }, p1: { x: x1, y: y0 } },
      { p0: { x: x1, y: y0 }, p1: { x: x1, y: y1 } },
      { p0: { x: x1, y: y1 }, p1: { x: x0, y: y1 } },
      { p0: { x: x0, y: y1 }, p1: { x: x0, y: y0 } },
    ],
  };
}

describe("3D floorplan door openings", () => {
  it("按旋转后的投影包围盒适配竖屏娃娃屋", () => {
    expect(overviewFitZoom(3, 4.7, 644, 988, "dollhouse")).toBeCloseTo(1.76, 2);
    expect(overviewFitZoom(3, 4.7, 644, 988, "dollhouse")).toBeGreaterThan(1.55);
    expect(overviewFitZoom(6, 4, 644, 988, "dollhouse")).toBeLessThan(1);
    expect(overviewFitZoom(0, 4, 644, 988, "dollhouse")).toBe(1);
  });

  it("布局页鸟瞰使用接近满宽的安全框", () => {
    expect(overviewFitZoom(5.1, 4.2, 620, 872, "dollhouse")).toBeCloseTo(1.09, 1);
  });

  it("确认页使用更大的安全框填满可用画布", () => {
    const confirmZoom = overviewFitZoom(4.6, 4.3, 662, 671, "default");
    const layoutZoom = overviewFitZoom(4.6, 4.3, 662, 671, "dollhouse");

    expect(confirmZoom).toBeCloseTo(1.27, 1);
    expect(confirmZoom).toBeGreaterThan(layoutZoom);
  });

  it("3D 使用真实结构边界而不是 2D 门弧留白计算模型比例", () => {
    const scene = toThreeSceneData({
      edit_revision: 0,
      id: "snapshot-3d-fit-bounds",
      floor_plan_snapshot_id: "floorplan-3d-fit-bounds",
      rooms: [
        { roomId: "room", name: "客厅", roomContour: rectangle(0, 0, 6000, 4000) },
      ],
      walls: [],
      openings: [],
      element_mesh_summary: [],
    });

    expect(scene).not.toBeNull();
    expect(scene!.bounds.maxX - scene!.bounds.minX).toBeGreaterThan(
      scene!.contentBounds.maxX - scene!.contentBounds.minX,
    );
    expect(getThreeWorldScale(scene!.contentBounds)).toBeGreaterThan(
      getThreeWorldScale(scene!.bounds),
    );
  });

  it("projects a provider span along the vertical host wall", () => {
    const scene = toThreeSceneData({
      edit_revision: 0,
      id: "snapshot-3d-door",
      floor_plan_snapshot_id: "floorplan-3d-door",
      rooms: [
        { roomId: "left", name: "客厅", roomContour: rectangle(0, 0, 3000, 6000) },
        { roomId: "right", name: "卧室", roomContour: rectangle(3000, 0, 6000, 6000) },
      ],
      walls: [
        {
          id: "vertical-wall",
          location: { p0: { x: 3000, y: 0 }, p1: { x: 3000, y: 6000 } },
          thickness: 120,
        },
      ],
      openings: [
        {
          id: "misaligned-door",
          doorType: 1,
          // 原始洞口线横跨墙体,中点位于墙轴上,门宽应沿墙的 Y 轴。
          plan_span: [{ x: 2400, y: 3000 }, { x: 3600, y: 3000 }],
          segmentInfos: [{ hosts: ["vertical-wall"], openSide: "left" }],
        },
      ],
      element_mesh_summary: [],
    });

    const openings = scene?.walls[0].openings ?? [];
    expect(scene).not.toBeNull();
    expect(scene?.walls).toHaveLength(1);
    expect(openings).toHaveLength(1);
    expect(openings[0].t1 - openings[0].t0).toBeCloseTo(1200);
  });
});
