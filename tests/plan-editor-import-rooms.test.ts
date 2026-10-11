import { expect, it } from "vitest";
import { importStructure } from "../miniprogram/pkg-design/lib/plan-editor/core/import";
const loop = (points: number[][]) => ({ curves: points.map(([x, y], i) => ({ p0: { x, y }, p1: { x: points[(i + 1) % points.length][0], y: points[(i + 1) % points.length][1] } })) });
const outline = [[0, 0], [6000, 0], [6000, 6000], [0, 6000]];
const walls = (points: number[][], prefix = "w") => loop(points).curves.map((location, i) => ({ id: `${prefix}${i}`, location, thickness: 200 }));
const snapshot = () => ({ id: "00000000-0000-4000-8000-000000000001", floor_plan_snapshot_id: "00000000-0000-4000-8000-000000000002", edit_revision: 0,
  rooms: [{ id: "source", roomName: "卧室", roomType: "bedroom", floorElevation: 200, roomContour: loop([[100, 100], [5900, 100], [5900, 5900], [100, 5900]]) }],
  walls: walls(outline), openings: [], element_mesh_summary: [] as Record<string, unknown>[] });
it("房间自检统一扣除柱和楼板洞，不因有效地面减少误报边界偏差", () => {
  const input = snapshot();
  input.element_mesh_summary = [
    { tp: "floorHole", geomLoop2d: loop([[2000, 2000], [4000, 2000], [4000, 4000], [2000, 4000]]) },
    { tp: "pillar", geomLoop2d: loop([[100, 100], [1100, 100], [1100, 1100], [100, 1100]]) },
  ];
  const result = importStructure(input, "p", "测试");
  expect(result.issues.filter(i => i.code.startsWith("room_"))).toEqual([]);
  expect(Object.values(result.document.structuralElements).map(e => e.kind)).toEqual(["floor_hole", "pillar"]);
  expect(Object.values(result.document.rooms)).toHaveLength(1);
});
it("完全不重叠的封闭区域不继承另一间卧室的类型、名称或标高", () => {
  const input = snapshot();
  input.walls.push(...walls([[8000, 0], [11000, 0], [11000, 3000], [8000, 3000]], "extra"));
  const result = importStructure(input, "p", "测试");
  const rooms = Object.values(result.document.rooms);
  expect(rooms).toHaveLength(2);
  expect(rooms.filter(r => r.type === "bedroom")).toHaveLength(1);
  expect(rooms.find(r => r.type === "unknown")).toMatchObject({ name: "未命名房间", floorElevation: 0 });
  expect(result.issues.map(i => i.code)).toContain("room_unmatched");
  expect(result.issues.map(i => i.code)).not.toContain("room_missing");
});
it("真实缺少源边界覆盖仍报自检问题，不能用扣障碍修正掩盖", () => {
  const input = snapshot();
  // 墙体中间有明确隔墙，但来源仍声明一个完整房间。
  input.walls.push({ id: "split", location: { p0: { x: 3000, y: 0 }, p1: { x: 3000, y: 6000 } }, thickness: 200 });
  const result = importStructure(input, "p", "测试");
  expect(Object.values(result.document.rooms)).toHaveLength(2);
  expect(result.issues.filter(i => i.code === "room_overlap")).toHaveLength(2);
});


