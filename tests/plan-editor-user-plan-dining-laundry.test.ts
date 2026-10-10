import { describe, it, expect } from "vitest";
const { readFileSync } = require("node:fs") as { readFileSync: (path: string, encoding: string) => string };
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { contains, area } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { roomRequirements, roomTemplate } from "../miniprogram/pkg-design/lib/plan-editor/core/room-requirements";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
import { kitchenIssues } from "../miniprogram/pkg-design/lib/plan-editor/core/kitchen-layout";
import { placementChecker, doorZones } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
import { layoutDiagnostics } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
import type { Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";

function userPlan(): Document {
  const d = JSON.parse(readFileSync("tests/fixtures/plan-editor-functional-comparison.json", "utf8")) as Document;
  d.furniture = {};
  return d;
}

describe("真实对比户型：客餐厅餐桌 + 洗衣房洗衣机", () => {
  it("清家具重排保留客餐厅，洗衣房采用合法紧凑规格且不堵门", () => {
    const result = defaultLayout(userPlan());
    const rs = regions(result.document);
    const living = rs.find(r => r.room.name === "客餐厅")!;
    const laundry = rs.find(r => r.room.name === "洗衣房")!;
    const balcony = rs.find(r => r.room.name === "阳台")!;
    expect(laundry.room.type).toBe("balcony");
    const inRoom = (r: typeof living) => Object.values(result.document.furniture).filter(f => contains(r.polygon, f)).map(f => f.categoryId);
    expect(inRoom(living)).toEqual(expect.arrayContaining(["dining-set", "sofa", "coffee-table", "tv-cabinet"]));
    expect(inRoom(laundry)).toContain("washing-machine");
    const laundryResult=result.results.find(v=>v.roomId===laundry.id)!;
    expect(laundryResult.grade).toBe("减配");
    expect(laundryResult.reasons).toEqual(["部分家具已使用较小标准规格"]);
    expect(Object.values(result.document.furniture).find(f=>f.categoryId==="washing-machine")).toMatchObject({width:500,depth:550});
    expect(laundryResult.circulation.layoutPassed).toBe(true);
    expect(result.house.passed).toBe(true);
    expect(placementProblems(result.document,rs)).toEqual([]);
    const reopened=JSON.parse(JSON.stringify(result.document)),diagnostics=layoutDiagnostics(reopened);
    expect(defaultLayout(reopened).document).toEqual(result.document);
    expect(diagnostics.results.map(v=>[v.roomId,v.grade])).toEqual(result.results.map(v=>[v.roomId,v.grade]));
    expect(diagnostics.results.find(v=>v.roomId===balcony.id)!.reasons.some(v=>v.includes("洗衣机"))).toBe(false);
    expect(inRoom(balcony)).not.toContain("washing-machine");
    expect(area(laundry.polygon) / 1e6).toBeLessThan(3);
  });
});

// 固定脱敏几何，不依赖开发机 tmp，也不以“至少有沙发”代替完整组合验收。
it("对比户型保留四座餐区、完整会客组和连续厨房，使用空间及通路通过", () => {
  const input = userPlan(), before = JSON.stringify(input), result = defaultLayout(input);
  const rs = regions(result.document);
  for (const type of ["living_dining", "kitchen"]) {
    const r = rs.find(r => r.room.type === type)!;
    const items = Object.values(result.document.furniture).filter(f => contains(r.polygon, f));
    const check = placementChecker(result.document, r, doorZones(result.document));
    for (const f of items) expect(check(f, items.filter(o => o !== f))).toBe(true);
    expect(result.results.find(v => v.roomId === r.id)!.grade).toBe("完整");
    expect(result.results.find(v => v.roomId === r.id)!.circulation.passed).toBe(true);
    if (type === "kitchen") {
      expect(items.map(f => f.categoryId)).toEqual(expect.arrayContaining(["sink", "stove", "kitchen-cabinet"]));
      expect(kitchenIssues(items)).toEqual([]);
    } else {
      const find = (c: string) => items.find(f => f.categoryId === c)!;
      expect(find("dining-set")).toMatchObject({ width: 1600, depth: 1800 });
      expect((find("tv-cabinet").rotation - find("sofa").rotation + 360) % 360).toBe(180);
      expect(find("coffee-table").rotation).toBe(find("sofa").rotation);
      // 餐区靠厨房，会客区靠下方阳台；不再全部挤在同一主矩形。
      expect(find("dining-set").y).toBeGreaterThan(find("sofa").y);
    }
  }
  expect(result.results.every(r => r.checks <= 5000 && r.combinations <= 16)).toBe(true);
  expect(JSON.stringify(input)).toBe(before);
  expect(defaultLayout(userPlan())).toEqual(result);
  const reopened = JSON.parse(JSON.stringify(result.document));
  expect(defaultLayout(reopened).document).toEqual(result.document);
  const diagnostic = layoutDiagnostics(reopened);
  for (const r of rs.filter(r => ["living_dining", "kitchen"].includes(r.room.type)))
    expect(diagnostic.results.find(v => v.roomId === r.id)!.grade).toBe("完整");
});


it.each(["洗衣房","laundry","laundry_room"])("独立 %s 在生成与诊断共用需求中承担洗衣功能",name=>{
  const d=userPlan(),rs=regions(d),laundry=rs.find(r=>r.room.name==="洗衣房")!,balcony=rs.find(r=>r.room.name==="阳台")!;
  laundry.room.name=name;laundry.room.type="unknown";
  expect(roomTemplate(d,laundry,rs)).toEqual(["washing-machine"]);
  expect(roomRequirements(d,laundry,[]).missing).toEqual(["washing-machine"]);
  expect(roomTemplate(d,balcony,rs)).toEqual([]);
  expect(roomRequirements(d,balcony,[]).missing).toEqual([]);
  // 明确改为其它用途后，名称不能继续替普通阳台豁免洗衣需求。
  laundry.room.type="study";
  expect(roomRequirements(d,balcony,[]).missing).toEqual(["washing-machine"]);
});
