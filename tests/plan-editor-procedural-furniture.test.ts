// @ts-expect-error 测试在 Node 运行，生产小程序不注入 Node 类型。
import { readFileSync } from "node:fs";
import { catalogData, furnitureStyles, isWallMounted } from "@tonycc/plan-editor";
import { createScopedThreejs } from "threejs-miniprogram";
import { describe, expect, it, vi } from "vitest";
import { importStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/import";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { emptyDocument, type Document, type Furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { furnitureSurfaces, regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { OPEN_SHOWER_PRESET } from "../miniprogram/pkg-design/lib/plan-editor/core/shower";
import { ProceduralFurniture, placeFurniture } from "../miniprogram/pkg-design/lib/plan-editor/view3d/procedural-furniture";
import { Plan3D } from "../miniprogram/pkg-design/lib/plan-editor/view3d/render";
import manifest from "./fixtures/plan-editor-real-samples.manifest.json";

vi.mock("../miniprogram/pkg-design/vendor/threejs", async () => {
  const { createScopedThreejs } = await import("threejs-miniprogram");
  return { createScopedThreejs: () => ({ ...createScopedThreejs({}), WebGLRenderer: class {
    setPixelRatio() {} setSize() {} setClearColor() {} render() {} dispose() {}
  } }) };
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const t = createScopedThreejs({}) as Any;

// 按实测最多约 6 万面留出余量，防止家具模型在无意间变重。
const MAX_TRIANGLES = 70000;

function room(): Document {
  const d = emptyDocument("procedural", "00000000-0000-4000-8000-000000000001", "精细家具");
  [[0, 0], [8000, 0], [8000, 6000], [0, 6000]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y };
    d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "partition" };
  });
  d.rooms.r = { anchor: { x: 4000, y: 3000 }, name: "客厅", type: "living", floorMaterialId: "floor-tile-1", floorElevation: 0, ceilingHeight: 2800 };
  return d;
}
const meshes = (group: Any): Any[] => { const list: Any[] = []; group.traverse((o: Any) => { if (o.isMesh) list.push(o); }); return list; };
const triangles = (group: Any) => meshes(group).reduce((n, m) => n + m.geometry.index.count / 3, 0);
function boxOf(group: Any) { group.updateMatrixWorld(true); return new t.Box3().setFromObject(group); }
const style = (key: string, x: number, y: number, rotation: number): Furniture => {
  const s = furnitureStyles.find(v => v.key === key)!;
  return { ...furniture(s.categoryId as Any, [s.width, s.depth, s.height], x, y, rotation), presetId: `style:${key}` };
};

