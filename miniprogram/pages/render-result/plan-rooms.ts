// 方案模式：按本机户型方案逐房间生成效果图时的房间列表与状态展示（纯函数，便于测试）。
import type { RenderJob, RenderJobStatus, RenderScene } from "../../models/render";
import {
  FAILED_RENDER_STATUSES,
  getResultSourceLabel,
  getSceneFailureCopy,
  getSceneResultKind,
  getSelectedSceneAsset,
} from "../../models/render";
import type { Document } from "../../services/plan-document/model";

export type PlanRoomState = "idle" | "running" | "ready" | "failed";

export interface RoomView {
  id: string;
  roomName: string;
  shortName: string;
  imageUrl: string;
  previewUrl: string;
  isReady: boolean;
  placeholderTitle: string;
  qualityText: string;
  resultKind: ReturnType<typeof getSceneResultKind>;
  sourceLabel: string;
  statusText: string;
  sizeText: string;
  // 仅方案模式使用：按出图机位在本机绘制的视角缩略图，效果图未生成时显示在底部空间栏。
  thumbUrl?: string;
  // 仅方案模式使用：房间生成状态与大图区按钮文字（空串表示不显示按钮）。
  planState?: PlanRoomState;
  actionText?: string;
}

export interface PlanRoomTask {
  jobId: string;
  jobStatus: RenderJobStatus;
  scene: RenderScene;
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
  [85, "正在检查画面质量"],
];

export function estimateProgress(elapsedMs: number): RenderProgress {
  const elapsed = Math.max(0, elapsedMs);
  const percent = Math.min(95, Math.round(95 * (1 - Math.exp(-elapsed / PROGRESS_TIME_CONSTANT_MS))));
  const stage = PROGRESS_STAGES.reduce((current, [from, text]) => (percent >= from ? text : current), PROGRESS_STAGES[0][1]);
  return { percent, stage };
}

// 方案模式不列出的附属区域（与编辑器「空间」面板一致）。
const HIDDEN_ROOM_TYPES = new Set(["window_recess", "enclosed_recess"]);
// 房间顺序：客餐厅优先，其次卧室、书房、厨房、卫生间、阳台，其余按方案原顺序排在最后。
const ROOM_ORDER = ["living_dining", "living", "dining", "bedroom", "study", "kitchen", "bathroom", "balcony"];
const roomRank = (type: string) => { const rank = ROOM_ORDER.indexOf(type); return rank < 0 ? ROOM_ORDER.length : rank; };

export function planRooms(document: Pick<Document, "rooms">): { id: string; name: string }[] {
  return Object.entries(document.rooms)
    .filter(([, room]) => !HIDDEN_ROOM_TYPES.has(room.type))
    .map(([id, room], index) => ({ id, room, index }))
    .sort((a, b) => roomRank(a.room.type) - roomRank(b.room.type) || a.index - b.index)
    .map(({ id, room }) => ({ id, name: room.name }));
}

const isImageUrl = (url: string) => url.startsWith("http://") || url.startsWith("https://");

export function planTaskState(task?: PlanRoomTask): PlanRoomState {
  if (!task) return "idle";
  const asset = getSelectedSceneAsset(task.scene);
  if (asset && isImageUrl(asset.image_url)) return "ready";
  const sceneDone = task.scene.status === "FAILED" || task.scene.status === "SUCCEEDED";
  if (sceneDone || FAILED_RENDER_STATUSES.includes(task.jobStatus)) return "failed";
  return "running";
}

export function planRoomView(id: string, name: string, task?: PlanRoomTask, thumbUrl = ""): RoomView {
  const base: RoomView = {
    id,
    thumbUrl,
    roomName: name,
    shortName: name.charAt(0) || "图",
    imageUrl: "",
    previewUrl: "",
    isReady: false,
    placeholderTitle: `${name}效果图`,
    qualityText: "",
    resultKind: "pending",
    sourceLabel: "待生成",
    statusText: "点击下方按钮，单独生成这间房的效果图",
    sizeText: "",
    planState: "idle",
    actionText: `生成${name}效果图`,
  };
  const state = planTaskState(task);
  if (!task || state === "idle") return base;
  if (state === "ready") {
    const asset = getSelectedSceneAsset(task.scene)!;
    return {
      ...base,
      imageUrl: asset.image_url,
      previewUrl: asset.image_url,
      isReady: true,
      resultKind: "ai_result",
      sourceLabel: getResultSourceLabel("ai_result"),
      statusText: "已生成",
      sizeText: `${asset.width} × ${asset.height}`,
      planState: state,
      actionText: "重新生成",
    };
  }
  if (state === "running") {
    return {
      ...base,
      placeholderTitle: `${name}效果图生成中`,
      statusText: "预计 1～2 分钟，可先查看其他房间",
      sourceLabel: getResultSourceLabel("pending"),
      planState: state,
      actionText: "",
    };
  }
  const copy = getSceneFailureCopy(task.scene, task.jobStatus);
  return {
    ...base,
    placeholderTitle: copy.title,
    statusText: copy.note,
    resultKind: "failed",
    sourceLabel: getResultSourceLabel("failed"),
    planState: state,
    actionText: "重试",
  };
}

