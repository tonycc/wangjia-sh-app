import { area, intersection } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { expect, it, vi } from "vitest";
import sample from "./fixtures/kujiale-structure-edge-cases.json";
import { importStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/import";
import { doorDirections } from "../miniprogram/pkg-design/lib/plan-editor/core/door-directions";
import { regions, structuralSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { render, fit } from "../miniprogram/pkg-design/lib/plan-editor/view2d/render";
import { clone } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
const imported = () => importStructure(sample,"regression","脱敏结构");
it("L 形窗逐段挂墙，越过墙端只裁超出部分，单开门不因共线端帽消失",()=>{
  const {document:d,issues}=imported();
  expect(Object.keys(d.openings)).toHaveLength(20);
  const sideWindows=Object.values(d.openings).filter(o=>{const w=d.walls[o.wallId];return o.kind==="window"&&d.nodes[w.a].x===-2641&&d.nodes[w.b].x===-2641;});
  expect(sideWindows).toHaveLength(2);
  expect([...doorDirections(d).values()].filter(v=>v.source==="unknown")).toHaveLength(0);
  expect([...doorDirections(d).values()]).toHaveLength(8);
  expect(issues.some(i=>i.code==="opening_direction_partial")).toBe(true);
});
it("来源九个空间不会因低墙及管井围合复制成功能房间",()=>{
  const d=imported().document,rs=regions(d);
  expect(rs.filter(r=>r.room.type==="bedroom")).toHaveLength(3);
  expect(rs.filter(r=>r.room.type==="bathroom")).toHaveLength(2);
  expect(rs.filter(r=>r.parentRoomId)).toHaveLength(3);
  expect(rs.filter(r=>!r.parentRoomId)).toHaveLength(sample.rooms.length);
  expect(regions(clone(d)).map(r=>[r.id,r.parentRoomId])).toEqual(rs.map(r=>[r.id,r.parentRoomId]));
});
it("2D 填充烟道实体、低墙使用浅色且门窗符号有独立边框",()=>{
  const d=imported().document;
  const colors:string[]=[],ctx=new Proxy({} as CanvasRenderingContext2D,{get(target,key){const m=target as unknown as Record<PropertyKey,unknown>;return m[key]??(m[key]=vi.fn());}});
  ctx.fill=vi.fn(()=>colors.push(ctx.fillStyle as string));
  render(ctx,d,fit(d,400,600),null,[]);
  const count=vi.mocked(ctx.fill).mock.calls.length;
  expect(colors).toContain("#bdc0b9");
  expect(vi.mocked(ctx.lineTo).mock.calls.length).toBeGreaterThan(Object.keys(d.openings).length*2);
  vi.mocked(ctx.fill).mockClear();render(ctx,{...d,structuralElements:{}},fit(d,400,600),null,[]);
  expect(count-vi.mocked(ctx.fill).mock.calls.length).toBe(1);
});

it("3D 墙段端帽与门向碰撞使用相同裁切，门扇不插进相邻墙",()=>{
  const d=imported().document,solids=structuralSurfaces(d).filter(s=>s.id.startsWith("wall-")&&s.bottom<1200&&s.top>1200);
  for(const direction of doorDirections(d).values()) {
    expect(direction.swing).toBeDefined();
    for(const wall of solids)expect(area(intersection(direction.swing!.sector,wall.polygon))).toBeLessThanOrEqual(1);
  }
});
