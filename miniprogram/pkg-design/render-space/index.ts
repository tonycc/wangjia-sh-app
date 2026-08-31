// 逐空间渲染效果页：用户在3D空间中环视与缩放，当前安全相机经 room_cameras
// 直达后端并冻结。系统只生成一次安全默认构图，用户调整后的当前相机优先。
// 每空间独立 job/状态;一次只渲一个。plan/style 走 storage,snapshotId 走 URL(既有约定)。
import type {
  FloorPlanSearchResult,
  QuotaSummary,
  StructureLayout,
  StructureSnapshot,
  StyleTemplate,
} from "../../services/api";
import {
  createIdempotencyKey,
  createRenderJob,
  getApiErrorCode,
  getErrorMessage,
  getRenderJob,
  getSelectedPlan,
  getSelectedRoomNameOverrides,
  getSelectedStyleTemplate,
  getStructureLayout,
  getStructureSnapshot,
  getTodayQuota,
  listUserRenderJobs,
  postRoomPreviewArtifact,
  prepareRenderBindings,
  putScenePreviewArtifact,
  reverseRenderJobQuota,
  retryRenderScene,
} from "../../services/api";
import { createRenderJobWithPreparedBindings } from "../lib/render-space/prepare-create";
import { env } from "../../config/env";
import {
  isRenderJobFailed,
  isRenderJobResultReady,
} from "../../models/render";
import type { OverviewCamera, UserCamera } from "../lib/floorplan/camera-navigation";
import {
  DEFAULT_USER_CAMERA_EYE_HEIGHT_MM,
  DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM,
  userCameraEyeHeightMm,
  userCameraTargetHeightMm,
} from "../lib/floorplan/camera-navigation";
import type { SpaceCore, SpaceState } from "../lib/render-space/index";
import {
  buildSpaceCores,
  cameraStorageScope,
  cameraFromSceneParams,
  cameraKeyOf,
  downloadImageToTemp,
  isSpaceCameraSafe,
  readStoredCameras,
  sceneImageUrl,
  selectedCameraForSpace,
  showRenderChargeConfirm,
  furnitureLoadProgressPercent,
  pickPreferredRoomId,
  resolveFurnitureReload,
  roomsNeedingStripThumbnail,
  shouldContinueThumbnailWarmup,
  canApplyPreviewFurniture as canApplyPreviewFurnitureForRoom,
  canMutateWarmupViewer as canMutateWarmupViewerState,
  shouldScheduleThumbnailCapture,
  spaceStripDisplayUrl,
  ThumbnailCaptureQueue,
  withTimeout,
  writeStoredCameras,
  type RenderJobResult,
} from "../lib/render-space/index";
import type { ThreeFurnitureItem, ThreeSceneData } from "../lib/floorplan/three-scene";
import { toThreeFurnitureItems, toThreeSceneData } from "../lib/floorplan/three-scene";
import {
  applyPreviewLodToFurniture,
  previewLodSourcesBySlot,
} from "../lib/gltf/preview-artifact-furniture";
import { layoutPartialWarning } from "../lib/floorplan/layout-preview";

const THUMBNAIL_SNAPSHOT_TIMEOUT_MS = 5000;
const FURNITURE_LOAD_TIMEOUT_MS = 15000;

interface SpaceItem extends SpaceCore {
  state: SpaceState;
  imageUrl: string;
  defaultThumbnailUrl: string;
  shortLabel: string;
  // 失败重试/冲正:绑定最近一次该空间任务与出图机位指纹
  jobId: string;
  sceneId: string;
  cameraKey: string;
}

interface SnapshotViewerInstance {
  snapshotView(camera?: UserCamera): Promise<string>;
  waitFurnitureSettled(timeoutMs?: number): Promise<void>;
  relayoutCanvas(): void;
}

type ThreeDViewMode = "interior" | "roomOverview";

