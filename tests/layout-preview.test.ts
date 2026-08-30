import { describe, expect, it } from "vitest";

import {
  applyRoomMaterialProfile,
  didDisplayAllLayoutFurnitureModels,
  isCurrentLayoutFurnitureLoad,
  layoutFurnitureLoadProgressPercent,
  layoutFurniturePreparationError,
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

  it("只有全部模型成功显示时才允许关闭遮罩", () => {
    expect(didDisplayAllLayoutFurnitureModels({ failed: 0, loaded: 4, total: 4 })).toBe(true);
    expect(didDisplayAllLayoutFurnitureModels({ failed: 1, loaded: 3, total: 4 })).toBe(false);
    expect(didDisplayAllLayoutFurnitureModels({ failed: 0, loaded: 3, total: 4 })).toBe(false);
  });

  it("家具资源请求失败或没有可用模型时保留错误遮罩", () => {
    expect(layoutFurniturePreparationError({
      artifactFailures: 2,
      furnitureTotal: 6,
      modelTotal: 0,
      roomTotal: 2,
    })).toBe("家具模型资源获取失败，请重新加载");
    expect(layoutFurniturePreparationError({
      artifactFailures: 0,
      furnitureTotal: 6,
      modelTotal: 0,
      roomTotal: 2,
    })).toBe("当前方案没有返回可用的家具模型，请重新加载");
    expect(layoutFurniturePreparationError({
      artifactFailures: 0,
      furnitureTotal: 0,
      modelTotal: 0,
      roomTotal: 2,
    })).toBe("");
  });
});
