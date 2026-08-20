import { describe, expect, it } from "vitest";

import {
  furnitureBlockColor,
  layoutBindingsBySlot,
} from "../miniprogram/pkg-design/lib/floorplan/layout-asset-bindings";
import type { LayoutAssetBinding } from "../miniprogram/pkg-design/lib/floorplan/layout-asset-bindings";

describe("layout 资产绑定", () => {
  it("按 slot 索引 binding，平面图不读取 plan_2d", () => {
    const bindings: LayoutAssetBinding[] = [
      {
        content_version: "v1",
        design_asset_id: "da-1",
        plan_2d: {
          byte_size: 12,
          content_hash: "hash-bed",
          content_version: "v1",
          format: "webp",
          purpose: "plan_2d",
          uri: "https://signed.example/bed.webp",
        },
        slot_id: "slot-bed",
        status: "resolved",
      },
      {
        slot_id: "slot-missing",
        status: "unresolved",
      },
    ];
    const map = layoutBindingsBySlot(bindings);
    expect(map.get("slot-bed")?.slot_id).toBe("slot-bed");
    expect(map.get("slot-missing")?.status).toBe("unresolved");
  });

  it("按家具名给出稳定色块", () => {
    expect(furnitureBlockColor("三人沙发")).toMatch(/^#/);
    expect(furnitureBlockColor("未知物件")).toBe(furnitureBlockColor("别的未知"));
  });
});
