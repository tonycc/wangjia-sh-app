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
  canApplyRoomImageResult,
  canRecoverFailedRenderJob,
  cameraStorageScope,
  cameraFromSceneParams,
  cameraKeyOf,
  downloadImageToTemp,
  isSpaceCameraSafe,
  isRenderSpacePresentationCurrent,
  readStoredCameras,
  sceneImageUrl,
  selectedCameraForSpace,
  showRenderChargeConfirm,
  furnitureLoadProgressPercent,
  nextFurnitureArtifactProgressPercent,
  nextFurnitureDisplayProgress,
  pickPreferredRoomId,
  resolveFurnitureReload,
  roomFurnitureResourceKey,
  RoomFurnitureResourceCache,
  renderPollDelayMs,
  roomsNeedingStripThumbnail,
  selectRenderRestoreCandidates,
  shouldContinueThumbnailWarmup,
  canApplyPreviewFurniture as canApplyPreviewFurnitureForRoom,
  canMutateWarmupViewer as canMutateWarmupViewerState,
  shouldScheduleThumbnailCapture,
  spaceStripDisplayUrl,
  ThumbnailCaptureQueue,
  withTimeout,
  writeStoredCameras,
  isRenderJobRestoreCompatible,
  type RenderJobResult,
} from "../lib/render-space/index";
import type { ThreeFurnitureItem, ThreeSceneData } from "../lib/floorplan/three-scene";
import { toThreeFurnitureItems, toThreeSceneData } from "../lib/floorplan/three-scene";
import {
  applyPreviewLodToFurniture,
  previewLodSourcesBySlot,
} from "../lib/gltf/preview-artifact-furniture";
import { takeRenderSpaceHandoff } from "../lib/render-space/handoff";

const THUMBNAIL_SNAPSHOT_TIMEOUT_MS = 5000;
const FURNITURE_LOAD_TIMEOUT_MS = 15000;
const FURNITURE_ARTIFACT_PROGRESS_TICK_MS = 450;
const FURNITURE_PROGRESS_TICK_MS = 80;

