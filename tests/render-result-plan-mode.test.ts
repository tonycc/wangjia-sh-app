import { afterEach, expect, it, vi } from "vitest";
import {
  adjustCameraView,
  camerasEqual,
  estimateProgress,
  moveCameraPosition,
  planRoomView,
  planRooms,
  planTaskState,
  planTasksFromJobs,
  planTasksFromSpaceSummary,
} from "../miniprogram/pages/render-result/plan-rooms";

const api = vi.hoisted(() => ({
  ApiError: class ApiError extends Error {
    constructor(message: string, public statusCode: number, public detail?: unknown) {
      super(message);
    }
  },
  getErrorMessage: vi.fn((e: unknown, f: string) => (e instanceof Error && e.message ? e.message : f)),
  getLatestRenderJob: vi.fn(() => null),
  getRenderJob: vi.fn(),
  listUserRenderJobs: vi.fn(async () => []),
  saveLatestRenderJob: vi.fn(),
  getSelectedPlan: vi.fn(() => ({ plan_id: "plan-1", name: "保利·天汇", area_square_meters: 110 })),
  getSelectedStyleTemplate: vi.fn(() => ({ id: "style-1", name: "温暖原木" })),
  getSession: vi.fn(() => ({ user_id: "u1" })),
  createIdempotencyKey: vi.fn((scope: string) => `${scope}-key`),
  createPlanRenderJob: vi.fn(),
  getRenderSpaceTaskSummary: vi.fn(),
  getApiErrorCode: vi.fn((e: { detail?: { code?: string } }) => e?.detail?.code ?? null),
}));
const { ApiError } = api;

const document = {
  source: { kujialePlanId: "plan-1", structureSnapshotId: "snap-1" },
  rooms: {
    d: { type: "bathroom", name: "卫生间", floorElevation: 0 },
    b: { type: "bedroom", name: "主卧", floorElevation: 0 },
    c: { type: "window_recess", name: "主卧飘窗", floorElevation: 0 },
    a: { type: "living_dining", name: "客餐厅", floorElevation: 0 },
  },
};

const local = vi.hoisted(() => ({ planStorage: vi.fn() }));
vi.mock("../miniprogram/services/api", () => api);
vi.mock("../miniprogram/services/plan-document/local", () => local);

const loader = vi.hoisted(() => ({ loadThumbnailModule: vi.fn(() => Promise.reject(new Error("未加载"))) }));
vi.mock("../miniprogram/pages/render-result/thumbnail-loader", () => loader);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const baseCam = {
  eye: { x: 1000, y: 2000 },
  target: { x: 3000, y: 2000 },
  eye_height_mm: 1350,
  target_height_mm: 880,
  fov_horizontal_deg: 84,
};

const directJob = (over: Record<string, unknown> = {}) => ({
  id: "j1",
  user_id: "u1",
  status: "QUEUED",
  room_id: "a",
  room_type: "living_dining",
  room_label: "客餐厅 · 看客厅",
  focal_zone: "living",
  version: 1,
  parent_job_id: null,
  root_job_id: "j1",
  result_image_url: null,
  base_image_url: "https://img/base.jpg",
  clay_categories: ["沙发", "茶几"],
  user_prompt: null,
  failure_code: null,
  scenes: [],
  completed_scene_count: 0,
  failed_scene_count: 0,
  ...over,
});

async function page() {
  let definition: Record<string, unknown> = {};
  vi.stubGlobal("Page", (v: Record<string, unknown>) => { definition = v; });
  const wx = {
    getWindowInfo: () => ({ statusBarHeight: 44, windowWidth: 375, pixelRatio: 2 }),
    getMenuButtonBoundingClientRect: () => ({ left: 280 }),
    showToast: vi.fn(),
    showModal: vi.fn((o: { success?: (r: { confirm: boolean }) => void }) => o.success?.({ confirm: true })),
    navigateTo: vi.fn(),
    createSelectorQuery: () => ({
      select: () => ({
        fields: () => ({
          exec: (cb: (r: unknown[]) => void) => cb([{ node: {}, width: 480, height: 360 }]),
        }),
      }),
    }),
  };
  vi.stubGlobal("wx", wx);
  vi.stubGlobal("setInterval", vi.fn(() => 7));
  vi.stubGlobal("clearInterval", vi.fn());
  local.planStorage.mockReturnValue({ read: () => ({ id: "r", importIssues: [], document }) });
  vi.resetModules();
  await import("../miniprogram/pages/render-result/index");
  const h = {
    ...definition,
    data: { ...(definition.data as object) },
    setData(p: object) { Object.assign(this.data, p); },
  } as Record<string, any>;
  return { h, wx };
}

