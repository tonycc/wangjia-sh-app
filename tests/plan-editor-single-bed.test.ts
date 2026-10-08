import { expect, it } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { box } from "../miniprogram/pkg-design/lib/plan-editor/core/geometry";
import { local, placementChecker, clearUsageAlternatives, usable } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-space";
import { groupCirculation } from "../miniprogram/pkg-design/lib/plan-editor/core/circulation";
const d=emptyDocument("single-bed","00000000-0000-4000-8000-000000000001","单床使用面回归");
const r={id:"r",room:{type:"bedroom",name:"卧室",anchor:{x:2000,y:2000},floorMaterialId:"floor-wood-1",floorElevation:0,ceilingHeight:2800},polygon:box(2000,2000,5000,5000)};
it.each([0,90,180,270])("单人床旋转 %s 度时两侧任选一侧，不能两侧各被占一半后拼凑净空",rotation=>{
  const bed=furniture("bed",[900,2000,900],2000,2000,rotation);
  const blocker=(side:number)=>{const p=local(bed,side*750,250);return furniture("coffee-table",[400,800,450],p.x,p.y,rotation);};
  const left=blocker(-1),right=blocker(1),accept=placementChecker(d,r,[]);
  expect(accept(bed,[left])).toBe(true);expect(accept(bed,[right])).toBe(true);
  expect(accept(bed,[left,right])).toBe(false);
  expect(accept(right,[bed,left])).toBe(false);expect(accept(left,[bed,right])).toBe(false);
  expect(usable(bed,r.polygon,[right])).toBe(true);expect(usable(bed,r.polygon,[left,right])).toBe(false);
  const group={id:"r",rooms:[r],polygon:r.polygon,targets:[{x:2000,y:4000}],doors:[],portals:[],structuralReasons:[]};
  const evaluator=groupCirculation(group);
  expect(evaluator.evaluate([bed,left]).layoutPassed).toBe(true);
  expect(evaluator.evaluate([bed,right]).layoutPassed).toBe(true);
  expect(evaluator.evaluate([bed,left,right]).reasons).toContain("床的使用空间无法从入口到达");
});
it.each(["bed","kids-bed"])("%s 靠墙允许唯一完整使用侧，双人档仍须两侧同时可用",category=>{
  const room={...r,polygon:box(1500,2000,2900,4000)};
  const single=furniture(category,[900,2000,900],2500,2000,0),double=furniture(category,[1200,2000,900],2350,2000,0);
  const accept=placementChecker(d,room,[]);
  expect(clearUsageAlternatives(single,room.polygon,[])).toHaveLength(1);
  expect(accept(single,[])).toBe(true);expect(accept(double,[])).toBe(false);
});
