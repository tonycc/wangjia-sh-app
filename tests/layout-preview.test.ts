import { describe, expect, it } from "vitest";

import {
  applyRoomMaterialProfile,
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
});
