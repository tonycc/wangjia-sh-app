// 3D用户选视角页的纯函数与常量：相机指纹、空间列表、相机持久化和确认弹窗。
import type {
  CameraObstacle,
  OverviewCamera,
  UserCamera,
} from "../floorplan/camera-navigation";
import {
  clampUserCameraFov,
  DEFAULT_USER_CAMERA_EYE_HEIGHT_MM,
  DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM,
  isUserCameraSafe,
  MAX_USER_CAMERA_EYE_HEIGHT_MM,
  MAX_USER_CAMERA_FOV_HORIZONTAL_DEG,
  MAX_USER_CAMERA_TARGET_HEIGHT_MM,
  MIN_USER_CAMERA_EYE_HEIGHT_MM,
  MIN_USER_CAMERA_FOV_HORIZONTAL_DEG,
  MIN_USER_CAMERA_TARGET_HEIGHT_MM,
  roomDefaultRenderCamera,
  roomOverviewCamera,
  userCameraEyeHeightMm,
  userCameraTargetHeightMm,
} from "../floorplan/camera-navigation";
import type { Point2D } from "../floorplan/geometry";
import { toBounds } from "../floorplan/geometry";
import { toThreeSceneData, wallSolidSections } from "../floorplan/three-scene";
import {
  getNumber,
  getRecordList,
  getString,
  toInterval,
  toStructureElementPoints,
} from "../floorplan/parse";
import { getSelectedSceneAsset } from "../../../models/render";
import { env } from "../../../config/env";
import type {
  getRenderJob,
  getStructureLayout,
  getStructureSnapshot,
  RenderJobListItem,
} from "../../../services/api";

export const MIN_ROOM_AREA_SQM = 2; // 碎片房间(<2㎡)不进可渲染列表
// 缓存 scope 同时绑定结构快照/hash/布局版本；家具移动或结构更新后不复用旧相机。
// 构图策略升级时隔离旧默认相机，避免旧缓存覆盖新版取景；新版用户调整仍持续记忆。
export const CAMERA_STORAGE_PREFIX = "render-space-cameras:v16:";
// 与后端覆盖机位校验同口径:eye/target 均在房内且间距 ≥300mm
export const MIN_CAMERA_SEPARATION_MM = 300;

/**
 * 渲染空间条排序：客餐厅/客厅优先，卧室次之，其余靠后。
 * 同档按面积从大到小，保证默认首屏落在主空间。
 */
export function renderSpacePriority(label: string): number {
  const name = label.trim();
  if (/客餐厅|客厅|餐厅|living|dining/i.test(name)) {
    return 0;
  }
  if (/主卧|次卧|卧室|bedroom/i.test(name)) {
    return 1;
  }
  if (/厨房|kitchen/i.test(name)) {
    return 2;
  }
  if (/卫|浴|洗手|bath|toilet/i.test(name)) {
    return 3;
  }
  if (/阳台|balcony|terrace/i.test(name)) {
    return 4;
  }
  return 5;
}

/** 首屏优先入口房间；无安全机位时选排序最高且可渲染的空间。 */
export function pickPreferredRoomId(
  spaces: Array<Pick<SpaceCore, "initialCamera" | "roomId">>,
  entryRoomId: string,
): string {
  const requested = entryRoomId
    ? spaces.find((space) => space.roomId === entryRoomId)
    : undefined;
  if (requested?.initialCamera) {
    return requested.roomId;
  }
  const firstRenderable = spaces.find((space) => space.initialCamera);
  if (firstRenderable) {
    return firstRenderable.roomId;
  }
  return requested?.roomId ?? spaces[0]?.roomId ?? "";
}

/**
 * 切换房间时的家具加载决策：清空页面家具时必须同步清空「已加载房间」标记，
 * 否则 A→B→A 会误判 A 已加载并永久空场。
 */
export function resolveFurnitureReload(input: {
  furnitureLoadedRoomId: string;
  targetRoomId: string;
}): { shouldReload: boolean; nextLoadedRoomId: string } {
  if (input.furnitureLoadedRoomId === input.targetRoomId) {
    return {
      shouldReload: false,
      nextLoadedRoomId: input.furnitureLoadedRoomId,
    };
  }
  return {
    shouldReload: true,
    // 即将清空 data.furniture，标记也必须清空
    nextLoadedRoomId: "",
  };
}