/** 从任务（含空间汇总）中取出方案房间对应的最新场景；同一房间取最先出现者（接口已按新到旧排序）。 */
export function planTasksFromJobs(
  jobs: Pick<RenderJob, "id" | "status" | "scenes" | "created_at">[],
): Record<string, PlanRoomTask> {
  const tasks: Record<string, PlanRoomTask> = {};
  for (const job of jobs) {
    for (const scene of job.scenes ?? []) {
      const roomId = scene.plan_room_id;
      const created = job.created_at ? Date.parse(job.created_at) : NaN;
      if (roomId && !tasks[roomId]) {
        tasks[roomId] = { jobId: job.id, jobStatus: job.status, scene, startedAt: Number.isNaN(created) ? undefined : created };
      }
    }
  }
  return tasks;
}

type CameraLike = {
  eye: { x: number; y: number };
  target: { x: number; y: number };
  eye_height_mm?: number;
  target_height_mm?: number;
  fov_horizontal_deg?: number;
};

export interface AdjustableCamera {
  eye: { x: number; y: number };
  target: { x: number; y: number };
  eye_height_mm: number;
  target_height_mm: number;
  fov_horizontal_deg: number;
}

// 与后端 PlanRenderCamera OpenAPI 约束保持一致，避免自定义机位触发 input_camera_invalid。
export const CAMERA_TARGET_HEIGHT_MIN = 300;
export const CAMERA_TARGET_HEIGHT_MAX = 1800;
export const CAMERA_FOV_MIN = 50;
export const CAMERA_FOV_MAX = 74;
const CAMERA_MIN_DIST_MM = 500;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * 在保持安全机位 eye 不动的前提下，旋转朝向（偏航角）、调节视线目标高度与水平视野角。
 * 锚定后端校验通过的 eye 坐标，确保用户自由调视角也不会穿墙或撞家具。
 */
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

/**
 * 按当前相机朝向在水平面内移动机位（forwardMm 沿视线前后，rightMm 沿视线左右），
 * 同步平移 target 保持朝向不变；提供 isSafe 校验器时阻止穿墙，斜向贴墙时尝试沿单轴滑动。
 */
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
  // Plan3D 中 Three.js 坐标为 (x, y_h, -y)，水平右向向量对应平面坐标 (fy, -fx)。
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

/** 任务冻结的机位参数（camera_params v3：eye/target 为 [x, y]）是否对应指定机位。 */
export function cameraMatches(params: unknown, camera: CameraLike, toleranceMm = 1): boolean {
  if (!params || typeof params !== "object") return false;
  const {
    eye, target, target_height_mm, fov_horizontal_deg,
  } = params as {
    eye?: unknown;
    target?: unknown;
    target_height_mm?: unknown;
    fov_horizontal_deg?: unknown;
  };
  if (!Array.isArray(eye) || !Array.isArray(target)) return false;
  const near = (a: unknown, b: number, tol = toleranceMm) => typeof a === "number" && Math.abs(a - b) <= tol;
  if (!near(eye[0], camera.eye.x) || !near(eye[1], camera.eye.y)
    || !near(target[0], camera.target.x) || !near(target[1], camera.target.y)) {
    return false;
  }
  if (typeof target_height_mm === "number" && typeof camera.target_height_mm === "number"
    && !near(target_height_mm, camera.target_height_mm)) {
    return false;
  }
  if (typeof fov_horizontal_deg === "number" && typeof camera.fov_horizontal_deg === "number"
    && !near(fov_horizontal_deg, camera.fov_horizontal_deg, 0.5)) {
    return false;
  }
  return true;
}

/**
 * 规范化提交给渲染建单接口的户型文档副本：
 * 后端 SceneSpec 校验要求墙体底标高 bottom_mm >= 0，酷家乐原始结构偶发负底标高（如 -120mm 降板）会触发 500。
 * 仅在提交副本上将负 bottom 钳位为 0，不修改本机保存的原始方案。
 */
export function sanitizeDocumentForRender(document: Document): Document {
  if (!document.walls) return document;
  const entries = Object.entries(document.walls);
  if (!entries.some(([, wall]) => wall.bottom < 0 && wall.top > 0)) {
    return document;
  }
  const walls: Document["walls"] = {};
  for (const [id, wall] of entries) {
    walls[id] = wall.bottom < 0 && wall.top > 0 ? { ...wall, bottom: 0 } : wall;
  }
  return { ...document, walls };
}