Page({
  data: {
    loading: true,
    errorText: "",
    layoutWarning: "",
    snapshotId: "",
    spaces: [] as SpaceItem[],
    active: null as SpaceItem | null,
    activeRoomId: "",
    statusBarHeight: 44,
    navPaddingRight: 16,
    sceneData: null as ThreeSceneData | null,
    furniture: [] as ThreeFurnitureItem[],
    threeDViewMode: "interior" as ThreeDViewMode,
    viewerCamera: null as UserCamera | null,
    viewerOverviewCamera: null as OverviewCamera | null,
    overviewScale: 1,
    viewerEyeHeightMm: DEFAULT_USER_CAMERA_EYE_HEIGHT_MM,
    viewerTargetHeightMm: DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM,
    viewerNearMm: 50,
    viewerFarMm: 50000,
    showViewer: false,
    showImage: false,
    showEmptyStage: false,
    canShowResult: false,
    viewingThreeD: true,
    currentViewCameraSafe: false,
    renderDisabled: true,
    renderButtonText: "渲染该空间",
    renderProgress: 0,
    furnitureLoading: false,
    furnitureProgress: 0,
    restoringRenderStates: false,
    thumbnailWarmupActive: false,
    thumbnailFreezeUrl: "",
    quota: null as QuotaSummary | null,
  },

  plan: null as FloorPlanSearchResult | null,
  style: null as StyleTemplate | null,
  layout: null as StructureLayout | null,
  structure: null as StructureSnapshot | null,
  cameraCacheScope: "",
  entryRoomId: "",
  pollingTimer: null as number | null,
  progressTimer: null as number | null,
  thumbnailGeneration: 0,
  // 取消过期的 preview-artifact 请求，避免切房后旧响应覆盖新家具
  previewArtifactGeneration: 0,
  // 已写入带 modelUrl 的家具，等待 3D 组件 furnituresettled
  previewModelsPending: false,
  furnitureLoadTimer: null as number | null,
  thumbnailQueue: new ThumbnailCaptureQueue(),
  // 已成功应用家具的房间；勿用 furniture.length===0 判断重载，避免空场误截图
  furnitureLoadedRoomId: "",
  // Viewer 未挂载时未能截到的默认机位；挂载后再补截
  pendingDefaultThumbnails: {} as Record<string, true>,
  // 每空间最后一个安全机位；360°浏览中的不安全方向不写入，禁止误提交旧方向。
  cameraByRoom: {} as Record<string, UserCamera>,

  onLoad(query: Record<string, string | undefined>): void {
    const windowInfo = wx.getWindowInfo();
    const { statusBarHeight, windowWidth } = windowInfo;
    const menu = wx.getMenuButtonBoundingClientRect();
    const snapshotId = (query.snapshotId && decodeURIComponent(query.snapshotId)) || "";
    this.entryRoomId = (query.roomId && decodeURIComponent(query.roomId)) || "";
    const plan = getSelectedPlan();
    const style = getSelectedStyleTemplate();
    this.setData({
      navPaddingRight: windowWidth - menu.left + 16,
      statusBarHeight,
    });
    if (!snapshotId || !plan || !style) {
      this.setData({ loading: false, errorText: "缺少渲染参数,请返回重新选择" });
      return;
    }
    this.plan = plan;
    this.style = style;
    this.setData({ snapshotId });
    void this.loadSpaces();
  },

  onUnload(): void {
    this.stopPolling();
    this.stopProgress();
    this.clearFurnitureLoadTimer();
    this.thumbnailGeneration += 1;
    this.previewArtifactGeneration += 1;
    this.thumbnailQueue.clear();
    if (this.data.thumbnailWarmupActive || this.data.thumbnailFreezeUrl) {
      this.setData({
        thumbnailWarmupActive: false,
        thumbnailFreezeUrl: "",
      });
    }
  },

  /** 取消后台补截（抬升 generation，作废在途离屏加载）。 */
  cancelThumbnailWarmup(): void {
    if (!this.data.thumbnailWarmupActive && !this.data.thumbnailFreezeUrl) {
      return;
    }
    this.thumbnailGeneration += 1;
    this.previewArtifactGeneration += 1;
    this.setData({
      thumbnailWarmupActive: false,
      thumbnailFreezeUrl: "",
    });
  },

  /** 切房时作废补截与在途家具请求，避免离屏任务覆盖当前房间场景。 */
  abortThumbnailWorkOnRoomChange(): void {
    if (this.data.thumbnailWarmupActive || this.data.thumbnailFreezeUrl) {
      this.setData({
        thumbnailWarmupActive: false,
        thumbnailFreezeUrl: "",
      });
    }
    this.thumbnailGeneration += 1;
    this.previewArtifactGeneration += 1;
  },

  /** 取消后台补截并拉回当前选中房间 Viewer（渲染/切房打断补截时调用）。 */
  async cancelThumbnailWarmupAndRestore(): Promise<void> {
    if (!this.data.thumbnailWarmupActive && !this.data.thumbnailFreezeUrl) {
      return;
    }
    this.cancelThumbnailWarmup();
    await this.reconcileActiveRoomViewer();
    this.syncStage();
  },

  async loadSpaces(): Promise<void> {
    const plan = this.plan;
    if (!plan) {
      return;
    }
    this.setData({ loading: true, errorText: "", layoutWarning: "" });
    try {
      // 严格复用 URL snapshotId:布局覆盖与 3D 几何同源,禁止再 create 新快照导致出图脱节
      const [layout, structure, quota] = await Promise.all([
        getStructureLayout(this.data.snapshotId),
        getStructureSnapshot(this.data.snapshotId),
        getTodayQuota().catch(() => null),
      ]);
      this.layout = layout;
      this.structure = structure;
      this.cameraCacheScope = cameraStorageScope(plan.plan_id, layout);
      const spaces: SpaceItem[] = buildSpaceCores(layout, structure).map((core) => ({
        ...core,
        state: "idle" as SpaceState,
        imageUrl: "",
        defaultThumbnailUrl: "",
        shortLabel: core.label.charAt(0) || "图",
        jobId: "",
        sceneId: "",
        cameraKey: "",
      }));
      const layoutWarning = layoutPartialWarning(layout.failed_rooms);
      if (spaces.length === 0) {
        this.setData({ loading: false, errorText: "没有可渲染的空间", layoutWarning });
        return;
      }
      // 恢复上次微调/选择的机位(按 plan 持久化,结构同源;非法值已按后端口径过滤)
      this.cameraByRoom = readStoredCameras(this.cameraCacheScope, spaces);
      const preferredRoomId = pickPreferredRoomId(spaces, this.entryRoomId);
      this.setData({
        loading: false,
        spaces,
        quota,
        layoutWarning,
        restoringRenderStates: true,
      });
      // 先激活空间 UI（家具/缩略图非阻塞），再恢复历史任务，避免恢复前误开付费渲染
      this.activateSpace(preferredRoomId);
      try {
        await this.restoreRenderStates(plan.plan_id);
      } finally {
        this.setData({ restoringRenderStates: false });
        this.syncStage();
      }
      const activeRoomId = this.data.activeRoomId || preferredRoomId;
      const captureGeneration = this.thumbnailGeneration;
      // 恢复结束后消费 pending（仍缺图且家具已落地时）
      this.flushPendingDefaultThumbnail(activeRoomId);
      const reload = resolveFurnitureReload({
        furnitureLoadedRoomId: this.furnitureLoadedRoomId,
        targetRoomId: activeRoomId,
      });
      if (reload.shouldReload) {
        this.furnitureLoadedRoomId = reload.nextLoadedRoomId;
        this.armFurnitureLoadTimeout();
        this.previewModelsPending = false;
        void this.loadPreviewFurniture(activeRoomId).then((applied) => {
          if (applied) {
            void this.ensureDefaultThumbnail(activeRoomId, captureGeneration).then(() => {
              void this.runThumbnailWarmup(activeRoomId, this.thumbnailGeneration);
            });
          }
        });
      } else {
        void this.ensureDefaultThumbnail(activeRoomId, captureGeneration).then(() => {
          void this.runThumbnailWarmup(activeRoomId, this.thumbnailGeneration);
        });
      }
    } catch (error) {
      this.setData({
        loading: false,
        restoringRenderStates: false,
        errorText: getErrorMessage(error, "空间列表加载失败"),
        layoutWarning: "",
      });
    }
  },

  // 页面重进状态恢复:仅恢复「当前 structure_snapshot」上的任务(与布局/出图绑定一致)。
  // 按 scene 状态映射:SUCCEEDED→done;FAILED→failed;进行中→续轮询。每空间只取最新一条。
  async restoreRenderStates(planId: string): Promise<void> {
    const snapshotId = this.data.snapshotId;
    if (!snapshotId) {
      return;
    }
    try {
      const jobs = await listUserRenderJobs();
      const roomIds = new Set(this.data.spaces.map((space) => space.roomId));
      const candidates = (jobs ?? [])
        .filter((job) => job.floor_plan_snapshot?.source_plan_id === planId)
        .slice(0, 12);
      const processedRooms = new Set<string>();
      for (const item of candidates) {
        const job = await getRenderJob(item.id);
        // 列表项无 structure_snapshot:详情对齐当前快照,避免旧快照任务污染首次进页
        if (job.structure_snapshot?.id !== snapshotId) {
          continue;
        }
        for (const scene of job.scenes ?? []) {
          const roomId = scene.structure_room_id ?? "";
          if (!roomId || !roomIds.has(roomId) || processedRooms.has(roomId)) {
            continue;
          }
          const space = this.data.spaces.find((entry) => entry.roomId === roomId);
          if (!space || space.state === "rendering" || space.state === "done") {
            continue;
          }
          processedRooms.add(roomId);
          const sceneId = scene.id ?? "";
          const restoredCamera = cameraFromSceneParams(scene.camera_params);
          const key = cameraKeyOf(restoredCamera);
          if (scene.status === "SUCCEEDED") {
            this.applyRestoredDone(space, job, scene);
          } else if (scene.status === "FAILED" || isRenderJobFailed(job.status)) {
            this.updateSpace(roomId, {
              state: "failed",
              jobId: job.id,
              sceneId,
              cameraKey: key,
            });
          } else if (!isRenderJobResultReady(job.status)) {
            this.updateSpace(roomId, {
              state: "rendering",
              jobId: job.id,
              sceneId,
              cameraKey: key,
            });
            this.pollSpace(roomId, job.id);
          }
        }
      }
      // 恢复后刷新当前舞台：若被恢复为 done，大图落到出图机位展示效果图
      if (this.data.activeRoomId) {
        this.activateSpace(this.data.activeRoomId);
      }
    } catch {
      // 恢复失败不影响普通流程
    }
  },

  // 已完成任务恢复到空间：效果图只与当时提交的用户相机指纹绑定。
  applyRestoredDone(
    space: SpaceItem,
    job: RenderJobResult,
    scene: NonNullable<RenderJobResult["scenes"]>[number],
  ): void {
    const url = sceneImageUrl(scene);
    if (!url) {
      this.updateSpace(space.roomId, {
        state: "failed",
        jobId: job.id,
        sceneId: scene.id ?? "",
        cameraKey: cameraKeyOf(cameraFromSceneParams(scene.camera_params)),
      });
      return;
    }
    const patch: Partial<SpaceItem> = {
      imageUrl: url,
      state: "done",
      jobId: job.id,
      sceneId: scene.id ?? "",
    };
    // defaultThumbnailUrl 只保留 3D 默认截图；空间条缺省时由 imageUrl 动态回退
    const camera = cameraFromSceneParams(scene.camera_params);
    if (camera) {
      patch.cameraKey = cameraKeyOf(camera);
    }
    this.updateSpace(space.roomId, patch);
    // 恢复期间只记 pending，等当前代家具应用后再截（若仍缺 3D 默认图）
    this.markPendingDefaultThumbnail(space.roomId);
  },

  onTapSpace(e: WechatMiniprogram.TouchEvent): void {
    const roomId = String((e.currentTarget.dataset as { roomId: string }).roomId);
    void this.selectSpace(roomId);
  },

  /** 同步切换当前空间 UI，不拉取家具/截图（供历史恢复与首屏使用）。 */
  activateSpace(roomId: string): void {
    const found = this.data.spaces.find((item) => item.roomId === roomId);
    if (!found) {
      return;
    }
    if (roomId !== this.data.activeRoomId) {
      this.abortThumbnailWorkOnRoomChange();
    }
    const space = found;
    const camera = selectedCameraForSpace(space, this.cameraByRoom);
    const threeDViewMode: ThreeDViewMode =
      this.data.threeDViewMode === "roomOverview" && space.overviewCamera
        ? "roomOverview"
        : "interior";
    const currentViewCameraSafe = isSpaceCameraSafe(space, camera);
    if (camera) {
      this.cameraByRoom[roomId] = camera;
    }
    const reload = resolveFurnitureReload({
      furnitureLoadedRoomId: this.furnitureLoadedRoomId,
      targetRoomId: roomId,
    });
    if (reload.shouldReload) {
      this.furnitureLoadedRoomId = reload.nextLoadedRoomId;
    }
    this.setData({
      active: space,
      activeRoomId: roomId,
      sceneData: this.structure ? toThreeSceneData(this.structure, roomId) : null,
      furniture: reload.shouldReload ? [] : this.data.furniture,
      furnitureLoading: reload.shouldReload ? true : this.data.furnitureLoading,
      furnitureProgress: reload.shouldReload
        ? furnitureLoadProgressPercent({ artifactDone: false, loaded: 0, total: 0 })
        : this.data.furnitureProgress,
      threeDViewMode,
      viewerCamera: camera,
      viewerOverviewCamera: space.overviewCamera,
      overviewScale: 1,
      viewingThreeD: !(space.state === "done" && Boolean(space.imageUrl)),
      currentViewCameraSafe,
    });
    this.syncStage();
  },

  async selectSpace(roomId: string): Promise<void> {
    const found = this.data.spaces.find((item) => item.roomId === roomId);
    if (!found) {
      return;
    }
    const reload = resolveFurnitureReload({
      furnitureLoadedRoomId: this.furnitureLoadedRoomId,
      targetRoomId: roomId,
    });
    this.activateSpace(roomId);
    const captureGeneration = this.thumbnailGeneration;
    if (reload.shouldReload) {
      this.armFurnitureLoadTimeout();
      this.previewModelsPending = false;
      void this.loadPreviewFurniture(roomId).then((applied) => {
        if (
          applied
          && shouldScheduleThumbnailCapture({
            restoringRenderStates: this.data.restoringRenderStates,
            furnitureAppliedForRoom: true,
          })
        ) {
          void this.ensureDefaultThumbnail(roomId, captureGeneration).then(() => {
            void this.runThumbnailWarmup(roomId, this.thumbnailGeneration);
          });
        } else if (applied) {
          this.markPendingDefaultThumbnail(roomId);
        }
      });
      return;
    }
    void this.ensureDefaultThumbnail(roomId, captureGeneration).then(() => {
      void this.runThumbnailWarmup(roomId, this.thumbnailGeneration);
    });
  },

  /**
   * 拉取 preview-artifact，按 slot 注入 preview_lod；无 URL 的家具不进入 3D。
   * @returns 是否已把当前代家具应用到当前房间（过期请求返回 false，勿截图）
   */
  async loadPreviewFurniture(
    roomId: string,
    options?: { warmupGeneration?: number },
  ): Promise<boolean> {
    const snapshotId = this.data.snapshotId;
    const layout = this.layout;
    if (!snapshotId || !layout || !roomId) {
      this.completeFurnitureLoad();
      return false;
    }
    const generation = this.previewArtifactGeneration + 1;
    this.previewArtifactGeneration = generation;
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    const localFurniture = toThreeFurnitureItems(layout, roomId);
    try {
      let artifact;
      if (space?.jobId && space.sceneId) {
        try {
          artifact = await putScenePreviewArtifact(space.jobId, space.sceneId);
        } catch (sceneError) {
          console.warn(
            `[render-space] scene preview-artifact 失败，回退快照预览: ${roomId}`,
            sceneError,
          );
          artifact = await postRoomPreviewArtifact(snapshotId, roomId);
        }
      } else {
        artifact = await postRoomPreviewArtifact(snapshotId, roomId);
      }
      if (!canApplyPreviewFurnitureForRoom({
        activeRoomId: this.data.activeRoomId,
        roomId,
        previewArtifactGeneration: this.previewArtifactGeneration,
        artifactGeneration: generation,
        thumbnailWarmupActive: this.data.thumbnailWarmupActive,
        warmupGeneration: options?.warmupGeneration,
        thumbnailGeneration: this.thumbnailGeneration,
      })) {
        return false;
      }
      this.applyFurnitureAfterArtifact(
        roomId,
        applyPreviewLodToFurniture(
          localFurniture,
          previewLodSourcesBySlot(artifact),
        ),
      );
      return true;
    } catch (error) {
      if (!canApplyPreviewFurnitureForRoom({
        activeRoomId: this.data.activeRoomId,
        roomId,
        previewArtifactGeneration: this.previewArtifactGeneration,
        artifactGeneration: generation,
        thumbnailWarmupActive: this.data.thumbnailWarmupActive,
        warmupGeneration: options?.warmupGeneration,
        thumbnailGeneration: this.thumbnailGeneration,
      })) {
        return false;
      }
      // 404 / 网络失败：无真实模型可渲染，仍算当前代已落地（可截空壳结构）
      console.warn(`[render-space] preview-artifact 不可用，跳过家具模型: ${roomId}`, error);
      this.applyFurnitureAfterArtifact(roomId, []);
      return true;
    }
  },

  applyFurnitureAfterArtifact(roomId: string, furniture: ThreeFurnitureItem[]): void {
    this.furnitureLoadedRoomId = roomId;
    const modelCount = furniture.filter((item) => Boolean(item.modelUrl)).length;
    const isActiveRoom = roomId === this.data.activeRoomId;
    if (furniture.length === 0 || modelCount === 0) {
      this.setData({ furniture });
      if (isActiveRoom) {
        this.completeFurnitureLoad();
      } else {
        this.previewModelsPending = false;
      }
      return;
    }
    this.previewModelsPending = true;
    if (isActiveRoom) {
      this.setData({
        furniture,
        furnitureLoading: true,
        furnitureProgress: furnitureLoadProgressPercent({
          artifactDone: true,
          loaded: 0,
          total: modelCount,
        }),
      });
      this.armFurnitureLoadTimeout();
      return;
    }
    // 离屏补截：只更新家具数据，不改动主舞台 loading 状态
    this.setData({ furniture });
    this.armFurnitureLoadTimeout();
  },

  armFurnitureLoadTimeout(): void {
    this.clearFurnitureLoadTimer();
    this.furnitureLoadTimer = setTimeout(() => {
      this.completeFurnitureLoad();
    }, FURNITURE_LOAD_TIMEOUT_MS) as unknown as number;
  },

  clearFurnitureLoadTimer(): void {
    if (this.furnitureLoadTimer !== null) {
      clearTimeout(this.furnitureLoadTimer);
      this.furnitureLoadTimer = null;
    }
  },

  completeFurnitureLoad(): void {
    this.clearFurnitureLoadTimer();
    const loadedForActiveRoom = this.furnitureLoadedRoomId === this.data.activeRoomId;
    if (!loadedForActiveRoom) {
      // 离屏补截完成：仅清 pending，勿把主舞台 loading 误清为 false
      this.previewModelsPending = false;
      return;
    }
    this.previewModelsPending = false;
    if (!this.data.furnitureLoading) {
      return;
    }
    this.setData({ furnitureLoading: false, furnitureProgress: 100 }, () => {
      wx.nextTick(() => {
        const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
        viewer?.relayoutCanvas();
      });
    });
  },

  /** 补截结束后把 Viewer 拉回当前选中房间并确保家具已加载。 */
  async reconcileActiveRoomViewer(): Promise<void> {
    const roomId = this.data.activeRoomId;
    const structure = this.structure;
    if (!roomId || !structure) {
      return;
    }
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    const camera = space
      ? selectedCameraForSpace(space, this.cameraByRoom)
      : null;
    this.setData({
      sceneData: toThreeSceneData(structure, roomId),
      viewerCamera: camera,
      viewerOverviewCamera: space?.overviewCamera ?? null,
    });
    const reload = resolveFurnitureReload({
      furnitureLoadedRoomId: this.furnitureLoadedRoomId,
      targetRoomId: roomId,
    });
    if (!reload.shouldReload) {
      return;
    }
    this.clearFurnitureLoadTimer();
    this.previewModelsPending = false;
    this.furnitureLoadedRoomId = reload.nextLoadedRoomId;
    this.armFurnitureLoadTimeout();
    this.setData({
      furniture: [],
      furnitureLoading: true,
      furnitureProgress: furnitureLoadProgressPercent({
        artifactDone: false,
        loaded: 0,
        total: 0,
      }),
    });
    await this.loadPreviewFurniture(roomId);
  },

  handleFurnitureProgress(
    e: WechatMiniprogram.CustomEvent<{
      completed: number;
      failed: number;
      loaded: number;
      total: number;
      percent: number;
    }>,
  ): void {
    if (!this.previewModelsPending) {
      return;
    }
    if (this.furnitureLoadedRoomId !== this.data.activeRoomId) {
      return;
    }
    this.setData({
      furnitureProgress: furnitureLoadProgressPercent({
        artifactDone: true,
        // 下载或解析失败的候选模型也算完成尝试，避免进度因跳过项停滞。
        loaded: e.detail.completed,
        total: e.detail.total,
      }),
    });
  },

  handleFurnitureSettled(): void {
    if (!this.previewModelsPending) {
      return;
    }
    this.completeFurnitureLoad();
  },

  handleCameraChange(e: WechatMiniprogram.CustomEvent<UserCamera>): void {
    if (this.data.threeDViewMode !== "interior") {
      return;
    }
    const roomId = this.data.activeRoomId;
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!roomId || !space) {
      return;
    }
    const isSafe = isSpaceCameraSafe(space, e.detail);
    this.setData({ currentViewCameraSafe: isSafe });
    if (!isSafe) {
      this.syncStage();
      return;
    }
    this.cameraByRoom[roomId] = e.detail;
    this.setData({ viewerCamera: e.detail });
    this.writeStoredCameras();
    this.syncStage();
  },

  // 用户相机按结构/布局版本持久化；结构变化后旧值不会复用。
  writeStoredCameras(): void {
    if (!this.cameraCacheScope) {
      return;
    }
    writeStoredCameras(this.cameraCacheScope, this.cameraByRoom);
  },

  /** 当前空间稳定后按需生成默认机位缩略图，不阻塞选房与渲染。 */
  async ensureDefaultThumbnail(roomId: string, generation: number): Promise<void> {
    if (!roomId || this.thumbnailGeneration !== generation) {
      return;
    }
    // 后台补截时 activeRoomId 仍是用户选中空间，允许对目标 roomId 截图
    if (
      this.data.activeRoomId !== roomId
      && !this.data.thumbnailWarmupActive
    ) {
      return;
    }
    if (this.data.restoringRenderStates) {
      this.markPendingDefaultThumbnail(roomId);
      return;
    }
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!space?.initialCamera || space.defaultThumbnailUrl) {
      this.clearPendingDefaultThumbnail(roomId);
      return;
    }
    // 完成态效果图仅作空间条动态回退，不写入 defaultThumbnailUrl；有 Viewer 时仍截 3D 默认图
    if (!this.data.showViewer) {
      this.markPendingDefaultThumbnail(roomId);
      return;
    }
    // 家具尚未落地到目标房间时勿截，避免空场缩略图
    if (this.furnitureLoadedRoomId !== roomId) {
      this.markPendingDefaultThumbnail(roomId);
      return;
    }
    try {
      const thumbnailUrl = await this.thumbnailQueue.enqueue(
        roomId,
        generation,
        () => this.snapshotDefaultView(generation, space.initialCamera!),
      );
      if (!thumbnailUrl || this.thumbnailGeneration !== generation) {
        return;
      }
      const current = this.data.spaces.find((item) => item.roomId === roomId);
      if (!current || current.defaultThumbnailUrl) {
        return;
      }
      if (
        this.data.activeRoomId !== roomId
        && !this.data.thumbnailWarmupActive
      ) {
        return;
      }
      this.clearPendingDefaultThumbnail(roomId);
      this.setData({
        spaces: this.data.spaces.map((item) =>
          item.roomId === roomId
            ? { ...item, defaultThumbnailUrl: thumbnailUrl }
            : item,
        ),
      });
    } catch (error) {
      console.warn(`[render-space] 默认视角缩略图生成失败: ${roomId}`, error);
    }
  },

  clearPendingDefaultThumbnail(roomId: string): void {
    if (!this.pendingDefaultThumbnails[roomId]) {
      return;
    }
    const next = { ...this.pendingDefaultThumbnails };
    delete next[roomId];
    this.pendingDefaultThumbnails = next;
  },

  /** 只记录待截，不立即调度（恢复中 / Viewer 未就绪时使用）。 */
  markPendingDefaultThumbnail(roomId: string): void {
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!space?.initialCamera || space.defaultThumbnailUrl) {
      return;
    }
    this.pendingDefaultThumbnails[roomId] = true;
  },

  /** 当前房间可截时消费 pending。 */
  flushPendingDefaultThumbnail(roomId: string): void {
    if (!this.pendingDefaultThumbnails[roomId]) {
      return;
    }
    if (this.data.restoringRenderStates || this.data.activeRoomId !== roomId) {
      return;
    }
    void this.ensureDefaultThumbnail(roomId, this.thumbnailGeneration);
  },

  /**
   * 首屏稳定后后台补全其余空间条缩略图：复用主 Canvas 离屏截图，
   * 用冻结帧遮住切景闪烁；不改 activeRoomId，选房/渲染抬升 generation 即取消。
   */
  async runThumbnailWarmup(anchorRoomId: string, generation: number): Promise<void> {
    if (
      !shouldContinueThumbnailWarmup({
        warmupGeneration: generation,
        currentGeneration: this.thumbnailGeneration,
      })
      || this.data.thumbnailWarmupActive
      || this.data.restoringRenderStates
    ) {
      return;
    }
    const pending = roomsNeedingStripThumbnail(this.data.spaces)
      .filter((roomId) => roomId !== anchorRoomId);
    if (pending.length === 0) {
      return;
    }

    const anchor = this.data.spaces.find((item) => item.roomId === anchorRoomId);
    let freezeUrl = anchor?.defaultThumbnailUrl || anchor?.imageUrl || "";
    if (!freezeUrl && this.data.showViewer && anchor?.initialCamera) {
      try {
        freezeUrl = await this.snapshotDefaultView(generation, anchor.initialCamera);
      } catch {
        freezeUrl = "";
      }
    }
    if (
      !shouldContinueThumbnailWarmup({
        warmupGeneration: generation,
        currentGeneration: this.thumbnailGeneration,
      })
    ) {
      return;
    }

    this.setData({
      thumbnailWarmupActive: true,
      thumbnailFreezeUrl: freezeUrl,
    });
    this.syncStage();

    try {
      for (const roomId of pending) {
        if (
          !shouldContinueThumbnailWarmup({
            warmupGeneration: generation,
            currentGeneration: this.thumbnailGeneration,
          })
        ) {
          break;
        }
        await this.captureWarmupThumbnail(roomId, generation);
      }
    } finally {
      const stillMine = shouldContinueThumbnailWarmup({
        warmupGeneration: generation,
        currentGeneration: this.thumbnailGeneration,
      });
      if (this.data.thumbnailWarmupActive || this.data.thumbnailFreezeUrl) {
        this.setData({
          thumbnailWarmupActive: false,
          thumbnailFreezeUrl: "",
        });
      }
      if (stillMine) {
        await this.reconcileActiveRoomViewer();
        this.syncStage();
      }
    }
  },

  /** 仅切换离屏 Viewer 场景，不改用户当前选中的空间。 */
  async captureWarmupThumbnail(roomId: string, generation: number): Promise<void> {
    if (
      !shouldContinueThumbnailWarmup({
        warmupGeneration: generation,
        currentGeneration: this.thumbnailGeneration,
      })
    ) {
      return;
    }
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!space?.initialCamera || spaceStripDisplayUrl(space) || !this.structure) {
      return;
    }
    const camera = selectedCameraForSpace(space, this.cameraByRoom) ?? space.initialCamera;
    const reload = resolveFurnitureReload({
      furnitureLoadedRoomId: this.furnitureLoadedRoomId,
      targetRoomId: roomId,
    });
    if (reload.shouldReload) {
      this.furnitureLoadedRoomId = reload.nextLoadedRoomId;
      this.armFurnitureLoadTimeout();
      this.previewModelsPending = false;
      if (!canMutateWarmupViewerState({
        thumbnailWarmupActive: this.data.thumbnailWarmupActive,
        warmupGeneration: generation,
        thumbnailGeneration: this.thumbnailGeneration,
      })) {
        return;
      }
      this.setData({
        sceneData: toThreeSceneData(this.structure, roomId),
        furniture: [],
        viewerCamera: camera,
      });
      this.syncStage();
      const applied = await this.loadPreviewFurniture(roomId, { warmupGeneration: generation });
      if (
        !applied
        || !canMutateWarmupViewerState({
          thumbnailWarmupActive: this.data.thumbnailWarmupActive,
          warmupGeneration: generation,
          thumbnailGeneration: this.thumbnailGeneration,
        })
      ) {
        return;
      }
    } else {
      if (!canMutateWarmupViewerState({
        thumbnailWarmupActive: this.data.thumbnailWarmupActive,
        warmupGeneration: generation,
        thumbnailGeneration: this.thumbnailGeneration,
      })) {
        return;
      }
      this.setData({
        sceneData: toThreeSceneData(this.structure, roomId),
        viewerCamera: camera,
      });
      this.syncStage();
    }
    if (!canMutateWarmupViewerState({
      thumbnailWarmupActive: this.data.thumbnailWarmupActive,
      warmupGeneration: generation,
      thumbnailGeneration: this.thumbnailGeneration,
    })) {
      return;
    }
    await this.ensureDefaultThumbnail(roomId, generation);
  },

  async snapshotDefaultView(
    generation: number,
    camera: UserCamera,
  ): Promise<string> {
    const notReadyError = new Error("3D 缩略图组件未就绪");
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (this.thumbnailGeneration !== generation) {
        return "";
      }
      const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
      if (!viewer) {
        await new Promise<void>((resolve) => setTimeout(resolve, 80));
        continue;
      }
      await viewer.waitFurnitureSettled(8000);
      if (this.thumbnailGeneration !== generation) {
        return "";
      }
      return withTimeout(
        viewer.snapshotView(camera),
        THUMBNAIL_SNAPSHOT_TIMEOUT_MS,
        "3D 默认机位缩略图导出超时",
      );
    }
    throw notReadyError;
  },

  handleStageImageError(e: { detail: { errMsg: string } }): void {
    console.warn("[stage-image] load failed", e.detail.errMsg,
      "url=", this.data.active?.imageUrl);
    const roomId = this.data.activeRoomId;
    const remoteUrl = this.data.active?.imageUrl ?? "";
    if (!roomId) {
      return;
    }
    // 网络图失败时先尝试 downloadFile→本地临时路径再展示(绕过部分 <image> 直链异常)
    if (remoteUrl.startsWith("http://") || remoteUrl.startsWith("https://")) {
      void this.rematerializeStageImage(roomId, remoteUrl);
      return;
    }
    this.fallbackStageToViewer(roomId);
  },

  async rematerializeStageImage(roomId: string, remoteUrl: string): Promise<void> {
    try {
      const localPath = await downloadImageToTemp(remoteUrl);
      if (localPath && this.data.activeRoomId === roomId) {
        this.updateSpace(roomId, { imageUrl: localPath });
        return;
      }
    } catch (error) {
      console.warn("[stage-image] downloadFile failed", error);
    }
    this.fallbackStageToViewer(roomId);
    wx.showToast({ title: "效果图加载失败,已回退预览", icon: "none" });
  },

  fallbackStageToViewer(roomId: string): void {
    // 回退当前机位 3D 预览,保留 done 以便「重新渲染」
    this.updateSpace(roomId, { imageUrl: "" });
    this.setData({ viewingThreeD: true });
    this.syncStage();
  },

  handleBack(): void {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
      return;
    }
    wx.reLaunch({ url: "/pages/home/index" });
  },

  handleToggleView(): void {
    if (!this.data.canShowResult) {
      return;
    }
    const viewingThreeD = !this.data.viewingThreeD;
    this.setData({
      viewingThreeD,
      currentViewCameraSafe: true,
    }, () => {
      if (viewingThreeD && this.data.furniture.some((item) => Boolean(item.modelUrl))) {
        this.previewModelsPending = true;
        this.setData({
          furnitureLoading: true,
          furnitureProgress: furnitureLoadProgressPercent({
            artifactDone: true,
            loaded: 0,
            total: this.data.furniture.filter((item) => Boolean(item.modelUrl)).length,
          }),
        });
        this.armFurnitureLoadTimeout();
      }
      this.syncStage();
      if (viewingThreeD) {
        this.flushPendingDefaultThumbnail(this.data.activeRoomId);
      }
    });
  },

  handleSelectThreeDMode(e: WechatMiniprogram.TouchEvent): void {
    const mode = String(
      (e.currentTarget.dataset as { mode?: string }).mode ?? "",
    ) as ThreeDViewMode;
    if (mode !== "interior" && mode !== "roomOverview") {
      return;
    }
    void this.selectThreeDViewMode(mode);
  },

  async selectThreeDViewMode(mode: ThreeDViewMode): Promise<void> {
    if (mode === this.data.threeDViewMode && this.data.viewingThreeD) {
      return;
    }
    if (mode === "roomOverview" && !this.data.active?.overviewCamera) {
      wx.showToast({ title: "当前空间暂不支持俯瞰", icon: "none" });
      return;
    }
    if (this.data.thumbnailWarmupActive || this.data.thumbnailFreezeUrl) {
      await this.cancelThumbnailWarmupAndRestore();
    }
    this.setData({
      threeDViewMode: mode,
      viewingThreeD: true,
      overviewScale: 1,
    });
    this.syncStage();
  },

  handleOverviewScaleChange(
    e: WechatMiniprogram.CustomEvent<{ scale: number }>,
  ): void {
    if (this.data.threeDViewMode !== "roomOverview") {
      return;
    }
    this.setData({ overviewScale: e.detail.scale });
  },

  handleTapRender(): void {
    if (this.data.restoringRenderStates) {
      return;
    }
    if (this.data.thumbnailWarmupActive || this.data.thumbnailFreezeUrl) {
      void this.cancelThumbnailWarmupAndRestore();
    }
    const space = this.data.active;
    if (!space || space.state === "rendering") {
      return;
    }
    if (this.data.threeDViewMode === "roomOverview") {
      wx.showToast({ title: "请先切到 360° 选择出图视角", icon: "none" });
      return;
    }
    if (!this.data.currentViewCameraSafe) {
      wx.showToast({ title: "请旋转到可渲染方向", icon: "none" });
      return;
    }
    if (this.data.renderDisabled) {
      if (this.data.quota?.remaining === 0) {
        wx.showToast({ title: "今日空间渲染次数已用完", icon: "none" });
      }
      return;
    }
    if (this.data.spaces.some((item) => item.state === "rendering")) {
      wx.showToast({ title: "请等当前空间渲染完成", icon: "none" });
      return;
    }
    if (this.isSameJobRetry(space)) {
      void this.renderSpace(space.roomId);
      return;
    }
    if (space.state !== "failed" && this.data.quota?.remaining === 0) {
      wx.showToast({ title: "今日空间渲染次数已用完", icon: "none" });
      return;
    }
    void this.confirmAndRenderSpace(space);
  },

  isSameJobRetry(space: SpaceItem): boolean {
    const camera = selectedCameraForSpace(space, this.cameraByRoom);
    return Boolean(
      space.state === "failed"
      && space.jobId
      && space.sceneId
      && space.cameraKey === cameraKeyOf(camera),
    );
  },

  async confirmAndRenderSpace(space: SpaceItem): Promise<void> {
    const quotaText = this.data.quota
      ? `今日剩余 ${this.data.quota.remaining}/${this.data.quota.daily_limit} 次。`
      : "";
    const failureText = space.state === "failed"
      ? "系统会先尝试返还上次失败任务的额度。"
      : "";
    const confirmed = await showRenderChargeConfirm(
      `渲染「${space.label}」的新空间或新视角将扣 1 次。${quotaText}${failureText}`,
    );
    if (confirmed) {
      await this.renderSpace(space.roomId);
    }
  },

  applyQuota(quota: QuotaSummary): void {
    this.setData({ quota });
    this.syncStage();
  },

  async refreshQuota(): Promise<void> {
    try {
      this.applyQuota(await getTodayQuota());
    } catch {
      // 额度刷新失败不影响已进入队列的任务；下次新建仍由后端做最终校验
    }
  },

  async renderSpace(roomId: string): Promise<void> {
    if (this.data.thumbnailWarmupActive || this.data.thumbnailFreezeUrl) {
      await this.cancelThumbnailWarmupAndRestore();
    }
    const plan = this.plan;
    const style = this.style;
    if (!plan || !style) {
      return;
    }
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!space) {
      return;
    }
    if (
      roomId === this.data.activeRoomId
      && !this.data.currentViewCameraSafe
    ) {
      wx.showToast({ title: "当前方向不可渲染，请继续旋转", icon: "none" });
      return;
    }
    const camera = selectedCameraForSpace(space, this.cameraByRoom);
    if (!isSpaceCameraSafe(space, camera)) {
      wx.showToast({ title: "该空间暂无安全视角，请先调整家具布局", icon: "none" });
      return;
    }
    const key = cameraKeyOf(camera);
    const prevState = space.state;
    const prevJobId = space.jobId;
    const prevSceneId = space.sceneId;
    const prevCameraKey = space.cameraKey;
    // 出图中保持平视;完成后大图落到效果图
    this.updateSpace(roomId, {
      state: "rendering",
      imageUrl: "",
      cameraKey: key,
    });
    this.startProgress();
    try {
      // 失败且机位未变:优先同 job 重试(不扣新额度);机位变了或不可重试 → 冲正后新建
      if (
        prevState === "failed"
        && prevJobId
        && prevSceneId
        && prevCameraKey === key
      ) {
        try {
          const retried = await retryRenderScene(prevJobId, prevSceneId);
          this.updateSpace(roomId, {
            jobId: retried.id,
            sceneId: prevSceneId,
            cameraKey: key,
          });
          this.pollSpace(roomId, retried.id);
          return;
        } catch {
          // 重试上限/不可重试:尽量冲正后再走新建
          try {
            this.applyQuota(await reverseRenderJobQuota(prevJobId));
          } catch {
            // 用户责任等不可冲正:仍允许新建(有额度则扣,无额度由 create 报错)
          }
          const retryFallbackConfirmed = await showRenderChargeConfirm(
            `「${space.label}」原任务已无法继续重试，新建任务将扣 1 次空间渲染额度。`,
          );
          if (!retryFallbackConfirmed) {
            this.stopProgress();
            this.updateSpace(roomId, { state: "failed" });
            return;
          }
        }
      } else if (prevState === "failed" && prevJobId) {
        try {
          this.applyQuota(await reverseRenderJobQuota(prevJobId));
        } catch {
          // ignore
        }
      }

      // 0.7.0：必须先 prepare 再带 binding_preparation_token 建单
      const job = await createRenderJobWithPreparedBindings(
        {
          snapshotId: this.data.snapshotId,
          styleTemplateId: style.id,
          structureRoomIds: [roomId],
          createBody: {
            plan_id: plan.plan_id,
            style_template_id: style.id,
            structure_snapshot_id: this.data.snapshotId,
            structure_room_ids: [roomId],
            room_name_overrides: getSelectedRoomNameOverrides(),
            // 所见即所得:当前安全机位必须显式提交，禁止退回不含家具约束的默认构图。
            room_cameras: [{
              room_id: roomId,
              eye_x_mm: camera.eyeXMm,
              eye_y_mm: camera.eyeYMm,
              target_x_mm: camera.targetXMm,
              target_y_mm: camera.targetYMm,
              eye_height_mm: userCameraEyeHeightMm(camera),
              target_height_mm: userCameraTargetHeightMm(camera),
              fov_horizontal_deg: camera.fovHorizontalDeg,
            }],
          },
        },
        {
          prepare: prepareRenderBindings,
          create: createRenderJob,
          getErrorCode: getApiErrorCode,
          nextIdempotencyKey: () => createIdempotencyKey(`render-space-${roomId}`),
          onRetry: (reason) => {
            wx.showToast({
              title: reason === "prepare_context_changed"
                ? "布局有更新，正在重新准备"
                : "绑定已失效，正在重新准备",
              icon: "none",
            });
          },
        },
      );
      const scene = (job.scenes ?? []).find((item) => item.structure_room_id === roomId);
      this.updateSpace(roomId, {
        jobId: job.id,
        sceneId: scene?.id ?? "",
        cameraKey: key,
      });
      this.pollSpace(roomId, job.id);
      void this.refreshQuota();
    } catch (error) {
      this.stopProgress();
      this.updateSpace(roomId, { state: "failed" });
      void this.refreshQuota();
      wx.showToast({ title: getErrorMessage(error, "渲染发起失败"), icon: "none" });
    }
  },

  // 模拟进度(轮询只有状态无百分比):先快后慢逼近 95%,完成时冲满
  startProgress(): void {
    this.stopProgress();
    this.setData({ renderProgress: 4 });
    this.progressTimer = setInterval(() => {
      const current = this.data.renderProgress;
      const next = Math.min(95, current + Math.max(1, Math.round((95 - current) * 0.06)));
      if (next !== current) {
        this.setData({ renderProgress: next });
      }
    }, 900);
  },

  stopProgress(): void {
    if (this.progressTimer !== null) {
      clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  },

  pollSpace(roomId: string, jobId: string): void {
    this.stopPolling();
    const tick = async (): Promise<void> => {
      let job: RenderJobResult;
      try {
        job = await getRenderJob(jobId);
      } catch {
        return; // 网络波动,下次轮询重试
      }
      const scene = (job.scenes ?? []).find((item) => item.structure_room_id === roomId);
      const sceneId = scene?.id ?? "";
      if (isRenderJobResultReady(job.status)) {
        this.stopPolling();
        this.stopProgress();
        this.setData({
          renderProgress: 100,
          viewingThreeD: false,
          currentViewCameraSafe: true,
        });
        const url = sceneImageUrl(scene);
        if (!url) {
          this.updateSpace(roomId, { state: "failed", jobId, sceneId });
          return;
        }
        this.updateSpace(roomId, {
          state: "done",
          imageUrl: url,
          jobId,
          sceneId,
        });
        // 不把效果图写入 defaultThumbnailUrl；缺 3D 默认图时空间条回退 imageUrl
        const space = this.data.spaces.find((item) => item.roomId === roomId);
        if (space?.defaultThumbnailUrl) {
          this.clearPendingDefaultThumbnail(roomId);
        } else {
          this.markPendingDefaultThumbnail(roomId);
        }
      } else if (isRenderJobFailed(job.status)) {
        this.stopPolling();
        this.stopProgress();
        this.updateSpace(roomId, { state: "failed", jobId, sceneId });
      }
    };
    void tick();
    this.pollingTimer = setInterval(() => void tick(), env.pollingIntervalMs);
  },

  updateSpace(roomId: string, patch: Partial<SpaceItem>): void {
    const spaces = this.data.spaces.map((item) =>
      item.roomId === roomId ? { ...item, ...patch } : item,
    );
    const active =
      this.data.activeRoomId === roomId && this.data.active
        ? spaces.find((item) => item.roomId === roomId) ?? this.data.active
        : this.data.active;
    this.setData({ spaces, active });
    this.syncStage();
  },

  // 大图区状态机：效果图（已出图且仍是对应相机）| 渲染中进度 | live 3D 预览。
  syncStage(): void {
    const active = this.data.active;
    const isRendering = active?.state === "rendering";
    const quotaExhausted = this.data.quota?.remaining === 0;
    const quotaBlocksNewJob = Boolean(
      active
      && quotaExhausted
      && active.state !== "failed"
      && !this.isSameJobRetry(active),
    );
    const selectedCamera = active
      ? selectedCameraForSpace(active, this.cameraByRoom)
      : null;
    const canShowResult = Boolean(
      active
        && active.state === "done"
        && active.imageUrl
        && active.cameraKey !== ""
        && active.cameraKey === cameraKeyOf(selectedCamera),
    );
    const showImage = canShowResult && !this.data.viewingThreeD;
    const hasSafeCamera = Boolean(
      active
      && this.data.currentViewCameraSafe
      && isSpaceCameraSafe(active, selectedCamera),
    );
    const activeThreeDCameraAvailable = this.data.threeDViewMode === "roomOverview"
      ? Boolean(active?.overviewCamera)
      : Boolean(selectedCamera);
    // 后台补截时强制挂载 Viewer（可离屏），即便主舞台正在看效果图
    const showViewer = Boolean(
      this.data.sceneData
      && (
        this.data.thumbnailWarmupActive
          ? Boolean(this.data.viewerCamera)
          : (
            active
            && activeThreeDCameraAvailable
            && !showImage
            && !isRendering
          )
      ),
    );
    const showEmptyStage = Boolean(
      active
      && !activeThreeDCameraAvailable
      && this.data.sceneData
      && !showImage
      && !isRendering,
    );
    this.setData({
      showViewer,
      showImage,
      showEmptyStage,
      canShowResult,
      viewerEyeHeightMm: selectedCamera
        ? userCameraEyeHeightMm(selectedCamera)
        : DEFAULT_USER_CAMERA_EYE_HEIGHT_MM,
      viewerTargetHeightMm: selectedCamera
        ? userCameraTargetHeightMm(selectedCamera)
        : DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM,
      renderDisabled:
        this.data.restoringRenderStates
        || !active
        || !hasSafeCamera
        || this.data.threeDViewMode === "roomOverview"
        || active.state === "rendering"
        || quotaBlocksNewJob,
      renderButtonText:
        this.data.restoringRenderStates
          ? "同步任务中…"
          : !selectedCamera
          ? "暂无安全视角"
          : this.data.threeDViewMode === "roomOverview"
            ? "切到 360° 后渲染"
          : !hasSafeCamera
            ? "换个方向后渲染"
          : active?.state === "rendering"
          ? "渲染中…"
          : quotaBlocksNewJob
          ? "今日次数已用完"
          : active?.state === "failed"
            ? "重新渲染"
          : active?.state === "done"
            ? active.cameraKey === cameraKeyOf(
                selectedCameraForSpace(active, this.cameraByRoom),
              )
              ? "重新渲染"
              : "渲染当前视角"
            : "渲染当前视角",
    });
  },

  stopPolling(): void {
    if (this.pollingTimer !== null) {
      clearInterval(this.pollingTimer);
      this.pollingTimer = null;
    }
  },
});
