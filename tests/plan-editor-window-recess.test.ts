import { describe, expect, it } from "vitest";
import sample from "./fixtures/plan-editor-real/kujiale-fec276dcb30f.json";
import { importStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/import";
import { regions, structuralSurfaces } from "../miniprogram/pkg-design/lib/plan-editor/core/projection";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { layoutDiagnostics } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-diagnostics";
import { analyzeCirculation } from "../miniprogram/pkg-design/lib/plan-editor/core/circulation";
import { placementProblems } from "../miniprogram/pkg-design/lib/plan-editor/core/rules";
import { clone } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { contains } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
const loop = (points: number[][]) => ({ curves: points.map(([x,y],i) => ({ tp:"LS2",p0:{x,y},p1:{x:points[(i+1)%points.length][0],y:points[(i+1)%points.length][1]} })) });
const imported = () => importStructure(clone(sample), "recess-test", "真实附属凹口");
describe("带窗凹口的源语义与保存验收", () => {
  it("同源的两处飘窗不再重复要求床和衣柜，源几何与其他缺门诊断保留", () => {
    const input = clone(sample), before = JSON.stringify(input), { document, issues } = importStructure(input,"p","飘窗");
    const rs = regions(document), recesses = rs.filter(r => r.parentRoomId);
    expect(recesses).toHaveLength(2);
    expect(rs.filter(r => r.room.type === "bedroom")).toHaveLength(3);
    expect(recesses.every(r => r.room.type === "window_recess" && rs.find(p => p.id === r.parentRoomId)?.room.type === "bedroom")).toBe(true);
    expect(issues.filter(i => i.code === "room_overlap" && ["room-0","room-3"].includes(i.id!))).toEqual([]);
    expect(JSON.stringify(input)).toBe(before);
    const generated = defaultLayout(document);
    expect(generated.results).toHaveLength(8);
    expect(generated.house.unreachableRooms).toEqual(["room-278","room-279","room-280"]);
    expect(generated.house.passed).toBe(false);
    const surfaces = structuralSurfaces(document);
    for (const recess of recesses) {
      expect(Object.values(generated.document.furniture).some(f => contains(recess.polygon,f))).toBe(false);
      expect(surfaces.some(s => s.id === recess.id)).toBe(true);
    }
  });
  it("新方案 JSON 保存重载保留飘窗归属、家具与分级", () => {
    const generated = defaultLayout(imported().document);
    const recesses = regions(generated.document).filter(r => r.parentRoomId);
    const frozen = JSON.stringify(generated.document), restored = JSON.parse(frozen);
    expect(JSON.stringify(defaultLayout(restored).document)).toBe(frozen);
    expect(layoutDiagnostics(restored).results.map(r => [r.roomId,r.grade])).toEqual(generated.results.map(r => [r.roomId,r.grade]));
    expect(regions(restored).filter(r => r.parentRoomId).map(r => [r.id,r.parentRoomId])).toEqual(recesses.map(r => [r.id,r.parentRoomId]));
  });
  it("同一位置若有独立的源房间，不能按凹口形状取消它的用途", () => {
    const input = clone(sample);
    input.rooms[0].roomContour = loop([[-5414,-3407],[-1859,-3407],[-1859,1132],[-5414,1132]]);
    input.rooms.push({ ...input.rooms[0],id:"independent-room",roomContour:loop([[-4184,-4080],[-2428,-4080],[-2428,-3527],[-4184,-3527]]) });
    const rs = regions(importStructure(input,"p","独立来源").document);
    expect(rs.filter(r => r.parentRoomId)).toHaveLength(1);
    expect(rs.filter(r => r.room.type === "bedroom")).toHaveLength(4);
  });
  it("缺少三面窗证据不推断为飘窗", () => {
    const input = clone(sample);input.openings = input.openings.filter(o => !["opening-10","opening-14"].includes(o.id));
    expect(regions(importStructure(input,"p","窗证据不足").document).filter(r => r.parentRoomId)).toEqual([]);
  });
  it("完整隔墙分出的房间不能按飘窗跳过入口校验", () => {
    const input=clone(sample);input.walls.forEach(w => { if(w.interval.e === 680) w.interval.e = 2800; });
    const d=importStructure(input,"p","完整隔墙").document;
    expect(regions(d).filter(r => r.parentRoomId)).toEqual([]);
    expect(Object.values(d.rooms).filter(r => r.type === "bedroom")).toHaveLength(5);
  });
  it("加载后篡改大卧室为飘窗类型不能免除普通房间诊断", () => {
    const d=imported().document;d.rooms["room-281"].type="window_recess";
    expect(regions(d).find(r => r.id === "room-281")!.parentRoomId).toBeUndefined();
    expect(layoutDiagnostics(d).issues.some(s => s.includes("房间1：请选择房间用途"))).toBe(true);
  });
  it("旧方案不被迁移或自动改写为新飘窗类型", () => {
    const d=defaultLayout(imported().document).document;
    Object.values(d.rooms).filter(r => r.type === "window_recess").forEach(r => { r.type="bedroom"; });
    const frozen=JSON.stringify(d);
    expect(JSON.stringify(defaultLayout(d).document)).toBe(frozen);
    expect(regions(d).filter(r => r.parentRoomId)).toEqual([]);
  });
  it("手动移入凹口的家具仍标红，凹口不成为绕过低墙的通道", () => {
    const d=defaultLayout(imported().document).document,rs=regions(d),r=rs.find(r=>r.parentRoomId)!;
    const [id,f]=Object.entries(d.furniture)[0];d.furniture[id]={...f,...r.room.anchor,width:200,depth:200};
    expect(placementProblems(d,rs).some(p=>p.id===id&&p.message.includes("附属飘窗"))).toBe(true);
    const t=analyzeCirculation(d).topology;
    expect(t.byRoom.get(r.id)?.id).toBe(t.byRoom.get(r.parentRoomId!)?.id);
    expect(t.groups.some(g=>g.rooms.some(room=>room.id===r.id))).toBe(false);
    expect(t.groups.some(g=>g.portals.some(p=>p.rooms.includes(r.id)))).toBe(false);
  });
});
