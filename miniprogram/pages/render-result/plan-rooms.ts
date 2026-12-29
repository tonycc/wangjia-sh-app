// 方案模式：按本机户型方案逐房间/焦点生成效果图时的房间列表与状态展示（纯函数，便于测试）。
import type { RenderJob, RenderJobStatus } from "../../models/render";
import {
  FAILED_RENDER_STATUSES,
  getJobBaseImageUrl,
  getJobResultImageUrl,
  getRenderFailureCopy,
  getResultSourceLabel,
  getSceneResultKind,
} from "../../models/render";
import type { RenderSpaceTaskSummary } from "../../services/api";
import type { Document } from "../../services/plan-document/model";

export type PlanRoomState = "idle" | "running" | "ready" | "failed";
export type FocalZone = "default" | "living" | "dining";

export interface PlanRoomEntry {
  /** 视图唯一键（如 roomId:living / roomId:dining / roomId:default 或 roomId）。 */
  id: string;
  roomId: string;
  roomType: string;
  name: string;
  focalZone: FocalZone;
}

export interface RoomVersionItem {
  jobId: string;
  version: number;
  imageUrl: string;
  baseImageUrl: string;
  userPrompt: string;
  status: RenderJobStatus;
}

export interface RoomView {
  id: string;
  roomId?: string;
  roomType?: string;
  focalZone?: FocalZone;
  roomName: string;
  shortName: string;
  imageUrl: string;
  baseImageUrl?: string;
  previewUrl: string;
  isReady: boolean;
  placeholderTitle: string;
  qualityText: string;
  resultKind: ReturnType<typeof getSceneResultKind>;
  sourceLabel: string;
  statusText: string;
  sizeText: string;
  jobId?: string;
  version?: number;
  userPrompt?: string;
  // 仅方案模式使用：按出图机位在本机绘制的 4:3 视角缩略图，效果图未生成时显示在底部空间栏。
  thumbUrl?: string;
  thumbLoading?: boolean;
  // 仅方案模式使用：房间生成状态与大图区按钮文字（空串表示不显示按钮）。
  planState?: PlanRoomState;
  actionText?: string;
}

export interface PlanRoomTask {
  jobId: string;
  jobStatus: RenderJobStatus;
  roomId: string;
  roomLabel?: string;
  focalZone?: string;
  resultImageUrl?: string;
  baseImageUrl?: string;
  parentJobId?: string | null;
  rootJobId?: string | null;
  version: number;
  userPrompt?: string | null;
  clayCategories?: string[];
  failureCode?: string | null;
  failureOrigin?: string | null;
  // 任务创建时间（毫秒），用于估算生成进度；接口未返回时为空。
  startedAt?: number;
}

export interface RenderProgress {
  percent: number;
  stage: string;
}

// 生成通常需要 1～2 分钟，服务端不返回百分比：按已等待时间估算，未完成前最多到 95%。
const PROGRESS_TIME_CONSTANT_MS = 45_000;
const PROGRESS_STAGES: [number, string][] = [
  [0, "正在提交生成任务"],
  [8, "正在解析空间与家具布局"],
  [30, "正在匹配风格与材质"],
  [55, "AI 正在绘制效果图"],
  [85, "正在优化画面细节"],
];

export function estimateProgress(elapsedMs: number): RenderProgress {
  const elapsed = Math.max(0, elapsedMs);
  const percent = Math.min(95, Math.round(95 * (1 - Math.exp(-elapsed / PROGRESS_TIME_CONSTANT_MS))));
  const stage = PROGRESS_STAGES.reduce((current, [from, text]) => (percent >= from ? text : current), PROGRESS_STAGES[0][1]);
  return { percent, stage };
}