const flush = () => new Promise(r => setTimeout(r, 0));

it("房间拆分与状态映射：living_dining 自动拆出看客厅/看餐厅双焦点，失败不再提供免费重试", () => {
  const entries = planRooms(document as never);
  expect(entries.map(e => [e.id, e.name, e.focalZone])).toEqual([
    ["a:living", "客餐厅 · 看客厅", "living"],
    ["a:dining", "客餐厅 · 看餐厅", "dining"],
    ["b:default", "主卧", "default"],
    ["d:default", "卫生间", "default"],
  ]);

  expect(planRoomView("b", "主卧").actionText).toBe("生成主卧效果图");
  expect(planTaskState({ jobId: "j1", jobStatus: "RENDERING", roomId: "b", version: 1 })).toBe("running");

  const ready = planRoomView("b", "主卧", {
    jobId: "j1",
    jobStatus: "SUCCEEDED",
    roomId: "b",
    resultImageUrl: "https://img/a.jpg",
    version: 1,
  });
  expect([ready.planState, ready.isReady, ready.imageUrl, ready.actionText]).toEqual([
    "ready", true, "https://img/a.jpg", "重新生成",
  ]);

  const failed = planRoomView("b", "主卧", {
    jobId: "j1",
    jobStatus: "FAILED",
    roomId: "b",
    failureCode: "provider_timeout",
    version: 1,
  });
  expect([failed.planState, failed.actionText]).toEqual(["failed", "重新生成"]);
  expect(failed.statusText).toContain("自动退还");

  const summaryTasks = planTasksFromSpaceSummary({
    structure_snapshot_id: "snap-1",
    style_template_id: "style-1",
    spaces: [
      { room_id: "b", job_id: "j9", status: "SUCCEEDED", result_image_url: "https://img/b.jpg", updated_at: "2026-12-29T00:00:00Z" },
    ],
  });
  expect(summaryTasks.b.jobId).toBe("j9");
  expect(summaryTasks.b.resultImageUrl).toBe("https://img/b.jpg");

  const fromJobs = planTasksFromJobs([directJob({ id: "new", room_id: "b" }) as never, directJob({ id: "old", room_id: "b" }) as never]);
  expect(fromJobs.b.jobId).toBe("new");
});

it("从风格页进入后本地计算 4:3 焦点机位，并按新 space-summary 恢复已有结果", async () => {
  const { h } = await page();
  api.getRenderSpaceTaskSummary.mockResolvedValue({
    structure_snapshot_id: "snap-1",
    style_template_id: "style-1",
    spaces: [
      { room_id: "b", job_id: "jb1", status: "SUCCEEDED", result_image_url: "https://img/b.jpg", updated_at: "2026-12-29T00:00:00Z" },
    ],
  });
  const recommendRoomCameraViews = vi.fn(() => [
    { id: "a:living", roomId: "a", roomType: "living_dining", roomName: "客餐厅", focalZone: "living", label: "客餐厅 · 看客厅", camera: baseCam },
    { id: "a:dining", roomId: "a", roomType: "living_dining", roomName: "客餐厅", focalZone: "dining", label: "客餐厅 · 看餐厅", camera: baseCam },
    { id: "b:default", roomId: "b", roomType: "bedroom", roomName: "主卧", focalZone: "default", label: "主卧", camera: baseCam },
  ]);
  const capture = vi.fn(() => Promise.resolve("wxfile://thumb-43.jpg"));
  const Renderer = class { capture = capture; captureAiBaseFrame = vi.fn(); dispose = vi.fn(); };
  loader.loadThumbnailModule.mockResolvedValue({ RoomThumbnailRenderer: Renderer, recommendRoomCameraViews } as never);

  h.onLoad({ mode: "plan" });
  h.onShow();
  for (let i = 0; i < 6; i++) await flush();

  expect(recommendRoomCameraViews).toHaveBeenCalledTimes(1);
  expect(api.getRenderSpaceTaskSummary).toHaveBeenCalledWith("snap-1", "style-1");
  expect(h.data.rooms.map((r: { roomName: string }) => r.roomName)).toEqual([
    "客餐厅 · 看客厅",
    "客餐厅 · 看餐厅",
    "主卧",
  ]);

  h.handleSelectIndex({ currentTarget: { dataset: { index: 2 } } });
  expect(h.data.heroMode).toBe("image");
  expect(h.data.activeRoom.imageUrl).toBe("https://img/b.jpg");
  h.onUnload();
});

