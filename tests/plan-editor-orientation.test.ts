import { afterEach, expect, it, vi } from "vitest";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { world, screen, hit, render } from "../miniprogram/pkg-design/lib/plan-editor/view2d/render";
import { dragHandle, handles } from "../miniprogram/pkg-design/lib/plan-editor/core/handles";
import { Plan3D } from "../miniprogram/pkg-design/lib/plan-editor/view3d/render";
import type { ThreeCamera, ThreeObject, ThreeNamespace } from "threejs-miniprogram";
vi.mock("../miniprogram/pkg-design/vendor/threejs", async () => {
  const { createScopedThreejs } = await import("threejs-miniprogram");
  return { createScopedThreejs: () => ({ ...createScopedThreejs({}), WebGLRenderer: class {
    setPixelRatio() {} setSize() {} setClearColor() {} render() {} dispose() {}
  } }) };
});
afterEach(() => vi.useRealTimers());
const view = { x: 3000, y: 2500, width: 400, height: 600, scale: .05 };
function plan() {
  const d = emptyDocument("orientation", "00000000-0000-4000-8000-000000000001", "方向回归");
  [[0,0],[6000,0],[6000,5000],[0,5000]].forEach(([x,y],i) => {
    d.nodes[`n${i}`] = { x,y };
    d.walls[`w${i}`] = { a:`n${i}`, b:`n${(i+1)%4}`, thickness:200, bottom:0, top:2800, structure:"partition" };
  });
  d.rooms.r = { name:"北侧空间", type:"living", anchor:{x:3000,y:2500}, floorMaterialId:"floor-wood-1", floorElevation:0, ceilingHeight:2800 };
  d.furniture.north = furniture("bed",[1500,2000,900],4000,3500,30);
  d.furniture.south = furniture("chair",[450,500,850],1500,1000,0);
  return d;
}
it("北在上、东在右，缩放平移后的屏幕坐标与文档坐标互逆", () => {
  for (const scale of [.01,.05,.2]) {
    const v = {...view,scale};
    expect(screen(v,{x:3000,y:3500}).y).toBeLessThan(v.height/2);
    expect(screen(v,{x:4000,y:2500}).x).toBeGreaterThan(v.width/2);
    for (const p of [{x:-1000,y:7000},{x:3200,y:1700}]) {
      expect(world(v,screen(v,p)).x).toBeCloseTo(p.x);
      expect(world(v,screen(v,p)).y).toBeCloseTo(p.y);
    }
  }
});
it("按显示位置点选和拖动家具，旋转把手保持同一方向", () => {
  const d = plan(), f = d.furniture.north, p = screen(view,f);
  expect(hit(d,world(view,p))).toBe("north");
  expect(world(view,{x:p.x,y:p.y-20}).y-f.y).toBeCloseTo(400);
  const handle = handles(f,view.scale).rotate;
  expect(dragHandle(f,world(view,screen(view,handle))).rotation).toBe(f.rotation);
});
it("结构与家具统一翻转，但名称和面积字形保持正向且面积位于名称下方", () => {
  const d = plan(), before = JSON.stringify(d), labels: {text:string;x:number;y:number;sy:number}[] = [];
  let transform = {sx:1,sy:1,x:0,y:0}; const stack:typeof transform[]=[];
  const base = {
    save(){stack.push({...transform});}, restore(){transform=stack.pop()!;},
    translate(x:number,y:number){transform.x+=x*transform.sx;transform.y+=y*transform.sy;},
    scale(x:number,y:number){transform.sx*=x;transform.sy*=y;},
    fillText(text:string,x:number,y:number){labels.push({text,x:transform.x+x*transform.sx,y:transform.y+y*transform.sy,sy:transform.sy});},
  };
  const ctx = new Proxy(base,{get(target,key){return (target as unknown as Record<PropertyKey,unknown>)[key]??(()=>{});}}) as unknown as CanvasRenderingContext2D;
  render(ctx,{...d,furniture:{}},view,null,undefined,new Set(),[],undefined,undefined,{confirmation:true});
  expect(labels).toHaveLength(2); expect(labels.every(l=>l.sy>0)).toBe(true);
  expect(labels[1].y-labels[0].y).toBeCloseTo(13);
  expect((labels[0].y+labels[1].y)/2).toBeCloseTo(view.height/2);
  expect(JSON.stringify(d)).toBe(before);
});
type Internals = { camera:ThreeCamera & {updateMatrixWorld(force:boolean):void}; three:ThreeNamespace;
  group:ThreeObject; furniture:ThreeObject; yaw:number; walk:{x:number;y:number;elevation:number;yaw:number;pitch:number}|null };
function project(scene:Plan3D,x:number,y:number,height:number) {
  const s=scene as unknown as Internals;
  s.camera.updateMatrixWorld(true);
  const p=new s.three.Vector3();p.set(x,height,-y);
  (p as unknown as {project(camera:ThreeCamera):void}).project(s.camera);
  return {x:(p.x+1)*200,y:(1-p.y)*300};
}
it("3D 几何和 2D 朝向一致，普通网格点选与真实相机投影互逆", () => {
  const d=plan(), before=JSON.stringify(d), scene=new Plan3D({},400,600,1), s=scene as unknown as Internals;
  try {
    scene.update(d);scene.prepareTransition(false);scene.transition(0,view);
    const a=project(scene,3000,3500,0),b=screen(view,{x:3000,y:3500});
    expect(a.x).toBeCloseTo(b.x,4);expect(a.y).toBeCloseTo(b.y,4);
    expect(s.group.scale.z).toBe(-1);expect(s.furniture.scale.z).toBe(-1);
    scene.transition(1,view);
    for(const yaw of [0,.4,-.7]){
      s.yaw=yaw;scene.draw();const f=d.furniture.north,p=project(scene,f.x,f.y,f.height);
      expect(scene.pick(p.x,p.y)).toBe("north");
      const ray=scene.ray(p.x,p.y),t=(f.height-ray.origin.y)/ray.direction.y;
      expect(ray.origin.x+t*ray.direction.x).toBeCloseTo(f.x,5);
      expect(ray.origin.z+t*ray.direction.z).toBeCloseTo(f.y,5);
    }
    scene.update({...d,rooms:{r:{...d.rooms.r,name:"已改名"}}});expect(s.group.scale.z).toBe(-1);
    expect(JSON.stringify(d)).toBe(before);
  } finally {scene.dispose();}
});
it("漫游向前增加文档 Y，向右增加 X；相机与返回 2D 使用原文档坐标", () => {
  vi.useFakeTimers(); const d=plan();d.furniture={}; const scene=new Plan3D({},400,600,1),s=scene as unknown as Internals;
  try {
    scene.update(d);expect(scene.setWalk(true)).toBe(true);vi.advanceTimersByTime(640);
    s.walk={x:3000,y:2500,elevation:0,yaw:0,pitch:0};scene.draw();
    expect(s.camera.position.z).toBe(-2500);
    expect(scene.ray(200,300).direction.z).toBeGreaterThan(0);
    scene.step(100,0);scene.step(0,100);
    expect(scene.walkPose).toMatchObject({x:3100,y:2600});
    expect(scene.view2d).toMatchObject({x:3100,y:2600});
    scene.orbit(10,0);expect(scene.ray(200,300).direction.x).toBeGreaterThan(0);
    scene.setWalk(false);vi.advanceTimersByTime(640);
  } finally {scene.dispose();}
});
