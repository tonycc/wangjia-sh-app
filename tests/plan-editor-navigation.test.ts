import { expect, it } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { walkSpace, moveWalk, startWalk, rayPick, teleportPoint, roomViewpoint } from "../miniprogram/pkg-design/lib/plan-editor/core/navigation";
import { normalize } from "../miniprogram/pkg-design/lib/plan-editor/core/topology";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { distanceForScale, scaleForDistance } from "../miniprogram/pkg-design/lib/plan-editor/view3d/camera";
function plan() {
  const d=emptyDocument("walk","00000000-0000-4000-8000-000000000001","漫游回归");
  [[0,0],[6000,0],[6000,4000],[0,4000]].forEach(([x,y],i)=>{d.nodes[`n${i}`]={x,y};d.walls[`w${i}`]={a:`n${i}`,b:`n${(i+1)%4}`,thickness:200,bottom:0,top:2800,structure:"partition"};});
  d.nodes.a={x:3000,y:0};d.nodes.b={x:3000,y:4000};d.walls.middle={...d.walls.w0,a:"a",b:"b"};
  d.rooms.left={anchor:{x:1500,y:2000},name:"左",type:"living",floorMaterialId:"floor-wood-1",floorElevation:0,ceilingHeight:2800};
  d.rooms.right={...d.rooms.left,anchor:{x:4500,y:2000},name:"右"};
  return normalize(d,[]);
}
it("漫游不能穿过墙体，沿轴向滑动，开放门洞可通过",()=>{
  const d=plan(),pose={x:2600,y:2000,elevation:0,yaw:0,pitch:0};
  const blocked=moveWalk(walkSpace(d),pose,1000,300);
  expect(blocked.x).toBeLessThanOrEqual(2720);expect(blocked.y).toBeGreaterThan(2000);
  d.openings.door={wallId:"middle",offset:2000,width:1000,kind:"opening",sill:0,head:2100};
  expect(moveWalk(walkSpace(d),pose,1000,0).x).toBeCloseTo(3600,6);
  d.openings.door.kind="window";expect(moveWalk(walkSpace(d),pose,1000,0).x).toBeLessThan(3000);
});
it("高差、家具和楼板洞不能被漫游跨越",()=>{
  const d=plan();d.openings.door={wallId:"middle",offset:2000,width:1000,kind:"opening",sill:0,head:2100};d.rooms.right.floorElevation=500;
  expect(moveWalk(walkSpace(d),{x:2600,y:2000,elevation:0,yaw:0,pitch:0},1000,0).x).toBeLessThan(3100);
  d.furniture.obstacle=furniture("wardrobe",[1200,600,2200],1500,2000,37);
  expect(walkSpace(d).valid({x:1500,y:2000},0)).toBe(false);expect(startWalk(d)).not.toBeNull();
  d.structuralElements.hole={kind:"floor_hole",polygon:[{x:500,y:500},{x:1200,y:500},{x:1200,y:1200},{x:500,y:1200}]};
  expect(walkSpace(d).valid({x:800,y:800},0)).toBe(false);
});
it("点选尊重遮挡，不能隔墙替换或瞬移；直接可见家具可选",()=>{
  const d=plan();d.furniture.f=furniture("wardrobe",[1200,600,2200],4500,2000,90);
  const ray={origin:{x:1500,y:1600,z:2000},direction:{x:1,y:0,z:0}};
  expect(rayPick(d,ray)).toBeNull();
  d.openings.door={wallId:"middle",offset:2000,width:1000,kind:"opening",sill:0,head:2100};
  expect(rayPick(JSON.parse(JSON.stringify(d)),ray)).toBe("f");
  delete d.openings.door;
  expect(teleportPoint(d,walkSpace(d),{...ray,direction:{x:2,y:-1,z:0}})).toBeNull();
  expect(teleportPoint(d,walkSpace(d),{...ray,direction:{x:0,y:-1,z:0}})).toMatchObject({x:1500,y:2000,elevation:0});
});
it("二维缩放与三维距离在不同画幅及视场下可逆",()=>{
  for(const height of [400,900])for(const scale of [.01,.08,.2])for(const fov of [10,50])expect(scaleForDistance(height,distanceForScale(height,scale,fov),fov)).toBeCloseTo(scale,10);
});
it("漫游起点优先客餐厅，朝向开阔方向：沿视线前方 1.5 m 内可走", () => {
  const { readFileSync } = require("node:fs") as { readFileSync: (file: string, encoding: string) => string };
  const { defaultLayout } = require("../miniprogram/pkg-design/lib/plan-editor/core/layout") as typeof import("../miniprogram/pkg-design/lib/plan-editor/core/layout");
  const { regions } = require("../miniprogram/pkg-design/lib/plan-editor/core/projection") as typeof import("../miniprogram/pkg-design/lib/plan-editor/core/projection");
  const { contains } = require("../miniprogram/pkg-design/lib/plan-editor/core/geometry") as typeof import("../miniprogram/pkg-design/lib/plan-editor/core/geometry");
  const d = defaultLayout(JSON.parse(readFileSync("tests/fixtures/plan-editor-bed-head-wall.json", "utf8"))).document;
  const pose = startWalk(d)!, space = walkSpace(d);
  expect(regions(d).find(r => contains(r.polygon, pose))?.room.type).toBe("living_dining");
  for (let s = 100; s <= 1500; s += 100) expect(space.valid({ x: pose.x + Math.sin(pose.yaw) * s, y: pose.y + Math.cos(pose.yaw) * s }, pose.elevation)).toBe(true);
});
it("逐房间漫游：每个房间的观察点在本房间空地上、靠近主门并朝向房间中心", () => {
  const { readFileSync } = require("node:fs") as { readFileSync: (file: string, encoding: string) => string };
  const { defaultLayout } = require("../miniprogram/pkg-design/lib/plan-editor/core/layout") as typeof import("../miniprogram/pkg-design/lib/plan-editor/core/layout");
  const { regions, isConcealedRegion } = require("../miniprogram/pkg-design/lib/plan-editor/core/projection") as typeof import("../miniprogram/pkg-design/lib/plan-editor/core/projection");
  const { contains, distance } = require("../miniprogram/pkg-design/lib/plan-editor/core/geometry") as typeof import("../miniprogram/pkg-design/lib/plan-editor/core/geometry");
  const d = defaultLayout(JSON.parse(readFileSync("tests/fixtures/plan-editor-bed-head-wall.json", "utf8"))).document, space = walkSpace(d);
  for (const r of regions(d).filter(r => !r.parentRoomId && !isConcealedRegion(r))) {
    const pose = roomViewpoint(d, r.id, space)!;
    expect(pose).not.toBeNull();
    expect(contains(r.polygon, pose)).toBe(true);
    expect(space.valid(pose, pose.elevation)).toBe(true);
    if (distance(pose, r.room.anchor) > 500) {
      const toCenter = Math.atan2(r.room.anchor.x - pose.x, r.room.anchor.y - pose.y);
      expect(Math.abs(Math.sin(pose.yaw - toCenter))).toBeLessThan(1e-9);
    }
  }
  // 次卧（门在左墙上端）：观察点在门内侧附近，距门不超过 1.2 m。
  const bedroom = regions(d).find(r => r.id === "room-144")!, pose = roomViewpoint(d, bedroom.id, space)!;
  expect(distance(pose, { x: 2095, y: 1617 })).toBeLessThan(1200);
});
