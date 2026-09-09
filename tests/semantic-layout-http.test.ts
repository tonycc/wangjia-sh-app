import { afterEach, expect, it, vi } from "vitest";
import { env } from "../miniprogram/config/env";
import { saveSession, type AuthSession } from "../miniprogram/services/session";
import { getStructureLayout, saveLayoutOverride, prepareRenderBindings, createRenderJob, getApiErrorCode, type StructureLayout } from "../miniprogram/services/api";
import { toEditable, toOverrideItem } from "../miniprogram/pkg-design/lib/floorplan/furniture-edit";
import { toThreeFurnitureItems } from "../miniprogram/pkg-design/lib/floorplan/three-scene";
import { createRenderJobWithPreparedBindings, RenderLayoutReconfirmationRequired } from "../miniprogram/pkg-design/lib/render-space/prepare-create";

// 仅由平台隔离测试服务显式启动；禁止访问开发/业务服务。
const endpoint = (globalThis as typeof globalThis & {
  process: { env: Record<string, string | undefined> };
}).process.env.SEM_LAYOUT_HTTP_URL;
const originalUrl = env.apiBaseUrl;
afterEach(() => { env.apiBaseUrl = originalUrl; vi.unstubAllGlobals(); });

it.skipIf(!endpoint)("真实 HTTP：编辑保存、过期/并发拒绝、确认建单和历史冻结", async () => {
  const origin = new URL(endpoint!);
  expect(origin.protocol).toBe("http:");
  expect(origin.hostname).toBe("127.0.0.1");
  expect(origin.port).not.toBe("");
  env.apiBaseUrl = origin.origin;
  const storage = new Map<string, unknown>();
  const requests: string[] = [];
  vi.stubGlobal("wx", {
    getStorageSync: (key: string) => storage.get(key) ?? "",
    setStorageSync: (key: string, value: unknown) => storage.set(key, value),
    removeStorageSync: (key: string) => storage.delete(key),
    request: (options: {
      url: string; method: string; header: Record<string, string>; data?: unknown;
      success: (result: { statusCode: number; data: unknown }) => void;
      fail: (error: { errMsg: string }) => void;
    }) => {
      expect(new URL(options.url).origin).toBe(origin.origin);
      requests.push(`${options.method} ${new URL(options.url).pathname}`);
      const controller = new AbortController();
      void fetch(options.url, {
        method: options.method, headers: options.header as Record<string, string>,
        body: options.data === undefined ? undefined : JSON.stringify(options.data), signal: controller.signal,
      }).then(async (response) => options.success?.({
        statusCode: response.status, data: await response.json(),
      })).catch((error: Error) => options.fail?.({ errMsg: error.message }));
      return { abort: () => controller.abort() };
    },
  });
  const fixture = await fetch(`${origin.origin}/__acceptance/fixture`).then(r => r.json()) as {
    snapshot: string; room: string; scenario: string; session: AuthSession;
  };
  saveSession(fixture.session);
  let layout = await getStructureLayout(fixture.snapshot);
  const bodyFor = (value: StructureLayout) => ({
    expected_revision: value.layout_revision,
    expected_structure_hash: value.structure_hash,
    expected_ruleset_version: value.ruleset_version,
    rooms: value.rooms.filter(r => r.room_id === fixture.room).map(r => ({
      room_id: r.room_id, items: r.items.map(item => toOverrideItem(toEditable(item))),
    })),
  });
  const initial = bodyFor(layout);
  expect(initial.rooms[0].items.length).toBeGreaterThan(0);
  const firstSaves = await Promise.allSettled([
    saveLayoutOverride(fixture.snapshot, initial), saveLayoutOverride(fixture.snapshot, initial),
  ]);
  expect(firstSaves.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect((firstSaves.find(r => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 });
  layout = await getStructureLayout(fixture.snapshot);
  expect(layout.layout_revision).toBe(initial.expected_revision! + 1);
  const normalize = (items: typeof initial.rooms[0]["items"]) => items.map(item => ({
    ...item, orientation_deg: ((item.orientation_deg % 360) + 360) % 360,
  }));
  expect(normalize(layout.rooms.find(r => r.room_id === fixture.room)!.items)).toEqual(normalize(initial.rooms[0].items));
  await expect(saveLayoutOverride(fixture.snapshot, initial)).rejects.toMatchObject({ statusCode: 409 });
  const concurrent = await Promise.allSettled([
    saveLayoutOverride(fixture.snapshot, bodyFor(layout)),
    saveLayoutOverride(fixture.snapshot, bodyFor(layout)),
  ]);
  expect(concurrent.filter(r => r.status === "fulfilled")).toHaveLength(1);
  const rejected = concurrent.find(r => r.status === "rejected") as PromiseRejectedResult;
  expect(rejected.reason).toMatchObject({ statusCode: 409 });
  layout = await getStructureLayout(fixture.snapshot);
  const input = {
    snapshotId: fixture.snapshot, styleTemplateId: "style-modern-minimal", structureRoomIds: [fixture.room],
    createBody: {
      plan_id: "kjl-sz-sunshine-a2", style_template_id: "style-modern-minimal",
      structure_snapshot_id: fixture.snapshot, structure_room_ids: [fixture.room],
      room_cameras: [{ room_id: fixture.room, eye_x_mm: -17800, eye_y_mm: -1700,
        target_x_mm: -14500, target_y_mm: 500, eye_height_mm: 1800, target_height_mm: 1800, fov_horizontal_deg: 65 }],
    },
  };
  const invalidations = fixture.scenario.startsWith("sofa-") ? ["expire", "save", "shape"] : ["expire", "save"];
  for (const invalidation of invalidations) {
    const start = requests.length;
    await expect(createRenderJobWithPreparedBindings(input, {
      prepare: prepareRenderBindings, getErrorCode: getApiErrorCode, nextIdempotencyKey: () => `http-${invalidation}`,
      create: async (body, options) => {
        if (invalidation === "expire") await fetch(`${origin.origin}/__acceptance/expire`, { method: "POST" });
        else if (invalidation === "shape") await fetch(`${origin.origin}/__acceptance/sofa-change`, { method: "POST" });
        else layout = await saveLayoutOverride(fixture.snapshot, bodyFor(layout));
        return createRenderJob(body, options);
      },
    })).rejects.toBeInstanceOf(RenderLayoutReconfirmationRequired);
    expect(requests.slice(start).filter(r => r.endsWith("/prepare"))).toHaveLength(1);
    expect(requests.slice(start).filter(r => r.endsWith("/render-jobs"))).toHaveLength(1);
    if (invalidation === "shape") await fetch(`${origin.origin}/__acceptance/sofa-change`, { method: "POST" });
  }
  const frozen = () => fetch(`${origin.origin}/__acceptance/frozen`).then(r => r.json());
  expect((await frozen()).specs).toHaveLength(0);
  const job = await createRenderJobWithPreparedBindings(input, {
    prepare: prepareRenderBindings, create: createRenderJob, getErrorCode: getApiErrorCode,
    nextIdempotencyKey: () => "http-confirmed",
  });
  expect(job.id).toBeTruthy();
  const before = await frozen();
  expect(before.specs).toHaveLength(1);
  expect(before.queued).toBe(1);
  const items = layout.rooms.find(r => r.room_id === fixture.room)!.items;
  const instances = before.specs[0].design.furniture_instances as Array<Record<string, unknown>>;
  expect(instances).toHaveLength(items.length);
  for (const item of items) {
    const saved = instances.find(i => i.slot_id === item.slot_id)!;
    expect(saved).toBeTruthy();
    for (const key of ["required_category", "mounting_mode", "base_elevation_mm", "support_slot_id",
      "group_id", "parent_slot_id", "seat_index", "dining_rule_version", "sofa_geometry"] as const) {
      expect(saved[key] ?? null).toEqual(item[key] ?? null);
    }
    expect(saved.asset_id).toBe(layout.asset_bindings?.find(b => b.slot_id === item.slot_id)?.design_asset_id);
  }
  if (fixture.scenario === "dining") {
    const table = items.find(i => i.required_category === "dining_table")!;
    const chairs = items.filter(i => i.required_category === "dining_chair");
    expect(chairs.length).toBeGreaterThan(0);
    expect(table.group_id).toBeTruthy();
    for (const chair of chairs) {
      expect(chair.group_id).toBe(table.group_id);
      expect(chair.parent_slot_id).toBe(table.slot_id);
    }
    expect(chairs.some(i => i.seat_index === 0)).toBe(true);
    expect(items.some(i => i.required_category === "dining_set")).toBe(false);
  }
  if (fixture.scenario === "wall" || fixture.scenario === "kitchen_wall_cabinet") {
    const lamp = items.find(i => i.required_category === (fixture.scenario === "wall" ? "wall_lamp" : fixture.scenario))!;
    expect(lamp.mounting_mode).toBe("wall");
    expect(lamp.base_elevation_mm).toBe(1200);
    expect(toThreeFurnitureItems(layout, fixture.room).find(i => i.slotId === lamp.slot_id)?.baseElevationMm).toBe(1200);
  }
  if (fixture.scenario.startsWith("sofa-")) {
    const sofa = items.find(i => i.required_category === "sofa")!;
    expect(sofa.sofa_geometry?.chaise_side).toBe(fixture.scenario.split("-")[1]);
    expect(sofa.width_mm).toBe(2800);
    expect(sofa.depth_mm).toBe(1700);
  }
  if (fixture.scenario === "rug") expect(items.some(i => i.required_category === "rug")).toBe(true);
  await saveLayoutOverride(fixture.snapshot, bodyFor(layout));
  expect(await frozen()).toEqual(before);
}, 120000);
