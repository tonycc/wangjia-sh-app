import { afterEach, expect, it, vi } from "vitest";
import { env } from "../miniprogram/config/env";
import { saveSession, type AuthSession } from "../miniprogram/services/session";
import { getStructureSnapshot, getStructureLayout, getStructureLayoutVersion, getRenderSpaceTaskSummary, postRoomPreviewArtifact, saveLayoutOverride, prepareRenderBindings, createRenderJob, getApiErrorCode, type StructureLayout } from "../miniprogram/services/api";
import { toEditable, toOverrideItem } from "../miniprogram/pkg-design/lib/floorplan/furniture-edit";
import { toThreeSceneData, toThreeFurnitureItems } from "../miniprogram/pkg-design/lib/floorplan/three-scene";
import { createRenderJobWithPreparedBindings, RenderLayoutReconfirmationRequired } from "../miniprogram/pkg-design/lib/render-space/prepare-create";

// 仅由平台隔离测试服务显式启动；禁止访问开发/业务服务。
const endpoint = (globalThis as typeof globalThis & {
  process: { env: Record<string, string | undefined> };
}).process.env.SEM_LAYOUT_HTTP_URL;
const originalUrl = env.apiBaseUrl;
afterEach(() => { env.apiBaseUrl = originalUrl; vi.unstubAllGlobals(); });

it.skipIf(!endpoint)("真实 HTTP：预览缓存、版本复核、编辑保存、任务汇总和确认建单", async () => {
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
  const structure = await getStructureSnapshot(fixture.snapshot);
  const ceiling = structure.room_ceilings?.find(room => room.room_id === fixture.room);
  expect(ceiling).toBeTruthy();
  const previewCeiling = toThreeSceneData(structure, fixture.room)?.floors[0]?.ceiling;
  expect(previewCeiling?.heightMm).toBe(ceiling!.height_mm);
  expect(previewCeiling?.source).toBe(ceiling!.source);
  expect(previewCeiling?.status === "closed").toBe(ceiling!.closed);
  if (fixture.scenario === "ordinary") {
    expect(previewCeiling).toMatchObject({ heightMm: 3200, status: "closed", source: "source_snapshot" });
  }
  // 直接从冷缓存进入设计效果页也必须可用，不能依赖先访问过完整布局。
  const coldVersion = await getStructureLayoutVersion(fixture.snapshot);
  const coldPreview = await postRoomPreviewArtifact(fixture.snapshot, fixture.room, coldVersion.dependency_hash);
  expect(coldPreview.dependency_hash).toBe(coldVersion.dependency_hash);
  let layout = await getStructureLayout(fixture.snapshot);
  const work = () => fetch(`${origin.origin}/__acceptance/preview-work`).then(r => r.json()) as Promise<{ solve: number; compile: number }>;
  const verifyPreviewCache = async () => {
    const before = await work();
    const version = await getStructureLayoutVersion(fixture.snapshot);
    expect(version.dependency_hash).toBe(layout.dependency_hash);
    expect(version.layout_revision).toBe(layout.layout_revision);
    expect(await work()).toEqual(before);
    const first = await postRoomPreviewArtifact(fixture.snapshot, fixture.room, version.dependency_hash);
    expect(first.dependency_hash).toBe(version.dependency_hash);
    expect(first.manifest.target_room_id).toBe(fixture.room);
    const compiled = await work();
    expect(compiled.solve).toBe(before.solve);
    const second = await postRoomPreviewArtifact(fixture.snapshot, fixture.room, version.dependency_hash);
    expect(second.artifact_id).toBe(first.artifact_id);
    expect(second.reused).toBe(true);
    expect(await work()).toEqual(compiled);
  };
  await verifyPreviewCache();
  const initialDependency = layout.dependency_hash;
  const emptySummary = await getRenderSpaceTaskSummary(fixture.snapshot, "style-modern-minimal");
  expect(emptySummary.jobs).toEqual([]);
  expect(emptySummary.active_job_ids).toEqual([]);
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
  const savedWork = await work();
  layout = await getStructureLayout(fixture.snapshot);
  expect(await work()).toEqual(savedWork);
  expect(layout.dependency_hash).not.toBe(initialDependency);
  await expect(postRoomPreviewArtifact(fixture.snapshot, fixture.room, initialDependency!)).rejects.toMatchObject({ statusCode: 409 });
  await verifyPreviewCache();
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
  const summary = await getRenderSpaceTaskSummary(fixture.snapshot, "style-modern-minimal");
  expect(summary.jobs?.map(item => item.id)).toEqual([job.id]);
  expect(summary.active_job_ids).toEqual([job.id]);
  expect(summary.jobs?.[0]?.scenes?.[0]?.structure_room_id).toBe(fixture.room);
  const before = await frozen();
  expect(before.specs).toHaveLength(1);
  expect(before.queued).toBe(1);
  // 真实 HTTP 读取、小程序预览和最终冻结任务共享同一顶面事实。
  expect(before.specs[0].structure.rooms.find((room: { is_target: boolean }) => room.is_target).ceiling).toEqual(ceiling);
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
    // 整套餐桌椅作为一个家具位贯穿布局、保存与冻结，不自动补齐独立桌椅。
    const diningCategories = new Set(["dining_set", "dining_table", "dining_chair"]);
    const initialDining = initial.rooms[0].items.filter(i => diningCategories.has(i.required_category ?? ""));
    expect(initialDining).toHaveLength(1);
    expect(initialDining[0].required_category).toBe("dining_set");
    const diningItems = items.filter(i => diningCategories.has(i.required_category ?? ""));
    expect(diningItems).toHaveLength(1);
    const diningSet = diningItems[0];
    expect(diningSet).toMatchObject({ slot_id: initialDining[0].slot_id, required_category: "dining_set" });
    const binding = layout.asset_bindings?.find(b => b.slot_id === diningSet.slot_id);
    expect(binding?.status).toBe("resolved");
    expect(binding?.design_asset_id).toBeTruthy();
    expect(instances.filter(i => diningCategories.has(String(i.required_category)))).toEqual([
      expect.objectContaining({
        slot_id: diningSet.slot_id, required_category: "dining_set", asset_id: binding!.design_asset_id,
      }),
    ]);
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
