import { afterEach, describe, expect, it, vi } from "vitest";
import type { FurnitureItemView, StructureLayout } from "../miniprogram/services/api";
import { toEditable, toOverrideItem, furnitureRequiresWallAttachment } from "../miniprogram/pkg-design/lib/floorplan/furniture-edit";
import { toThreeFurnitureItems, getThreeWorldScale } from "../miniprogram/pkg-design/lib/floorplan/three-scene";
import { isUserCameraSafe, moveUserCamera } from "../miniprogram/pkg-design/lib/floorplan/camera-navigation";
import { buildSpaceCores } from "../miniprogram/pkg-design/lib/render-space";
import { createScopedThreejs } from "../miniprogram/pkg-design/vendor/threejs";
import { placeFurnitureModel, type FurnitureModelMeasurement } from "../miniprogram/pkg-design/lib/gltf/furniture-models";

const item: FurnitureItemView = {
  slot_id: "lamp", name: "壁灯", role: "fixture", x_mm: 1000, y_mm: 2000,
  width_mm: 400, depth_mm: 300, height_mm: 250, orientation_deg: 90,
  required_category: "wall_lamp", room_type_code: "living_room", zone_id: "zone",
  zone_type_code: "living", spatial_context_hash: "context", mounting_mode: "wall",
  base_elevation_mm: 1800, support_slot_id: null, placement_profile: "wall_mounted",
  placement_rule_version: "v1", group_id: null, parent_slot_id: null,
  seat_index: null, dining_rule_version: null,
};
const layout: StructureLayout = {
  structure_snapshot_id: "snapshot", structure_hash: "structure", schema_version: 1,
  solver_type: "test", catalog_version: 1, ruleset_version: 40, layout_revision: 3,
  override_stale: false,
  rooms: [{ room_id: "room", room_label: "客厅", origin_world_x: 0, origin_world_y: 0,
    polygon: [[0, 0], [6000, 0], [6000, 5000], [0, 5000]], items: [item],
    actual_coverage: 0.1, target_coverage: 0.2 }],
};

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); });

