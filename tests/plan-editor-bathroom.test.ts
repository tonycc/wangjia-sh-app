import { OPEN_SHOWER_NOTE, isOpenShower } from "../miniprogram/pkg-design/lib/plan-editor/core/shower";
import { describe, it, expect } from "vitest";
import { emptyDocument, type Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { layoutDiagnostics } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
import { roomRequirements } from "../miniprogram/pkg-design/lib/plan-editor/core/room-requirements";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
function room(type = "living_dining", width = 8000, depth = 6000): Document {
  const d = emptyDocument("layout-regression", "00000000-0000-4000-8000-000000000001", "布局回归");
  [[0, 0], [width, 0], [width, depth], [0, depth]].forEach(([x, y], i) => {
    d.nodes[`n${i}`] = { x, y }; d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "unknown" };
  });
  d.rooms.r = { type, name: "测试房间", anchor: { x: width / 2, y: depth / 2 }, floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800 };
  d.openings.d = { wallId: "w0", offset: 1100, width: 900, kind: "opening", sill: 0, head: 2100 };
  return d;
}

describe("紧凑卫浴淋浴减配", () => {
  it("独立淋浴放不下时采用开放湿区，三件齐全且几何通路通过", () => {
    const input = room("bathroom", 2000, 2000), result = defaultLayout(input), d = result.document;
    expect(Object.values(d.furniture).map(f => f.categoryId).sort()).toEqual(["shower", "toilet", "wall-mirror", "washbasin"]);
    expect(result.results[0].grade).toBe("完整");
    expect(result.results[0].reasons).toContain(OPEN_SHOWER_NOTE);
    expect(Object.values(d.furniture).some(isOpenShower)).toBe(true);
    expect(result.results[0].circulation.passed).toBe(true);
    expect(placementProblems(d, regions(d))).toEqual([]);
    expect(result.results[0].checks).toBeLessThanOrEqual(5000);
    expect(result.results[0].combinations).toBeLessThanOrEqual(16);
    expect(defaultLayout(input)).toEqual(result);
    const reopened = JSON.parse(JSON.stringify(d));
    expect(defaultLayout(reopened).document).toEqual(d);
    for (const doc of [d, reopened]) {
      expect(layoutDiagnostics(doc).results[0]).toMatchObject({grade:"完整", reasons:expect.arrayContaining([OPEN_SHOWER_NOTE])});
      expect(roomRequirements(doc, regions(doc)[0], Object.values(doc.furniture))).toMatchObject({required:["toilet","washbasin","shower"], omitted:[], missing:[]});
    }
  });
  it("调整组合后 2.0×2.2 m 卫浴能保留淋浴，不沿用旧的省略结果", () => {
    const result=defaultLayout(room("bathroom",2000,2200));
    expect(Object.values(result.document.furniture).map(f=>f.categoryId).sort()).toEqual(["shower","toilet","wall-mirror","washbasin"]);
    expect(result.results[0].circulation.passed).toBe(true);
    expect(roomRequirements(result.document,regions(result.document)[0],Object.values(result.document.furniture)).omitted).toEqual([]);
  });
  it("较大卫浴仍优先生成三件，存在淋浴位置时不能用减配掩盖漏件", () => {
    const result = defaultLayout(room("bathroom", 3000, 3000)), d = result.document;
    expect(result.results[0].grade).toBe("完整");
    expect(Object.values(d.furniture).map(f=>f.categoryId)).toEqual(["toilet","washbasin","shower","wall-mirror"]);
    const id=Object.keys(d.furniture).find(id=>d.furniture[id].categoryId==="shower")!;
    delete d.furniture[id];
    expect(roomRequirements(d, regions(d)[0], Object.values(d.furniture))).toMatchObject({omitted:[],missing:["shower"]});
    expect(layoutDiagnostics(d).results[0].grade).toBe("需调整");
    expect(defaultLayout(d).document.furniture).toEqual(d.furniture);
    expect(defaultLayout(d).results[0].grade).toBe("需调整");
  });
  it.each(["toilet","washbasin"])("缺少必需的 %s 时不能以省略淋浴通过", category => {
    const d = defaultLayout(room("bathroom", 2000, 2200)).document;
    for(const [id,f] of Object.entries(d.furniture)) if(f.categoryId===category) delete d.furniture[id];
    expect(roomRequirements(d, regions(d)[0], Object.values(d.furniture)).omitted).toEqual([]);
    expect(layoutDiagnostics(d).results[0].grade).toBe("需调整");
    expect(defaultLayout(d).results[0].grade).toBe("需调整");
  });
  it("减配不豁免窄门、入口缺失或手动家具重叠", () => {
    const d = defaultLayout(room("bathroom", 2000, 2200)).document;
    d.openings.d.width=400;
    expect(layoutDiagnostics(d).results[0].grade).toBe("需调整");
    expect(defaultLayout(d).results[0].grade).toBe("需调整");
    delete d.openings.d;
    expect(layoutDiagnostics(d).results[0].grade).toBe("需调整");
    const valid=defaultLayout(room("bathroom",2000,2200)).document, [a,b]=Object.values(valid.furniture);
    b.x=a.x;b.y=a.y;
    expect(layoutDiagnostics(valid).results[0].grade).toBe("需调整");
    expect(placementProblems(valid,regions(valid)).length).toBeGreaterThan(0);
  });
  it("其他房间不因可选淋浴规则降低需求", () => {
    const d=room("kitchen"), r=regions(d)[0];
    expect(roomRequirements(d,r,[])).toMatchObject({required:["sink","stove","kitchen-cabinet"],omitted:[],missing:["sink","stove","kitchen-cabinet"]});
  });
});