export type RoomFurnitureResourceStatus = "idle" | "loading" | "ready" | "failed";

type RoomFurnitureResourceEntry<T> =
  | { status: "loading"; promise: Promise<T> }
  | { status: "ready"; value: T }
  | { status: "failed" };

/**
 * 页面生命周期内的空间家具资源缓存。相同 key 的并发读取共用一笔请求；失败项允许
 * 下次读取重新尝试，clear 后旧请求即使返回也不能重新写入缓存。
 */
export class RoomFurnitureResourceCache<T> {
  private readonly entries = new Map<string, RoomFurnitureResourceEntry<T>>();

  status(key: string): RoomFurnitureResourceStatus {
    return this.entries.get(key)?.status ?? "idle";
  }

  getReady(key: string): T | undefined {
    const entry = this.entries.get(key);
    return entry?.status === "ready" ? entry.value : undefined;
  }

  load(key: string, loader: () => Promise<T>): Promise<T> {
    const current = this.entries.get(key);
    if (current?.status === "ready") {
      return Promise.resolve(current.value);
    }
    if (current?.status === "loading") {
      return current.promise;
    }

    const loadingEntry = { status: "loading" } as {
      status: "loading";
      promise: Promise<T>;
    };
    loadingEntry.promise = Promise.resolve()
      .then(loader)
      .then(
        (value) => {
          if (this.entries.get(key) === loadingEntry) {
            this.entries.set(key, { status: "ready", value });
          }
          return value;
        },
        (error: unknown) => {
          if (this.entries.get(key) === loadingEntry) {
            this.entries.set(key, { status: "failed" });
          }
          throw error;
        },
      );
    this.entries.set(key, loadingEntry);
    return loadingEntry.promise;
  }

