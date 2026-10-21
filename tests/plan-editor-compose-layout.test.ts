import { expect, it } from "vitest";
import { emptyDocument, type Furniture, type PlanLayoutSeed } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { normalize } from "../miniprogram/pkg-design/lib/plan-editor/core/topology";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { contains } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { composePlanLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/compose-layout";
import { EditorStore } from "../miniprogram/pkg-design/lib/plan-editor/core/store";

function twoBedrooms() {
  const d = emptyDocument("seed", "00000000-0000-4000-8000-000000000001", "种子布局");
  [[0, 0], [12000, 0], [12000, 6000], [0, 6000]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y };
    d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "partition" };
  });
  d.nodes.a = { x: 6000, y: 0 };
  d.nodes.b = { x: 6000, y: 6000 };
  d.walls.middle = { ...d.walls.w0, a: "a", b: "b" };
  d.rooms.left = { anchor: { x: 3000, y: 3000 }, name: "左", type: "bedroom", floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.rooms.right = { ...d.rooms.left, anchor: { x: 9000, y: 3000 }, name: "右" };
  const document = normalize(d, []);
  const left = regions(document).find(room => room.id === "left")!;
  const right = regions(document).find(room => room.id === "right")!;
  return { document, left, right };
}

function piece(x: number, y: number): Furniture {
  return { categoryId: "bed", presetId: "bed-1", x, y, rotation: 0, width: 1500, depth: 2000, height: 900, locked: false, origin: "auto" };
}

function seedFor(left: Furniture, right: Furniture): PlanLayoutSeed {
  return {
    schemaVersion: 1,
    catalogVersion: "1",
    generatorVersion: "1",
    furniture: { "seed-left": left, "seed-right": right, outside: piece(-10000, -10000) },
  };
}

function inRoom(furniture: Record<string, Furniture>, polygon: ReturnType<typeof regions>[number]["polygon"]) {
  return Object.values(furniture).filter(item => contains(polygon, item));
}

it("种子占用的房间保持原件，空房间由默认布局填上，房间外的种子不进入方案", () => {
  const { document, left, right } = twoBedrooms();
  const leftPiece = piece(left.room.anchor.x, left.room.anchor.y);
  const before = JSON.stringify(document);
  const seeded = composePlanLayout(document, {
    schemaVersion: 1, catalogVersion: "1", generatorVersion: "1",
    furniture: { "seed-left": leftPiece, outside: piece(-10000, -10000) },
  });
  expect(JSON.stringify(document)).toBe(before);
  expect(inRoom(seeded.document.furniture, left.polygon)).toEqual([leftPiece]);
  expect(inRoom(seeded.document.furniture, right.polygon).length).toBeGreaterThan(0);
  expect(inRoom(seeded.document.furniture, right.polygon).some(item => item.x === leftPiece.x && item.y === leftPiece.y)).toBe(false);
  expect(seeded.document.furniture.outside).toBeUndefined();
  expect(composePlanLayout(document, null).document).toEqual(defaultLayout(document).document);
});

it("重新生成和单房重置都按种子重排，未选中的房间不被另一侧种子改写", () => {
  const { document, left, right } = twoBedrooms();
  const leftPiece = piece(left.room.anchor.x, left.room.anchor.y);
  const rightPiece = piece(right.room.anchor.x, right.room.anchor.y);
  const seed = seedFor(leftPiece, rightPiece);
  const store = new EditorStore(defaultLayout(document).document);
  store.add("desk", left.room.anchor.x, left.room.anchor.y + 400, "user-desk");
  store.regenerateLayout(seed);
  expect(store.document.furniture["seed-left"]).toEqual(leftPiece);
  expect(store.document.furniture["user-desk"]).toBeUndefined();
  expect(inRoom(store.document.furniture, left.polygon)).toEqual([leftPiece]);
  expect(store.document.furniture.outside).toBeUndefined();
  const rightBefore = inRoom(store.document.furniture, right.polygon).map(item => ({ ...item }));
  store.resetRoom("left", seed);
  expect(inRoom(store.document.furniture, left.polygon)).toEqual([leftPiece]);
  expect(inRoom(store.document.furniture, right.polygon)).toEqual(rightBefore);
});
