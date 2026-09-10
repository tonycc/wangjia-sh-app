import { describe, expect, it } from "vitest";
import type { FurnitureItemView, StructureLayout, StructureSnapshot } from "../miniprogram/services/api";
import { BASIC_PLAN_CATEGORIES, isBasicPlanItem, planCategory } from "../miniprogram/pkg-design/lib/floorplan/basic-plan-policy";
import { basicPlanIcon, lSofaSvg } from "../miniprogram/pkg-design/lib/floorplan/basic-plan-icons";
import { toFurnitureOverlay, toFurnitureOverlayItem } from "../miniprogram/pkg-design/lib/floorplan/plan-view";
import { toThreeFurnitureItems } from "../miniprogram/pkg-design/lib/floorplan/three-scene";
import { toEditable, toOverrideItem } from "../miniprogram/pkg-design/lib/floorplan/furniture-edit";

const item = (category: string): FurnitureItemView => ({
  slot_id: category, name: "改过的展示名", required_category: category, role: "primary",
  room_type_code: "living", x_mm: 2500, y_mm: 2500, width_mm: 1400, depth_mm: 800,
  height_mm: 800, orientation_deg: 90,
});

describe("基础平面与完整三维布局", () => {
  it.each(["dining", "living_dining"])("%s 组合桌椅复用 SVG，拖动及保存保持单体", roomType => {
    const value = { ...item("dining_set"), room_type_code: roomType, role: "central",
      group_id: "dining:fixture", name: "餐桌椅组合" };
    const points = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 6000 }, { x: 0, y: 6000 }];
    const snapshot = { rooms: [{ roomId: "r", name: "餐厅", roomContour: { curves:
      points.map((p0, i) => ({ p0, p1: points[(i + 1) % 4] })),
    } }], walls: [], openings: [], element_mesh_summary: [] } as unknown as StructureSnapshot;
    const layout = { rooms: [{ room_id: "r", room_label: "餐厅", origin_world_x: 0,
      origin_world_y: 0, items: [value] }] } as StructureLayout;
    const overlay = toFurnitureOverlay(snapshot, layout);
    expect(overlay).toHaveLength(1);
    expect(overlay[0].icon).toBe("/pkg-design/assets/furniture-cad/dining-table.svg");
    expect(toFurnitureOverlayItem(snapshot, { item: value, originX: 0, originY: 0,
      roomId: "r", roomLabel: "餐厅" })).toEqual(overlay[0]);
    const edit = toEditable(value);
    edit.xMm += 100;
    const saved = toOverrideItem(edit);
    expect(saved).toEqual({ ...value, x_mm: 2600 });
    expect(toThreeFurnitureItems(layout)).toHaveLength(1);
    expect(planCategory({ ...value, required_category: null })).toBe("dining_set");
    expect(isBasicPlanItem({ ...value, room_type_code: "bedroom" }, "卧室")).toBe(false);
  });
  it("所有基础类别都有实际素材文件，不依赖展示名称", () => {
    for (const [roomType, categories] of Object.entries(BASIC_PLAN_CATEGORIES)) {
      for (const code of categories) {
        const value = { ...item(code), room_type_code: roomType };
        expect(isBasicPlanItem(value, "")).toBe(true);
        const icon = basicPlanIcon(value).icon;
        expect(icon).not.toBe("");
        expect(icon).toMatch(/^\/pkg-design\/assets\/furniture-cad\/[a-z-]+\.svg$/);
      }
    }
  });
  it("类别优先，兼容历史名称；未知房间不推断用途", () => {
    expect(planCategory({ ...item("rug"), name: "沙发" })).toBe("rug");
    expect(planCategory({ ...item(""), name: "沙发" })).toBe("sofa");
    expect(isBasicPlanItem({ ...item("bed"), room_type_code: null }, "主卧2")).toBe(true);
    expect(isBasicPlanItem({ ...item("sofa"), room_type_code: null }, "其他")).toBe(false);
    expect(isBasicPlanItem(item("rug"), "客厅")).toBe(false);
    expect(isBasicPlanItem(item("pendant_lamp"), "客厅")).toBe(false);
  });
  it("二维子集不改变保存及三维完整集合，坐标和安装字段同步", () => {
    const all = [item("sofa"), { ...item("rug"), height_mm: 10 },
      { ...item("pendant_lamp"), mounting_mode: "ceiling", base_elevation_mm: 2300,
        placement_rule_version: "v1", support_slot_id: null }];
    const points = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 6000 }, { x: 0, y: 6000 }];
    const snapshot = { rooms: [{ roomId: "r", name: "客厅", roomContour: { curves:
      points.map((p0, i) => ({ p0, p1: points[(i + 1) % 4] })),
    } }], walls: [], openings: [], element_mesh_summary: [] } as unknown as StructureSnapshot;
    const layout = { rooms: [{ room_id: "r", room_label: "客厅", origin_world_x: 0,
      origin_world_y: 0, items: all }] } as StructureLayout;
    const before = JSON.stringify(layout);
    expect(toFurnitureOverlay(snapshot, layout).map(i => i.slotId)).toEqual(["sofa"]);
    expect(JSON.stringify(layout)).toBe(before);
    const edits = all.map(toEditable);
    edits[0].xMm += 100;
    const saved = edits.map(toOverrideItem);
    expect(saved.slice(1)).toEqual(all.slice(1));
    const three = toThreeFurnitureItems({ ...layout, rooms: [{ ...layout.rooms[0], items: saved }] });
    expect(three).toHaveLength(3);
    expect(three.find(i => i.slotId === "sofa")?.worldX).toBe(2600);
    expect(three.find(i => i.slotId === "pendant_lamp")?.baseElevationMm).toBe(2300);
  });
  it.each(["left", "right"] as const)("%s L 型以真实比例生成线稿而非方块", side => {
    const sofa = { ...item("sofa"), sofa_geometry: {
      version: "sofa-geometry-v1" as const, shape: "l_shaped" as const, chaise_side: side,
      source_ref: "fixture", revision: "1", confirmed: true as const,
      width_mm: 2800, depth_mm: 1700, height_mm: 900, main_depth_mm: 900, chaise_width_mm: 900,
      default_orientation_deg: 0,
    } };
    const svg = lSofaSvg(sofa);
    expect(svg).toContain("M0 0H2800V1700H1900V900H0Z");
    expect(svg.includes("scale(-1 1)")).toBe(side === "right");
    const uri = basicPlanIcon(sofa).icon;
    const decode = (globalThis as unknown as { atob: (value: string) => string }).atob;
    expect(decode(uri.split(",")[1])).toBe(svg);
    expect(lSofaSvg({ ...sofa, sofa_geometry: { ...sofa.sofa_geometry, chaise_width_mm: 700 } }))
      .toContain("H2100V900");
  });
});