interface SpaceItem extends SpaceCore {
  state: SpaceState;
  imageUrl: string;
  defaultThumbnailUrl: string;
  shortLabel: string;
  // 失败重试/冲正:绑定最近一次该空间任务与出图机位指纹
  jobId: string;
  sceneId: string;
  cameraKey: string;
  imageLoading: boolean;
  renderNotice: string;
  renderProgress: number;
  previewLoading: boolean;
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
    renderSubmitting: false,
    furnitureLoading: false,
    furnitureProgress: 0,
    furnitureLoadKey: 0,
    furnitureLoaded: 0,
    furnitureTotal: 0,
    firstSpaceReady: false,
    stageBootstrapping: false,
    restoringRenderStates: false,
    restoreErrorText: "",
    layoutFreshnessChecking: false,
    layoutFreshnessErrorText: "",
    thumbnailWarmupActive: false,
    thumbnailFreezeUrl: "",
    quota: null as QuotaSummary | null,
    quotaLoading: true,
    quotaErrorText: "",
    spaceLoadRetryable: false,
  },

  plan: null as FloorPlanSearchResult | null,
  style: null as StyleTemplate | null,
  layout: null as StructureLayout | null,
  structure: null as StructureSnapshot | null,
  cameraCacheScope: "",
  entryRoomId: "",
  pageAlive: false,
  lifecycleGeneration: 0,
  renderOperationActive: false,
  pollingTimers: {} as Record<string, number>,
  pollingTokens: {} as Record<string, number>,
  pollingStartedAt: {} as Record<string, number>,
  pollingFailureCounts: {} as Record<string, number>,
  progressTimers: {} as Record<string, number>,
  imageDownloadGenerations: {} as Record<string, number>,
  quotaRequestGeneration: 0,
  layoutFreshnessRequestGeneration: 0,
  spacePresentationGeneration: 0,
  spaceBootstrapGeneration: 0,
  thumbnailGeneration: 0,
  // 已写入带 modelUrl 的家具，等待 3D 组件 furnituresettled
  previewModelsPending: false,
  furnitureLoadTimer: null as number | null,
  furnitureProgressTarget: 0,
  furnitureProgressTimer: null as number | null,
  furnitureArtifactProgressRoomId: "",
  furnitureArtifactProgressTimer: null as number | null,
  thumbnailQueue: new ThumbnailCaptureQueue(),
  roomFurnitureCache: new RoomFurnitureResourceCache<ThreeFurnitureItem[]>(),
  furnitureLoadSequence: 0,
  modelRefreshAttempted: {} as Record<string, true>,
  spaceSwitchLoadingRoomId: "",
  // 已成功应用家具的房间；勿用 furniture.length===0 判断重载，避免空场误截图
  furnitureLoadedRoomId: "",
  // Viewer 未挂载时未能截到的默认机位；挂载后再补截
  pendingDefaultThumbnails: {} as Record<string, true>,
  // 每空间最后一个安全机位；360°浏览中的不安全方向不写入，禁止误提交旧方向。
  cameraByRoom: {} as Record<string, UserCamera>,

  onLoad(query: Record<string, string | undefined>): void {
    this.pageAlive = true;
    const lifecycleGeneration = this.lifecycleGeneration + 1;
    this.lifecycleGeneration = lifecycleGeneration;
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
    void this.loadQuota(lifecycleGeneration);

    const handoff = takeRenderSpaceHandoff({
      snapshotId,
      sourcePlanId: plan.plan_id,
      styleId: style.id,
    });
    // 正常入口先用上一页数据构建页面骨架，但付费入口必须等服务端布局版本复核。
    // 这样既不回到整页空白，也不会把停留已久的布局页缓存直接用于新任务。
    if (handoff) {
      this.setData({
        layoutFreshnessChecking: true,
        layoutFreshnessErrorText: "",
      });
      try {
        if (this.presentSpaces(
          handoff.layout,
          handoff.structure,
          lifecycleGeneration,
          { deferBootstrap: true },
        )) {
          void this.revalidateHandoff(lifecycleGeneration);
          return;
        }
      } catch {
        // 交接数据无法构建时退回同一 snapshot 的网络读取，不让缓存异常阻断页面。
      }
      this.setData({
        layoutFreshnessChecking: false,
        layoutFreshnessErrorText: "",
      });
    }
    void this.loadSpaces(lifecycleGeneration);
  },

  onUnload(): void {
    this.pageAlive = false;
    this.lifecycleGeneration += 1;
    this.stopAllPolling();
    this.stopAllProgress();
    this.clearFurnitureLoadTimer();
    this.stopFurnitureArtifactProgress();
    this.resetFurnitureProgress(0);
    this.thumbnailGeneration += 1;
    this.quotaRequestGeneration += 1;
    this.layoutFreshnessRequestGeneration += 1;
    this.spacePresentationGeneration += 1;
    this.thumbnailQueue.clear();
    this.roomFurnitureCache.clear();
  },

  isLifecycleActive(generation: number): boolean {
    return this.pageAlive && this.lifecycleGeneration === generation;
  },

  isSpacePresentationActive(
    lifecycleGeneration: number,
    presentationGeneration: number,
  ): boolean {
    return this.isLifecycleActive(lifecycleGeneration)
      && this.spacePresentationGeneration === presentationGeneration;
  },

  /** 切房时作废离屏补截；artifact 请求继续进入按房间缓存，但不能覆盖当前场景。 */
  abortThumbnailWorkOnRoomChange(): void {
    this.thumbnailGeneration += 1;
  },

  /** 取消后台补截并拉回当前选中房间 Viewer（渲染/切房打断补截时调用）。 */
  async cancelThumbnailWarmupAndRestore(): Promise<void> {
    if (!this.data.thumbnailWarmupActive && !this.data.thumbnailFreezeUrl) {
      return;
    }
    // 先停止离屏改写，但保留冻结帧，直到当前房间模型真正恢复稳定。
    this.thumbnailGeneration += 1;
    await this.reconcileActiveRoomViewer(true);
    if (!this.pageAlive) {
      return;
    }
    this.setData({
      thumbnailWarmupActive: false,
      thumbnailFreezeUrl: "",
    });
    this.syncStage();
  },

  async loadSpaces(lifecycleGeneration: number): Promise<void> {
    const plan = this.plan;
    if (!plan || !this.isLifecycleActive(lifecycleGeneration)) {
      return;
    }
    this.setData({
      loading: true,
      errorText: "",
      restoreErrorText: "",
      layoutFreshnessChecking: false,
      layoutFreshnessErrorText: "",
      spaceLoadRetryable: false,
    });
    try {
      // 刷新、深链或交接失效时的网络回退。额度有独立状态，不能阻塞空间首屏。
      const [layout, structure] = await Promise.all([
        getStructureLayout(this.data.snapshotId),
        getStructureSnapshot(this.data.snapshotId),
      ]);
      if (!this.isLifecycleActive(lifecycleGeneration)) {
        return;
      }
      this.presentSpaces(layout, structure, lifecycleGeneration);
    } catch (error) {
      if (!this.isLifecycleActive(lifecycleGeneration)) {
        return;
      }
      this.setData({
        loading: false,
        stageBootstrapping: false,
        restoringRenderStates: false,
        errorText: getErrorMessage(error, "空间列表加载失败"),
        spaceLoadRetryable: true,
      });
    }
  },

  /**
   * 交接数据只负责避免首屏空白；后台重新读取版本，成功后再启动任务恢复与家具加载。
   * 校验失败时允许浏览交接预览，但付费按钮保持禁用，等待用户重试。
   */
  async revalidateHandoff(lifecycleGeneration: number): Promise<void> {
    const cachedLayout = this.layout;
    const cachedStructure = this.structure;
    const presentationGeneration = this.spacePresentationGeneration;
    if (
      !cachedLayout
      || !cachedStructure
      || !this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)
    ) {
      return;
    }
    const requestGeneration = this.layoutFreshnessRequestGeneration + 1;
    this.layoutFreshnessRequestGeneration = requestGeneration;
    this.setData({
      layoutFreshnessChecking: true,
      layoutFreshnessErrorText: "",
    });
    this.syncStage();
    try {
      const [latestLayout, latestStructure] = await Promise.all([
        getStructureLayout(this.data.snapshotId),
        getStructureSnapshot(this.data.snapshotId),
      ]);
      if (
        requestGeneration !== this.layoutFreshnessRequestGeneration
        || !this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)
      ) {
        return;
      }
      const activeRoomId = this.data.activeRoomId;
      this.setData({
        layoutFreshnessChecking: false,
        layoutFreshnessErrorText: "",
      });
      if (isRenderSpacePresentationCurrent(
        cachedLayout,
        cachedStructure,
        latestLayout,
        latestStructure,
      )) {
        // 使用网络响应替换引用，后续 preview-artifact 与建单都基于已确认版本。
        this.layout = latestLayout;
        this.structure = latestStructure;
        this.startSpaceBootstrap(
          activeRoomId || this.entryRoomId,
          lifecycleGeneration,
          presentationGeneration,
        );
        this.syncStage();
        return;
      }
      // 版本已变化：在揭开舞台前用最新布局重建空间，保留用户当前选房。
      this.presentSpaces(latestLayout, latestStructure, lifecycleGeneration, {
        preferredRoomId: activeRoomId,
      });
    } catch {
      if (
        requestGeneration !== this.layoutFreshnessRequestGeneration
        || !this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)
      ) {
        return;
      }
      this.setData({
        layoutFreshnessChecking: false,
        layoutFreshnessErrorText: "最新布局校验失败，请重试后再渲染",
      });
      this.startSpaceBootstrap(
        this.data.activeRoomId || this.entryRoomId,
        lifecycleGeneration,
        presentationGeneration,
      );
      this.syncStage();
    }
  },

  handleRetryLayoutFreshness(): void {
    if (!this.pageAlive || this.data.layoutFreshnessChecking) {
      return;
    }
    void this.revalidateHandoff(this.lifecycleGeneration);
  },

  resetSpacePresentationWork(): number {
    this.stopAllPolling();
    this.stopAllProgress();
    this.clearFurnitureLoadTimer();
    this.stopFurnitureArtifactProgress();
    this.resetFurnitureProgress(0);
    this.thumbnailGeneration += 1;
    this.thumbnailQueue.clear();
    this.previewModelsPending = false;
    this.furnitureLoadedRoomId = "";
    this.furnitureLoadSequence = 0;
    this.modelRefreshAttempted = {};
    this.spaceSwitchLoadingRoomId = "";
    this.roomFurnitureCache.clear();
    this.pendingDefaultThumbnails = {};
    this.imageDownloadGenerations = {};
    this.spacePresentationGeneration += 1;
    this.spaceBootstrapGeneration = 0;
    return this.spacePresentationGeneration;
  },

  /** 使用已确认的数据同步构建可见首屏；家具、任务恢复随后并行加载。 */
  presentSpaces(
    layout: StructureLayout,
    structure: StructureSnapshot,
    lifecycleGeneration: number,
    options?: { deferBootstrap?: boolean; preferredRoomId?: string },
  ): boolean {
    const plan = this.plan;
    if (!plan || !this.isLifecycleActive(lifecycleGeneration)) {
      return false;
    }
    const spaces: SpaceItem[] = buildSpaceCores(layout, structure).map((core) => ({
      ...core,
      state: "idle" as SpaceState,
      imageUrl: "",
      defaultThumbnailUrl: "",
      shortLabel: core.label.charAt(0) || "图",
      jobId: "",
      sceneId: "",
      cameraKey: "",
      imageLoading: false,
      renderNotice: "",
      renderProgress: 0,
      previewLoading: false,
    }));
    if (spaces.length === 0) {
      this.setData({
        loading: false,
        stageBootstrapping: false,
        restoringRenderStates: false,
        errorText: "没有可渲染的空间",
        spaceLoadRetryable: false,
      });
      return false;
    }

    const presentationGeneration = this.resetSpacePresentationWork();
    this.layout = layout;
    this.structure = structure;
    this.cameraCacheScope = cameraStorageScope(plan.plan_id, layout);
    // 恢复上次微调/选择的机位(按 plan 持久化,结构同源;非法值已按后端口径过滤)
    this.cameraByRoom = readStoredCameras(this.cameraCacheScope, spaces);
    const preferredRoomId = pickPreferredRoomId(
      spaces,
      options?.preferredRoomId || this.entryRoomId,
    );
    this.setData({
      loading: false,
      errorText: "",
      spaces,
      active: null,
      activeRoomId: "",
      sceneData: null,
      furniture: [],
      furnitureLoading: false,
      furnitureProgress: 0,
      furnitureLoadKey: 0,
      furnitureLoaded: 0,
      furnitureTotal: 0,
      firstSpaceReady: false,
      stageBootstrapping: true,
      restoringRenderStates: true,
      restoreErrorText: "",
      thumbnailWarmupActive: false,
      thumbnailFreezeUrl: "",
      spaceLoadRetryable: false,
    });
    // 先挂载空间骨架；舞台由统一准备遮罩覆盖，不暴露恢复前的临时 idle 空房。
    this.activateSpace(preferredRoomId);
    if (!options?.deferBootstrap) {
      this.startSpaceBootstrap(
        preferredRoomId,
        lifecycleGeneration,
        presentationGeneration,
      );
    }
    return true;
  },

  startSpaceBootstrap(
    preferredRoomId: string,
    lifecycleGeneration: number,
    presentationGeneration: number,
  ): void {
    const plan = this.plan;
    if (
      !plan
      || !preferredRoomId
      || !this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)
      || this.spaceBootstrapGeneration === presentationGeneration
    ) {
      return;
    }
    this.spaceBootstrapGeneration = presentationGeneration;
    const captureGeneration = this.thumbnailGeneration;
    const reload = resolveFurnitureReload({
      furnitureLoadedRoomId: this.furnitureLoadedRoomId,
      targetRoomId: preferredRoomId,
    });
    let furnitureLoadPromise: Promise<boolean> = Promise.resolve(true);
    if (reload.shouldReload) {
      this.furnitureLoadedRoomId = reload.nextLoadedRoomId;
      this.armFurnitureLoadTimeout();
      this.previewModelsPending = false;
      furnitureLoadPromise = this.loadPreviewFurniture(preferredRoomId);
    }
    void this.finishSpaceBootstrap(
      plan.plan_id,
      preferredRoomId,
      captureGeneration,
      furnitureLoadPromise,
      lifecycleGeneration,
      presentationGeneration,
    );
  },

  async finishSpaceBootstrap(
    planId: string,
    preferredRoomId: string,
    captureGeneration: number,
    furnitureLoadPromise: Promise<boolean>,
    lifecycleGeneration: number,
    presentationGeneration: number,
  ): Promise<void> {
    const restored = await this.restoreRenderStates(
      planId,
      lifecycleGeneration,
      presentationGeneration,
    );
    if (!this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)) {
      return;
    }
    this.setData({
      stageBootstrapping: false,
      restoringRenderStates: false,
      restoreErrorText: restored ? "" : "任务状态同步失败，请重试后再渲染",
    });
    this.syncStage();

    const activeRoomId = this.data.activeRoomId || preferredRoomId;
    void this.prefetchRoomFurniture(
      activeRoomId,
      lifecycleGeneration,
      presentationGeneration,
    );
    this.flushPendingDefaultThumbnail(activeRoomId);
    void furnitureLoadPromise.then((applied) => {
      if (
        !applied
        || !this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)
        || this.data.activeRoomId !== preferredRoomId
      ) {
        return;
      }
      void this.ensureDefaultThumbnail(preferredRoomId, captureGeneration).then(() => {
        void this.runThumbnailWarmup(preferredRoomId, this.thumbnailGeneration);
      });
    });
    if (this.furnitureLoadedRoomId === activeRoomId) {
      void this.ensureDefaultThumbnail(activeRoomId, this.thumbnailGeneration).then(() => {
        void this.runThumbnailWarmup(activeRoomId, this.thumbnailGeneration);
      });
    }
  },

  handleRetrySpaces(): void {
    if (!this.pageAlive || this.data.loading || !this.data.spaceLoadRetryable) {
      return;
    }
    void this.loadSpaces(this.lifecycleGeneration);
  },

  async loadQuota(lifecycleGeneration: number): Promise<void> {
    if (!this.isLifecycleActive(lifecycleGeneration)) {
      return;
    }
    const requestGeneration = this.quotaRequestGeneration + 1;
    this.quotaRequestGeneration = requestGeneration;
    this.setData({ quotaLoading: true, quotaErrorText: "" });
    this.syncStage();
    try {
      const quota = await getTodayQuota();
      if (
        !this.isLifecycleActive(lifecycleGeneration)
        || requestGeneration !== this.quotaRequestGeneration
      ) {
        return;
      }
      this.applyQuota(quota);
    } catch {
      if (
        !this.isLifecycleActive(lifecycleGeneration)
        || requestGeneration !== this.quotaRequestGeneration
      ) {
        return;
      }
      this.setData({
        quotaLoading: false,
        quotaErrorText: "渲染额度加载失败，请重试",
      });
      this.syncStage();
    }
  },

  handleRetryQuota(): void {
    if (!this.pageAlive || this.data.quotaLoading) {
      return;
    }
    void this.loadQuota(this.lifecycleGeneration);
  },

  // 页面重进状态恢复:仅恢复「当前 structure_snapshot」上的任务(与布局/出图绑定一致)。
  // 按 scene 状态映射:SUCCEEDED→done;FAILED→failed;进行中→续轮询。每空间只取最新一条。
  async restoreRenderStates(
    planId: string,
    lifecycleGeneration: number,
    presentationGeneration: number,
  ): Promise<boolean> {
    const snapshotId = this.data.snapshotId;
    const styleId = this.style?.id ?? "";
    if (
      !snapshotId
      || !styleId
      || !this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)
    ) {
      return false;
    }
    try {
      const jobs = await listUserRenderJobs();
      if (!this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)) {
        return false;
      }
      const roomIds = new Set(this.data.spaces.map((space) => space.roomId));
      const candidates = selectRenderRestoreCandidates(jobs ?? [], planId, styleId);
      const details: Array<RenderJobResult | null> = [];
      let detailFailed = false;
      const batchSize = 4;
      for (let index = 0; index < candidates.length; index += batchSize) {
        const batch = candidates.slice(index, index + batchSize);
        const settled = await Promise.allSettled(
          batch.map((item) => getRenderJob(item.id)),
        );
        if (!this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)) {
          return false;
        }
        for (const result of settled) {
          if (result.status === "fulfilled") {
            details.push(result.value);
          } else {
            detailFailed = true;
            details.push(null);
          }
        }
      }
      if (!this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)) {
        return false;
      }
      const processedRooms = new Set<string>();
      for (const job of details) {
        // 详情同时对齐当前结构快照与风格，避免旧任务污染首次进页。
        if (!job || !isRenderJobRestoreCompatible(job, snapshotId, styleId)) {
          continue;
        }
        for (const scene of job.scenes ?? []) {
          const roomId = scene.structure_room_id ?? "";
          if (!roomId || !roomIds.has(roomId) || processedRooms.has(roomId)) {
            continue;
          }
          const space = this.data.spaces.find((entry) => entry.roomId === roomId);
          if (!space) {
            continue;
          }
          processedRooms.add(roomId);
          const sceneId = scene.id ?? "";
          const restoredCamera = cameraFromSceneParams(scene.camera_params);
          const key = cameraKeyOf(restoredCamera);
          if (scene.status === "SUCCEEDED") {
            this.stopPolling(roomId);
            this.stopProgress(roomId);
            this.applyRestoredDone(space, job, scene);
          } else if (scene.status === "FAILED" || isRenderJobFailed(job.status)) {
            this.stopPolling(roomId);
            this.stopProgress(roomId);
            this.updateSpace(roomId, {
              state: "failed",
              jobId: job.id,
              sceneId,
              cameraKey: key,
              imageLoading: false,
              renderNotice: "",
              renderProgress: 0,
            });
          } else {
            this.updateSpace(roomId, {
              state: "rendering",
              jobId: job.id,
              sceneId,
              cameraKey: key,
              imageLoading: false,
              renderNotice: "",
              renderProgress: 4,
            });
            this.startProgress(roomId);
            this.pollSpace(roomId, job.id);
          }
        }
      }
      // 恢复后刷新当前舞台：若被恢复为 done，大图落到出图机位展示效果图
      if (this.data.activeRoomId) {
        this.activateSpace(this.data.activeRoomId);
      }
      return !detailFailed;
    } catch {
      return false;
    }
  },

  async handleRetryRestore(): Promise<void> {
    const plan = this.plan;
    if (!plan || !this.pageAlive || this.data.restoringRenderStates) {
      return;
    }
    const lifecycleGeneration = this.lifecycleGeneration;
    const presentationGeneration = this.spacePresentationGeneration;
    this.setData({ restoringRenderStates: true, restoreErrorText: "" });
    this.syncStage();
    const restored = await this.restoreRenderStates(
      plan.plan_id,
      lifecycleGeneration,
      presentationGeneration,
    );
    if (!this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)) {
      return;
    }
    this.setData({
      restoringRenderStates: false,
      restoreErrorText: restored ? "" : "任务状态同步失败，请重试后再渲染",
    });
    this.syncStage();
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
        imageLoading: false,
        renderNotice: "",
        renderProgress: 0,
      });
      return;
    }
    const patch: Partial<SpaceItem> = {
      imageUrl: url,
      state: "done",
      jobId: job.id,
      sceneId: scene.id ?? "",
      imageLoading: true,
      renderNotice: "",
      renderProgress: 100,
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
    const roomChanged = roomId !== this.data.activeRoomId;
    if (roomChanged) {
      this.abortThumbnailWorkOnRoomChange();
    }
    const camera = selectedCameraForSpace(found, this.cameraByRoom);
    const threeDViewMode: ThreeDViewMode =
      this.data.threeDViewMode === "roomOverview" && found.overviewCamera
        ? "roomOverview"
        : "interior";
    const currentViewCameraSafe = isSpaceCameraSafe(found, camera);
    if (camera) {
      this.cameraByRoom[roomId] = camera;
    }
    const reload = resolveFurnitureReload({
      furnitureLoadedRoomId: this.furnitureLoadedRoomId,
      targetRoomId: roomId,
    });
    const continueVisibleFurnitureLoad = Boolean(
      reload.shouldReload
      && !roomChanged
      && this.data.furnitureLoading,
    );
    let furnitureProgress = this.data.furnitureProgress;
    if (roomChanged) {
      this.stopFurnitureArtifactProgress();
      if (!reload.shouldReload) {
        furnitureProgress = this.resetFurnitureProgress(furnitureProgress);
      }
    }
    if (reload.shouldReload && !continueVisibleFurnitureLoad) {
      this.stopFurnitureArtifactProgress();
      furnitureProgress = this.resetFurnitureProgress(
        furnitureLoadProgressPercent({ artifactDone: false, loaded: 0, total: 0 }),
      );
    }
    if (reload.shouldReload) {
      this.furnitureLoadedRoomId = reload.nextLoadedRoomId;
    }
    const targetPreviewLoading = Boolean(
      this.data.firstSpaceReady
      && (reload.shouldReload || this.previewModelsPending),
    );
    if (roomChanged) {
      this.spaceSwitchLoadingRoomId = targetPreviewLoading ? roomId : "";
    }
    const spaces = roomChanged
      ? this.data.spaces.map((item) => ({
        ...item,
        previewLoading: item.roomId === roomId ? targetPreviewLoading : false,
      }))
      : this.data.spaces;
    const space = spaces.find((item) => item.roomId === roomId) ?? found;
    this.setData({
      spaces,
      active: space,
      activeRoomId: roomId,
      sceneData: this.structure ? toThreeSceneData(this.structure, roomId) : null,
      furniture: reload.shouldReload ? [] : this.data.furniture,
      furnitureLoading: reload.shouldReload ? true : this.data.furnitureLoading,
      furnitureProgress,
      furnitureLoaded: reload.shouldReload ? 0 : this.data.furnitureLoaded,
      furnitureTotal: reload.shouldReload ? 0 : this.data.furnitureTotal,
      threeDViewMode,
      viewerCamera: camera,
      viewerOverviewCamera: space.overviewCamera,
      overviewScale: 1,
      viewingThreeD: !(space.state === "done" && Boolean(space.imageUrl)),
      currentViewCameraSafe,
      ...(roomChanged
        ? {
          thumbnailWarmupActive: false,
          thumbnailFreezeUrl: targetPreviewLoading ? space.defaultThumbnailUrl : "",
        }
        : {}),
    });
    if (reload.shouldReload) {
      this.startFurnitureArtifactProgress(roomId);
    }
    this.syncStage();
  },

  async selectSpace(roomId: string): Promise<void> {
    if (!this.pageAlive) {
      return;
    }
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
   * 当前布局与任务来源共同组成缓存 key。布局重排、结构变化或场景任务变化后，旧的
   * 签名 URL 不会复用；同一页面内再次访问空间则直接复用家具定义。
   */
  roomFurnitureKey(roomId: string): string {
    const layout = this.layout;
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!layout || !roomId) {
      return "";
    }
    return roomFurnitureResourceKey({
      snapshotId: this.data.snapshotId,
      structureHash: layout.structure_hash,
      layoutRevision: layout.layout_revision,
      roomId,
      styleId: this.style?.id ?? "",
      jobId: space?.jobId,
      sceneId: space?.sceneId,
    });
  },

  async fetchRoomFurniture(roomId: string): Promise<ThreeFurnitureItem[]> {
    const snapshotId = this.data.snapshotId;
    const layout = this.layout;
    if (!snapshotId || !layout || !roomId) {
      throw new Error("空间家具资源参数不完整");
    }
    const localFurniture = toThreeFurnitureItems(layout, roomId);
    if (localFurniture.length === 0) {
      return [];
    }
    const space = this.data.spaces.find((item) => item.roomId === roomId);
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
    return applyPreviewLodToFurniture(
      localFurniture,
      previewLodSourcesBySlot(artifact),
    );
  },

  resolveRoomFurniture(
    roomId: string,
    options?: { forceRefresh?: boolean },
  ): Promise<ThreeFurnitureItem[]> {
    const cacheKey = this.roomFurnitureKey(roomId);
    if (!cacheKey) {
      return Promise.reject(new Error("空间家具缓存 key 为空"));
    }
    if (options?.forceRefresh) {
      this.roomFurnitureCache.invalidate(cacheKey);
    }
    return this.roomFurnitureCache.load(
      cacheKey,
      () => this.fetchRoomFurniture(roomId),
    );
  },

  nextFurnitureLoadKey(): number {
    this.furnitureLoadSequence += 1;
    return this.furnitureLoadSequence;
  },

  /** 开始新一轮可见加载时重置进度，并终止上一轮尚未执行的平滑动画。 */
  resetFurnitureProgress(progress: number): number {
    if (this.furnitureProgressTimer !== null) {
      clearTimeout(this.furnitureProgressTimer);
      this.furnitureProgressTimer = null;
    }
    const normalized = Math.max(0, Math.min(100, Math.round(progress) || 0));
    this.furnitureProgressTarget = normalized;
    return normalized;
  },

  /** 把组件离散上报的模型进度平滑、单调地追到目标值。 */
  advanceFurnitureProgress(targetProgress: number): void {
    const normalized = Math.max(
      0,
      Math.min(100, Math.round(targetProgress) || 0),
    );
    this.furnitureProgressTarget = Math.max(
      this.furnitureProgressTarget,
      normalized,
    );
    if (
      !this.pageAlive
      || this.furnitureProgressTimer !== null
      || this.data.furnitureProgress >= this.furnitureProgressTarget
    ) {
      return;
    }
    const tick = () => {
      this.furnitureProgressTimer = null;
      if (!this.pageAlive) {
        return;
      }
      const next = nextFurnitureDisplayProgress(
        this.data.furnitureProgress,
        this.furnitureProgressTarget,
      );
      if (next > this.data.furnitureProgress) {
        this.setData({ furnitureProgress: next });
      }
      if (next < this.furnitureProgressTarget) {
        this.furnitureProgressTimer = setTimeout(
          tick,
          FURNITURE_PROGRESS_TICK_MS,
        ) as unknown as number;
      }
    };
    this.furnitureProgressTimer = setTimeout(
      tick,
      FURNITURE_PROGRESS_TICK_MS,
    ) as unknown as number;
  },

  /**
   * preview-artifact 接口没有字节级进度；当前可见房间等待期间按固定节奏估算到
   * 19%，给真实模型加载阶段保留 20%～99%。
   */
  startFurnitureArtifactProgress(roomId: string): void {
    if (!this.pageAlive || this.data.activeRoomId !== roomId) {
      return;
    }
    if (
      this.furnitureArtifactProgressRoomId === roomId
      && this.furnitureArtifactProgressTimer !== null
    ) {
      return;
    }
    this.stopFurnitureArtifactProgress();
    this.furnitureArtifactProgressRoomId = roomId;
    const tick = () => {
      this.furnitureArtifactProgressTimer = null;
      if (
        !this.pageAlive
        || this.data.activeRoomId !== roomId
        || this.furnitureLoadedRoomId === roomId
      ) {
        this.furnitureArtifactProgressRoomId = "";
        return;
      }
      const target = nextFurnitureArtifactProgressPercent(
        Math.max(this.data.furnitureProgress, this.furnitureProgressTarget),
      );
      this.advanceFurnitureProgress(target);
      if (target < 19) {
        this.furnitureArtifactProgressTimer = setTimeout(
          tick,
          FURNITURE_ARTIFACT_PROGRESS_TICK_MS,
        ) as unknown as number;
      }
    };
    if (this.data.furnitureProgress < 19) {
      this.furnitureArtifactProgressTimer = setTimeout(
        tick,
        FURNITURE_ARTIFACT_PROGRESS_TICK_MS,
      ) as unknown as number;
    }
  },

  stopFurnitureArtifactProgress(): void {
    if (this.furnitureArtifactProgressTimer !== null) {
      clearTimeout(this.furnitureArtifactProgressTimer);
      this.furnitureArtifactProgressTimer = null;
    }
    this.furnitureArtifactProgressRoomId = "";
  },

  /**
   * 拉取或复用 preview-artifact，并把家具应用到仍然有效的当前房间/离屏补截房间。
   * @returns 是否已把家具应用到 Viewer（过期请求仍可留在缓存，但返回 false）。
   */
  async loadPreviewFurniture(
    roomId: string,
    options?: { forceRefresh?: boolean; warmupGeneration?: number },
  ): Promise<boolean> {
    if (!this.pageAlive) {
      return false;
    }
    if (!this.data.snapshotId || !this.layout || !roomId) {
      this.completeFurnitureLoad();
      return false;
    }
    const requestPresentationGeneration = this.spacePresentationGeneration;
    try {
      const furniture = await this.resolveRoomFurniture(roomId, {
        forceRefresh: options?.forceRefresh,
      });
      if (!this.pageAlive || !canApplyPreviewFurnitureForRoom({
        activeRoomId: this.data.activeRoomId,
        roomId,
        requestPresentationGeneration,
        currentPresentationGeneration: this.spacePresentationGeneration,
        thumbnailWarmupActive: this.data.thumbnailWarmupActive,
        warmupGeneration: options?.warmupGeneration,
        thumbnailGeneration: this.thumbnailGeneration,
      })) {
        return false;
      }
      this.applyFurnitureAfterArtifact(
        roomId,
        furniture,
        this.nextFurnitureLoadKey(),
      );
      return true;
    } catch (error) {
      if (!this.pageAlive || !canApplyPreviewFurnitureForRoom({
        activeRoomId: this.data.activeRoomId,
        roomId,
        requestPresentationGeneration,
        currentPresentationGeneration: this.spacePresentationGeneration,
        thumbnailWarmupActive: this.data.thumbnailWarmupActive,
        warmupGeneration: options?.warmupGeneration,
        thumbnailGeneration: this.thumbnailGeneration,
      })) {
        return false;
      }
      // 两种 artifact 来源都不可用时仍展示结构；失败缓存允许下次访问重新尝试。
      console.warn(`[render-space] preview-artifact 不可用，跳过家具模型: ${roomId}`, error);
      this.applyFurnitureAfterArtifact(roomId, [], this.nextFurnitureLoadKey());
      return true;
    }
  },

  /** 首屏恢复完成后按并发 2 预取其它空间 artifact，不改写当前 Viewer。 */
  async prefetchRoomFurniture(
    preferredRoomId: string,
    lifecycleGeneration: number,
    presentationGeneration: number,
  ): Promise<void> {
    const roomIds = this.data.spaces
      .map((space) => space.roomId)
      .filter((roomId) => roomId && roomId !== preferredRoomId);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (
        cursor < roomIds.length
        && this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)
      ) {
        const roomId = roomIds[cursor];
        cursor += 1;
        try {
          await this.resolveRoomFurniture(roomId);
        } catch (error) {
          console.warn(`[render-space] 后台预取家具失败，进入空间时重试: ${roomId}`, error);
        }
      }
    };
    const workerCount = Math.min(2, roomIds.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  },

  applyFurnitureAfterArtifact(
    roomId: string,
    furniture: ThreeFurnitureItem[],
    loadKey: number,
  ): void {
    if (!this.pageAlive) {
      return;
    }
    this.furnitureLoadedRoomId = roomId;
    const modelCount = furniture.filter((item) => Boolean(item.modelUrl)).length;
    const isActiveRoom = roomId === this.data.activeRoomId;
    if (isActiveRoom) {
      this.stopFurnitureArtifactProgress();
    }
    if (furniture.length === 0 || modelCount === 0) {
      this.setData({
        furniture,
        furnitureLoadKey: loadKey,
        furnitureLoaded: 0,
        furnitureTotal: 0,
      });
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
        furnitureLoadKey: loadKey,
        furnitureLoading: true,
        furnitureLoaded: 0,
        furnitureTotal: modelCount,
      });
      this.advanceFurnitureProgress(furnitureLoadProgressPercent({
        artifactDone: true,
        loaded: 0,
        total: modelCount,
      }));
      this.armFurnitureLoadTimeout();
      return;
    }
    // 离屏补截：只更新家具数据，不改动主舞台 loading 状态
    this.setData({
      furniture,
      furnitureLoadKey: loadKey,
      furnitureLoaded: 0,
      furnitureTotal: modelCount,
    });
    this.armFurnitureLoadTimeout();
  },

  armFurnitureLoadTimeout(): void {
    this.clearFurnitureLoadTimer();
    if (!this.pageAlive) {
      return;
    }
    this.furnitureLoadTimer = setTimeout(() => {
      if (!this.pageAlive) {
        return;
      }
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
    if (!this.pageAlive) {
      return;
    }
    const loadedForActiveRoom = this.furnitureLoadedRoomId === this.data.activeRoomId;
    if (!loadedForActiveRoom) {
      // 离屏补截完成：仅清 pending，勿把主舞台 loading 误清为 false
      this.previewModelsPending = false;
      return;
    }
    this.stopFurnitureArtifactProgress();
    this.previewModelsPending = false;
    const roomId = this.data.activeRoomId;
    const spaces = this.data.spaces.map((space) =>
      space.roomId === roomId && space.previewLoading
        ? { ...space, previewLoading: false }
        : space,
    );
    const active = spaces.find((space) => space.roomId === roomId) ?? this.data.active;
    const clearSwitchFreeze = Boolean(
      !this.data.thumbnailWarmupActive
      && this.spaceSwitchLoadingRoomId === roomId,
    );
    if (clearSwitchFreeze) {
      this.spaceSwitchLoadingRoomId = "";
    }
    const completedProgress = this.resetFurnitureProgress(100);
    this.setData({
      active,
      firstSpaceReady: true,
      furnitureLoading: false,
      furnitureProgress: completedProgress,
      spaces,
      ...(clearSwitchFreeze ? { thumbnailFreezeUrl: "" } : {}),
    }, () => {
      wx.nextTick(() => {
        const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
        viewer?.relayoutCanvas();
      });
    });
  },

  /** 补截结束后把 Viewer 拉回当前选中房间并确保家具已加载。 */
  async reconcileActiveRoomViewer(waitUntilSettled = false): Promise<void> {
    if (!this.pageAlive) {
      return;
    }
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
      if (waitUntilSettled) {
        await this.waitForActiveFurnitureSettled(roomId);
      }
      return;
    }
    this.clearFurnitureLoadTimer();
    this.stopFurnitureArtifactProgress();
    this.previewModelsPending = false;
    this.furnitureLoadedRoomId = reload.nextLoadedRoomId;
    this.armFurnitureLoadTimeout();
    const artifactStartProgress = this.resetFurnitureProgress(
      furnitureLoadProgressPercent({
        artifactDone: false,
        loaded: 0,
        total: 0,
      }),
    );
    this.setData({
      furniture: [],
      furnitureLoading: true,
      furnitureLoaded: 0,
      furnitureProgress: artifactStartProgress,
      furnitureTotal: 0,
    });
    this.startFurnitureArtifactProgress(roomId);
    const applied = await this.loadPreviewFurniture(roomId);
    if (applied && waitUntilSettled) {
      await this.waitForActiveFurnitureSettled(roomId);
    }
  },

  /** 冻结帧揭开前等待当代家具模型完成，避免先露空房再出现加载条。 */
  async waitForActiveFurnitureSettled(roomId: string): Promise<void> {
    if (
      !this.pageAlive
      || this.data.activeRoomId !== roomId
      || this.furnitureLoadedRoomId !== roomId
      || !this.previewModelsPending
    ) {
      return;
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (!this.pageAlive || this.data.activeRoomId !== roomId) {
        return;
      }
      await new Promise<void>((resolve) => wx.nextTick(resolve));
      const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
      if (!viewer) {
        await new Promise<void>((resolve) => setTimeout(resolve, 80));
        continue;
      }
      await viewer.waitFurnitureSettled(FURNITURE_LOAD_TIMEOUT_MS);
      break;
    }
    if (
      this.pageAlive
      && this.data.activeRoomId === roomId
      && this.furnitureLoadedRoomId === roomId
    ) {
      this.completeFurnitureLoad();
    }
  },

  handleFurnitureProgress(
    e: WechatMiniprogram.CustomEvent<{
      completed: number;
      failed: number;
      loaded: number;
      loadKey: number;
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
    if (e.detail.loadKey !== this.data.furnitureLoadKey) {
      return;
    }
    this.setData({
      furnitureLoaded: e.detail.loaded,
      furnitureTotal: e.detail.total,
    });
    this.advanceFurnitureProgress(furnitureLoadProgressPercent({
      artifactDone: true,
      // 下载或解析失败的候选模型也算完成尝试，避免进度因跳过项停滞。
      loaded: e.detail.completed,
      total: e.detail.total,
    }));
  },

  handleFurnitureSettled(
    e: WechatMiniprogram.CustomEvent<{
      failed: number;
      loaded: number;
      loadKey: number;
      total: number;
    }>,
  ): void {
    if (!this.previewModelsPending) {
      return;
    }
    if (
      this.furnitureLoadedRoomId !== this.data.activeRoomId
      || e.detail.loadKey !== this.data.furnitureLoadKey
    ) {
      return;
    }
    const roomId = this.data.activeRoomId;
    const cacheKey = this.roomFurnitureKey(roomId);
    if (e.detail.failed > 0 && cacheKey && !this.modelRefreshAttempted[cacheKey]) {
      // 签名 URL 过期或短暂下载失败时刷新一次 artifact。第二次仍失败则保留已成功
      // 模型并正常揭开场景，避免无上限重试。
      this.modelRefreshAttempted[cacheKey] = true;
      this.previewModelsPending = false;
      this.furnitureLoadedRoomId = "";
      this.roomFurnitureCache.invalidate(cacheKey);
      this.armFurnitureLoadTimeout();
      this.stopFurnitureArtifactProgress();
      this.resetFurnitureProgress(this.data.furnitureProgress);
      this.startFurnitureArtifactProgress(roomId);
      void this.loadPreviewFurniture(roomId, { forceRefresh: true });
      return;
    }
    this.setData({
      furnitureLoaded: e.detail.loaded,
      furnitureTotal: e.detail.total,
    });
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
    if (!this.pageAlive || !roomId || this.thumbnailGeneration !== generation) {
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
      if (!this.pageAlive || !thumbnailUrl || this.thumbnailGeneration !== generation) {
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
      !this.pageAlive
      || !shouldContinueThumbnailWarmup({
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
    // 没有可用冻结帧时禁止复用可见 Viewer 做后台切景，否则主舞台会短暂露出空场。
    if (!freezeUrl) {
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
      }) && this.pageAlive;
      if (stillMine) {
        // Viewer 继续留在离屏位置恢复当前房间；模型稳定后与冻结帧一次性切换。
        await this.reconcileActiveRoomViewer(true);
        if (
          this.pageAlive
          && shouldContinueThumbnailWarmup({
            warmupGeneration: generation,
            currentGeneration: this.thumbnailGeneration,
          })
        ) {
          this.setData({
            thumbnailWarmupActive: false,
            thumbnailFreezeUrl: "",
          });
          this.syncStage();
        }
      }
      // generation 已失效时，冻结帧由接管方在 Viewer 稳定后清理，旧任务不得提前揭开 Canvas。
    }
  },

  /** 仅切换离屏 Viewer 场景，不改用户当前选中的空间。 */
  async captureWarmupThumbnail(roomId: string, generation: number): Promise<void> {
    if (
      !this.pageAlive
      || !shouldContinueThumbnailWarmup({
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
      if (!this.pageAlive || this.thumbnailGeneration !== generation) {
        return "";
      }
      const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
      if (!viewer) {
        await new Promise<void>((resolve) => setTimeout(resolve, 80));
        continue;
      }
      await viewer.waitFurnitureSettled(8000);
      if (!this.pageAlive || this.thumbnailGeneration !== generation) {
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

  handleStageImageLoad(e: {
    currentTarget: { dataset: { imageUrl?: string; roomId?: string } };
  }): void {
    const roomId = String(e.currentTarget.dataset.roomId ?? "");
    const imageUrl = String(e.currentTarget.dataset.imageUrl ?? "");
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!canApplyRoomImageResult({
      activeRoomId: this.data.activeRoomId,
      currentUrl: space?.imageUrl ?? "",
      expectedUrl: imageUrl,
      pageAlive: this.pageAlive,
      roomId,
    })) {
      return;
    }
    this.updateSpace(roomId, { imageLoading: false });
  },

  handleStageImageError(e: {
    currentTarget: { dataset: { imageUrl?: string; roomId?: string } };
    detail: { errMsg: string };
  }): void {
    const roomId = String(e.currentTarget.dataset.roomId ?? "");
    const remoteUrl = String(e.currentTarget.dataset.imageUrl ?? "");
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    console.warn("[stage-image] load failed", e.detail.errMsg, "url=", remoteUrl);
    if (!canApplyRoomImageResult({
      activeRoomId: this.data.activeRoomId,
      currentUrl: space?.imageUrl ?? "",
      expectedUrl: remoteUrl,
      pageAlive: this.pageAlive,
      roomId,
    })) {
      return;
    }
    // 网络图失败时先尝试 downloadFile→本地临时路径再展示(绕过部分 <image> 直链异常)
    if (remoteUrl.startsWith("http://") || remoteUrl.startsWith("https://")) {
      const generation = (this.imageDownloadGenerations[roomId] ?? 0) + 1;
      this.imageDownloadGenerations[roomId] = generation;
      void this.rematerializeStageImage(roomId, remoteUrl, generation);
      return;
    }
    this.fallbackStageToViewer(roomId, remoteUrl);
  },

  async rematerializeStageImage(
    roomId: string,
    remoteUrl: string,
    generation: number,
  ): Promise<void> {
    try {
      const localPath = await downloadImageToTemp(remoteUrl);
      const space = this.data.spaces.find((item) => item.roomId === roomId);
      if (
        this.imageDownloadGenerations[roomId] !== generation
        || !canApplyRoomImageResult({
          activeRoomId: this.data.activeRoomId,
          currentUrl: space?.imageUrl ?? "",
          expectedUrl: remoteUrl,
          pageAlive: this.pageAlive,
          roomId,
        })
      ) {
        return;
      }
      this.updateSpace(roomId, { imageUrl: localPath, imageLoading: true });
      return;
    } catch (error) {
      console.warn("[stage-image] downloadFile failed", error);
    }
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (
      this.imageDownloadGenerations[roomId] !== generation
      || !canApplyRoomImageResult({
        activeRoomId: this.data.activeRoomId,
        currentUrl: space?.imageUrl ?? "",
        expectedUrl: remoteUrl,
        pageAlive: this.pageAlive,
        roomId,
      })
    ) {
      return;
    }
    this.fallbackStageToViewer(roomId, remoteUrl);
    wx.showToast({ title: "效果图加载失败,已回退预览", icon: "none" });
  },

  fallbackStageToViewer(roomId: string, expectedUrl: string): void {
    // 回退当前机位 3D 预览,保留 done 以便「重新渲染」
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!space || space.imageUrl !== expectedUrl) {
      return;
    }
    this.imageDownloadGenerations[roomId] =
      (this.imageDownloadGenerations[roomId] ?? 0) + 1;
    this.updateSpace(roomId, { imageUrl: "", imageLoading: false });
    if (this.data.activeRoomId === roomId) {
      this.setData({ viewingThreeD: true });
      this.syncStage();
    }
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
    const hasFurnitureModels = this.data.furniture.some((item) => Boolean(item.modelUrl));
    const roomId = this.data.activeRoomId;
    const returningToThreeD = viewingThreeD && hasFurnitureModels;
    if (returningToThreeD) {
      this.previewModelsPending = true;
      this.spaceSwitchLoadingRoomId = roomId;
    }
    const spaces = returningToThreeD
      ? this.data.spaces.map((space) =>
        space.roomId === roomId ? { ...space, previewLoading: true } : space,
      )
      : this.data.spaces;
    const active = spaces.find((space) => space.roomId === roomId) ?? this.data.active;
    this.setData({
      active,
      spaces,
      viewingThreeD,
      currentViewCameraSafe: true,
      ...(returningToThreeD
        ? { thumbnailFreezeUrl: active?.defaultThumbnailUrl ?? "" }
        : {}),
    }, () => {
      if (returningToThreeD) {
        this.stopFurnitureArtifactProgress();
        const modelStartProgress = this.resetFurnitureProgress(
          furnitureLoadProgressPercent({
            artifactDone: true,
            loaded: 0,
            total: this.data.furniture.filter((item) => Boolean(item.modelUrl)).length,
          }),
        );
        this.setData({
          furnitureLoading: true,
          furnitureProgress: modelStartProgress,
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

  async handleTapRender(): Promise<void> {
    if (this.data.layoutFreshnessChecking) {
      wx.showToast({ title: "正在校验最新布局", icon: "none" });
      return;
    }
    if (this.data.layoutFreshnessErrorText) {
      wx.showToast({ title: "请先重新校验最新布局", icon: "none" });
      this.handleRetryLayoutFreshness();
      return;
    }
    if (this.data.renderSubmitting || this.data.restoringRenderStates) {
      return;
    }
    if (this.data.restoreErrorText) {
      wx.showToast({ title: "请先重新同步任务状态", icon: "none" });
      return;
    }
    let space = this.data.active;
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
      const failedJobRecovery = canRecoverFailedRenderJob(space);
      if (this.data.quota?.remaining === 0 && !failedJobRecovery) {
        wx.showToast({ title: "今日空间渲染次数已用完", icon: "none" });
      } else if (this.data.quotaLoading && !failedJobRecovery) {
        wx.showToast({ title: "正在读取渲染额度", icon: "none" });
      } else if (this.data.quotaErrorText && !failedJobRecovery) {
        wx.showToast({ title: "请先重新加载渲染额度", icon: "none" });
        this.handleRetryQuota();
      } else if (this.data.spaces.some((item) => item.state === "rendering")) {
        wx.showToast({ title: "请等当前空间渲染完成", icon: "none" });
      }
      return;
    }
    this.setData({ renderSubmitting: true });
    this.syncStage();
    try {
      if (this.data.thumbnailWarmupActive || this.data.thumbnailFreezeUrl) {
        await this.cancelThumbnailWarmupAndRestore();
      }
      if (!this.pageAlive) {
        return;
      }
      space = this.data.spaces.find((item) => item.roomId === space?.roomId) ?? null;
      if (!space || space.state === "rendering") {
        return;
      }
      if (this.isSameJobRetry(space)) {
        await this.renderSpace(space.roomId);
        return;
      }
      // 带 jobId 的失败任务必须先进入冲正流程；只有普通新任务才在入口受 0 额度拦截。
      if (
        this.data.quota?.remaining === 0
        && !canRecoverFailedRenderJob(space)
      ) {
        wx.showToast({ title: "今日空间渲染次数已用完", icon: "none" });
        return;
      }
      await this.confirmAndRenderSpace(space);
    } finally {
      if (this.pageAlive) {
        this.setData({ renderSubmitting: false });
        this.syncStage();
      }
    }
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
    if (!this.pageAlive) {
      return;
    }
    this.setData({
      quota,
      quotaLoading: false,
      quotaErrorText: "",
    });
    this.syncStage();
  },

  async refreshQuota(): Promise<void> {
    const lifecycleGeneration = this.lifecycleGeneration;
    const requestGeneration = this.quotaRequestGeneration + 1;
    this.quotaRequestGeneration = requestGeneration;
    try {
      const quota = await getTodayQuota();
      if (
        this.isLifecycleActive(lifecycleGeneration)
        && requestGeneration === this.quotaRequestGeneration
      ) {
        this.applyQuota(quota);
      }
    } catch {
      // 额度刷新失败不影响已进入队列的任务；下次新建仍由后端做最终校验
    }
  },

  /** 失败任务先冲正；响应不确定时再读一次额度，避免网络抖动造成重复扣费判断。 */
  async reconcileFailedJobQuota(jobId: string): Promise<void> {
    this.quotaRequestGeneration += 1;
    this.setData({ quotaLoading: true, quotaErrorText: "" });
    this.syncStage();
    try {
      this.applyQuota(await reverseRenderJobQuota(jobId));
      return;
    } catch {
      // 冲正可能失败，也可能已成功但响应丢失；重新读取服务端额度作为最终门禁。
    }
    try {
      this.applyQuota(await getTodayQuota());
    } catch {
      if (this.pageAlive) {
        this.setData({
          quotaLoading: false,
          quotaErrorText: "渲染额度加载失败，请重试",
        });
        this.syncStage();
      }
    }
  },

  ensureQuotaAfterFailedRecovery(
    roomId: string,
    previous: { cameraKey: string; jobId: string; sceneId: string },
  ): boolean {
    let message = "";
    if (this.data.quotaLoading || this.data.quotaErrorText || !this.data.quota) {
      message = "失败任务额度状态未确认，请重新加载后再试";
    } else if (this.data.quota.remaining === 0) {
      message = "上次失败任务额度未能返还，今日次数仍已用完";
    }
    if (!message) {
      return true;
    }
    this.stopProgress(roomId);
    this.updateSpace(roomId, {
      state: "failed",
      jobId: previous.jobId,
      sceneId: previous.sceneId,
      cameraKey: previous.cameraKey,
      imageLoading: false,
      renderNotice: "",
      renderProgress: 0,
    });
    wx.showToast({ title: message, icon: "none" });
    return false;
  },

  async renderSpace(roomId: string): Promise<void> {
    if (this.renderOperationActive || !this.pageAlive) {
      return;
    }
    this.renderOperationActive = true;
    try {
      if (this.data.thumbnailWarmupActive || this.data.thumbnailFreezeUrl) {
        await this.cancelThumbnailWarmupAndRestore();
      }
      const plan = this.plan;
      const style = this.style;
      if (
        !plan
        || !style
        || !this.pageAlive
        || this.data.layoutFreshnessChecking
        || Boolean(this.data.layoutFreshnessErrorText)
      ) {
        return;
      }
      const space = this.data.spaces.find((item) => item.roomId === roomId);
      if (!space || space.state === "rendering") {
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
      this.imageDownloadGenerations[roomId] =
        (this.imageDownloadGenerations[roomId] ?? 0) + 1;
      // 建单准备、建单和后端渲染统一属于当前空间的进行态。
      this.updateSpace(roomId, {
        state: "rendering",
        imageUrl: "",
        imageLoading: false,
        cameraKey: key,
        renderNotice: "正在准备渲染任务…",
        renderProgress: 4,
      });
      this.startProgress(roomId);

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
            if (!this.pageAlive) {
              return;
            }
            this.updateSpace(roomId, {
              jobId: retried.id,
              sceneId: prevSceneId,
              cameraKey: key,
              renderNotice: "",
            });
            this.pollSpace(roomId, retried.id);
            return;
          } catch {
            // 重试上限/不可重试：先冲正并以最新额度决定是否允许新建。
            await this.reconcileFailedJobQuota(prevJobId);
            if (!this.pageAlive) {
              return;
            }
            if (!this.ensureQuotaAfterFailedRecovery(roomId, {
              cameraKey: prevCameraKey,
              jobId: prevJobId,
              sceneId: prevSceneId,
            })) {
              return;
            }
            const retryFallbackConfirmed = await showRenderChargeConfirm(
              `「${space.label}」原任务已无法继续重试，新建任务将扣 1 次空间渲染额度。`,
            );
            if (!retryFallbackConfirmed || !this.pageAlive) {
              this.stopProgress(roomId);
              if (this.pageAlive) {
                this.updateSpace(roomId, {
                  state: "failed",
                  renderNotice: "",
                  renderProgress: 0,
                });
              }
              return;
            }
          }
        } else if (prevState === "failed" && prevJobId) {
          await this.reconcileFailedJobQuota(prevJobId);
          if (!this.pageAlive) {
            return;
          }
          if (!this.ensureQuotaAfterFailedRecovery(roomId, {
            cameraKey: prevCameraKey,
            jobId: prevJobId,
            sceneId: prevSceneId,
          })) {
            return;
          }
        }

        if (!this.pageAlive) {
          return;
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
              if (!this.pageAlive) {
                return;
              }
              wx.showToast({
                title: reason === "prepare_context_changed"
                  ? "布局有更新，正在重新准备"
                  : "绑定已失效，正在重新准备",
                icon: "none",
              });
            },
          },
        );
        if (!this.pageAlive) {
          return;
        }
        const scene = (job.scenes ?? []).find((item) => item.structure_room_id === roomId);
        this.updateSpace(roomId, {
          jobId: job.id,
          sceneId: scene?.id ?? "",
          cameraKey: key,
          renderNotice: "",
        });
        this.pollSpace(roomId, job.id);
        void this.refreshQuota();
      } catch (error) {
        this.stopProgress(roomId);
        if (!this.pageAlive) {
          return;
        }
        this.updateSpace(roomId, {
          state: "failed",
          imageLoading: false,
          renderNotice: "",
          renderProgress: 0,
        });
        void this.refreshQuota();
        wx.showToast({ title: getErrorMessage(error, "渲染发起失败"), icon: "none" });
      }
    } finally {
      this.renderOperationActive = false;
    }
  },

  // 模拟进度(后端无百分比)：每个空间独立推进，恢复页面后也不会从 0% 卡住。
  startProgress(roomId: string): void {
    this.stopProgress(roomId);
    const currentSpace = this.data.spaces.find((item) => item.roomId === roomId);
    if (currentSpace && currentSpace.renderProgress < 4) {
      this.updateSpace(roomId, { renderProgress: 4 });
    }
    const timer = setInterval(() => {
      if (!this.pageAlive) {
        this.stopProgress(roomId);
        return;
      }
      const space = this.data.spaces.find((item) => item.roomId === roomId);
      if (!space || space.state !== "rendering") {
        this.stopProgress(roomId);
        return;
      }
      const next = Math.min(
        95,
        space.renderProgress + Math.max(1, Math.round((95 - space.renderProgress) * 0.06)),
      );
      if (next !== space.renderProgress) {
        this.updateSpace(roomId, { renderProgress: next });
      }
    }, 900) as unknown as number;
    this.progressTimers[roomId] = timer;
  },

  stopProgress(roomId: string): void {
    const timer = this.progressTimers[roomId];
    if (timer === undefined) {
      return;
    }
    clearInterval(timer);
    delete this.progressTimers[roomId];
  },

  stopAllProgress(): void {
    for (const roomId of Object.keys(this.progressTimers)) {
      this.stopProgress(roomId);
    }
  },

  pollSpace(roomId: string, jobId: string): void {
    this.stopPolling(roomId);
    const token = (this.pollingTokens[roomId] ?? 0) + 1;
    this.pollingTokens[roomId] = token;
    this.pollingStartedAt[roomId] = Date.now();
    this.pollingFailureCounts[roomId] = 0;

    const isCurrent = (): boolean =>
      this.pageAlive && this.pollingTokens[roomId] === token;
    const schedule = (): void => {
      if (!isCurrent()) {
        return;
      }
      const elapsed = Date.now() - (this.pollingStartedAt[roomId] ?? Date.now());
      const delay = renderPollDelayMs(
        elapsed,
        env.renderWaitBudgetMs,
        env.pollingIntervalMs,
      );
      this.pollingTimers[roomId] = setTimeout(() => void tick(), delay) as unknown as number;
    };
    const tick = async (): Promise<void> => {
      if (!isCurrent()) {
        return;
      }
      let job: RenderJobResult;
      try {
        job = await getRenderJob(jobId);
      } catch {
        if (!isCurrent()) {
          return;
        }
        const failures = (this.pollingFailureCounts[roomId] ?? 0) + 1;
        this.pollingFailureCounts[roomId] = failures;
        if (failures >= 3) {
          this.updateSpace(roomId, { renderNotice: "网络不稳定，正在重试任务状态…" });
        }
        schedule();
        return;
      }
      if (!isCurrent()) {
        return;
      }
      this.pollingFailureCounts[roomId] = 0;
      const scene = (job.scenes ?? []).find((item) => item.structure_room_id === roomId);
      const sceneId = scene?.id ?? "";
      const url = sceneImageUrl(scene);
      const sceneReady = scene?.status === "SUCCEEDED" && isRenderJobResultReady(job.status);
      if (sceneReady) {
        this.stopPolling(roomId);
        this.stopProgress(roomId);
        if (!url) {
          this.updateSpace(roomId, {
            state: "failed",
            imageLoading: false,
            jobId,
            renderNotice: "",
            renderProgress: 0,
            sceneId,
          });
          return;
        }
        this.imageDownloadGenerations[roomId] =
          (this.imageDownloadGenerations[roomId] ?? 0) + 1;
        if (this.data.activeRoomId === roomId) {
          this.setData({ viewingThreeD: false });
        }
        this.updateSpace(roomId, {
          state: "done",
          imageUrl: url,
          imageLoading: true,
          jobId,
          renderNotice: "",
          renderProgress: 100,
          sceneId,
        });
        // 不把效果图写入 defaultThumbnailUrl；缺 3D 默认图时空间条回退 imageUrl
        const space = this.data.spaces.find((item) => item.roomId === roomId);
        if (space?.defaultThumbnailUrl) {
          this.clearPendingDefaultThumbnail(roomId);
        } else {
          this.markPendingDefaultThumbnail(roomId);
        }
        return;
      }
      if (scene?.status === "FAILED" || isRenderJobFailed(job.status)) {
        this.stopPolling(roomId);
        this.stopProgress(roomId);
        this.updateSpace(roomId, {
          state: "failed",
          imageLoading: false,
          jobId,
          renderNotice: "",
          renderProgress: 0,
          sceneId,
        });
        return;
      }
      if (job.status === "SUCCEEDED") {
        this.stopPolling(roomId);
        this.stopProgress(roomId);
        this.updateSpace(roomId, {
          state: "failed",
          imageLoading: false,
          jobId,
          renderNotice: "",
          renderProgress: 0,
          sceneId,
        });
        return;
      }

      const elapsed = Date.now() - (this.pollingStartedAt[roomId] ?? Date.now());
      if (elapsed >= env.renderWaitBudgetMs) {
        this.stopProgress(roomId);
        this.updateSpace(roomId, {
          renderNotice: "任务仍在后台生成，页面会继续自动更新",
          renderProgress: 95,
        });
      } else {
        this.updateSpace(roomId, { renderNotice: "" });
      }
      schedule();
    };
    void tick();
  },

  updateSpace(roomId: string, patch: Partial<SpaceItem>): void {
    if (!this.pageAlive) {
      return;
    }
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
    if (!this.pageAlive) {
      return;
    }
    const active = this.data.active;
    const isRendering = active?.state === "rendering";
    const renderingSpace = this.data.spaces.find((space) => space.state === "rendering");
    const quotaExhausted = this.data.quota?.remaining === 0;
    const failedJobRecovery = canRecoverFailedRenderJob(active);
    const quotaBlocksNewJob = Boolean(
      active
      && quotaExhausted
      && !failedJobRecovery,
    );
    const quotaUnavailableBlocksNewJob = Boolean(
      active
      && (this.data.quotaLoading || this.data.quotaErrorText)
      && !failedJobRecovery,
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
        this.data.stageBootstrapping
        || this.data.layoutFreshnessChecking
        || Boolean(this.data.layoutFreshnessErrorText)
        || this.data.restoringRenderStates
        || Boolean(this.data.restoreErrorText)
        || this.data.renderSubmitting
        || !active
        || !hasSafeCamera
        || this.data.threeDViewMode === "roomOverview"
        || Boolean(renderingSpace)
        || quotaBlocksNewJob
        || quotaUnavailableBlocksNewJob,
      renderButtonText:
        this.data.layoutFreshnessChecking
          ? "正在校验最新布局…"
          : this.data.layoutFreshnessErrorText
          ? "请先校验最新布局"
          : this.data.stageBootstrapping || this.data.restoringRenderStates
          ? "同步任务中…"
          : this.data.restoreErrorText
          ? "请先同步任务"
          : this.data.renderSubmitting
          ? "正在确认渲染…"
          : !selectedCamera
          ? "暂无安全视角"
          : this.data.threeDViewMode === "roomOverview"
            ? "切到 360° 后渲染"
          : !hasSafeCamera
            ? "换个方向后渲染"
          : active?.state === "rendering"
          ? "渲染中…"
          : renderingSpace
          ? `「${renderingSpace.label}」渲染中…`
          : quotaUnavailableBlocksNewJob
          ? this.data.quotaLoading
            ? "正在读取渲染额度…"
            : "重新加载渲染额度"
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

  stopPolling(roomId: string): void {
    const timer = this.pollingTimers[roomId];
    if (timer !== undefined) {
      clearTimeout(timer);
      delete this.pollingTimers[roomId];
    }
    this.pollingTokens[roomId] = (this.pollingTokens[roomId] ?? 0) + 1;
    delete this.pollingStartedAt[roomId];
    delete this.pollingFailureCounts[roomId];
  },

  stopAllPolling(): void {
    const roomIds = new Set([
      ...Object.keys(this.pollingTimers),
      ...Object.keys(this.pollingTokens),
    ]);
    for (const roomId of roomIds) {
      this.stopPolling(roomId);
    }
  },
});