// 方案模式不列出的附属区域（与编辑器「空间」面板一致）。
const HIDDEN_ROOM_TYPES = new Set(["window_recess", "enclosed_recess", "unknown"]);
// 房间顺序：客餐厅优先，其次卧室、书房、厨房、卫生间、阳台，其余按方案原顺序排在最后。
const ROOM_ORDER = ["living_dining", "living", "dining", "bedroom", "study", "kitchen", "bathroom", "balcony"];
const roomRank = (type: string) => { const rank = ROOM_ORDER.indexOf(type); return rank < 0 ? ROOM_ORDER.length : rank; };

export function planRooms(document: Pick<Document, "rooms">): PlanRoomEntry[] {
  return Object.entries(document.rooms)
    .filter(([, room]) => !HIDDEN_ROOM_TYPES.has(room.type))
    .map(([id, room], index) => ({ id, room, index }))
    .sort((a, b) => roomRank(a.room.type) - roomRank(b.room.type) || a.index - b.index)
    .flatMap<PlanRoomEntry>(({ id, room }) => {
      if (room.type === "living_dining") {
        return [
          { id: `${id}:living`, roomId: id, roomType: room.type, name: `${room.name} · 看客厅`, focalZone: "living" },
          { id: `${id}:dining`, roomId: id, roomType: room.type, name: `${room.name} · 看餐厅`, focalZone: "dining" },
        ];
      }
      return [{ id: `${id}:default`, roomId: id, roomType: room.type, name: room.name, focalZone: "default" }];
    });
}

const isImageUrl = (url?: string | null) => Boolean(url && (url.startsWith("http://") || url.startsWith("https://")));

export function planTaskState(task?: PlanRoomTask): PlanRoomState {
  if (!task) return "idle";
  if (isImageUrl(task.resultImageUrl)) return "ready";
  if (FAILED_RENDER_STATUSES.includes(task.jobStatus) || task.jobStatus === "SUCCEEDED") return "failed";
  return "running";
}

export function planRoomView(
  entryOrId: string | PlanRoomEntry,
  nameOrTask?: string | PlanRoomTask,
  taskOrThumb?: PlanRoomTask | string,
  thumbUrlArg = "",
): RoomView {
  const entry: PlanRoomEntry = typeof entryOrId === "string"
    ? { id: entryOrId, roomId: entryOrId, roomType: "", name: typeof nameOrTask === "string" ? nameOrTask : entryOrId, focalZone: "default" }
    : entryOrId;
  const task = typeof entryOrId === "string" ? (taskOrThumb as PlanRoomTask | undefined) : (nameOrTask as PlanRoomTask | undefined);
  const thumbUrl = typeof entryOrId === "string" ? thumbUrlArg : (typeof taskOrThumb === "string" ? taskOrThumb : "");

  const base: RoomView = {
    id: entry.id,
    roomId: entry.roomId,
    roomType: entry.roomType,
    focalZone: entry.focalZone,
    thumbUrl,
    roomName: entry.name,
    shortName: entry.name.charAt(0) || "图",
    imageUrl: "",
    baseImageUrl: task?.baseImageUrl ?? "",
    previewUrl: "",
    isReady: false,
    placeholderTitle: `${entry.name}效果图`,
    qualityText: "",
    resultKind: "pending",
    sourceLabel: "待生成",
    statusText: "点击下方按钮，单独生成这间房的效果图",
    sizeText: "",
    jobId: task?.jobId,
    version: task?.version,
    userPrompt: task?.userPrompt ?? "",
    planState: "idle",
    actionText: `生成${entry.name}效果图`,
  };
  const state = planTaskState(task);
  if (!task || state === "idle") return base;
  if (state === "ready") {
    return {
      ...base,
      imageUrl: task.resultImageUrl!,
      previewUrl: task.resultImageUrl!,
      isReady: true,
      resultKind: "ai_result",
      sourceLabel: getResultSourceLabel("ai_result"),
      statusText: "已生成",
      sizeText: "1536 × 1152",
      planState: state,
      actionText: "重新生成",
    };
  }
  if (state === "running") {
    return {
      ...base,
      placeholderTitle: `${entry.name}效果图生成中`,
      statusText: "预计 1～2 分钟，可先查看其他房间",
      sourceLabel: getResultSourceLabel("pending"),
      planState: state,
      actionText: "",
    };
  }
  const copy = getRenderFailureCopy({
    id: task.jobId,
    user_id: "",
    status: task.jobStatus,
    version: task.version,
    completed_scene_count: 0,
    failed_scene_count: 1,
    failure_code: task.failureCode ?? null,
    failure_origin: task.failureOrigin ?? null,
    scenes: [],
  });
  return {
    ...base,
    placeholderTitle: copy.title,
    statusText: `${copy.note}（已自动退还本次额度）`,
    resultKind: "failed",
    sourceLabel: getResultSourceLabel("failed"),
    planState: state,
    actionText: "重新生成",
  };
}

