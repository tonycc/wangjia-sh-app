import { afterEach, expect, it, vi } from "vitest";

vi.mock("../miniprogram/services/session", () => ({
  getSession: () => ({ user_id: "test", session_token: "test-token" }),
  clearSession: vi.fn(),
  saveSession: vi.fn(),
}));

import { readPlanLayoutSeed } from "../miniprogram/services/api";

afterEach(() => vi.unstubAllGlobals());

function respond(statusCode: number, data: unknown) {
  vi.stubGlobal("wx", {
    request(options: WechatMiniprogram.RequestOption) {
      options.success?.({
        statusCode,
        data,
        header: {},
        cookies: [],
        errMsg: "ok",
      } as unknown as WechatMiniprogram.RequestSuccessCallbackResult);
    },
  });
}

const bed = {
  categoryId: "bed",
  presetId: "bed-1",
  x: 2500,
  y: 2500,
  rotation: 0,
  width: 1500,
  depth: 2000,
  height: 900,
  locked: false,
  origin: "auto",
};

it("404 表示没有运营布局，5xx 和损坏载荷继续抛出", async () => {
  const urls: string[] = [];
  vi.stubGlobal("wx", {
    request(options: WechatMiniprogram.RequestOption) {
      urls.push(options.url);
      const missing = options.url.includes("missing");
      options.success?.({
        statusCode: missing ? 404 : 500,
        data: { detail: missing ? "没有运营布局" : "运营布局种子无法读取" },
        header: {},
        cookies: [],
        errMsg: "ok",
      } as unknown as WechatMiniprogram.RequestSuccessCallbackResult);
    },
  });
  await expect(readPlanLayoutSeed("missing")).resolves.toBeNull();
  await expect(readPlanLayoutSeed("snap-down")).rejects.toMatchObject({ statusCode: 500 });
  expect(urls.every(url => url.includes("/api/v1/plan-layout-seeds/"))).toBe(true);
  expect(urls[0]).toContain("missing");
});

it("200 返回世界毫米家具表，字段不合法时拒绝整包", async () => {
  respond(200, { schemaVersion: 1, catalogVersion: "1", generatorVersion: "1", furniture: { "seed-bed": bed } });
  await expect(readPlanLayoutSeed("00000000-0000-4000-8000-000000000001")).resolves.toEqual({
    schemaVersion: 1,
    catalogVersion: "1",
    generatorVersion: "1",
    furniture: { "seed-bed": bed },
  });
  respond(200, { schemaVersion: 2, catalogVersion: "1", generatorVersion: "1", furniture: {} });
  await expect(readPlanLayoutSeed("bad-schema")).rejects.toThrow("运营布局种子无效");
});

it("保留墙饰离地高度，超出范围时拒绝整包", async () => {
  const seed = (elevation: unknown) => ({ schemaVersion: 1, catalogVersion: "1", generatorVersion: "1", furniture: { art: { ...bed, categoryId: "wall-art", elevation } } });
  for (const value of [0, 1300, 4000]) {
    respond(200, seed(value));
    expect((await readPlanLayoutSeed("s"))!.furniture.art.elevation).toBe(value);
  }
  respond(200, seed(null));
  expect((await readPlanLayoutSeed("s"))!.furniture.art).not.toHaveProperty("elevation");
  for (const value of [-1, 4001, "1300"]) {
    respond(200, seed(value));
    await expect(readPlanLayoutSeed("s")).rejects.toThrow("运营布局种子无效");
  }
});

const structure = () => ({
  nodes: { n1: { x: 0, y: 0 }, n2: { x: 4000, y: 0 } },
  walls: { w1: { a: "n1", b: "n2", thickness: 200, bottom: 0, top: 2800, structure: "partition" } },
  openings: { o1: { wallId: "w1", offset: 1000, width: 900, sill: 0, head: 2100, kind: "swing_door" } },
  rooms: { r1: { type: "bedroom", name: "主卧", floorMaterialId: "floor-wood-1", floorElevation: 0, ceilingHeight: 2800, anchor: { x: 1, y: 1 } } },
});
const seedWith = (extra: object) => ({ schemaVersion: 1, catalogVersion: "1", generatorVersion: "1", furniture: {}, ...extra });

it("读取运营改过的墙体和空间名，门向缺省统一为 null", async () => {
  const value = structure(), rooms = { r1: { name: "儿童房", type: "bedroom" } };
  respond(200, seedWith({ structure: value, rooms }));
  const seed = (await readPlanLayoutSeed("s"))!;
  expect(seed.rooms).toEqual(rooms);
  expect(seed.structure).toEqual({ ...value, openings: { o1: { ...value.openings.o1, hinge: null, swingSide: null } } });
  respond(200, seedWith({ structure: null, rooms: {} }));
  const plain = (await readPlanLayoutSeed("s"))!;
  expect(plain).not.toHaveProperty("structure"); expect(plain).not.toHaveProperty("rooms");
});

it("读取运营设置的墙面材质：未设置或为 null 时不写该字段，不认识的材质保留，格式不合法时拒绝整包", async () => {
  const seed = (wallMaterialId: unknown) => {
    const value: any = structure(); value.rooms.r1.wallMaterialId = wallMaterialId;
    return seedWith({ structure: value, rooms: { r1: { name: "主卧", type: "bedroom", wallMaterialId } } });
  };
  for (const id of ["wall-tile-1", "wall-future-9"]) {
    respond(200, seed(id));
    const result = (await readPlanLayoutSeed("s"))!;
    expect([result.rooms!.r1.wallMaterialId, result.structure!.rooms.r1.wallMaterialId]).toEqual([id, id]);
  }
  for (const id of [null, undefined]) {
    respond(200, seed(id));
    expect(JSON.stringify(await readPlanLayoutSeed("s"))).not.toContain("wallMaterialId");
  }
  for (const id of ["", 1, {}]) {
    respond(200, seed(id));
    await expect(readPlanLayoutSeed("s")).rejects.toThrow("运营布局种子无效");
  }
});

it.each<[string, (s: any) => void]>([
  ["墙引用不存在的节点", s => { s.walls.w1.b = "missing"; }],
  ["墙引用对象原型字段", s => { s.walls.w1.b = "toString"; }],
  ["洞口引用不存在的墙", s => { s.openings.o1.wallId = "missing"; }],
  ["墙顶不高于墙底", s => { s.walls.w1.top = 0; }],
  ["实体墙厚度为零", s => { s.walls.w1.thickness = 0; }],
  ["虚拟墙有厚度", s => { s.walls.w1.structure = "virtual"; }],
  ["洞口顶不高于下沿", s => { s.openings.o1.head = 0; }],
  ["未知洞口类型", s => { s.openings.o1.kind = "arch"; }],
  ["未知开门方向", s => { s.openings.o1.hinge = "middle"; }],
  ["使用保留标识", s => { s.nodes.constructor = { x: 0, y: 0 }; }],
  ["空间缺少定位点", s => { delete s.rooms.r1.anchor; }],
  ["缺少墙体集合", s => { delete s.walls; }],
])("墙体无效时拒绝整包：%s", async (_name, breakIt) => {
  const value = structure(); breakIt(value);
  respond(200, seedWith({ structure: value }));
  await expect(readPlanLayoutSeed("s")).rejects.toThrow("运营布局种子无效");
});