it("实墙相接但中心线相距 60mm 时，按源边界补虚拟连接而不移动实墙", () => {
  const input = snapshot();
  input.walls.forEach(w => { w.thickness = 240; });
  input.walls.push({ id: "split", location: { p0: { x: 60, y: 3000 }, p1: { x: 6000, y: 3000 } }, thickness: 120 });
  input.rooms = [
    { ...input.rooms[0], id: "lower", roomContour: loop([[120, 120], [5880, 120], [5880, 2940], [120, 2940]]) },
    { ...input.rooms[0], id: "upper", roomType: "kitchen", roomContour: loop([[120, 3060], [5880, 3060], [5880, 5880], [120, 5880]]) },
  ];
  const result = importStructure(input, "p", "测试");
  expect(Object.values(result.document.rooms).map(r => r.type).sort()).toEqual(["bedroom", "kitchen"]);
  expect(result.issues.filter(i => i.code.startsWith("room_"))).toEqual([]);
  const virtuals = Object.values(result.document.walls).filter(w => w.structure === "virtual");
  expect(virtuals).toHaveLength(1);
  expect(virtuals[0].thickness).toBe(0);
  const real = Object.values(result.document.walls).find(w => w.thickness === 120)!;
  expect(result.document.nodes[real.a]).toEqual({ x: 60, y: 3000 });
  expect(importStructure(input, "p", "测试")).toEqual(result);
});


it("虚拟连接不跨越实体墙之外的真实空隙", () => {
  const input = snapshot();
  input.walls.forEach(w => { w.thickness = 240; });
  input.walls.push({ id: "split", location: { p0: { x: 300, y: 3000 }, p1: { x: 6000, y: 3000 } }, thickness: 120 });
  const result = importStructure(input, "p", "测试");
  expect(Object.values(result.document.rooms)).toHaveLength(1);
  expect(Object.values(result.document.walls).filter(w => w.structure === "virtual")).toEqual([]);
});
it("没有源房间边界证据时不自动补虚拟连接", () => {
  const input = snapshot();
  input.rooms = [];
  input.walls.forEach(w => { w.thickness = 240; });
  input.walls.push({ id: "split", location: { p0: { x: 60, y: 3000 }, p1: { x: 6000, y: 3000 } }, thickness: 120 });
  const result = importStructure(input, "p", "测试");
  expect(Object.values(result.document.rooms)).toHaveLength(1);
  expect(Object.values(result.document.walls).filter(w => w.structure === "virtual")).toEqual([]);
});


it.each([
  [{ tp: "door", doorType: 4 }, "sliding_door"],
  [{ tp: "door", doorType: "4" }, "sliding_door"],
  [{ opening_kind: "door", opening_subtype: "door:4" }, "sliding_door"],
  [{ opening_kind: "sliding_door" }, "sliding_door"],
  [{ tp: "door", doorType: 1 }, "swing_door"],
  [{ tp: "opening" }, "opening"],
  [{ tp: "window", windowType: 1 }, "window"],
] as const)("保留源洞口门型，不把宽推拉门画成巨型平开门 %j", (metadata, kind) => {
  const input = { ...snapshot(), openings: [{ ...metadata, id: "opening", host_ids: ["w0"],
    plan_span: [{ x: 300, y: 0 }, { x: 5700, y: 0 }], sill_mm: 0, head_mm: 2400 }] };
  const d = importStructure(input, "p", "门型回归").document;
  const [opening] = Object.values(d.openings);
  expect(opening).toMatchObject({ kind, width: 5400, sill: 0, head: 2400 });
});

it.each(["pillar","floorHole"])("源边界沿 %s 绕行时，不生成结构障碍边缘的虚拟房间",kind=>{
  const input=snapshot();
  input.rooms[0].roomContour=loop([[100,100],[4800,100],[4800,1100],[5900,1100],[5900,5900],[100,5900]]);
  input.element_mesh_summary=[{tp:kind,geomLoop2d:loop([[4800,100.008],[5900,100.008],[5900,1100],[4800,1100]])}];
  const before=JSON.stringify(input),result=importStructure(input,"p","结构边界回归");
  expect(Object.values(result.document.rooms)).toHaveLength(1);
  expect(Object.values(result.document.walls).filter(w=>w.structure==="virtual")).toHaveLength(0);
  expect(Object.values(result.document.structuralElements)).toHaveLength(1);
  expect(result.issues.filter(i=>i.code.startsWith("room_"))).toEqual([]);
  expect(JSON.stringify(input)).toBe(before);
});
it("柱边真正跨越空地的开放分区仍保留，不能把梁当作地面障碍",()=>{
  const input=snapshot();
  input.rooms=[{...input.rooms[0],roomContour:loop([[100,100],[3000,100],[3000,5900],[100,5900]])},
    {...input.rooms[0],id:"other",roomType:"kitchen",roomContour:loop([[3000,100],[5900,100],[5900,5900],[3000,5900]])}];
  input.element_mesh_summary=[{tp:"pillar",geomLoop2d:loop([[2900,100],[3100,100],[3100,1100],[2900,1100]])},
    {tp:"beam",geomLoop2d:loop([[2900,1100],[3100,1100],[3100,5900],[2900,5900]]),interval:{s:2400,e:2800}}];
  const result=importStructure(input,"p","开放分区回归");
  expect(Object.values(result.document.rooms).map(r=>r.type).sort()).toEqual(["bedroom","kitchen"]);
  expect(Object.values(result.document.walls).some(w=>w.structure==="virtual")).toBe(true);
  expect(Object.values(result.document.structuralElements).map(e=>e.kind)).toEqual(["pillar","beam"]);
});

