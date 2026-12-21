import { isOpenShower } from "../miniprogram/pkg-design/lib/plan-editor/core/shower";
import { expect, it } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { catalog, furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { furnitureSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { presets } from "../miniprogram/pkg-design/lib/plan-editor/core/presets";
// 追加类别不改变既有规格：48 类含窗帘、软装摆件、5 类墙饰与 12 类家电软装。
it("48 类全部标准档及预设保持真实占地，开放湿区只绘制地面",()=>{
  const d=emptyDocument("preset","00000000-0000-4000-8000-000000000001","预设回归");expect(Object.keys(catalog.categories)).toHaveLength(48);
  for(const [category,spec]of Object.entries(catalog.categories))for(const size of spec.sizes)for(const preset of presets(category))for(const angle of [0,37,90]){
    const f={...furniture(category,size,1300,1700,angle),presetId:preset.id};d.furniture={f};const surfaces=furnitureSurfaces(d,[]);
    expect(surfaces.length).toBeGreaterThan(0);expect(Math.min(...surfaces.map(s=>s.bottom))).toBe(0);expect(Math.max(...surfaces.map(s=>s.top))).toBe(isOpenShower(f)?4:size[2]);
    const c=Math.cos(angle*Math.PI/180),s=Math.sin(angle*Math.PI/180),points=surfaces.flatMap(surface=>surface.polygon.flat(2)).map(([x,y])=>({x:(x-f.x)*c+(y-f.y)*s,y:-(x-f.x)*s+(y-f.y)*c}));
    expect(Math.max(...points.map(p=>p.x))-Math.min(...points.map(p=>p.x))).toBeCloseTo(f.width,6);
    expect(Math.max(...points.map(p=>p.y))-Math.min(...points.map(p=>p.y))).toBeCloseTo(f.depth,6);
    for(const p of points){expect(Math.abs(p.x)).toBeLessThanOrEqual(f.width/2+1e-6);expect(Math.abs(p.y)).toBeLessThanOrEqual(f.depth/2+1e-6);}
  }
});

it("餐组标准档的座数在二维符号和 3D 中一致，旧四座保持兼容", async()=>{
  const { diningSeats }=await import("../miniprogram/pkg-design/lib/plan-editor/core/dining");
  const { furnitureShapes }=await import("../miniprogram/pkg-design/lib/plan-editor/view2d/furniture-shapes");
  const d=emptyDocument("dining","00000000-0000-4000-8000-000000000001","餐组");
  for(const [index,seats] of [4,2,6].entries()){
    const f=furniture("dining-set",catalog.categories["dining-set"].sizes[index],0,0,90);d.furniture={f};
    expect(diningSeats(f)).toBe(seats);
    expect(furnitureShapes(f).filter(s=>s.style==="detail-fill")).toHaveLength(seats);
    expect(furnitureSurfaces(d,[]).filter(s=>s.id.includes("-chair-"))).toHaveLength(seats);
  }
});

it("家具符号描边按屏幕像素计算：整屋视图不细于 0.8 px，外框不细于 1.2 px，放大后不超过 2 px", async () => {
  const { strokePixels, drawFurniture } = await import("../miniprogram/pkg-design/lib/plan-editor/view2d/symbol");
  // 名义 20 mm 外框在 0.034 px/mm 下只有约 0.7 px，抬到 1.2 px；细节线抬到 0.8 px；放大后封顶 2 px。
  expect(strokePixels("outline", 20, 0.034)).toBe(1.2);expect(strokePixels("frame", 20, 0.034)).toBe(1.2);
  expect(strokePixels("detail", 16, 0.034)).toBe(0.8);expect(strokePixels("outline", 20, 0.5)).toBe(2);
  for (const scale of [0.034, 0.08, 0.5]) {
    const widths: number[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, { get: (t, k) => typeof k === "string" && k in t ? t[k] : () => undefined,
      set: (t, k, v) => { if (k === "lineWidth") widths.push(v as number); t[k as string] = v; return true; } }) as unknown as CanvasRenderingContext2D;
    for (const [category, spec] of Object.entries(catalog.categories)) drawFurniture(ctx, furniture(category, spec.sizes[0], 0, 0, 0), scale);
    // 描边线宽以家具毫米坐标给出：换算回屏幕像素都在 [0.8, 2] 之间。
    expect(widths.length).toBeGreaterThan(0);
    for (const w of widths) { expect(w * scale).toBeGreaterThanOrEqual(0.8 - 1e-9); expect(w * scale).toBeLessThanOrEqual(2 + 1e-9); }
  }
});