/** 从 0.65.0+ 新 space-summary 接口恢复各空间最新任务映射（key 为 room_id）。 */
export function planTasksFromSpaceSummary(
  summary: RenderSpaceTaskSummary,
): Record<string, PlanRoomTask> {
  const tasks: Record<string, PlanRoomTask> = {};
  for (const space of summary.spaces ?? []) {
    if (!space.room_id || tasks[space.room_id]) continue;
    const updated = space.updated_at ? Date.parse(space.updated_at) : NaN;
    tasks[space.room_id] = {
      jobId: space.job_id,
      jobStatus: space.status,
      roomId: space.room_id,
      resultImageUrl: space.result_image_url ?? undefined,
      version: 1,
      startedAt: Number.isNaN(updated) ? undefined : updated,
    };
  }
  return tasks;
}

/** 将单条或多条 RenderJob 转换为按 room_id（及 roomId:focalZone）索引的任务映射；先出现者优先。 */
export function planTasksFromJobs(
  jobs: Pick<
    RenderJob,
    | "id"
    | "status"
    | "room_id"
    | "room_label"
    | "focal_zone"
    | "result_image_url"
    | "base_image_url"
    | "preview_image_url"
    | "parent_job_id"
    | "root_job_id"
    | "version"
    | "user_prompt"
    | "clay_categories"
    | "failure_code"
    | "failure_origin"
    | "scenes"
    | "created_at"
  >[],
): Record<string, PlanRoomTask> {
  const tasks: Record<string, PlanRoomTask> = {};
  for (const job of jobs) {
    const roomId = job.room_id || job.scenes?.[0]?.plan_room_id || "";
    if (!roomId) continue;
    const created = job.created_at ? Date.parse(job.created_at) : NaN;
    const task: PlanRoomTask = {
      jobId: job.id,
      jobStatus: job.status,
      roomId,
      roomLabel: job.room_label ?? undefined,
      focalZone: job.focal_zone ?? undefined,
      resultImageUrl: getJobResultImageUrl(job) || undefined,
      baseImageUrl: getJobBaseImageUrl(job) || undefined,
      parentJobId: job.parent_job_id ?? null,
      rootJobId: job.root_job_id ?? null,
      version: job.version ?? 1,
      userPrompt: job.user_prompt ?? null,
      clayCategories: job.clay_categories ?? [],
      failureCode: job.failure_code ?? job.scenes?.[0]?.failure_code ?? null,
      failureOrigin: job.failure_origin ?? job.scenes?.[0]?.failure_origin ?? null,
      startedAt: Number.isNaN(created) ? undefined : created,
    };
    const focalKey = job.focal_zone ? `${roomId}:${job.focal_zone}` : "";
    if (focalKey && !tasks[focalKey]) tasks[focalKey] = task;
    if (!tasks[roomId]) tasks[roomId] = task;
  }
  return tasks;
}

export interface AdjustableCamera {
  eye: { x: number; y: number };
  target: { x: number; y: number };
  eye_height_mm: number;
  target_height_mm: number;
  fov_horizontal_deg: number;
}

