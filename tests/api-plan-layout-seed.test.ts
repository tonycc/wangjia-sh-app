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