it.each([["起居室","living"],["living_room","living"],["master_bedroom","bedroom"],["走廊","hallway"],["门厅","hallway"],["hallway","hallway"],["洗衣房","balcony"],["laundry","balcony"],["自定义","unknown"]])("明确源用途 %s 映射到 %s，不按名称猜测用途",(type,expected)=>{
  const input=snapshot();input.rooms[0].roomType=type;
  const d=importStructure(input,"p","用途回归").document;
  expect(Object.values(d.rooms)[0].type).toBe(expected);
});


it("实墙实体相接的双边转角也补源边界连接，不合并两个源房间", () => {
  const input = snapshot();
  input.walls.forEach(w => { w.thickness = 240; });
  input.walls.push(
    { id: "lower", location: { p0: { x: 3000, y: 3000 }, p1: { x: 3000, y: 6000 } }, thickness: 120 },
    { id: "left", location: { p0: { x: 0, y: 3000 }, p1: { x: 3000, y: 3000 } }, thickness: 120 },
    { id: "upper", location: { p0: { x: 3031, y: 0 }, p1: { x: 3031, y: 2921 } }, thickness: 240 },
    { id: "right", location: { p0: { x: 3031, y: 2921 }, p1: { x: 6000, y: 2921 } }, thickness: 240 },
  );
  input.rooms = [
    { ...input.rooms[0], id: "nw", roomType: "balcony", roomContour: loop([[120, 120], [2911, 120], [2911, 2940], [120, 2940]]) },
    { ...input.rooms[0], id: "se", roomContour: loop([[3060, 3041], [5880, 3041], [5880, 5880], [3060, 5880]]) },
    { ...input.rooms[0], id: "sw", roomType: "kitchen", roomContour: loop([[120, 3060], [2940, 3060], [2940, 5880], [120, 5880]]) },
    { ...input.rooms[0], id: "ne", roomType: "bathroom", roomContour: loop([[3151, 120], [5880, 120], [5880, 2801], [3151, 2801]]) },
  ];
  const before = JSON.stringify(input), result = importStructure(input, "p", "转角连接");
  expect(Object.values(result.document.rooms).map(r => r.type).sort()).toEqual(["balcony", "bathroom", "bedroom", "kitchen"]);
  expect(result.issues.filter(i => i.code.startsWith("room_"))).toEqual([]);
  expect(Object.values(result.document.nodes)).toContainEqual({ x: 3000, y: 3000 });
  expect(JSON.stringify(input)).toBe(before);
  expect(importStructure(input, "p", "转角连接")).toEqual(result);
  // 移除源房间证据后不猜测分界；实体与源边界必须同时成立。
  const withoutSource = importStructure({ ...input, rooms: [] }, "p", "无源分界");
  expect(Object.values(withoutSource.document.rooms)).toHaveLength(3);
  expect(Object.values(withoutSource.document.walls).filter(w => w.structure === "virtual")).toEqual([]);
});

