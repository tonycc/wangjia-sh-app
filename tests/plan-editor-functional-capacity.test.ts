import { OPEN_SHOWER_NOTE, isOpenShower } from "../miniprogram/pkg-design/lib/plan-editor/core/shower";
import { describe, expect, it } from "vitest";
import type { Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { layoutDiagnostics } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { contains, area } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { doorZones, placementChecker, local } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
import { kitchenIssues, supportedCounter } from "../miniprogram/pkg-design/lib/plan-editor/core/kitchen-layout";
import { optionalFurniture } from "../miniprogram/pkg-design/lib/plan-editor/core/optional-layout";
const { readFileSync } = require("node:fs") as { readFileSync: (path: string, encoding: string) => string };
const input = JSON.parse(readFileSync("tests/fixtures/plan-editor-functional-comparison.json", "utf8")) as Document;
const result = defaultLayout(input), rs = regions(result.document);
const itemsIn = (r: typeof rs[number]) => Object.values(result.document.furniture).filter(f => contains(r.polygon, f));

describe("对比户型的功能容量改善", () => {
  it("两间卫浴同墙并排保留三件组，小卫浴使用开放湿区", () => {
    const baths = rs.filter(r => r.room.type === "bathroom").sort((a,b) => area(a.polygon)-area(b.polygon));
    expect(baths).toHaveLength(2);
    for (const r of baths) {
      expect(itemsIn(r).map(f => f.categoryId)).toEqual(expect.arrayContaining(["toilet", "washbasin"]));
      expect(result.results.find(v => v.roomId === r.id)!.circulation.passed).toBe(true);
    }
    expect(itemsIn(baths[0]).some(isOpenShower)).toBe(true);
    expect(itemsIn(baths[1]).some(isOpenShower)).toBe(false);
    expect(itemsIn(baths[1]).map(f => f.categoryId)).toContain("shower");
    expect(result.results.find(v=>v.roomId===baths[1].id)!.reasons).not.toContain("紧凑卫浴未找到淋浴的标准位置，已省略淋浴");
    expect(result.results.find(v => v.roomId === baths[0].id)!.reasons).toContain(OPEN_SHOWER_NOTE);
  });
  it("厨房保留冰箱，新增直线备餐面且仍是同一条连续柜链", () => {
    const r = rs.find(r => r.room.type === "kitchen")!, items = itemsIn(r);
    expect(items.map(f => f.categoryId)).toContain("refrigerator");
    const counters = items.filter(f => f.categoryId === "kitchen-cabinet");
    expect(counters.some(f => f.depth === 900)).toBe(true);
    expect(counters.filter(f => f.depth === 600).reduce((n,f) => n+f.width,0)).toBeGreaterThanOrEqual(600);
    expect(kitchenIssues(items)).toEqual([]);
    for (const f of counters) expect(supportedCounter(result.document,r,f)).toBe(true);
  });
  it("卧室优先双人床并保留衣柜，大卧室保留床头组合", () => {
    const bedrooms = rs.filter(r => r.room.type === "bedroom");
    for (const r of bedrooms) expect(itemsIn(r).map(f => f.categoryId)).toEqual(expect.arrayContaining(["bed","wardrobe"]));
    const medium = bedrooms.find(r => area(r.polygon)>11e6 && area(r.polygon)<12e6)!;
    expect(itemsIn(medium).find(f => f.categoryId === "wardrobe")!.width).toBe(1800);
    expect(itemsIn(medium).find(f => f.categoryId === "bed")!.width).toBe(1500);
    const large = bedrooms.find(r => area(r.polygon)>13e6)!;
    expect(itemsIn(large).map(f => f.categoryId)).toContain("desk");
    expect(itemsIn(large).find(f => f.categoryId === "bed")!.width).toBe(1800);
  });
  it("休闲椅面向茶几，完整餐区和对向会客组不被挤掉", () => {
    const r = rs.find(r => r.room.type === "living_dining")!, items = itemsIn(r);
    expect(items.map(f=>f.categoryId)).toEqual(expect.arrayContaining(["dining-set","sofa","tv-cabinet","coffee-table","lounge-chair"]));
    const chair=items.find(f=>f.categoryId==="lounge-chair")!,coffee=items.find(f=>f.categoryId==="coffee-table")!;
    const sofa=items.find(f=>f.categoryId==="sofa")!;
    expect(Math.abs(Math.sin(chair.rotation*Math.PI/90))).toBeGreaterThan(.3);
    expect(Math.hypot(chair.x-sofa.x,chair.y-sofa.y)).toBeLessThan(2000);
    const front=local(chair,0,1);
    const dot=(front.x-chair.x)*(coffee.x-chair.x)+(front.y-chair.y)*(coffee.y-chair.y);
    expect(dot/Math.hypot(coffee.x-chair.x,coffee.y-chair.y)).toBeGreaterThan(.9);
    expect(result.results.find(v=>v.roomId===r.id)!.circulation.passed).toBe(true);
  });
  it("改善后的四类房间通过统一几何与通路检查，保存重载保持原位", () => {
    const reloaded=JSON.parse(JSON.stringify(result.document)) as Document, diagnostics=layoutDiagnostics(reloaded);
    for (const r of rs.filter(r=>["bathroom","kitchen","bedroom","living_dining"].includes(r.room.type))) {
      const items=itemsIn(r),check=placementChecker(result.document,r,doorZones(result.document));
      for(const f of items)expect(check(f,items.filter(o=>o!==f))).toBe(true);
      expect(result.results.find(v=>v.roomId===r.id)!.circulation.passed).toBe(true);
      expect(diagnostics.results.find(v=>v.roomId===r.id)!.grade).toBe(result.results.find(v=>v.roomId===r.id)!.grade);
    }
    expect(defaultLayout(reloaded).document).toEqual(result.document);
    expect(defaultLayout(input)).toEqual(result);
    expect(result.results.every(r=>r.checks<=5000&&r.combinations<=16)).toBe(true);
  });
  it("可选改善通路验证失败时原样保留核心组", () => {
    for(const type of ["bedroom","kitchen","living_dining"]){
      const r=rs.find(r=>r.room.type===type)!,base=itemsIn(r).filter(f=>!["lounge-chair","nightstand","desk","refrigerator"].includes(f.categoryId));
      const before=JSON.stringify(base),check=placementChecker(result.document,r,doorZones(result.document));
      let attempts=0;
      const actual=optionalFurniture(result.document,r,base,check,()=>{attempts++;return false;});
      expect(actual).toEqual(base);expect(JSON.stringify(base)).toBe(before);expect(attempts).toBeLessThanOrEqual(8);
    }
  });
});

// 新补的可选小档不能让保存前“完整”、重开后却变成“减配”。
it.each([
  ["kujiale-d961ad38fe0d", "room-134"],
  ["kujiale-e10ffcbb1fc2", "room-161"],
  ["kujiale-08bc5d98f112", "room-109"],
])("可选家具规格不改变 %s 的生成与重载等级", async (id, roomId) => {
  const { importStructure } = await import("../miniprogram/pkg-design/lib/plan-editor/core/import");
  const raw=JSON.parse(readFileSync(`tests/fixtures/plan-editor-real/${id}.json`, "utf8"));
  const generated=defaultLayout(importStructure(raw,id,id).document);
  expect(generated.results.find(r=>r.roomId===roomId)!.grade).toBe("完整");
  expect(layoutDiagnostics(JSON.parse(JSON.stringify(generated.document))).results.find(r=>r.roomId===roomId)!.grade).toBe("完整");
});

it("连续备餐柜不能沿低窗扩展，也不能为增加容量改写结构", () => {
  const r=rs.find(r=>r.room.type==="kitchen")!,d=JSON.parse(JSON.stringify(result.document)) as Document;
  const base=itemsIn(r).filter(f=>!(f.categoryId==="kitchen-cabinet"&&f.depth===600));
  for(const [id,w] of Object.entries(d.walls)){
    const a=d.nodes[w.a],b=d.nodes[w.b],length=Math.hypot(a.x-b.x,a.y-b.y);
    d.openings[`test-low-${id}`]={wallId:id,offset:length/2,width:length,kind:"window",sill:0,head:2200};
  }
  const before=JSON.stringify(d),check=placementChecker(d,r,doorZones(d));
  const improved=optionalFurniture(d,r,base,check,()=>true);
  expect(improved.filter(f=>f.categoryId==="kitchen-cabinet"&&f.depth===600)).toEqual([]);
  expect(JSON.stringify(d)).toBe(before);
});