describe("统一布局小程序消费", () => {
  it("安装合同控制吸附，吊灯和台面设备不能因 fixture 角色被吸到墙边", () => {
    expect(furnitureRequiresWallAttachment(toEditable(item))).toBe(true);
    for (const mode of ["ceiling", "tabletop"]) {
      expect(furnitureRequiresWallAttachment(toEditable({ ...item, mounting_mode: mode }))).toBe(false);
    }
  });
  it("编辑只改变几何，保留所有空间、安装及未知类别值", () => {
    const original = { ...item, required_category: "future_category" };
    const edited = toEditable(original);
    edited.xMm += 100;
    expect(toOverrideItem(edited)).toEqual({ ...original, x_mm: 1100 });
    expect(original.x_mm).toBe(1000);
  });

  it("独立餐椅关系与零号座位往返不丢失", () => {
    const chair = { ...item, required_category: "dining_chair", group_id: "group",
      parent_slot_id: "table", seat_index: 0, dining_rule_version: "dining-v1" };
    expect(toOverrideItem(toEditable(chair))).toEqual(chair);
  });

  it("布局和相机输入使用相同底高，旧值缺失时按地面处理", () => {
    expect(toThreeFurnitureItems(layout)[0].baseElevationMm).toBe(1800);
    expect(buildSpaceCores(layout)[0].furniturePoints[0].baseElevationMm).toBe(1800);
    const oldLayout = { ...layout, rooms: [{ ...layout.rooms[0], items: [{ ...item, base_elevation_mm: null }] }] };
    expect(toThreeFurnitureItems(oldLayout)[0].baseElevationMm).toBe(0);
    expect(buildSpaceCores(oldLayout)[0].furniturePoints[0].baseElevationMm).toBe(0);
  });

  it.each([0, 900, 1800, 2400])("真实 Three 模型底面与合同底高 %i 毫米一致", (bottom) => {
    vi.stubGlobal("wx", { getSystemInfoSync: () => ({ pixelRatio: 1 }) });
    const three = createScopedThreejs({ width: 300, height: 400 }) as any;
    const bounds = { minX: 0, minY: 0, maxX: 6000, maxY: 5000, width: 6000, height: 5000 };
    const scene = { bounds, contentBounds: bounds, walls: [], floors: [], elements: [] };
    const model = new three.Group();
    model.add(new three.Mesh(new three.BoxGeometry(0.4, 0.25, 0.3), new three.MeshBasicMaterial()));
    const placed = placeFurnitureModel(three, model,
      { ...toThreeFurnitureItems(layout)[0], baseElevationMm: bottom }, scene, 0);
    placed.updateMatrixWorld(true);
    const actual = new three.Box3().setFromObject(placed);
    expect(actual.min.y / getThreeWorldScale(bounds)).toBeCloseTo(bottom, 5);
    expect((placed.userData.furnitureMeasurement as FurnitureModelMeasurement).baseElevationMm).toBe(bottom);
  });

  it("吊灯不占地面站位，低悬物仍阻挡站位和视线", () => {
    const polygon = layout.rooms[0].polygon!.map(([x, y]) => ({ x, y }));
    const camera = { eyeXMm: 1000, eyeYMm: 2500, eyeHeightMm: 1400,
      targetXMm: 5000, targetYMm: 2500, targetHeightMm: 1000, fovHorizontalDeg: 60 };
    const lamp = { xMm: 1000, yMm: 2500, widthMm: 600, depthMm: 600,
      heightMm: 300, baseElevationMm: 2300, areaMm2: 360000 };
    expect(isUserCameraSafe(camera, polygon, [lamp])).toBe(true);
    expect(isUserCameraSafe(camera, polygon, [{ ...lamp, baseElevationMm: 1200 }])).toBe(false);
    expect(isUserCameraSafe(camera, polygon, [{ ...lamp, xMm: 3000, baseElevationMm: 1100 }])).toBe(false);
    expect(moveUserCamera(camera, "forward", 500, polygon, [lamp]).movedMm).toBe(500);
  });

  it("实际保存方法发送同次布局的版本，409 触发刷新而非静默重试", async () => {
    let page: any;
    vi.stubGlobal("Page", (value: any) => { page = value; });
    vi.stubGlobal("wx", { getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }), showToast: vi.fn() });
    const api = await import("../miniprogram/services/api");
    const save = vi.spyOn(api, "saveLayoutOverride").mockRejectedValue(new api.ApiError("changed", 409));
    await import("../miniprogram/pkg-design/layout-confirm/index");
    const context = { ...page, layoutData: layout, layoutRevision: 3, layoutEditGeneration: 1,
      pageAlive: true, editRoomsState: [{ roomId: "room", items: [toEditable(item)] }],
      layoutDirtyItems: new Map([["room", new Set([item.slot_id])]]),
      loadGeometricPreview: vi.fn() };
    expect(await page.saveLayoutOnce.call(context, "snapshot")).toBe(false);
    expect(save).toHaveBeenCalledWith("snapshot", { expected_revision: 3,
      expected_ruleset_version: 40, expected_structure_hash: "structure",
      rooms: [{ room_id: "room", items: [item] }] });
    expect(context.loadGeometricPreview).toHaveBeenCalledWith("snapshot");
    expect(save).toHaveBeenCalledTimes(1);
    // 同一实际方法成功后采用新版本；隐藏页面不触发界面副作用。
    save.mockResolvedValue({ ...layout, layout_revision: 4 });
    const success = { ...context, pageAlive: false, layoutEditGeneration: 2 };
    save.mockImplementationOnce(async () => {
      success.layoutEditGeneration += 1;
      return { ...layout, layout_revision: 4 };
    });
    expect(await page.saveLayoutOnce.call(success, "snapshot")).toBe(true);
    expect(success.layoutRevision).toBe(4);
    expect(success.layoutData.ruleset_version).toBe(40);
    const count = save.mock.calls.length;
    expect(await page.saveLayoutOnce.call({ ...success, layoutData: null }, "snapshot")).toBe(false);
    expect(save).toHaveBeenCalledTimes(count);
  });
});