it("首图直通建单：离屏导出 1280×960 素模底图并上传 multipart，轮询完成后支持多轮微调与 v1/v2 切换", async () => {
  const { h, wx } = await page();
  api.getRenderSpaceTaskSummary.mockResolvedValue({
    structure_snapshot_id: "snap-1",
    style_template_id: "style-1",
    spaces: [],
  });
  const captureAiBaseFrame = vi.fn(async () => ({
    filePath: "wxfile://base-1280x960.jpg",
    width: 1280,
    height: 960,
    byteLength: 320_000,
    clayCategories: ["沙发", "茶几"],
  }));
  const Renderer = class {
    capture = vi.fn(async () => "wxfile://thumb.jpg");
    captureAiBaseFrame = captureAiBaseFrame;
    dispose = vi.fn();
  };
  const recommendRoomCameraViews = vi.fn(() => [
    { id: "a:living", roomId: "a", roomType: "living_dining", roomName: "客餐厅", focalZone: "living", label: "客餐厅 · 看客厅", camera: baseCam },
  ]);
  loader.loadThumbnailModule.mockResolvedValue({ RoomThumbnailRenderer: Renderer, recommendRoomCameraViews } as never);

  h.onLoad({ mode: "plan" });
  h.onShow();
  for (let i = 0; i < 6; i++) await flush();

  api.createPlanRenderJob.mockResolvedValueOnce(directJob({ id: "j1", status: "QUEUED" }));
  await h.handleGenerateRoom();

  expect(captureAiBaseFrame).toHaveBeenCalledTimes(1);
  expect(api.createPlanRenderJob).toHaveBeenCalledWith(
    {
      baseImagePath: "wxfile://base-1280x960.jpg",
      payload: {
        plan_id: "plan-1",
        structure_snapshot_id: "snap-1",
        room_id: "a",
        room_type: "living_dining",
        room_label: "客餐厅 · 看客厅",
        focal_zone: "living",
        style_template_id: "style-1",
        clay_categories: ["沙发", "茶几"],
      },
    },
    "plan-render-a:living-key",
  );
  expect(h.data.activeRoom.planState).toBe("running");

  // 轮询 v1 完成
  api.getRenderJob.mockResolvedValueOnce(
    directJob({ id: "j1", status: "SUCCEEDED", version: 1, result_image_url: "https://img/v1.jpg" }),
  );
  await h.pollPlanTasks();
  expect(h.data.heroMode).toBe("image");
  expect(h.data.activeRoom.imageUrl).toBe("https://img/v1.jpg");

  // 发起 v2 多轮微调（无需上传 baseImagePath）
  h.handleToggleRefine();
  h.handleRefineInput({ detail: { value: "灯光更温馨一些" } });
  api.createPlanRenderJob.mockResolvedValueOnce(
    directJob({ id: "j2", status: "QUEUED", version: 2, parent_job_id: "j1", root_job_id: "j1", user_prompt: "灯光更温馨一些" }),
  );
  await h.handleSubmitRefine();

  expect(api.createPlanRenderJob).toHaveBeenLastCalledWith(
    {
      payload: {
        plan_id: "plan-1",
        structure_snapshot_id: "snap-1",
        room_id: "a",
        room_type: "living_dining",
        room_label: "客餐厅 · 看客厅",
        focal_zone: "living",
        style_template_id: "style-1",
        parent_job_id: "j1",
        user_prompt: "灯光更温馨一些",
      },
    },
    "plan-refine-j1-key",
  );

  // 轮询 v2 完成并支持 v1 / v2 切换
  api.getRenderJob.mockResolvedValueOnce(
    directJob({ id: "j2", status: "SUCCEEDED", version: 2, parent_job_id: "j1", root_job_id: "j1", result_image_url: "https://img/v2.jpg" }),
  );
  await h.pollPlanTasks();
  expect(h.data.activeRoom.imageUrl).toBe("https://img/v2.jpg");
  expect(h.data.activeVersions.map((v: { version: number }) => v.version)).toEqual([1, 2]);

  h.handleSelectVersion({ currentTarget: { dataset: { jobId: "j1" } } });
  expect(h.data.activeRoom.imageUrl).toBe("https://img/v1.jpg");

  // 预约设计师携带关联参数
  h.handleConsultLead();
  expect(wx.navigateTo).toHaveBeenCalledWith({
    url: "/pages/lead-submit/index?render_job_id=j1&floor_plan_snapshot_id=snap-1&style_template_id=style-1",
  });
  h.onUnload();
});