export const CAMERA_TARGET_HEIGHT_MIN = 300;
export const CAMERA_TARGET_HEIGHT_MAX = 1800;
export const CAMERA_FOV_MIN = 50;
export const CAMERA_FOV_MAX = 96;
const CAMERA_MIN_DIST_MM = 500;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** 在保持机位 eye 不动的前提下，旋转朝向（偏航角）、调节视线目标高度与水平视野角。 */
export function adjustCameraView<T extends AdjustableCamera>(
  camera: T,
  deltaYawRad: number,
  deltaTargetHeightMm: number,
  deltaFovDeg = 0,
): T {
  let dx = camera.target.x - camera.eye.x;
  let dy = camera.target.y - camera.eye.y;
  const dist = Math.hypot(dx, dy);
  if (dist < CAMERA_MIN_DIST_MM) {
    dx = 2000;
    dy = 0;
  }
  const cos = Math.cos(deltaYawRad);
  const sin = Math.sin(deltaYawRad);
  const nx = dx * cos - dy * sin;
  const ny = dx * sin + dy * cos;
  return {
    ...camera,
    eye: { x: camera.eye.x, y: camera.eye.y },
    target: {
      x: Math.round(camera.eye.x + nx),
      y: Math.round(camera.eye.y + ny),
    },
    target_height_mm: Math.round(clamp(camera.target_height_mm + deltaTargetHeightMm, CAMERA_TARGET_HEIGHT_MIN, CAMERA_TARGET_HEIGHT_MAX)),
    fov_horizontal_deg: Math.round(clamp(camera.fov_horizontal_deg + deltaFovDeg, CAMERA_FOV_MIN, CAMERA_FOV_MAX) * 10) / 10,
  };
}

export type PointSafeCheck = (point: { x: number; y: number }) => boolean;

/** 按当前相机朝向在水平面内移动机位（forwardMm 沿视线前后，rightMm 沿视线左右）。 */
export function moveCameraPosition<T extends AdjustableCamera>(
  camera: T,
  forwardMm: number,
  rightMm: number,
  isSafe?: PointSafeCheck,
): T {
  let fx = camera.target.x - camera.eye.x;
  let fy = camera.target.y - camera.eye.y;
  const dist = Math.hypot(fx, fy);
  if (dist < 1) {
    fx = 1;
    fy = 0;
  } else {
    fx /= dist;
    fy /= dist;
  }
  const rx = fy;
  const ry = -fx;
  const rawDx = Math.round(fx * forwardMm + rx * rightMm);
  const rawDy = Math.round(fy * forwardMm + ry * rightMm);
  if (rawDx === 0 && rawDy === 0) return camera;

  const candidates = [
    { dx: rawDx, dy: rawDy },
    { dx: rawDx, dy: 0 },
    { dx: 0, dy: rawDy },
  ];
  for (const step of candidates) {
    if (step.dx === 0 && step.dy === 0) continue;
    const nextEye = { x: camera.eye.x + step.dx, y: camera.eye.y + step.dy };
    if (!isSafe || isSafe(nextEye)) {
      return {
        ...camera,
        eye: nextEye,
        target: { x: camera.target.x + step.dx, y: camera.target.y + step.dy },
      };
    }
  }
  return camera;
}

/** 判断两个机位参数在容差范围内是否一致。 */
export function camerasEqual(a: AdjustableCamera, b: AdjustableCamera, toleranceMm = 2): boolean {
  const near = (x: number, y: number, tol = toleranceMm) => Math.abs(x - y) <= tol;
  return near(a.eye.x, b.eye.x)
    && near(a.eye.y, b.eye.y)
    && near(a.target.x, b.target.x)
    && near(a.target.y, b.target.y)
    && near(a.eye_height_mm, b.eye_height_mm)
    && near(a.target_height_mm, b.target_height_mm)
    && near(a.fov_horizontal_deg, b.fov_horizontal_deg, 0.2);
}