it("真实飘窗户型的阳台和卧室保持独立用途，不能把阳台并入卧室", async () => {
  const input = (await import("./fixtures/plan-editor-real/kujiale-fec276dcb30f.json")).default;
  const before = JSON.stringify(input), result = importStructure(input, "p", "真实转角连接");
  expect(Object.values(result.document.rooms).filter(r => r.type === "balcony")).toHaveLength(1);
  expect(result.issues.filter(i => i.code === "room_missing" && i.id === "room-1")).toEqual([]);
  expect(JSON.stringify(input)).toBe(before);
});


it("真实缺门数据保留结构失败，不伪造三间卫生间的入口", async () => {
  const input = (await import("./fixtures/plan-editor-real/kujiale-19de68f69628.json")).default;
  const { analyzeCirculation } = await import("../miniprogram/pkg-design/lib/plan-editor/core/circulation");
  const before = JSON.stringify(input), { document } = importStructure(input, "p", "缺门来源验收");
  const bathrooms = Object.entries(document.rooms).filter(([, r]) => r.type === "bathroom").map(([id]) => id);
  expect(bathrooms).toHaveLength(3);
  expect(Object.values(document.openings).filter(o => o.kind !== "window")).toHaveLength(3);
  const analysis = analyzeCirculation(document);
  expect([...analysis.house.unreachableRooms].sort()).toEqual([...bathrooms].sort());
  for (const id of bathrooms) {
    const group = analysis.topology.byRoom.get(id)!;
    expect(analysis.checks.get(group.id)!.structuralReasons).toContain("未识别可验证的房间入口");
  }
  expect(JSON.stringify(input)).toBe(before);
});

it("已独立分区的贴墙转角不补冗余连接，不重复规范化正常墙图", () => {
  const input = snapshot();
  input.walls.forEach(w => { w.thickness = 240; });
  input.walls.push(
    { id: "split", location: { p0: { x: 3000, y: 100 }, p1: { x: 3000, y: 6000 } }, thickness: 120 },
    { id: "corner", location: { p0: { x: 0, y: 100 }, p1: { x: 3000, y: 100 } }, thickness: 120 },
  );
  input.rooms = [
    { ...input.rooms[0], id: "left", roomContour: loop([[120, 160], [2940, 160], [2940, 5880], [120, 5880]]) },
    { ...input.rooms[0], id: "right", roomType: "balcony", roomContour: loop([[3060, 120], [5880, 120], [5880, 5880], [3060, 5880]]) },
  ];
  const result = importStructure(input, "p", "正常转角");
  expect(Object.values(result.document.rooms).map(r => r.type).sort()).toEqual(["balcony", "bedroom"]);
  expect(result.issues.filter(i => i.code.startsWith("room_"))).toEqual([]);
  expect(Object.values(result.document.walls).filter(w => w.structure === "virtual")).toEqual([]);
});

it("名称洗衣房且用途未知时映射为阳台，其它自定义名仍不猜测", () => {
  const laundry = snapshot();
  laundry.rooms[0].roomType = "自定义";
  laundry.rooms[0].roomName = "洗衣房";
  expect(Object.values(importStructure(laundry, "p", "洗衣房名称").document.rooms)[0].type).toBe("balcony");
  const other = snapshot();
  other.rooms[0].roomType = "自定义";
  other.rooms[0].roomName = "杂物间";
  expect(Object.values(importStructure(other, "p", "自定义名").document.rooms)[0].type).toBe("unknown");
});
it.each([["主卫","bathroom"],["次卫","bathroom"],["客卫","bathroom"],["公卫","bathroom"],["卫生间2","bathroom"],["洗手间","bathroom"],["主卫走廊","unknown"]])("用途未知时明确卫生间名称 %s 映射到 %s", (name, expected) => {
  const room = snapshot();
  room.rooms[0].roomType = "自定义";
  room.rooms[0].roomName = name;
  expect(Object.values(importStructure(room, "p", "卫生间名称").document.rooms)[0].type).toBe(expected);
});
