import { describe, expect, it } from "vitest";

import {
  FURNITURE_ICONS,
  furnitureIconStyleText,
  furniturePlanSizeMm,
} from "../miniprogram/pkg-design/lib/floorplan/furniture-icons";
import {
  numberDuplicateDisplayNames,
  toConfirmStructure,
  toFurnitureOverlay,
  toFurnitureOverlayItem,
} from "../miniprogram/pkg-design/lib/floorplan/plan-view";
import type { StructureLayout, StructureSnapshot } from "../miniprogram/services/api";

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

describe("品类俯视图与房间标注", () => {
  it("同名房间按顺序编号，单例名称不变", () => {
    expect(numberDuplicateDisplayNames(["次卧", "次卧", "主卧"])).toEqual([
      "次卧1",
      "次卧2",
      "主卧",
    ]);
  });

  it("平面图同名房间显示编号", () => {
    const structure = toConfirmStructure({
      edit_revision: 0,
      id: "snapshot-dup",
      floor_plan_snapshot_id: "floorplan-dup",
      rooms: [
        { roomId: "a", name: "次卧", roomContour: rectangle(0, 0, 4000, 4000) },
        { roomId: "b", name: "次卧", roomContour: rectangle(4000, 0, 8000, 4000) },
        { roomId: "c", name: "主卧", roomContour: rectangle(0, 4000, 4000, 8000) },
      ],
      walls: [],
      openings: [],
      element_mesh_summary: [],
    });
    expect(structure.rooms.map((room) => room.name)).toEqual(["次卧1", "次卧2", "主卧"]);
  });

  it("平面家具用品类 CAD 图标，忽略 layout 上的 plan_2d", () => {
    const snapshot = {
      edit_revision: 0,
      id: "snapshot-1",
      floor_plan_snapshot_id: "floorplan-1",
      rooms: [
        { roomId: "bedroom", name: "主卧", roomContour: rectangle(0, 0, 4000, 4000) },
      ],
      walls: [],
      openings: [],
      element_mesh_summary: [],
    } as unknown as StructureSnapshot;
    const layout = {
      rooms: [
        {
          items: [
            {
              depth_mm: 2000,
              height_mm: 450,
              name: "床",
              orientation_deg: 90,
              role: "bed",
              slot_id: "bedroom:bed:0",
              width_mm: 1800,
              x_mm: 2000,
              y_mm: 2000,
            },
            {
              depth_mm: 400,
              height_mm: 400,
              name: "未知件",
              orientation_deg: 0,
              role: "other",
              slot_id: "bedroom:unknown:0",
              width_mm: 400,
              x_mm: 500,
              y_mm: 500,
            },
          ],
          origin_world_x: 0,
          origin_world_y: 0,
          polygon: [
            [0, 0],
            [4000, 0],
            [4000, 4000],
            [0, 4000],
          ],
          room_id: "bedroom",
          room_label: "主卧",
          skipped: [],
        },
      ],
      asset_bindings: [
        {
          plan_2d: {
            byte_size: 12,
            content_hash: "hash-sku",
            content_version: "v1",
            format: "webp",
            purpose: "plan_2d",
            uri: "https://signed.example/sku-bed.webp",
          },
          slot_id: "bedroom:bed:0",
          status: "resolved",
        },
      ],
    } as unknown as StructureLayout;

    const items = toFurnitureOverlay(snapshot, layout);
    const bed = items.find((item) => item.name === "床");
    const unknown = items.find((item) => item.name === "未知件");

    expect(bed?.icon).toBe("/pkg-design/assets/furniture-cad/bed.svg");
    expect(bed?.assetClass).toBe("furniture-cad");
    expect(unknown?.icon).toBe("");
    expect(unknown?.assetClass).toBe("furniture-block");

    expect(toFurnitureOverlayItem(snapshot, {
      invalid: false,
      item: layout.rooms[0].items[0],
      originX: layout.rooms[0].origin_world_x,
      originY: layout.rooms[0].origin_world_y,
      roomId: layout.rooms[0].room_id,
    })).toEqual(bed);
  });

  it("平面家具与求解器、拖拽校验共用完全相同的占地尺寸", () => {
    expect(furniturePlanSizeMm("餐桌", 1400, 800)).toEqual({
      depthMm: 800,
      widthMm: 1400,
    });
    expect(furniturePlanSizeMm("餐桌", 2200, 1000)).toEqual({
      depthMm: 1000,
      widthMm: 2200,
    });
    expect(furniturePlanSizeMm("床", 1800, 2000)).toEqual({
      depthMm: 2000,
      widthMm: 1800,
    });
  });

  it("绑定模型比例异常时 CAD 线稿保持品类比例并对齐家具后沿", () => {
    const sofaStyle = furnitureIconStyleText("沙发", 1853, 1350, true);
    const chairStyle = furnitureIconStyleText("座椅", 700, 900, false);

    expect(sofaStyle).toContain("top: 0.000%");
    expect(sofaStyle).toContain("width: 100.000%");
    expect(sofaStyle).not.toContain("height: 100.000%");
    expect(chairStyle).toContain("left: 0.000%");
    expect(chairStyle).toContain("top: 11.111%");
  });

  it("房间标签避让床等家具真实占地", () => {
    const snapshot = {
      edit_revision: 0,
      id: "snapshot-label",
      floor_plan_snapshot_id: "floorplan-label",
      rooms: [
        { roomId: "bedroom", name: "主卧", roomContour: rectangle(0, 0, 4000, 4000) },
      ],
      walls: [],
      openings: [],
      element_mesh_summary: [],
    } as unknown as StructureSnapshot;
    const layout = {
      rooms: [
        {
          items: [
            {
              depth_mm: 2400,
              height_mm: 500,
              name: "床",
              orientation_deg: 90,
              role: "primary",
              slot_id: "bedroom:primary:0",
              width_mm: 2200,
              x_mm: 2000,
              y_mm: 2000,
            },
          ],
          origin_world_x: 0,
          origin_world_y: 0,
          polygon: [
            [0, 0],
            [4000, 0],
            [4000, 4000],
            [0, 4000],
          ],
          room_id: "bedroom",
          room_label: "主卧",
          skipped: [],
        },
      ],
    } as unknown as StructureLayout;

    const centered = toConfirmStructure(snapshot).rooms[0];
    const furnitureAware = toConfirmStructure(snapshot, undefined, layout).rooms[0];

    expect(furnitureAware.labelStyleText).not.toBe(centered.labelStyleText);
  });

  it("求解器品类都有本地 CAD SVG", () => {
    expect(Object.keys(FURNITURE_ICONS).length).toBeGreaterThan(0);
    for (const src of Object.values(FURNITURE_ICONS)) {
      expect(src).toMatch(/^\/pkg-design\/assets\/furniture-cad\/.+\.svg$/);
    }
  });
});
