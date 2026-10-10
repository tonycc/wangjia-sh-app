import { isOpenShower } from "../miniprogram/pkg-design/lib/plan-editor/core/shower";
import { expect, it } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { catalog, furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { furnitureSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { presets } from "../miniprogram/pkg-design/lib/plan-editor/core/presets";
// 第二轮新增边几、地毯两类（目录 v1 未发布，追加类别不改变既有规格）。
it("28 类全部标准档及预设保持真实占地，开放湿区只绘制地面",()=>{
  const d=emptyDocument("preset","00000000-0000-4000-8000-000000000001","预设回归");expect(Object.keys(catalog.categories)).toHaveLength(28);
  for(const [category,spec]of Object.entries(catalog.categories))for(const size of spec.sizes)for(const preset of presets(category))for(const angle of [0,37,90]){
    const f={...furniture(category,size,1300,1700,angle),presetId:preset.id};d.furniture={f};const surfaces=furnitureSurfaces(d,[]);
    expect(surfaces.length).toBeGreaterThan(0);expect(Math.min(...surfaces.map(s=>s.bottom))).toBe(0);expect(Math.max(...surfaces.map(s=>s.top))).toBe(isOpenShower(f)?4:size[2]);
    const c=Math.cos(angle*Math.PI/180),s=Math.sin(angle*Math.PI/180),points=surfaces.flatMap(surface=>surface.polygon.flat(2)).map(([x,y])=>({x:(x-f.x)*c+(y-f.y)*s,y:-(x-f.x)*s+(y-f.y)*c}));
    expect(Math.max(...points.map(p=>p.x))-Math.min(...points.map(p=>p.x))).toBeCloseTo(f.width,6);
    expect(Math.max(...points.map(p=>p.y))-Math.min(...points.map(p=>p.y))).toBeCloseTo(f.depth,6);
    for(const p of points){expect(Math.abs(p.x)).toBeLessThanOrEqual(f.width/2+1e-6);expect(Math.abs(p.y)).toBeLessThanOrEqual(f.depth/2+1e-6);}
  }
});

it("餐组标准档的座数在固定符号和 3D 中一致，旧四座保持兼容", async()=>{
  const { diningSeats, furnitureSymbol }=await import("../miniprogram/pkg-design/lib/plan-editor/core/dining");
  const symbols=(await import("../miniprogram/pkg-design/lib/plan-editor/view2d/symbols")).default;
  const d=emptyDocument("dining","00000000-0000-4000-8000-000000000001","餐组");
  for(const [index,seats] of [4,2,6].entries()){
    const f=furniture("dining-set",catalog.categories["dining-set"].sizes[index],0,0,90);d.furniture={f};
    expect(diningSeats(f)).toBe(seats);
    const symbol=symbols[furnitureSymbol(f) as keyof typeof symbols];
    expect(symbol.shapes.filter(s=>s.attrs.class==="detail-fill")).toHaveLength(seats);
    expect(furnitureSurfaces(d,[]).filter(s=>s.id.includes("-chair-"))).toHaveLength(seats);
  }
});