describe("精细家具", () => {
  it("全部品类和款式都能在 r108 建模，法线、颜色与索引完整", () => {
    const d = room(), sizes = Object.entries(catalogData.categories as Any) as [string, Any][];
    for (const [c, v] of sizes) if (c !== "opening") d.furniture[c] = { ...furniture(c as Any, v.sizes[0], 4000, 3000, 0), ...(isWallMounted({ categoryId: c } as Any) ? { elevation: 1200 } : {}) };
    for (const s of furnitureStyles) d.furniture[s.key] = style(s.key, 4000, 3000, 0);
    const warn = vi.spyOn(console, "warn"), models = new ProceduralFurniture(t).update(d, regions(d));
    expect([...models.keys()].sort()).toEqual(Object.keys(d.furniture).sort());
    expect(warn).not.toHaveBeenCalled();
    for (const { template } of models.values()) for (const { geometry } of meshes(template)) {
      const { position, normal, color } = geometry.attributes;
      expect(normal.count).toBe(position.count); expect(color.count).toBe(position.count);
      expect(Math.max(...geometry.index.array)).toBeLessThan(position.count);
    }
    warn.mockRestore();
  });

  it("各个朝向的占地与方块一致，转角沙发不镜像", () => {
    const d = room(), rs = regions(d);
    for (const rotation of [0, 90, 180, 270]) {
      const f = furniture("wardrobe", [1800, 600, 2300], 3000, 2500, rotation);
      const models = new ProceduralFurniture(t).update({ ...d, furniture: { f } }, rs), box = boxOf(placeFurniture(models.get("f")!, f, 100));
      const points = furnitureSurfaces({ ...d, furniture: { f } }, rs).flatMap(s => s.polygon.flat(2)), xs = points.map(p => p[0]), ys = points.map(p => p[1]);
      const expected = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      [box.min.x, box.max.x, -box.max.z, -box.min.z].forEach((v, i) => expect(Math.abs(v - expected[i]), `${rotation}`).toBeLessThan(40));
      expect(box.min.y).toBeGreaterThan(90); expect(Math.abs(box.max.y - 2400)).toBeLessThan(40);
    }
    // 平面图的贵妃位在局部右侧伸向正面，对应场景的 x>0、z<0。
    const sofa = style("sofa-corner", 3000, 2500, 0), model = new ProceduralFurniture(t).update({ ...d, furniture: { sofa } }, rs).get("sofa")!;
    const front = { left: 0, right: 0 };
    for (const m of meshes(model.template)) { const a = m.geometry.attributes.position.array; for (let i = 0; i < a.length; i += 3) if (a[i + 2] < -sofa.depth * 0.3) front[a[i] < 0 ? "left" : "right"]++; }
    expect(front.left).toBe(0); expect(front.right).toBeGreaterThan(0);
  });

  it("移动不重建，改尺寸才重建；失败的家具退回方块", () => {
    const d = room(); d.furniture.a = furniture("sofa", [2400, 950, 850], 3000, 2000, 0); d.furniture.b = furniture("bed", [1800, 2000, 900], 6000, 3000, 0);
    const scene = new Plan3D({}, 400, 600, 1) as Any, warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    scene.update(d);
    expect(scene.modelGroup.children).toHaveLength(2); expect(scene.furniture.children).toHaveLength(0);
    const geometry = meshes(scene.entities.get("a").group)[0].geometry;
    scene.update({ ...d, furniture: { ...d.furniture, a: { ...d.furniture.a, x: 3300 } } });
    expect(meshes(scene.entities.get("a").group)[0].geometry).toBe(geometry);
    scene.update({ ...d, furniture: { ...d.furniture, a: { ...d.furniture.a, width: 2000 } } }, "b");
    expect(meshes(scene.entities.get("a").group)[0].geometry).not.toBe(geometry);
    scene.update(d); // 取消选中后共享材质不受影响
    expect(meshes(scene.entities.get("b").group)[0].material.emissive.getHex()).toBe(0);

    const build = scene.procedural.build;
    scene.procedural.build = (item: Any, options: Any) => { if (item.id === "b") throw new Error("坏模型"); return build(item, options); };
    scene.update({ ...d, furniture: { ...d.furniture, b: { ...d.furniture.b, width: 1500 } } });
    expect(scene.modelGroup.children).toHaveLength(1); expect(scene.furniture.children).toHaveLength(1); expect(warn).toHaveBeenCalledOnce();
    scene.dispose(); warn.mockRestore();
  });

  it("相同的家具不会退回实例化方块，开放淋浴区保留地面示意", () => {
    const d = room();
    d.furniture.a = furniture("nightstand", [500, 450, 500], 2000, 2000, 0); d.furniture.b = furniture("nightstand", [500, 450, 500], 4000, 2000, 90);
    d.furniture.s = { ...furniture("shower", [900, 900, 2000], 6000, 3000, 0), presetId: OPEN_SHOWER_PRESET };
    const scene = new Plan3D({}, 400, 600, 1) as Any; scene.update(d);
    expect(scene.modelGroup.children).toHaveLength(2); expect(scene.furniture.children).toHaveLength(1); scene.dispose();
  });

  it("水槽靠墙时带吊柜，背后是窗或没有墙时不带", () => {
    const d = room(), top = (doc: Document) => boxOf(new ProceduralFurniture(t).update(doc, regions(doc)).get("s")!.template).max.y;
    d.furniture.s = furniture("sink", [800, 600, 850], 3000, 400, 0);
    expect(top(d)).toBeGreaterThan(2000);
    expect(top({ ...d, furniture: { s: { ...d.furniture.s, y: 3000 } } })).toBeLessThan(1500);
    expect(top({ ...d, openings: { o: { wallId: "w0", offset: 3000, width: 1500, sill: 900, head: 2200, kind: "window" } } })).toBeLessThan(1500);
  });

  it.each([0, 90, 180, 270])("朝向 %i°：点电视选中电视柜，电视旁和下方的墙面仍可换材质", rotation => {
    const d = room(), at = { 0: [3000, 300], 90: [7700, 3000], 180: [3000, 5700], 270: [300, 3000] }[rotation]!;
    d.furniture.tv = furniture("tv-cabinet", [1800, 400, 450], at[0], at[1], rotation);
    const scene = new Plan3D({}, 400, 600, 1) as Any; scene.update(d);
    // 从正面 2.5 米外水平看向墙面，along 为沿面宽的偏移。
    const angle = rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
    const look = (along: number, height: number) => {
      scene.ray = () => ({ origin: { x: at[0] + along * cos - 2500 * sin, y: height, z: at[1] + along * sin + 2500 * cos }, direction: { x: sin, y: 0, z: -cos } });
      return { wall: scene.pickWall(0, 0)?.roomId ?? null, item: scene.pick(0, 0) };
    };
    expect(look(0, 1300)).toEqual({ wall: null, item: "tv" });
    expect(look(1500, 1300)).toEqual({ wall: "r", item: null });
    expect(look(0, 2400)).toEqual({ wall: "r", item: null });
    scene.dispose();
  });

  it("真实户型的面数和网格数在上限内", () => {
    const rows = manifest.samples.map(({ id, file }) => {
      const raw = JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), "utf8"));
      const source: Document = raw.schemaVersion === 1 && raw.nodes ? raw : importStructure(raw.structure_snapshot ?? raw, id, id).document;
      const d = defaultLayout({ ...source, furniture: {} }).document;
      const models = [...new ProceduralFurniture(t).update(d, regions(d)).values()];
      return { 面: models.reduce((n, m) => n + triangles(m.template), 0), 网格: models.reduce((n, m) => n + meshes(m.template).length, 0) };
    });
    expect(Math.max(...rows.map(r => r.面))).toBeLessThan(MAX_TRIANGLES);
    expect(Math.max(...rows.map(r => r.网格))).toBeLessThan(60);
  }, 30000);
});
