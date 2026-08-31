import { describe, expect, it } from "vitest";

import {
  applyRoomMaterialProfile,
  didSettleAllLayoutFurnitureModels,
  hasPartialLayoutFailures,
  isCurrentLayoutFurnitureLoad,
  layoutPartialWarning,
  layoutFurnitureLoadProgressPercent,
  layoutPartialReadOnlyWarning,
  toLayoutDecorStyle,
} from "../miniprogram/pkg-design/lib/floorplan/layout-preview";
import type { ConfirmRoom } from "../miniprogram/pkg-design/lib/floorplan/plan-view";

describe("colored plan material profile", () => {
  const room = (hueClass: string): ConfirmRoom => ({
    areaText: "10.00㎡",
    hueClass,
    id: hueClass,
    labelClass: "",
    labelStyleText: "",
    materialSrc: "",
    name: "空间",
    planStyleText: "",
    sortOrder: 0,
    typeClass: "",
  });

  it("maps API style codes to stable presentation variants", () => {
    expect(toLayoutDecorStyle("warm_wood")).toBe("warm-wood");
    expect(toLayoutDecorStyle("light_luxury")).toBe("light-luxury");
    expect(toLayoutDecorStyle("unknown")).toBe("modern-minimal");
  });

  it("leaves 2D rooms on CSS grain instead of photo textures", () => {
    const [living, bedroom, bathroom] = applyRoomMaterialProfile([
      room("room-hue-living"),
      room("room-hue-bedroom"),
      room("room-hue-bath"),
    ], "modern-minimal");

    expect(living.materialSrc).toBe("");
    expect(bedroom.materialSrc).toBe("");
    expect(bathroom.materialSrc).toBe("");
  });

  it("按资源准备和逐件模型加载生成连续进度", () => {
    expect(layoutFurnitureLoadProgressPercent({
      artifactDone: false,
      artifactsLoaded: 0,
      artifactsTotal: 4,
      modelsLoaded: 0,
      modelsTotal: 0,
    })).toBe(8);
    expect(layoutFurnitureLoadProgressPercent({
      artifactDone: false,
      artifactsLoaded: 2,
      artifactsTotal: 4,
      modelsLoaded: 0,
      modelsTotal: 0,
    })).toBe(14);
    expect(layoutFurnitureLoadProgressPercent({
      artifactDone: false,
      artifactsLoaded: 4,
      artifactsTotal: 4,
      modelsLoaded: 0,
      modelsTotal: 0,
    })).toBe(19);
    expect(layoutFurnitureLoadProgressPercent({
      artifactDone: true,
      artifactsLoaded: 4,
      artifactsTotal: 4,
      modelsLoaded: 2,
      modelsTotal: 4,
    })).toBe(60);
    expect(layoutFurnitureLoadProgressPercent({
      artifactDone: true,
      artifactsLoaded: 4,
      artifactsTotal: 4,
      modelsLoaded: 4,
      modelsTotal: 4,
    })).toBe(99);
  });

  it("没有可加载模型时直接完成", () => {
    expect(layoutFurnitureLoadProgressPercent({
      artifactDone: true,
      artifactsLoaded: 2,
      artifactsTotal: 2,
      modelsLoaded: 0,
      modelsTotal: 0,
    })).toBe(100);
  });

  it("只接受当前最终家具批次的完成事件", () => {
    expect(isCurrentLayoutFurnitureLoad({
      artifactsPending: true,
      expectedLoadKey: 12,
      expectedTotal: 4,
      loadKey: 12,
      total: 4,
    })).toBe(false);
    expect(isCurrentLayoutFurnitureLoad({
      artifactsPending: false,
      expectedLoadKey: 12,
      expectedTotal: 4,
      loadKey: 11,
      total: 4,
    })).toBe(false);
    expect(isCurrentLayoutFurnitureLoad({
      artifactsPending: false,
      expectedLoadKey: 12,
      expectedTotal: 4,
      loadKey: 12,
      total: 4,
    })).toBe(true);
  });

  it("全部候选模型完成尝试后关闭遮罩，失败项不阻断成功模型", () => {
    expect(didSettleAllLayoutFurnitureModels({ failed: 0, loaded: 4, total: 4 })).toBe(true);
    expect(didSettleAllLayoutFurnitureModels({ failed: 1, loaded: 3, total: 4 })).toBe(true);
    expect(didSettleAllLayoutFurnitureModels({ failed: 4, loaded: 0, total: 4 })).toBe(true);
    expect(didSettleAllLayoutFurnitureModels({ failed: 0, loaded: 3, total: 4 })).toBe(false);
  });

  it("部分空间无解时生成非阻断提示", () => {
    expect(hasPartialLayoutFailures(undefined)).toBe(false);
    expect(hasPartialLayoutFailures([])).toBe(false);
    expect(layoutPartialWarning(undefined)).toBe("");
    expect(layoutPartialWarning([])).toBe("");
    const oneFailure = [
      { room_id: "301", room_label: "次卧" },
    ];
    expect(hasPartialLayoutFailures(oneFailure)).toBe(true);
    expect(layoutPartialWarning(oneFailure)).toBe(
      "次卧暂未生成家具布局，已跳过；其他空间可继续预览和渲染",
    );
    expect(layoutPartialReadOnlyWarning(oneFailure)).toBe(
      "次卧暂未生成家具布局，已跳过；其他空间可继续预览和渲染；部分布局暂不支持调整家具",
    );
    expect(layoutPartialWarning([
      { room_id: "301", room_label: "次卧" },
      { room_id: "355", room_label: "次卧" },
      { room_id: "594", room_label: "厨房" },
    ])).toBe("次卧、厨房等3个空间暂未生成家具布局，已跳过；其他空间可继续预览和渲染");
  });
});
