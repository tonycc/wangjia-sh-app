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

type CameraLike = { eye: { x: number; y: number }; target: { x: number; y: number } };

/** 任务冻结的机位参数（camera_params v3：eye/target 为 [x, y]）是否对应某个候选机位。 */
export function cameraMatches(params: unknown, camera: CameraLike, toleranceMm = 1): boolean {
  if (!params || typeof params !== "object") return false;
  const { eye, target } = params as { eye?: unknown; target?: unknown };
  if (!Array.isArray(eye) || !Array.isArray(target)) return false;
  const near = (a: unknown, b: number) => typeof a === "number" && Math.abs(a - b) <= toleranceMm;
  return near(eye[0], camera.eye.x) && near(eye[1], camera.eye.y)
    && near(target[0], camera.target.x) && near(target[1], camera.target.y);
}

export const angleLabel = (index: number) => (index === 0 ? "推荐" : `视角 ${index + 1}`);
