import { describe, it, expect } from "vitest";
import { emptyDocument, type Document, type Furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout, catalog } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { regions, furnitureSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { circulation } from "../miniprogram/pkg-design/lib/plan-editor/core/circulation";
import { footprint, usage, mainRegions, doorZones } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
import { wallCandidates, furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { isWallMounted } from "../miniprogram/pkg-design/lib/plan-editor/core/floor-items";
import { optionalFurniture } from "../miniprogram/pkg-design/lib/plan-editor/core/optional-layout";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
import { area, difference, intersection, dot, sub, normal } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
function room(type = "living_dining", width = 8000, depth = 6000): Document {
  const d = emptyDocument("layout-regression", "00000000-0000-4000-8000-000000000001", "布局回归");
  [[0, 0], [width, 0], [width, depth], [0, depth]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y }; d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "unknown" };
  });
  d.rooms.r = { type, name: "测试房间", anchor: { x: width / 2, y: depth / 2 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.openings.d = { wallId: "w0", offset: 1100, width: 900, kind: "opening", sill: 0, head: 2100 };
  return d;
}
function item(categoryId: string, x: number, y: number, width: number, depth: number): Furniture {
  return { categoryId, x, y, width, depth, height: 900, rotation: 0, origin: "user", locked: false, presetId: `${categoryId}-1` };
}
describe("M2 默认功能组布局", () => {
  it("常规客餐厅有完整四座餐区和对向会客组，通行通过", () => {
    const input = room(), result = defaultLayout(input), fs = Object.values(result.document.furniture);
    expect(result.results[0].grade).toBe("完整");
    const core = ["coffee-table", "dining-set", "sofa", "tv-cabinet"];
    expect(fs.map(f => f.categoryId)).toEqual(expect.arrayContaining(core));
    expect(fs.filter(f => core.includes(f.categoryId))).toHaveLength(4);
    const sofa = fs.find(f => f.categoryId === "sofa")!, tv = fs.find(f => f.categoryId === "tv-cabinet")!, coffee = fs.find(f => f.categoryId === "coffee-table")!;
    const u = { x: Math.cos(sofa.rotation * Math.PI / 180), y: Math.sin(sofa.rotation * Math.PI / 180) }, v = normal(u);
    expect(Math.abs(dot(sub(tv, sofa), u))).toBeLessThan(.01);
    expect(Math.abs(dot(sub(coffee, sofa), u))).toBeLessThan(.01);
    expect(dot(sub(tv, coffee), v)).toBeGreaterThan(0);
    expect((tv.rotation - sofa.rotation + 360) % 360).toBe(180);
    expect(placementProblems(result.document, regions(result.document))).toEqual([]);
    expect(result).toEqual(defaultLayout(input)); expect(input.furniture).toEqual({});
  });
  it("标准卧室床头靠墙、两侧留空且衣柜可达", () => {
    const result = defaultLayout(room("bedroom", 4000, 4500));
    expect(result.results[0].grade).not.toBe("需调整");
    const fs = Object.values(result.document.furniture), r = regions(result.document)[0];
    expect(fs.map(f => f.categoryId)).toEqual(expect.arrayContaining(["bed", "wardrobe"]));
    for (const f of fs) for (const zone of usage(f)) {
      expect(area(difference(zone, r.polygon))).toBeLessThanOrEqual(1);
      for (const other of fs.filter(o => o !== f)) expect(area(intersection(zone, footprint(other)))).toBeLessThanOrEqual(1);
    }
  });
  it("小房间只降标准档，不缩床长或宣称核心齐全", () => {
    const result = defaultLayout(room("bedroom", 2100, 2400));
    expect(result.results[0].grade).toBe("需调整");
    expect(result.results[0].reasons.length).toBeGreaterThan(0);
    for (const f of Object.values(result.document.furniture)) expect(catalog.categories[f.categoryId].sizes.some(s => s[0] === f.width && s[1] === f.depth)).toBe(true);
  });
  it("旧方案和手动家具逐字段保留，重复运行不覆盖或增加家具", () => {
    const d = room(); d.furniture["auto-r-0"] = item("sofa", 3333, 2222, 1999, 999);
    const before = JSON.stringify(d), result = defaultLayout(d);
    expect(JSON.stringify(d)).toBe(before); expect(result.document.furniture).toEqual(d.furniture);
    const fresh = defaultLayout(room()).document; expect(defaultLayout(fresh).document).toEqual(fresh);
  });
  it("高家具候选避窗、虚拟墙不生成靠墙候选，每档都保留预算", () => {
    const d = room("bedroom"); d.openings.window = { wallId: "w2", offset: 4000, width: 7800, sill: 900, head: 2200, kind: "window" };
    d.walls.w1.structure = "virtual";
    const candidates = wallCandidates(d, regions(d)[0], "wardrobe");
    expect(candidates.every(c => c.wallId !== "w1" && c.wallId !== "w2")).toBe(true);
    expect(new Set(candidates.map(c => c.tier)).size).toBe(3); expect(candidates.length).toBeLessThanOrEqual(40);
  });
  it("两门之间只有窄于 800mm 的绕行口时不通过，即使家具不挡门", () => {
    const d = room("living", 6000, 6000); d.openings.d.offset = 3000;
    d.openings.other = { ...d.openings.d, wallId: "w2" };
    const r = regions(d)[0], barrier = item("wardrobe", 3000, 3000, 4700, 600);
    expect(doorZones(d).every(z => area(intersection(z, footprint(barrier))) === 0)).toBe(true);
    expect(circulation(d, r, [barrier]).reasons).toContain("房门或开放分区之间未找到连续 800 mm 通道");
    expect(circulation(d, r, []).passed).toBe(true);
  });
  it("800mm 通道检查包含洞口自身净宽", () => {
    const d = room("living", 6000, 6000); d.openings.d.width = 700;
    d.openings.other = { ...d.openings.d, wallId: "w2", offset: 3000, width: 900 };
    expect(circulation(d, regions(d)[0], []).reasons).toContain("原有门洞净宽不足 800 mm，需核对结构尺寸");
  });
  it("无入口不能被报告为通行通过，未知用途不自动放家具", () => {
    const d = room("unknown"); expect(defaultLayout(d).document.furniture).toEqual({});
    delete d.openings.d; d.rooms.r.type = "bedroom";
    expect(defaultLayout(d).results[0].grade).toBe("需调整");
  });
  it("所有搜索与网格都遵守次数上限，主区域不取整个 L 形外包框", () => {
    const d = room("bedroom"); d.nodes.n2 = { x: 8000, y: 3000 }; d.nodes.n3 = { x: 4000, y: 3000 };
    d.nodes.n4 = { x: 4000, y: 6000 }; d.nodes.n5 = { x: 0, y: 6000 };
    d.walls.w3.b = "n4"; d.walls.w4 = { ...d.walls.w0, a: "n4", b: "n5" }; d.walls.w5 = { ...d.walls.w0, a: "n5", b: "n0" }; d.rooms.r.anchor = { x: 2000, y: 2000 };
    const r = regions(d)[0], parts = mainRegions(d, r, doorZones(d));
    expect(parts.length).toBeGreaterThan(0); expect(parts.length).toBeLessThanOrEqual(3);
    expect(parts[0].width * parts[0].depth).toBeLessThan(area(r.polygon));
    const result = defaultLayout(d); for (const entry of result.results) { expect(entry.checks).toBeLessThanOrEqual(5000); expect(entry.combinations).toBeLessThanOrEqual(16); expect(entry.circulation.cells).toBeLessThanOrEqual(20000); }
  });
  it("全部组合通路未通过时仍保留最佳家具组，不把空房当作更优解", () => {
    const d = room(); delete d.openings.d;
    const result = defaultLayout(d);
    expect(Object.values(result.document.furniture).filter(f => !isWallMounted(f))).toHaveLength(4);
    expect(result.results[0].grade).toBe("需调整");
    expect(result.results[0].reasons).toContain("未识别可验证的房间入口");
  });
  it("虚拟边界相邻房间不会把单房间通行冒充跨区通过", () => {
    const d = room("living"); d.walls.w2.structure = "virtual";
    const result = circulation(d, regions(d)[0], []);
    expect(result.passed).toBe(false);
    expect(result.reasons).toContain("虚拟分区未连接两个有效房间，请检查户型结构");
  });
  it("四座餐组的 3D 投影包含桌和四把椅子且不超出整组占地", () => {
    const d = room("dining"); d.furniture.set = item("dining-set", 3000, 3000, 1600, 1800);
    const surfaces = furnitureSurfaces(d);
    expect(surfaces.length).toBeGreaterThanOrEqual(9);
    for (const surface of surfaces) expect(area(difference(surface.polygon, footprint(d.furniture.set)))).toBeLessThanOrEqual(1);
  });
});
it("没有实体墙时仍尝试主区域独立摆放，结构入口缺失保留需调整提示",()=>{
  const d=room("study",6000,6000);for(const w of Object.values(d.walls)){w.structure="virtual";w.thickness=0;}delete d.openings.d;
  const result=defaultLayout(d);expect(Object.values(result.document.furniture).some(f=>f.categoryId==="desk")).toBe(true);
  expect(result.results[0].grade).toBe("需调整");expect(placementProblems(result.document,regions(result.document))).toEqual([]);
});

it("客餐厅有餐桌候选时不能为茶几丢掉餐桌", () => {
  // 偏紧客餐厅：有餐桌候选时即使茶几放不下，也不能回退成无餐桌会客组。
  const input = room("living_dining", 6200, 4800);
  const result = defaultLayout(input);
  const cats = Object.values(result.document.furniture).map(f => f.categoryId);
  expect(cats).toContain("dining-set");
  expect(cats).toEqual(expect.arrayContaining(["sofa", "tv-cabinet"]));
});

it("约 10㎡ 起卧室 optional 会尝试书桌，过小卧室不注入", () => {
  const mid = room("bedroom", 4000, 3000); // ~10.6㎡ 净面积
  const r = regions(mid)[0];
  const base = [furniture("bed", [1500, 2000, 900], 2000, 1500, 0), furniture("wardrobe", [1800, 600, 2200], 800, 2700, 180)];
  expect(area(r.polygon)).toBeGreaterThanOrEqual(10e6);
  expect(optionalFurniture(mid, r, base, () => true, () => true).some(f => f.categoryId === "desk")).toBe(true);
  const small = room("bedroom", 2800, 2700);
  const sr = regions(small)[0];
  expect(area(sr.polygon)).toBeLessThan(10e6);
  expect(optionalFurniture(small, sr, base, () => true, () => true).some(f => f.categoryId === "desk")).toBe(false);
});

it("约 1.8㎡ 洗衣阳台不为补件绕过标准尺寸、门区和使用面", () => {
  const d = room("balcony", 1500, 1200);
  d.rooms.r.name = "洗衣房";
  d.openings.d = { wallId: "w0", offset: 750, width: 600, kind: "opening", sill: 0, head: 2100 };
  for (const w of Object.values(d.walls)) w.thickness = 120;
  const result = defaultLayout(d);
  expect(Object.values(result.document.furniture).some(f => f.categoryId === "washing-machine")).toBe(false);
  expect(result.results[0].grade).toBe("需调整");
  expect(result.results[0].reasons.some(v=>v.includes("洗衣机")&&v.includes("未找到"))).toBe(true);
  expect(result.results[0].circulation.layoutPassed).toBe(true);
  expect(placementProblems(result.document,regions(result.document))).toEqual([]);
});
