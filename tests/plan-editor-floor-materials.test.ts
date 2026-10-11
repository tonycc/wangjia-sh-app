import { expect, it } from "vitest";
import type { Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { floorMaterialOf } from "../miniprogram/pkg-design/lib/plan-editor/core/materials";
import { regions, structuralSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
const { readFileSync } = require("node:fs") as { readFileSync: (file: string, encoding: string) => string };
it("3D 地面按空间用途区分：卫生间、阳台、厨房为浅色瓷砖，其余为浅木地板；单独换过的地面保持不变", () => {
  expect(floorMaterialOf({ type: "bathroom", floorMaterialId: "floor-wood-1" })?.id).toBe("floor-tile-1");
  expect(floorMaterialOf({ type: "balcony", floorMaterialId: "floor-wood-1" })?.id).toBe("floor-tile-1");
  expect(floorMaterialOf({ type: "kitchen", floorMaterialId: "floor-wood-1" })?.id).toBe("floor-tile-1");
  expect(floorMaterialOf({ type: "bedroom", floorMaterialId: "floor-wood-1" })?.id).toBe("floor-wood-1");
  expect(floorMaterialOf({ type: "bathroom", floorMaterialId: "floor-tile-2" })?.id).toBe("floor-tile-2");
  const d = JSON.parse(readFileSync("tests/fixtures/plan-editor-bed-head-wall.json", "utf8")) as Document, rs = regions(d);
  const floors = new Map(structuralSurfaces(d, rs).filter(s => rs.some(r => r.id === s.id)).map(s => [s.id, s.materialId]));
  for (const r of rs) expect(floors.get(r.id)).toBe(["bathroom", "balcony", "kitchen"].includes(r.room.type) ? "floor-tile-1" : "floor-wood-1");
});