  invalidate(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

/** artifact 缓存同时绑定结构、布局、风格及场景来源，避免复用过期家具资产。 */
export function roomFurnitureResourceKey(input: {
  snapshotId: string;
  structureHash: string;
  layoutRevision: number;
  roomId: string;
  styleId: string;
  jobId?: string;
  sceneId?: string;
}): string {
  return JSON.stringify([
    input.snapshotId,
    input.structureHash,
    input.layoutRevision,
    input.roomId,
    input.styleId,
    input.jobId ?? "",
    input.sceneId ?? "",
  ]);
}

/** 首屏完成后，普通空间切换只能使用非阻断式状态，不得重新盖住 3D 舞台。 */
export function shouldShowBlockingFurnitureLoading(input: {
  stageBootstrapping: boolean;
  firstSpaceReady: boolean;
}): boolean {
  return input.stageBootstrapping || !input.firstSpaceReady;
}

/**
 * 空间条展示地址：优先 3D 默认机位缩略图，否则回退效果图。
 * 不得把 imageUrl 写入 defaultThumbnailUrl，否则重渲染后会残留旧结果。
 */
export function spaceStripDisplayUrl(input: {
  defaultThumbnailUrl: string;
  imageUrl: string;
}): string {
  return input.defaultThumbnailUrl || input.imageUrl || "";
}

/** 空间条仍空白且具备默认机位的房间（用于后台补截）。 */
export function roomsNeedingStripThumbnail(
  spaces: Array<{
    roomId: string;
    initialCamera: UserCamera | null;
    defaultThumbnailUrl: string;
    imageUrl: string;
  }>,
): string[] {
  return spaces
    .filter((space) =>
      Boolean(space.initialCamera)
      && !spaceStripDisplayUrl(space)
    )
    .map((space) => space.roomId);
}

/** 后台缩略图补全是否仍可继续（选房/渲染会抬升 generation 取消）。 */
export function shouldContinueThumbnailWarmup(input: {
  warmupGeneration: number;
  currentGeneration: number;
}): boolean {
  return input.warmupGeneration === input.currentGeneration;
}

/** 离屏补截是否仍可改写 Viewer（切房后必须停止）。 */
export function canMutateWarmupViewer(input: {
  thumbnailWarmupActive: boolean;
  warmupGeneration: number;
  thumbnailGeneration: number;
}): boolean {
  return input.thumbnailWarmupActive
    && shouldContinueThumbnailWarmup({
      warmupGeneration: input.warmupGeneration,
      currentGeneration: input.thumbnailGeneration,
    });
}

/** preview-artifact 响应是否仍可应用到目标房间。 */
export function canApplyPreviewFurniture(input: {
  activeRoomId: string;
  roomId: string;
  requestPresentationGeneration: number;
  currentPresentationGeneration: number;
  thumbnailWarmupActive: boolean;
  warmupGeneration?: number;
  thumbnailGeneration: number;
}): boolean {
  if (input.requestPresentationGeneration !== input.currentPresentationGeneration) {
    return false;
  }
  if (input.activeRoomId === input.roomId) {
    return true;
  }
  return canMutateWarmupViewer({
    thumbnailWarmupActive: input.thumbnailWarmupActive,
    warmupGeneration: input.warmupGeneration ?? -1,
    thumbnailGeneration: input.thumbnailGeneration,
  });
}

/** 恢复流程中是否允许立刻调度截图（恢复中禁止，只记 pending）。 */
export function shouldScheduleThumbnailCapture(input: {
  restoringRenderStates: boolean;
  furnitureAppliedForRoom: boolean;
}): boolean {
  return !input.restoringRenderStates && input.furnitureAppliedForRoom;
}

export function compareRenderSpaces(
  left: { label: string; areaText: string },
  right: { label: string; areaText: string },
): number {
  const byPriority = renderSpacePriority(left.label) - renderSpacePriority(right.label);
  if (byPriority !== 0) {
    return byPriority;
  }
  const leftArea = Number.parseFloat(left.areaText);
  const rightArea = Number.parseFloat(right.areaText);
  const leftSqm = Number.isFinite(leftArea) ? leftArea : 0;
  const rightSqm = Number.isFinite(rightArea) ? rightArea : 0;
  return rightSqm - leftSqm;
}

/** 缩略图批处理进度：已完成数 / 总数 → 百分比。 */
export function thumbnailBatchProgressPercent(done: number, total: number): number {
  if (total <= 0) {
    return 100;
  }
  return Math.min(99, Math.max(4, Math.round((done / total) * 100)));
}

/**
 * 缩略图截图队列：同一时刻最多一次 snapshotView，并按 roomId+generation 去重。
 */
export class ThumbnailCaptureQueue {
  private tail: Promise<void> = Promise.resolve();
  private inflight = new Map<string, Promise<string>>();

  key(roomId: string, generation: number): string {
    return `${roomId}:${generation}`;
  }

  enqueue(
    roomId: string,
    generation: number,
    run: () => Promise<string>,
  ): Promise<string> {
    const key = this.key(roomId, generation);
    const existing = this.inflight.get(key);
    if (existing) {
      return existing;
    }
    const task = this.tail.then(run, run);
    this.tail = task.then(
      () => undefined,
      () => undefined,
    );
    this.inflight.set(key, task);
    const cleanup = () => {
      if (this.inflight.get(key) === task) {
        this.inflight.delete(key);
      }
    };
    // 不可用 finally：派生 Promise 在 task 拒绝时会变成未处理 rejection
    void task.then(cleanup, cleanup);
    return task;
  }

  clear(): void {
    this.inflight.clear();
  }
}

/** 设计效果页家具加载进度：拉取 artifact 约占 20%，真实模型按件占其余 80%。 */
export function furnitureLoadProgressPercent(input: {
  artifactDone: boolean;
  loaded: number;
  total: number;
}): number {
  if (!input.artifactDone) {
    return 8;
  }
  if (input.total <= 0) {
    return 20;
  }
  const loaded = Math.max(0, Math.min(input.loaded, input.total));
  return Math.min(99, 20 + Math.round((loaded / input.total) * 80));
}

/** 单个 artifact 没有服务端细粒度进度时，用受限估算避免加载条长期停在 8%。 */
export function nextFurnitureArtifactProgressPercent(currentProgress: number): number {
  const current = Math.max(0, Math.min(19, Math.round(currentProgress) || 0));
  return Math.min(19, Math.max(8, current + 1));
}

/**
 * 把模型离散回调逐步追到目标值；旧批次或组件重建带来的较小目标不会让百分比倒退。
 */
export function nextFurnitureDisplayProgress(
  currentProgress: number,
  targetProgress: number,
): number {
  const current = Math.max(0, Math.min(100, Math.round(currentProgress) || 0));
  const target = Math.max(0, Math.min(100, Math.round(targetProgress) || 0));
  if (target <= current) {
    return current;
  }
  return Math.min(target, current + 3);
}

export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export type SpaceState = "idle" | "rendering" | "done" | "failed";

export type RenderedCameraKind = "custom";

// 结果可展示条件(纯派生):done + 有图 + 当前用户相机指纹=出图相机指纹。
// 与用户的 3D/效果图切换状态共同决定 showResult，指纹相等不自动覆盖视图操作。
export function isResultEligible(
  space: {
    state: SpaceState;
    imageUrl: string;
    renderedCameraKind: RenderedCameraKind;
    renderedCamera: UserCamera | null;
  },
  selectedCamera: UserCamera | null | undefined,
): boolean {
  if (space.state !== "done" || !space.imageUrl) {
    return false;
  }
  const renderedKey = cameraKeyOf(space.renderedCamera);
  return renderedKey !== "" && renderedKey === cameraKeyOf(selectedCamera);
}

// 灰度埋点:wx.reportEvent 需先在微信后台配置事件 ID;低版本基础库/未配置时静默跳过
export function trackRenderSpaceEvent(
  eventName: string,
  data: Record<string, string | number>,
): void {
  try {
    const wxWithReport = wx as unknown as {
      reportEvent?: (name: string, data: Record<string, string | number>) => void;
    };
    if (typeof wxWithReport.reportEvent === "function") {
      wxWithReport.reportEvent(eventName, data);
    }
  } catch {
    // 不上报不阻断主流程
  }
}

export type RenderJobResult = Awaited<ReturnType<typeof getRenderJob>>;
export type StructureLayoutResult = Awaited<ReturnType<typeof getStructureLayout>>;
export type StructureSnapshotResult = Awaited<ReturnType<typeof getStructureSnapshot>>;
export type RenderSceneResult = NonNullable<RenderJobResult["scenes"]>[number];

/**
 * 一次性交接数据只能用于抢先构建页面骨架；布局版本与结构修订均一致后，
 * 才能视为已和服务端当前数据对齐并开放付费渲染。
 */
export function isRenderSpacePresentationCurrent(
  cachedLayout: StructureLayoutResult,
  cachedStructure: StructureSnapshotResult,
  latestLayout: StructureLayoutResult,
  latestStructure: StructureSnapshotResult,
): boolean {
  return cachedLayout.structure_snapshot_id === latestLayout.structure_snapshot_id
    && cachedLayout.dependency_hash === latestLayout.dependency_hash
    && cachedLayout.structure_hash === latestLayout.structure_hash
    && cachedLayout.layout_revision === latestLayout.layout_revision
    && cachedStructure.id === latestStructure.id
    && cachedStructure.edit_revision === latestStructure.edit_revision;
}

/** 失败任务带 jobId 时可先尝试同任务重试或额度冲正，不应被 0 额度预检挡住。 */
export function canRecoverFailedRenderJob(
  space: { jobId: string; state: SpaceState } | null | undefined,
): boolean {
  return Boolean(space?.state === "failed" && space.jobId);
}

const RESTORE_JOB_DETAIL_LIMIT = 24;
const ACTIVE_RESTORE_JOB_STATUSES = new Set<RenderJobListItem["status"]>([
  "CREATED",
  "PLAN_RESOLVED",
  "STRUCTURE_READY",
  "QUEUED",
  "RENDERING",
  "PARTIAL_READY",
]);

function renderJobTimestamp(job: RenderJobListItem): number {
  const value = job.updated_at || job.created_at || "";
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function renderJobRestorePriority(job: RenderJobListItem): number {
  return ACTIVE_RESTORE_JOB_STATUSES.has(job.status) ? 0 : 1;
}

/**
 * 历史恢复候选：先按户型与列表中已知的风格收窄，再优先保留进行中任务并按更新时间倒序。
 * 列表项可能没有风格，此时保留给详情做严格校验。
 */
export function selectRenderRestoreCandidates(
  jobs: RenderJobListItem[],
  planId: string,
  styleId: string,
): RenderJobListItem[] {
  return jobs
    .filter((job) =>
      job.floor_plan_snapshot?.source_plan_id === planId
      && (!job.style_template || job.style_template.id === styleId)
    )
    .sort((left, right) =>
      renderJobRestorePriority(left) - renderJobRestorePriority(right)
      || renderJobTimestamp(right) - renderJobTimestamp(left)
    )
    .slice(0, RESTORE_JOB_DETAIL_LIMIT);
}

/** 详情必须同时匹配结构快照与当前风格，禁止换风格后恢复旧效果图。 */
export function isRenderJobRestoreCompatible(
  job: RenderJobResult,
  snapshotId: string,
  styleId: string,
): boolean {
  return job.structure_snapshot?.id === snapshotId
    && job.style_template?.id === styleId;
}

/** 图片下载/加载异步结果只能回写仍处于同一空间、同一 URL 的当前页面。 */
export function canApplyRoomImageResult(input: {
  activeRoomId: string;
  currentUrl: string;
  expectedUrl: string;
  pageAlive: boolean;
  roomId: string;
}): boolean {
  return input.pageAlive
    && input.activeRoomId === input.roomId
    && input.currentUrl === input.expectedUrl;
}

/** 前台等待预算结束后降频轮询，任务仍在后台继续。 */
export function renderPollDelayMs(
  elapsedMs: number,
  waitBudgetMs: number,
  pollingIntervalMs: number,
): number {
  return elapsedMs >= waitBudgetMs
    ? Math.max(15_000, pollingIntervalMs)
    : pollingIntervalMs;
}

// 房内家具平面位置(世界坐标)，只用于移动安全校验。
export interface SpaceFurniturePoint {
  sofaGeometry?: import("../floorplan/sofa-geometry").SofaGeometry | null;
  requiredCategory?: string | null;
  baseElevationMm?: number;
  areaMm2: number;
  depthMm: number;
  heightMm: number;
  xMm: number;
  yMm: number;
  name?: string;
  frontDeg?: number;
  widthMm: number;
}

export interface SpaceCore {
  roomId: string;
  label: string;
  areaText: string;
  initialCamera: UserCamera | null;
  overviewCamera: OverviewCamera | null;
  furniturePoints: SpaceFurniturePoint[];
  cameraObstacles: CameraObstacle[];
  worldPolygon: Point2D[]; // 世界坐标多边形(mm):机位合法性校验与扇形裁剪用
}

// 房间局部多边形(mm)→ 面积(㎡),shoelace
export function polygonAreaSqm(polygon: number[][]): number {
  let area = 0;
  const n = polygon.length;
  for (let i = 0; i < n; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area) / 2 / 1e6;
}

// 机位指纹:结果身份判断用(同一机位微调后索引不变但指纹改变)
export function cameraKeyOf(camera: UserCamera | null | undefined): string {
  if (!camera) {
    return "";
  }
  return [
    Math.round(camera.eyeXMm),
    Math.round(camera.eyeYMm),
    userCameraEyeHeightMm(camera),
    Math.round(camera.targetXMm),
    Math.round(camera.targetYMm),
    userCameraTargetHeightMm(camera),
    Math.round(camera.fovHorizontalDeg * 10),
  ].join(":");
}

export function selectedCameraForSpace(
  space: Pick<SpaceCore, "initialCamera" | "roomId">,
  cameraByRoom: Record<string, UserCamera>,
): UserCamera | null {
  return cameraByRoom[space.roomId] ?? space.initialCamera;
}

export function isSpaceCameraSafe(
  space: SpaceCore,
  camera: UserCamera | null | undefined,
): camera is UserCamera {
  return Boolean(
    camera
    && isUserCameraSafe(
      camera,
      space.worldPolygon,
      space.furniturePoints,
      space.cameraObstacles,
      MIN_CAMERA_SEPARATION_MM,
    ),
  );
}

export function cameraFromSceneParams(cameraParams: unknown): UserCamera | null {
  const params = cameraParams as
    | {
      eye?: [unknown, unknown, unknown?];
      eye_height_mm?: unknown;
      fov_horizontal_deg?: unknown;
      target?: [unknown, unknown, unknown?];
      target_height_mm?: unknown;
    }
    | undefined;
  if (!params?.eye || !params?.target) {
    return null;
  }
  const eyeXMm = getNumber(params.eye[0]);
  const eyeYMm = getNumber(params.eye[1]);
  const targetXMm = getNumber(params.target[0]);
  const targetYMm = getNumber(params.target[1]);
  const eyeHeightMm = getNumber(params.eye_height_mm)
    ?? getNumber(params.eye[2])
    ?? DEFAULT_USER_CAMERA_EYE_HEIGHT_MM;
  const targetHeightMm = getNumber(params.target_height_mm)
    ?? getNumber(params.target[2])
    ?? DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM;
  if (
    eyeXMm === null
    || eyeYMm === null
    || targetXMm === null
    || targetYMm === null
    || eyeHeightMm < MIN_USER_CAMERA_EYE_HEIGHT_MM
    || eyeHeightMm > MAX_USER_CAMERA_EYE_HEIGHT_MM
    || targetHeightMm < MIN_USER_CAMERA_TARGET_HEIGHT_MM
    || targetHeightMm > MAX_USER_CAMERA_TARGET_HEIGHT_MM
  ) {
    return null;
  }
  const restoredFov = getNumber(params.fov_horizontal_deg);
  if (
    restoredFov === null
    || restoredFov < MIN_USER_CAMERA_FOV_HORIZONTAL_DEG
    || restoredFov > MAX_USER_CAMERA_FOV_HORIZONTAL_DEG
  ) {
    return null;
  }
  return {
    eyeXMm,
    eyeYMm,
    eyeHeightMm,
    fovHorizontalDeg: clampUserCameraFov(restoredFov),
    targetXMm,
    targetYMm,
    targetHeightMm,
  };
}

export function sceneImageUrl(scene: RenderSceneResult | undefined): string {
  const asset = getSelectedSceneAsset(scene);
  return asset?.image_url?.startsWith("http") ? asset.image_url : "";
}

export function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function downloadImageToTemp(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.downloadFile({
      timeout: env.requestTimeoutMs,
      url,
      success: (res) => {
        if (res.statusCode >= 200 && res.statusCode < 300 && res.tempFilePath) {
          resolve(res.tempFilePath);
          return;
        }
        reject(new Error(`download status ${res.statusCode}`));
      },
      fail: reject,
    });
  });
}

export function showRenderChargeConfirm(content: string): Promise<boolean> {
  return new Promise((resolve) => {
    wx.showModal({
      cancelText: "再看看",
      confirmColor: "#E8663A",
      confirmText: "确认渲染",
      content,
      fail: () => resolve(false),
      success: (result) => resolve(result.confirm),
      title: "消耗 1 次空间渲染额度",
    });
  });
}

// 布局 → 可渲染空间核心列表(面积过滤 + 世界多边形 + 家具点 + 机位预设)
export function cameraStorageScope(
  planId: string,
  layout: StructureLayoutResult,
): string {
  return [
    planId,
    layout.structure_snapshot_id,
    layout.structure_hash,
    layout.layout_revision,
    layout.dependency_hash ?? "",
  ].join(":");
}

function cameraObstaclesFromSnapshot(
  structure: StructureSnapshotResult,
): CameraObstacle[] {
  const elements = getRecordList(structure.element_mesh_summary)
    .map((element): CameraObstacle | null => {
      const points = toStructureElementPoints(element);
      if (points.length < 3) {
        return null;
      }
      const interval = toInterval(element);
      const kind =
        getString(element.type)
        || getString(element.elementType)
        || getString(element.tp);
      const fallbackTop = /beam/i.test(kind)
        ? 0
        : /floorHole/i.test(kind)
          ? 1
          : 2800;
      return {
        bottomMm: interval.bottom,
        points,
        topMm: interval.top > interval.bottom ? interval.top : fallbackTop,
      };
    })
    .filter((obstacle): obstacle is CameraObstacle => obstacle !== null);
  const walls = toThreeSceneData(structure)?.walls ?? [];
  return [...elements, ...walls.flatMap(wallSolidSections)];
}

function obstacleBelongsToRoom(obstacle: CameraObstacle, roomPolygon: Point2D[]): boolean {
  const roomBounds = toBounds(roomPolygon);
  const obstacleBounds = toBounds(obstacle.points);
  if (!roomBounds || !obstacleBounds) {
    return false;
  }
  // 房间净轮廓可与外侧墙面有小间隙；预筛保留站位180毫米安全距离内的实体，
  // 也涵盖中心与顶点在房外的长墙，实际碰撞仍交给相机多边形校验。
  const clearanceMm = 180;
  return obstacleBounds.maxX >= roomBounds.minX - clearanceMm
    && obstacleBounds.minX <= roomBounds.maxX + clearanceMm
    && obstacleBounds.maxY >= roomBounds.minY - clearanceMm
    && obstacleBounds.minY <= roomBounds.maxY + clearanceMm;
}

export function buildSpaceCores(
  layout: StructureLayoutResult,
  structure?: StructureSnapshotResult,
): SpaceCore[] {
  const allObstacles = structure ? cameraObstaclesFromSnapshot(structure) : [];
  const spaces: SpaceCore[] = [];
  for (const room of layout.rooms ?? []) {
    const localPolygon = (room.polygon ?? []) as number[][];
    const area = polygonAreaSqm(localPolygon);
    if (area < MIN_ROOM_AREA_SQM) {
      continue; // 碎片房间不列
    }
    // 用户相机与后端 RoomCameraOverride 使用同一世界毫米坐标系。
    const worldPolygon = localPolygon.map((point) => ({
      x: room.origin_world_x + point[0],
      y: room.origin_world_y + point[1],
    }));
    const furniturePoints: SpaceFurniturePoint[] = (room.items ?? []).map((item) => ({
      areaMm2: item.width_mm * item.depth_mm,
      depthMm: item.depth_mm,
      heightMm: item.height_mm,
      baseElevationMm: item.base_elevation_mm ?? 0,
      sofaGeometry: item.sofa_geometry,
      requiredCategory: item.required_category,
      xMm: room.origin_world_x + item.x_mm,
      yMm: room.origin_world_y + item.y_mm,
      name: item.name as string | undefined,
      frontDeg: item.orientation_deg as number | undefined,
      widthMm: item.width_mm,
    }));
    const cameraObstacles = allObstacles.filter((obstacle) =>
      obstacleBelongsToRoom(obstacle, worldPolygon),
    );
    spaces.push({
      roomId: room.room_id,
      label: room.room_label,
      areaText: `${area.toFixed(1)}㎡`,
      initialCamera: roomDefaultRenderCamera(
        worldPolygon,
        furniturePoints,
        cameraObstacles,
      ),
      overviewCamera: roomOverviewCamera(worldPolygon, furniturePoints),
      furniturePoints,
      cameraObstacles,
      worldPolygon,
    });
  }
  return spaces.sort(compareRenderSpaces);
}

// 机位持久化:按 plan 存 wx.Storage;读取时按后端口径校验(eye/target 在房内、
// 间距 ≥300mm、视线不出房),结构变更产生的陈旧机位弃用回预设
export function readStoredCameras(
  cacheScope: string,
  spaces: Array<{
    cameraObstacles: CameraObstacle[];
    furniturePoints: SpaceFurniturePoint[];
    roomId: string;
    worldPolygon: Point2D[];
  }>,
): Record<string, UserCamera> {
  let raw: unknown;
  try {
    raw = wx.getStorageSync(CAMERA_STORAGE_PREFIX + cacheScope);
  } catch {
    return {};
  }
  if (!raw || typeof raw !== "object") {
    return {};
  }
  const byRoom = raw as Record<string, UserCamera>;
  const result: Record<string, UserCamera> = {};
  for (const space of spaces) {
    const camera = byRoom[space.roomId];
    if (!camera) {
      continue;
    }
    // 当前缓存必须显式携带竖向相机，旧构图版本使用独立命名空间。
    if (
      !Number.isFinite(camera.eyeHeightMm)
      || !Number.isFinite(camera.targetHeightMm)
    ) {
      continue;
    }
    if (
      isUserCameraSafe(
        camera,
        space.worldPolygon,
        space.furniturePoints,
        space.cameraObstacles,
        MIN_CAMERA_SEPARATION_MM,
      )
    ) {
      result[space.roomId] = camera;
    }
  }
  return result;
}

export function writeStoredCameras(
  cacheScope: string,
  cameraByRoom: Record<string, UserCamera>,
): void {
  try {
    wx.setStorageSync(CAMERA_STORAGE_PREFIX + cacheScope, cameraByRoom);
  } catch {
    // 存储失败不影响当前会话
  }
}
