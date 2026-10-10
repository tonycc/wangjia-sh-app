import { describe, expect, it } from "vitest";
import type { Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { optionalFurniture } from "../miniprogram/pkg-design/lib/plan-editor/core/optional-layout";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { layoutDiagnostics } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
import { regions } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { area, contains } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
import { sideBedCandidates } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { placementChecker, doorZones } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
const { readFileSync } = require("node:fs") as { readFileSync: (path:string, encoding:string)=>string };
const input = JSON.parse(readFileSync("tests/fixtures/plan-editor-bedroom-side-wall.json", "utf8")) as Document;

describe("凹角次卧的双人床与衣柜联合改善", () => {
  it.each([false,true])("短床头墙不迫使双人床降为单人床，旋转平移=%s", transformed => {
    const d=JSON.parse(JSON.stringify(input)) as Document;
    if(transformed){
      const move=(p:{x:number;y:number})=>{const x=p.x;p.x=-p.y+12000;p.y=x-7000;};
      Object.values(d.nodes).forEach(move);
      Object.values(d.rooms).forEach(r=>move(r.anchor));
      Object.values(d.structuralElements).forEach(e=>e.polygon.forEach(move));
    }
    const result=defaultLayout(d),rs=regions(result.document),r=rs.find(r=>r.id==="room-162")!;
    const items=Object.values(result.document.furniture).filter(f=>contains(r.polygon,f));
    expect(area(r.polygon)/1e6).toBeCloseTo(10.5116,3);
    expect(items.find(f=>f.categoryId==="bed")!.width).toBeGreaterThanOrEqual(1500);
    expect(items.find(f=>f.categoryId==="bed")!.depth).toBe(2000);
    expect(items.find(f=>f.categoryId==="wardrobe")!.width).toBeGreaterThanOrEqual(1200);
    expect(result.results.find(v=>v.roomId===r.id)!.circulation).toMatchObject({passed:true,layoutPassed:true,passagePassed:true});
    expect(result.house.passed).toBe(true);
    expect(placementProblems(result.document,rs)).toEqual([]);
    expect(result.results.every(r=>r.checks<=5000&&r.combinations<=16)).toBe(true);
    expect(defaultLayout(d)).toEqual(result);
    const restored=JSON.parse(JSON.stringify(result.document)) as Document;
    expect(defaultLayout(restored).document).toEqual(result.document);
    expect(layoutDiagnostics(restored).results.map(r=>[r.roomId,r.grade])).toEqual(result.results.map(r=>[r.roomId,r.grade]));
  });
  it("侧墙候选仍经过硬约束过滤且数量有界", () => {
    const r=regions(input).find(r=>r.id==="room-162")!,accept=placementChecker(input,r,doorZones(input));
    const candidates=sideBedCandidates(input,r,f=>accept(f,[]));
    expect(candidates.length).toBeGreaterThan(0);expect(candidates.length).toBeLessThanOrEqual(32);
    expect(candidates.every(c=>c.item.width>=1500&&accept(c.item,[]))).toBe(true);
    expect(sideBedCandidates(input,r,()=>false)).toEqual([]);
  });
  it("改善通路检查失败时保持原方案，不牺牲通路换大床", () => {
    const generated=defaultLayout(input),r=regions(input).find(r=>r.id==="room-162")!;
    const base=Object.values(generated.document.furniture).filter(f=>contains(r.polygon,f))
      .map(f=>f.categoryId==="bed"?{...f,width:900}:f);
    const before=JSON.stringify(base),accept=placementChecker(input,r,doorZones(input));
    let evaluations=0;
    const result=optionalFurniture(input,r,base,accept,()=>{evaluations++;return false;});
    // 补件按类别使用独立配额（换床、衣柜、床头柜、书桌），总通路检查不超过 16 次。
    expect(evaluations).toBeGreaterThan(0);expect(evaluations).toBeLessThanOrEqual(16);
    expect(result).toEqual(base);expect(JSON.stringify(base)).toBe(before);
  });

});