it("适配 422 base_image_blank、409 room_render_in_progress 与 409 额度用尽引导预约设计师", async () => {
  const { h, wx } = await page();
  api.getRenderSpaceTaskSummary.mockResolvedValue({
    structure_snapshot_id: "snap-1",
    style_template_id: "style-1",
    spaces: [],
  });
  const Renderer = class {
    capture = vi.fn(async () => "wxfile://thumb.jpg");
    captureAiBaseFrame = vi.fn(async () => ({
      filePath: "wxfile://base.jpg",
      width: 1280,
      height: 960,
      byteLength: 100_000,
      clayCategories: [],
    }));
    dispose = vi.fn();
  };
  loader.loadThumbnailModule.mockResolvedValue({
    RoomThumbnailRenderer: Renderer,
    recommendRoomCameraViews: () => [
      { id: "a:living", roomId: "a", roomType: "living_dining", roomName: "客餐厅", focalZone: "living", label: "客餐厅 · 看客厅", camera: baseCam },
    ],
  } as never);

  h.onLoad({ mode: "plan" });
  for (let i = 0; i < 6; i++) await flush();

  // 422 base_image_blank
  api.createPlanRenderJob.mockRejectedValueOnce(
    new ApiError("空白镜头", 422, { code: "base_image_blank", message: "空白镜头" }),
  );
  await h.handleGenerateRoom();
  expect(wx.showModal).toHaveBeenCalledWith(expect.objectContaining({ title: "请调整 3D 视角" }));

  // 409 room_render_in_progress
  api.createPlanRenderJob.mockRejectedValueOnce(
    new ApiError("该房间正在生成，请稍候", 409, { code: "room_render_in_progress", message: "该房间正在生成，请稍候" }),
  );
  await h.handleGenerateRoom();
  expect(wx.showToast).toHaveBeenCalledWith({ title: "该房间正在生成，请稍候", icon: "none" });
  expect(api.getRenderSpaceTaskSummary).toHaveBeenCalledTimes(2);

  // 409 额度用尽 → 弹窗确认后跳转预约设计师
  api.createPlanRenderJob.mockRejectedValueOnce(new ApiError("今日免费生成次数已用完", 409, "今日免费生成次数已用完"));
  await h.handleGenerateRoom();
  expect(wx.showModal).toHaveBeenLastCalledWith(expect.objectContaining({
    title: "今日免费次数已用完",
    confirmText: "预约设计师",
  }));
  expect(wx.navigateTo).toHaveBeenCalledWith({
    url: "/pages/lead-submit/index?floor_plan_snapshot_id=snap-1&style_template_id=style-1",
  });
  h.onUnload();
});

it("相机调节与进度估算纯函数保持正确", () => {
  const rotated = adjustCameraView(baseCam, Math.PI / 2, 5000, -100);
  expect(rotated.eye).toEqual({ x: 1000, y: 2000 });
  expect(rotated.target).toEqual({ x: 1000, y: 4000 });
  expect(rotated.target_height_mm).toBe(1800);
  expect(rotated.fov_horizontal_deg).toBe(50);
  expect(camerasEqual(baseCam, rotated)).toBe(false);

  const wide = adjustCameraView(baseCam, 0, -5000, 100);
  expect([wide.target_height_mm, wide.fov_horizontal_deg]).toEqual([300, 96]);

  const moved = moveCameraPosition(baseCam, 500, 200);
  expect(moved.eye).toEqual({ x: 1500, y: 1800 });
  expect(moved.target).toEqual({ x: 3500, y: 1800 });

  expect(estimateProgress(0)).toEqual({ percent: 0, stage: "正在提交生成任务" });
  expect(estimateProgress(10 * 60_000).percent).toBe(95);
});
