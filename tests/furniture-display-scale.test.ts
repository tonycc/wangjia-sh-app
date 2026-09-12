import { describe, expect, it } from "vitest";
import { furnitureDisplayScale, type FurnitureDisplayContext } from "../miniprogram/pkg-design/lib/floorplan/furniture-display-scale";
import { furnitureCorners, toEditable, validateFurniture } from "../miniprogram/pkg-design/lib/floorplan/furniture-edit";
import type { FurnitureItemView } from "../miniprogram/services/api";

const table = { slot_id: "table", name: "茶几", required_category: "coffee_table", role: "central",
  x_mm: 4000, y_mm: 4000, width_mm: 900, depth_mm: 600, height_mm: 750,
  orientation_deg: 0 } as FurnitureItemView;
const context = (size: number, items = [table]): FurnitureDisplayContext => ({
  polygon: [{x:0,y:0},{x:size,y:0},{x:size,y:size},{x:0,y:size}], items, walls: [],
});

describe("二维家具自适应展示", () => {
  it("大空间等比放大且不修改家具事实", () => {
    const original = JSON.stringify(table);
    const scale = furnitureDisplayScale(table, context(9000));
    expect(scale).toBeGreaterThan(1.6);
    expect(scale).toBeLessThanOrEqual(1.65);
    expect(JSON.stringify(table)).toBe(original);
  });
  it("小房间和缺少空间数据保持原比例", () => {
    expect(furnitureDisplayScale({...table,x_mm:2000,y_mm:2000},context(4000))).toBe(1);
    expect(furnitureDisplayScale(table)).toBe(1);
  });
  it("靠墙家具不会向墙外扩张", () => {
    expect(furnitureDisplayScale({...table,x_mm:300},context(9000))).toBe(1);
  });
  it("放大幅度受邻近家具约束", () => {
    const neighbor = {...table,slot_id:"other",x_mm:4700};
    expect(furnitureDisplayScale(table,context(9000,[table,neighbor]))).toBeLessThan(1.2);
  });
  it("内墙限制展示尺寸", () => {
    const room = context(9000);
    room.walls = [{p0:{x:4340,y:2000},p1:{x:4340,y:6000},thicknessMm:80}];
    expect(furnitureDisplayScale(table,room)).toBe(1);
  });
  it("远离斜墙的合法家具不受整条墙的包围框阻挡", () => {
    const item = { ...table, x_mm: 2500, y_mm: 6500 };
    const room = context(9000, [item]);
    room.polygon = [{x:0,y:0},{x:9000,y:9000},{x:0,y:9000}];
    room.walls = [{p0:{x:0,y:0},p1:{x:9000,y:9000},thicknessMm:100}];
    expect(validateFurniture([toEditable(item)], room.polygon, room.walls)).toEqual([]);
    const scale = furnitureDisplayScale(item, room);
    expect(scale).toBeGreaterThan(1.2);
    expect(scale).toBe(furnitureDisplayScale(item, { ...room, walls: [] }));
  });
  it("中央家具放大仍受斜内墙的真实厚度限制", () => {
    const item = { ...table, y_mm: 5000 };
    const room = context(9000, [item]);
    room.walls = [{p0:{x:2000,y:2000},p1:{x:7000,y:7000},thicknessMm:100}];
    const scale = furnitureDisplayScale(item, room);
    expect(scale).toBeGreaterThan(1);
    expect(scale).toBeLessThan(1.3);
    const corners = furnitureCorners(item.x_mm, item.y_mm, item.width_mm * scale,
      item.depth_mm * scale, item.orientation_deg);
    // 此处直线为 y=x，距离由解析式核验，避免复用被测相交算法。
    expect(Math.min(...corners.map(point => (point.y - point.x) / Math.SQRT2))).toBeGreaterThanOrEqual(49);
    expect(furnitureDisplayScale(item, { ...room, walls: [] })).toBeGreaterThan(1.6);
  });
  it("与斜墙平行的旋转家具按真实轮廓放大", () => {
    const item = { ...table, y_mm: 4000 + 400 * Math.SQRT2, width_mm: 1200,
      depth_mm: 500, orientation_deg: 135 };
    const room = context(9000, [item]);
    room.walls = [{p0:{x:2000,y:2000},p1:{x:7000,y:7000},thicknessMm:100}];
    const scale = furnitureDisplayScale(item, room);
    expect(scale).toBeGreaterThan(1.35);
    expect(scale).toBeLessThanOrEqual(1.4);
    const corners = furnitureCorners(item.x_mm, item.y_mm, item.width_mm * scale,
      item.depth_mm * scale, item.orientation_deg);
    expect(Math.min(...corners.map(point => (point.y - point.x) / Math.SQRT2))).toBeGreaterThanOrEqual(49);
  });
  it("已经接触斜内墙时不再放大", () => {
    const item = { ...table, y_mm: 4750 + 50 * Math.SQRT2 };
    const room = context(9000, [item]);
    room.walls = [{p0:{x:2000,y:2000},p1:{x:7000,y:7000},thicknessMm:100}];
    expect(furnitureDisplayScale(item, room)).toBe(1);
  });
  it("凹形边界阻止图标跨出房间", () => {
    const room = context(8000);
    room.polygon = [{x:0,y:0},{x:8000,y:0},{x:8000,y:3600},{x:4300,y:3600},
      {x:4300,y:4400},{x:8000,y:4400},{x:8000,y:8000},{x:0,y:8000}];
    expect(furnitureDisplayScale(table,room)).toBe(1);
  });
  it("固定安装设备保持真实轮廓", () => {
    expect(furnitureDisplayScale({...table,required_category:"kitchen_sink"},context(9000))).toBe(1);
  });
});

describe("会客组联合展示", () => {
  const sofa = { ...table, slot_id: "sofa", required_category: "sofa", name: "沙发",
    x_mm: 3000, width_mm: 3300, depth_mm: 1350 } as FurnitureItemView;
  const coffee = { ...table, x_mm: 4500 };
  const chairs = [-1, 1].map(side => ({ ...table, slot_id: `chair${side}`, required_category: "chair",
    x_mm: 4500, y_mm: 4000 + side * 1380, width_mm: 650, depth_mm: 650, orientation_deg: side * -90 }));
  const group = [sofa, coffee, ...chairs];
  it("以主沙发为基准，同时保留茶几和两把座椅的视觉间隙", () => {
    const room = context(9000, group);
    const sofaScale = furnitureDisplayScale(sofa, room);
    const teaScale = furnitureDisplayScale(coffee, room);
    const chairScale = furnitureDisplayScale(chairs[0], room);
    expect(sofaScale).toBe(1);
    expect(teaScale).toBeGreaterThan(1.5);
    expect(coffee.width_mm * teaScale / sofa.width_mm).toBeGreaterThan(0.4);
    expect(coffee.x_mm - sofa.x_mm - sofa.depth_mm / 2 - coffee.depth_mm * teaScale / 2).toBeGreaterThanOrEqual(199);
    expect(1380 - coffee.width_mm * teaScale / 2 - chairs[0].depth_mm * chairScale / 2).toBeGreaterThanOrEqual(199);
    expect(furnitureDisplayScale(chairs[1], room)).toBe(chairScale);
  });
  it("输入顺序和拖拽单件绘制不改变组合结果，也不回写布局数据", () => {
    const original = JSON.stringify(group);
    expect(furnitureDisplayScale(coffee, context(9000, [...group].reverse())))
      .toBe(furnitureDisplayScale(coffee, context(9000, group)));
    expect(JSON.stringify(group)).toBe(original);
  });
});
