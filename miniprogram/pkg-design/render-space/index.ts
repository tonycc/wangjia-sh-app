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
  ApiError,
  createIdempotencyKey,
  createRenderJob,
  getApiErrorCode,
  getErrorMessage,
  getRenderJob,
  getRenderSpaceTaskSummary,
  getSelectedPlan,
  getSelectedRoomNameOverrides,
  getSelectedStyleTemplate,
  getStructureLayout,
  getStructureLayoutVersion,
  getStructureSnapshot,
  getTodayQuota,
  listUserRenderJobs,
  postRoomPreviewArtifact,
  prepareRenderBindings,
  putScenePreviewArtifact,
  reverseRenderJobQuota,
  retryRenderScene,
} from "../../services/api";
import { createRenderJobWithPreparedBindings, RenderLayoutReconfirmationRequired } from "../lib/render-space/prepare-create";
import { env } from "../../config/env";
import {
  isRenderJobFailed,
  isRenderJobResultReady,
} from "../../models/render";
import type { OverviewCamera, UserCamera } from "../lib/floorplan/camera-navigation";
import {
  DEFAULT_USER_CAMERA_EYE_HEIGHT_MM,
  DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG,
  DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM,
  cameraCompositionAssessment,
  foregroundWallCoverage,
  foregroundOcclusionCoverage,
  defaultCameraFraming,
  roomDefaultRenderCamera,
  subjectVisibilityRatio,
  moveUserCamera,
  type CameraMoveVector,
  userCameraEyeHeightMm,
  userCameraTargetHeightMm,
} from "../lib/floorplan/camera-navigation";
import { CAMERA_LENS_PRESETS, cameraJoystickInput, cameraLensPresentation, cameraLensPresetAtPoint, cameraControlLocalPoint, type CameraControlTouch, type CameraControlTouchDetail, type CameraControlsRect, type CameraJoystickEvent } from "../lib/floorplan/camera-controls";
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
  selectRenderRestoreCandidates,
  shouldContinueThumbnailWarmup,
  canApplyPreviewFurniture as canApplyPreviewFurnitureForRoom,
  canMutateWarmupViewer as canMutateWarmupViewerState,
  shouldScheduleThumbnailCapture,
  spaceStripDisplayUrl,
  ThumbnailCaptureQueue,
  trackRenderSpaceEvent,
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
import type { FurnitureModelMeasurement } from "../lib/gltf/furniture-models";
import { takeRenderSpaceHandoff } from "../lib/render-space/handoff";
import { forgetLayoutPreviewSources, getLayoutPreviewSources, rememberLayoutPreviewSources } from "../lib/gltf/preview-source-cache";

const THUMBNAIL_SNAPSHOT_TIMEOUT_MS = 5000;
const MAX_THUMBNAIL_FAILURES = 3;
const FURNITURE_LOAD_TIMEOUT_MS = 15000;
const FURNITURE_RESOURCE_TIMEOUT_MS = 20000;
const FURNITURE_ARTIFACT_PROGRESS_TICK_MS = 450;
const FURNITURE_PROGRESS_TICK_MS = 80;
const CAMERA_COMPOSITION_ADVICE_DELAY_MS = 500;

function compositionAdviceText(
  assessment: ReturnType<typeof cameraCompositionAssessment>,
): string {
  const first = assessment.reasons[0];
  if (first === "subject_too_small") return "主体在画面中偏小，可切换到更聚焦的安全视角";
  if (first === "subject_off_center") return "主体偏离画面中心，可切换到更均衡的安全视角";
  if (first === "subject_cropped") return "主要家具存在裁切，可切换到保留主体的安全视角";
  if (first === "excessive_ceiling") return "顶面留白较多，可切换到更紧凑的安全视角";
  if (first === "excessive_floor") return "地面留白较多，可切换到更紧凑的安全视角";
  if (first === "secondary_furniture_cropped") return "画面边缘有次要家具被裁切，可尝试更完整的视角";
  return "近景墙体或家具干扰较多，可切换到更清晰的安全视角";
}

function compositionPenalty(
  assessment: ReturnType<typeof cameraCompositionAssessment>,
): number {
  return assessment.framing.penalty
    + Math.max(0, assessment.topSpaceRatio - 0.48)
    + Math.max(0, assessment.floorSpaceRatio - 0.48)
    + assessment.secondaryCropRatio * 0.4
    + assessment.foregroundCoverage * 2;
}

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

type JoystickSession = {
  sessionId: number;
  touchId: number;
  roomId: string;
  loadKey: number;
  touch: CameraControlTouch;
  bounds: CameraControlsRect | null;
  started: boolean;
};


interface SnapshotViewerInstance {
  getFurnitureMeasurements?(roomId: string, loadKey: number): FurnitureModelMeasurement[] | null;
  interiorWorldCamera(): UserCamera | null;
  finishCameraInteraction?(): UserCamera | null;
  cancelSnapshot(): void;
  snapshotView(
    camera?: UserCamera,
    expectedRoomId?: string,
    expectedFurnitureLoadKey?: number,
  ): Promise<string>;
  waitSceneReady(roomId: string, furnitureLoadKey: number, timeoutMs?: number): Promise<boolean>;
  relayoutCanvas(): void;
}

type ThreeDViewMode = "interior" | "roomOverview";
type RestoredRenderJob = Pick<RenderJobResult, "id" | "status" | "scenes">;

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
    cameraInteractionEnabled: false,
    cameraGestureActive: false,
    cameraMoving: false,
    navigationNotice: "",
    cameraSuggestionVisible: false,
    cameraSuggestionText: "",
    cameraSuggestionCanApply: false,
    joystickActive: false,
    joystickLeft: 30,
    joystickTop: 30,
    lensPanelOpen: false,
    lensPresentation: cameraLensPresentation(DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG),
    renderDisabled: true,
    renderButtonText: "渲染该空间",
    renderSubmitting: false,
    furnitureLoading: false,
    furnitureErrorText: "",
    furnitureProgress: 0,
    furnitureLoadKey: 0,
    furnitureLoaded: 0,
    furnitureTotal: 0,
    firstSpaceReady: false,
    stageBootstrapping: false,
    restoringRenderStates: false,
    restoreErrorText: "",
    activeSummaryJobIds: [] as string[],
    layoutFreshnessChecking: false,
    layoutFreshnessErrorText: "",
    thumbnailWarmupActive: false,
    thumbnailFreezeUrl: "",
    thumbnailSceneData: null as ThreeSceneData | null,
    thumbnailFurniture: [] as ThreeFurnitureItem[],
    thumbnailFurnitureLoadKey: 0,
    thumbnailCamera: null as UserCamera | null,
    thumbnailRoomId: "",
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
  pageVisible: true,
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
  prefetchPresentationGeneration: 0,
  taskSummaryTimer: null as number | null,
  taskSummaryRequestGeneration: 0,
  taskSummarySupported: true,
  previewStartedAt: 0,
  furnitureModelsStartedAt: 0,
  loadingDiagnostics: [] as Array<{ phase: string; durationMs: number; outcome: string }>,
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
  furnitureRequestGenerations: {} as Record<string, number>,
  furnitureResourceFailures: {} as Record<string, true>,
  modelRefreshAttempted: {} as Record<string, true>,
  spaceSwitchLoadingRoomId: "",
  // 已成功应用家具的房间；勿用 furniture.length===0 判断重载，避免空场误截图
  furnitureLoadedRoomId: "",
  // Viewer 未挂载时未能截到的默认机位；挂载后再补截
  pendingDefaultThumbnails: {} as Record<string, true>,
  thumbnailRetryCounts: {} as Record<string, number>,
  thumbnailDisplayFailures: {} as Record<string, true>,
  restoreUncertainRoomIds: {} as Record<string, true>,
  // 每空间最后一个安全机位；360°浏览中的不安全方向不写入，禁止误提交旧方向。
  cameraByRoom: {} as Record<string, UserCamera>,
  userAdjustedCameraRooms: {} as Record<string, true>,
  // 只记录几何、相机和质量指标，不保留资源 URL 或登录信息。
  sceneCameraDiagnostics: {} as Record<string, {
    measurementKey: string;
    measurements: FurnitureModelMeasurement[];
    camera: UserCamera | null;
    wallCoverage: number;
    foregroundCoverage: number;
    subjectVisibility: number;
    framing: ReturnType<typeof defaultCameraFraming>;
  }>,
  joystickSession: null as JoystickSession | null,
  joystickSequence: 0,
  lensPanelSequence: 0,
  cameraMoveTimer: null as number | null,
  cameraMoveSession: "",
  cameraMoveInput: { forward: 0, right: 0 } as CameraMoveVector,
  cameraThumbnailTimer: null as number | null,
  thumbnailDirtyRooms: {} as Record<string, true>,
  cameraAdviceTimer: null as number | null,
  cameraAdviceGeneration: 0,
  suggestedCompositionCameras: {} as Record<string, {
    camera: UserCamera;
    sourceCameraKey: string;
    furnitureLoadKey: number;
  }>,
  ignoredCompositionCameraKeys: {} as Record<string, string>,

  canAdjustCamera(): boolean {
    return this.pageAlive && this.pageVisible && this.data.showViewer && this.data.viewingThreeD
      && this.data.threeDViewMode === "interior" && !this.data.loading
      && !this.data.furnitureLoading && !this.previewModelsPending
      && !this.data.thumbnailFreezeUrl && !this.data.furnitureErrorText
      && !this.data.stageBootstrapping
      && !this.data.renderSubmitting && !this.renderOperationActive
      && this.data.active?.state !== "rendering";
  },

  clearCameraCompositionAdvice(hide = true): void {
    this.cameraAdviceGeneration += 1;
    if (this.cameraAdviceTimer !== null) clearTimeout(this.cameraAdviceTimer);
    this.cameraAdviceTimer = null;
    if (
      hide
      && this.pageAlive
      && (
        this.data.cameraSuggestionVisible
        || this.data.cameraSuggestionText
        || this.data.cameraSuggestionCanApply
      )
    ) {
      this.setData({
        cameraSuggestionVisible: false,
        cameraSuggestionText: "",
        cameraSuggestionCanApply: false,
      });
    }
  },

  scheduleCameraCompositionAdvice(): void {
    this.clearCameraCompositionAdvice();
    const roomId = this.data.activeRoomId;
    const furnitureLoadKey = this.data.furnitureLoadKey;
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    const camera = space && selectedCameraForSpace(space, this.cameraByRoom);
    if (!space || !camera || !this.canAdjustCamera() || this.data.cameraGestureActive) return;
    const sourceCameraKey = cameraKeyOf(camera);
    if (this.ignoredCompositionCameraKeys[roomId] === sourceCameraKey) return;
    const generation = this.cameraAdviceGeneration;
    this.cameraAdviceTimer = setTimeout(() => {
      this.cameraAdviceTimer = null;
      if (
        !this.pageAlive
        || generation !== this.cameraAdviceGeneration
        || roomId !== this.data.activeRoomId
        || furnitureLoadKey !== this.data.furnitureLoadKey
        || sourceCameraKey !== cameraKeyOf(selectedCameraForSpace(space, this.cameraByRoom))
        || !this.canAdjustCamera()
      ) return;
      const visibleFurniture = this.sceneCameraDiagnostics[roomId]?.measurements
        ?? space.furniturePoints;
      const current = cameraCompositionAssessment(
        camera,
        visibleFurniture,
        space.cameraObstacles,
      );
      if (current.acceptable) return;
      const suggested = roomDefaultRenderCamera(
        space.worldPolygon,
        space.furniturePoints,
        space.cameraObstacles,
        visibleFurniture,
      );
      const suggestedAssessment = suggested
        ? cameraCompositionAssessment(suggested, visibleFurniture, space.cameraObstacles)
        : null;
      const improves = Boolean(
        suggested
        && cameraKeyOf(suggested) !== sourceCameraKey
        && suggestedAssessment
        && (
          suggestedAssessment.acceptable
          || compositionPenalty(suggestedAssessment) + 0.05 < compositionPenalty(current)
        ),
      );
      if (improves && suggested) {
        this.suggestedCompositionCameras[roomId] = {
          camera: suggested,
          sourceCameraKey,
          furnitureLoadKey,
        };
      } else {
        delete this.suggestedCompositionCameras[roomId];
      }
      this.setData({
        cameraSuggestionVisible: true,
        cameraSuggestionText: improves
          ? compositionAdviceText(current)
          : "当前视角构图可继续使用，暂未找到更优的安全视角",
        cameraSuggestionCanApply: improves,
      });
    }, CAMERA_COMPOSITION_ADVICE_DELAY_MS) as unknown as number;
  },

  handleApplyCameraSuggestion(): void {
    const roomId = this.data.activeRoomId;
    const suggestion = this.suggestedCompositionCameras[roomId];
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (
      !suggestion
      || !space
      || suggestion.furnitureLoadKey !== this.data.furnitureLoadKey
      || suggestion.sourceCameraKey !== cameraKeyOf(selectedCameraForSpace(space, this.cameraByRoom))
      || !isSpaceCameraSafe(space, suggestion.camera)
    ) {
      this.clearCameraCompositionAdvice();
      return;
    }
    this.clearCameraCompositionAdvice();
    this.handleCameraChange({ detail: suggestion.camera } as WechatMiniprogram.CustomEvent<UserCamera>);
  },

  handleDismissCameraSuggestion(): void {
    const roomId = this.data.activeRoomId;
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    const camera = space && selectedCameraForSpace(space, this.cameraByRoom);
    if (roomId && camera) this.ignoredCompositionCameraKeys[roomId] = cameraKeyOf(camera);
    delete this.suggestedCompositionCameras[roomId];
    this.clearCameraCompositionAdvice();
  },

  handleJoystickStart(event: WechatMiniprogram.CustomEvent<CameraControlTouchDetail>) {
    const touches = event.detail.touches;
    if (!this.canAdjustCamera() || touches.length !== 1 || !Number.isFinite(touches[0].identifier)) {
      // 第二指落下时立即停止；尚未返回的底座测量也不能启动旧手势。
      this.cancelJoystick();
      return;
    }
    if (!this.takeCameraInteraction()) return;
    this.clearCameraCompositionAdvice();
    const touch = touches[0];
    const session: JoystickSession = {
      sessionId: ++this.joystickSequence, touchId: touch.identifier,
      roomId: this.data.activeRoomId,
      loadKey: this.data.furnitureLoadKey,
      touch: { ...touch }, bounds: null, started: false,
    };
    this.joystickSession = session;
    this.setData({ joystickActive: true, lensPanelOpen: false });
    this.createSelectorQuery().select("#camera-joystick").boundingClientRect(rect => {
      // 测量回调可能晚于松手、切房或卸载，不能重新启动已经结束的触摸。
      if (this.joystickSession !== session || !this.canAdjustCamera() || this.data.cameraGestureActive
        || session.roomId !== this.data.activeRoomId || session.loadKey !== this.data.furnitureLoadKey) return;
      if (!rect || !rect.width || !rect.height) { this.cancelJoystick(); return; }
      session.bounds = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      this.updateJoystick();
    }).exec();
  },

  handleJoystickMove(event: WechatMiniprogram.CustomEvent<CameraControlTouchDetail>) {
    const session = this.joystickSession;
    if (!session) return;
    const touches = event.detail.touches;
    const touch = touches.find(item => item.identifier === session.touchId);
    if (touches.length !== 1 || !touch || !this.canAdjustCamera() || this.data.cameraGestureActive) {
      this.cancelJoystick();
      return;
    }
    session.touch = { ...touch };
    this.updateJoystick();
  },

  updateJoystick() {
    const session = this.joystickSession;
    if (!session?.bounds) return;
    const point = cameraControlLocalPoint(session.touch, session.bounds);
    if (!point) { this.cancelJoystick(); return; }
    const input = cameraJoystickInput(point.x - session.bounds.width / 2,
      point.y - session.bounds.height / 2, Math.min(session.bounds.width, session.bounds.height) * 0.3);
    this.setData({ joystickLeft: input.leftPercent, joystickTop: input.topPercent });
    const phase = session.started ? "move" : "start";
    session.started = true;
    this.handleCameraJoystick({ detail: {
      phase, sessionId: session.sessionId, roomId: session.roomId, loadKey: session.loadKey,
      forward: input.forward, right: input.right,
    } } as WechatMiniprogram.CustomEvent<CameraJoystickEvent>);
  },

  handleJoystickEnd(event: WechatMiniprogram.CustomEvent<CameraControlTouchDetail>) {
    const session = this.joystickSession;
    if (session && (event.detail.changedTouches.some(touch => touch.identifier === session.touchId)
      || (event.detail.changedTouches.length === 0 && event.detail.touches.length === 0))) this.cancelJoystick();
  },

  cancelJoystick() {
    const session = this.joystickSession;
    if (!session) return;
    this.joystickSession = null;
    if (this.pageAlive) this.setData({ joystickActive: false, joystickLeft: 30, joystickTop: 30 });
    if (session.started) this.handleCameraJoystick({ detail: {
      phase: "end", sessionId: session.sessionId, roomId: session.roomId, loadKey: session.loadKey,
      forward: 0, right: 0,
    } } as WechatMiniprogram.CustomEvent<CameraJoystickEvent>);
  },

  syncLensPresentation() {
    const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
    const camera = viewer?.interiorWorldCamera?.() ?? this.data.viewerCamera;
    this.setData({ lensPresentation: cameraLensPresentation(camera?.fovHorizontalDeg ?? DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG) });
  },

  takeCameraInteraction(): boolean {
    if (!this.canAdjustCamera()) return false;
    this.stopCameraMove();
    // 摇杆和人像统一接管画布手势，保留实际机位并解除残留锁。
    const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
    const camera = viewer?.finishCameraInteraction?.();
    if (this.data.cameraGestureActive) {
      if (camera) this.handleCameraChange({ detail: camera } as WechatMiniprogram.CustomEvent<UserCamera>);
      else this.handleCameraGestureCancel();
    }
    return this.canAdjustCamera();
  },

  handleToggleLensPanel() {
    if (!this.canAdjustCamera()) return;
    const opening = !this.data.lensPanelOpen;
    this.lensPanelSequence += 1;
    if (!this.takeCameraInteraction()) return;
    this.syncLensPresentation();
    this.setData({ lensPanelOpen: opening });
  },

  handleLensPanelTap(event: WechatMiniprogram.CustomEvent<CameraControlTouchDetail>) {
    if (!this.data.lensPanelOpen || !this.canAdjustCamera() || this.data.cameraGestureActive) return;
    const touch = event.detail.changedTouches?.[0] ?? event.detail.touches?.[0];
    // 原生触点是 Canvas 局部坐标；无触点的 tap.detail 使用页面坐标。
    const pointInput = touch ?? { identifier: 0, clientX: event.detail.x, clientY: event.detail.y };
    const roomId = this.data.activeRoomId;
    const loadKey = this.data.furnitureLoadKey;
    const sequence = this.lensPanelSequence;
    this.createSelectorQuery().select(".camera-lens-panel").boundingClientRect(rect => {
      // 迟到的面板测量不能应用到另一个房间或新展开的面板。
      if (!this.data.lensPanelOpen || !this.canAdjustCamera() || this.data.cameraGestureActive
        || this.data.activeRoomId !== roomId || this.data.furnitureLoadKey !== loadKey
        || this.lensPanelSequence !== sequence) return;
      if (!rect) return;
      const point = cameraControlLocalPoint(pointInput, rect);
      if (!point) return;
      const preset = cameraLensPresetAtPoint(point.x + rect.left, point.y + rect.top, rect);
      if (!preset) return;
      this.handleLensSelect({ currentTarget: { dataset: { fov: preset.fov } } } as unknown as WechatMiniprogram.TouchEvent);
    }).exec();
  },

  handleLensSelect(event: WechatMiniprogram.TouchEvent) {
    if (!this.canAdjustCamera() || this.data.cameraGestureActive) return;
    const fov = Number(event.currentTarget.dataset.fov);
    if (!CAMERA_LENS_PRESETS.some(item => item.fov === fov)) return;
    this.cancelJoystick();
    this.setData({ lensPanelOpen: false });
    this.handleCameraFovSelect({ detail: { fov,
      roomId: this.data.activeRoomId, loadKey: this.data.furnitureLoadKey } } as WechatMiniprogram.CustomEvent<{ roomId: string; loadKey: number; fov: number }>);
  },

  onResize(): void {
    this.stopCameraMove();
  },

  handleCameraJoystick(e: WechatMiniprogram.CustomEvent<CameraJoystickEvent>): void {
    const input = e.detail;
    const session = `${input.roomId}:${input.loadKey}:${input.sessionId}`;
    if (input.phase === "end") {
      if (session === this.cameraMoveSession) this.stopCameraMove();
      return;
    }
    if (input.roomId !== this.data.activeRoomId || input.loadKey !== this.data.furnitureLoadKey
      || !this.canAdjustCamera() || this.data.cameraGestureActive
      || !Number.isFinite(input.forward) || !Number.isFinite(input.right)) return;
    if (input.phase === "move") {
      if (session === this.cameraMoveSession) this.cameraMoveInput = { forward: input.forward, right: input.right };
      return;
    }
    if (input.phase !== "start") return;
    this.stopCameraMove(false);
    this.cameraMoveSession = session;
    this.cameraMoveInput = { forward: input.forward, right: input.right };
    this.clearCameraThumbnailTimer();
    this.abortThumbnailWorkOnRoomChange();
    this.setData({ cameraMoving: true, navigationNotice: "" });
    this.syncStage();
    const roomId = this.data.activeRoomId;
    const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
    let camera = viewer?.interiorWorldCamera?.() ?? this.data.viewerCamera;
    let lastTick = Date.now();
    const move = (): void => {
      if (this.cameraMoveSession !== session) return;
      if (this.data.activeRoomId !== roomId || this.data.furnitureLoadKey !== input.loadKey || !this.canAdjustCamera()) {
        this.stopCameraMove();
        return;
      }
      const space = this.data.spaces.find((item) => item.roomId === roomId);
      if (!space || !camera) { this.stopCameraMove(); return; }
      const now = Date.now();
      // 按实际时间移动，卡顿后最多补 60ms，避免恢复时突然冲过一大段距离。
      const elapsed = Math.max(0, Math.min(60, now - lastTick));
      lastTick = now;
      const strength = Math.min(1, Math.hypot(this.cameraMoveInput.forward, this.cameraMoveInput.right));
      if (strength > 0 && elapsed > 0) {
        const result = moveUserCamera(camera, this.cameraMoveInput, 900 * elapsed / 1000 * strength,
          space.worldPolygon, space.furniturePoints, space.cameraObstacles);
        if (result.movedMm > 0) {
          camera = result.camera;
          this.handleCameraChange({ detail: camera } as WechatMiniprogram.CustomEvent<UserCamera>);
        }
        if (result.blocked && this.data.navigationNotice !== "已到可移动边界，可调整摇杆方向") {
          this.setData({ navigationNotice: "已到可移动边界，可调整摇杆方向" });
        }
      }
      this.cameraMoveTimer = setTimeout(move, 33) as unknown as number;
    };
    move();
  },

  stopCameraMove(resetJoystick = true): void {
    if (this.cameraMoveTimer !== null) clearTimeout(this.cameraMoveTimer);
    this.cameraMoveTimer = null;
    this.cameraMoveSession = "";
    this.cameraMoveInput = { forward: 0, right: 0 };
    if (resetJoystick) {
      this.cancelJoystick();
      if (this.data.lensPanelOpen) this.setData({ lensPanelOpen: false });
    }
    if (this.data.cameraMoving) {
      this.setData({ cameraMoving: false });
      this.writeStoredCameras();
      if (this.pageAlive && this.pageVisible) this.scheduleCurrentCameraThumbnail();
      this.syncStage();
      this.scheduleCameraCompositionAdvice();
    }
  },

  handleCameraFovSelect(e: WechatMiniprogram.CustomEvent<{ roomId: string; loadKey: number; fov: number }>): void {
    if (!this.canAdjustCamera() || this.data.cameraGestureActive
      || e.detail.roomId !== this.data.activeRoomId || e.detail.loadKey !== this.data.furnitureLoadKey
      || !CAMERA_LENS_PRESETS.some(item => item.fov === e.detail.fov)) return;
    this.stopCameraMove();
    const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
    const camera = viewer?.interiorWorldCamera?.() ?? this.data.viewerCamera;
    if (camera) this.handleCameraChange({ detail: { ...camera, fovHorizontalDeg: e.detail.fov } } as WechatMiniprogram.CustomEvent<UserCamera>);
  },

  handleCameraGestureStart(): void {
    if (!this.canAdjustCamera()) return;
    this.stopCameraMove();
    this.clearCameraCompositionAdvice();
    this.clearCameraThumbnailTimer();
    // 正在截取的旧画面也要失效，避免拖动途中发布旧机位缩略图。
    this.abortThumbnailWorkOnRoomChange();
    this.setData({ cameraGestureActive: true });
    this.syncStage();
  },

  handleCameraGestureCancel(): void {
    this.setData({ cameraGestureActive: false });
    const space = this.data.spaces.find((item) => item.roomId === this.data.activeRoomId);
    const camera = space && selectedCameraForSpace(space, this.cameraByRoom);
    if (space && camera) this.setData({ viewerCamera: { ...camera }, currentViewCameraSafe: isSpaceCameraSafe(space, camera) });
    this.syncStage();
    this.scheduleCameraCompositionAdvice();
  },

  clearCameraThumbnailTimer(): void {
    if (this.cameraThumbnailTimer !== null) clearTimeout(this.cameraThumbnailTimer);
    this.cameraThumbnailTimer = null;
  },

  scheduleCurrentCameraThumbnail(): void {
    this.clearCameraThumbnailTimer();
    const roomId = this.data.activeRoomId;
    this.cameraThumbnailTimer = setTimeout(() => {
      this.cameraThumbnailTimer = null;
      if (!this.pageAlive || this.data.activeRoomId !== roomId || this.data.cameraGestureActive) return;
      this.abortThumbnailWorkOnRoomChange();
      this.scheduleThumbnailWork(roomId, this.thumbnailGeneration);
    }, 600) as unknown as number;
  },

  onHide(): void {
    if (this.data.cameraGestureActive) {
      const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
      const camera = viewer?.interiorWorldCamera?.();
      if (camera) this.handleCameraChange({ detail: camera } as WechatMiniprogram.CustomEvent<UserCamera>);
    }
    this.pageVisible = false;
    this.prefetchPresentationGeneration = 0;
    this.clearTaskSummaryTimer();
    this.stopCameraMove();
    this.clearCameraCompositionAdvice();
    this.clearCameraThumbnailTimer();
    this.abortThumbnailWorkOnRoomChange();
    this.setData({ cameraGestureActive: false });
  },

  onShow(): void {
    this.pageVisible = true;
    if (this.pageAlive && this.data.activeRoomId) {
      const space = this.data.spaces.find((item) => item.roomId === this.data.activeRoomId);
      const camera = space && selectedCameraForSpace(space, this.cameraByRoom);
      if (space && camera) this.setData({ viewerCamera: { ...camera }, currentViewCameraSafe: isSpaceCameraSafe(space, camera) });
      this.syncStage();
      this.scheduleCurrentCameraThumbnail();
      if (this.data.activeSummaryJobIds.length > 0) this.scheduleTaskSummaryRefresh();
    }
  },


  onLoad(query: Record<string, string | undefined>): void {
    this.previewStartedAt = Date.now();
    this.loadingDiagnostics = [];
    this.pageAlive = true;
    this.pageVisible = true;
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
    // 交接预览立即启动；后台复核只控制付费入口，不能拖住当前空间的展示。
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
    this.clearTaskSummaryTimer();
    this.taskSummaryRequestGeneration += 1;
    this.stopCameraMove();
    this.clearCameraCompositionAdvice(false);
    this.clearCameraThumbnailTimer();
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
    this.furnitureRequestGenerations = {};
    this.thumbnailQueue.clear();
    this.roomFurnitureCache.clear();
  },

  /** 仅记录阶段耗时，不记录资源地址、用户身份或登录信息。 */
  recordLoadingPhase(phase: string, startedAt: number, outcome = "ready"): void {
    if (!startedAt) return;
    const durationMs = Math.max(0, Date.now() - startedAt);
    this.loadingDiagnostics.push({ phase, durationMs, outcome });
    this.loadingDiagnostics = this.loadingDiagnostics.slice(-40);
    trackRenderSpaceEvent("space_load_phase", { phase, duration_ms: durationMs, outcome });
  },

  getLoadingDiagnostics(): Array<{ phase: string; durationMs: number; outcome: string }> {
    return this.loadingDiagnostics.map((entry) => ({ ...entry }));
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

  /** 切房时作废独立缩略图 Viewer；artifact 请求仍可进入缓存，但不能覆盖页面状态。 */
  abortThumbnailWorkOnRoomChange(): void {
    this.thumbnailGeneration += 1;
    const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
    viewer?.cancelSnapshot?.();
    if (this.data.thumbnailWarmupActive) {
      this.setData({
        thumbnailWarmupActive: false,
        thumbnailSceneData: null,
        thumbnailFurniture: [],
        thumbnailCamera: null,
        thumbnailRoomId: "",
      });
    }
  },

  /** 取消后台补截；若主画面另有切房冻结帧，则恢复当前 Viewer 后再揭开。 */
  async cancelThumbnailWarmupAndRestore(): Promise<void> {
    if (!this.data.thumbnailWarmupActive && !this.data.thumbnailFreezeUrl) {
      return;
    }
    const cancellationGeneration = this.thumbnailGeneration + 1;
    const roomId = this.data.activeRoomId;
    this.thumbnailGeneration = cancellationGeneration;
    this.setData({
      thumbnailWarmupActive: false,
      thumbnailSceneData: null,
      thumbnailFurniture: [],
      thumbnailCamera: null,
      thumbnailRoomId: "",
    });
    if (this.data.thumbnailFreezeUrl) {
      await this.reconcileActiveRoomViewer(true);
    }
    if (
      !this.pageAlive
      || this.thumbnailGeneration !== cancellationGeneration
      || this.data.activeRoomId !== roomId
    ) {
      return;
    }
    this.setData({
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
   * 后台只校验依赖版本；变化或旧服务不支持轻量接口时才读完整布局。
   * 校验失败仍可浏览已确认的交接预览，付费按钮保持禁用。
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
    const startedAt = Date.now();
    try {
      if (cachedLayout.dependency_hash) {
        try {
          const version = await getStructureLayoutVersion(this.data.snapshotId);
          if (
            requestGeneration !== this.layoutFreshnessRequestGeneration
            || !this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)
          ) return;
          if (
            version.structure_snapshot_id === cachedLayout.structure_snapshot_id
            && version.structure_hash === cachedLayout.structure_hash
            && version.layout_revision === cachedLayout.layout_revision
            && version.edit_revision === cachedStructure.edit_revision
            && version.dependency_hash === cachedLayout.dependency_hash
          ) {
            this.setData({ layoutFreshnessChecking: false, layoutFreshnessErrorText: "" });
            this.recordLoadingPhase("layout_version", startedAt, "reused");
            this.syncStage();
            return;
          }
        } catch (error) {
          // 兼容先发布小程序、后升级 API 的部署顺序，其他错误保留校验失败状态。
          if (!(error instanceof ApiError) || error.statusCode !== 404) throw error;
        }
      }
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
      this.recordLoadingPhase("layout_version", startedAt, "refreshed");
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
      // 版本已变化：整体失效旧请求、家具与机位，保留用户当前选房。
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
      this.recordLoadingPhase("layout_version", startedAt, "failed");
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
    this.clearTaskSummaryTimer();
    this.taskSummaryRequestGeneration += 1;
    this.stopCameraMove();
    this.clearCameraCompositionAdvice();
    this.clearCameraThumbnailTimer();
    this.thumbnailDirtyRooms = {};
    this.setData({ cameraGestureActive: false, navigationNotice: "" });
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
    this.furnitureRequestGenerations = {};
    this.furnitureResourceFailures = {};
    this.modelRefreshAttempted = {};
    this.sceneCameraDiagnostics = {};
    this.spaceSwitchLoadingRoomId = "";
    this.roomFurnitureCache.clear();
    this.pendingDefaultThumbnails = {};
    this.thumbnailRetryCounts = {};
    this.thumbnailDisplayFailures = {};
    this.restoreUncertainRoomIds = {};
    this.imageDownloadGenerations = {};
    this.setData({ activeSummaryJobIds: [] });
    this.spacePresentationGeneration += 1;
    this.spaceBootstrapGeneration = 0;
    this.prefetchPresentationGeneration = 0;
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
    const startedAt = Date.now();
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
    this.recordLoadingPhase("space_cameras", startedAt);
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
    this.userAdjustedCameraRooms = Object.fromEntries(
      Object.keys(this.cameraByRoom).map((roomId) => [roomId, true as const]),
    );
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
      furnitureErrorText: "",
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
      thumbnailSceneData: null,
      thumbnailFurniture: [],
      thumbnailFurnitureLoadKey: 0,
      thumbnailCamera: null,
      thumbnailRoomId: "",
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
    // 当前空间资源与任务恢复独立结束；预取必须等当前空间模型首帧，不能抢占冷启动。
    void furnitureLoadPromise.then((applied) => {
      if (
        applied
        && this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)
        && this.data.activeRoomId === preferredRoomId
      ) this.scheduleThumbnailWork(preferredRoomId, captureGeneration);
    });
    const restored = await this.restoreRenderStates(
      planId,
      lifecycleGeneration,
      presentationGeneration,
    );
    if (!this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)) {
      return;
    }
    this.setData({
      restoringRenderStates: false,
      restoreErrorText: restored
        ? Object.keys(this.restoreUncertainRoomIds).length > 0
          ? "部分空间任务状态未同步，进入对应空间后可重试"
          : ""
        : "当前空间任务状态同步失败，请重试后再渲染",
    });
    this.syncStage();

    const activeRoomId = this.data.activeRoomId || preferredRoomId;
    this.flushPendingDefaultThumbnail(activeRoomId);
    if (this.furnitureLoadedRoomId === activeRoomId) {
      this.scheduleThumbnailWork(activeRoomId, this.thumbnailGeneration);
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
    const startedAt = Date.now();
    const requestGeneration = ++this.taskSummaryRequestGeneration;
    const isCurrent = () => requestGeneration === this.taskSummaryRequestGeneration
      && this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration);
    if (!isCurrent()) return false;
    if (!this.taskSummarySupported) {
      return this.restoreLegacyRenderStates(planId, lifecycleGeneration, presentationGeneration);
    }
    try {
      const summary = await getRenderSpaceTaskSummary(this.data.snapshotId, this.style?.id ?? "");
      if (!isCurrent()) return false;
      if (summary.structure_snapshot_id !== this.data.snapshotId
        || summary.style_template_id !== this.style?.id) throw new Error("任务汇总版本不匹配");
      const roomIds = new Set(this.data.spaces.map((space) => space.roomId));
      const previousResourceKey = this.roomFurnitureKey(this.data.activeRoomId);
      const previousActiveState = this.data.active?.state;
      const previousImageUrl = this.data.active?.imageUrl;
      this.setData({ activeSummaryJobIds: summary.active_job_ids });
      this.restoreUncertainRoomIds = {};
      for (const job of summary.jobs ?? []) {
        for (const scene of job.scenes ?? []) {
          const roomId = scene.structure_room_id ?? "";
          if (!roomIds.has(roomId)) continue;
          const space = this.data.spaces.find((item) => item.roomId === roomId)!;
          if (scene.status === "SUCCEEDED") {
            this.stopProgress(roomId);
            // 同一个已展示结果不重复初始化图片和缩略图。
            if (space.jobId !== job.id || space.state !== "done" || space.sceneId !== scene.id) {
              this.applyRestoredDone(space, job, scene);
            }
          } else if (scene.status === "FAILED" || isRenderJobFailed(job.status)) {
            this.stopProgress(roomId);
            this.updateSpace(roomId, {
              state: "failed", jobId: job.id, sceneId: scene.id,
              cameraKey: cameraKeyOf(cameraFromSceneParams(scene.camera_params)),
              imageLoading: false, renderNotice: "", renderProgress: 0,
            });
          } else {
            this.updateSpace(roomId, {
              state: "rendering", jobId: job.id, sceneId: scene.id,
              cameraKey: cameraKeyOf(cameraFromSceneParams(scene.camera_params)),
              imageLoading: false, renderNotice: "",
              renderProgress: space.state === "rendering" ? space.renderProgress : 4,
            });
            if (!this.progressTimers[roomId]) this.startProgress(roomId);
          }
        }
      }
      if (previousResourceKey !== this.roomFurnitureKey(this.data.activeRoomId)
        || previousActiveState !== this.data.active?.state
        || previousImageUrl !== this.data.active?.imageUrl) {
        this.refreshRestoredActiveSpace(previousResourceKey);
      }
      this.recordLoadingPhase("task_summary", startedAt);
      this.scheduleTaskSummaryRefresh();
      return true;
    } catch (error) {
      if (!isCurrent()) return false;
      if (error instanceof ApiError && error.statusCode === 404) {
        this.taskSummarySupported = false;
        return this.restoreLegacyRenderStates(planId, lifecycleGeneration, presentationGeneration);
      }
      this.recordLoadingPhase("task_summary", startedAt, "failed");
      this.restoreUncertainRoomIds = Object.fromEntries(
        this.data.spaces.map((space) => [space.roomId, true]),
      );
      // 失败不能当作没有进行中任务；保留旧 gate，后续继续同步。
      this.scheduleTaskSummaryRefresh();
      return false;
    }
  },

  clearTaskSummaryTimer(): void {
    if (this.taskSummaryTimer !== null) clearTimeout(this.taskSummaryTimer);
    this.taskSummaryTimer = null;
  },

  scheduleTaskSummaryRefresh(): void {
    this.clearTaskSummaryTimer();
    if (!this.pageAlive || !this.pageVisible || !this.taskSummarySupported
      || this.data.activeSummaryJobIds.length === 0) return;
    this.taskSummaryTimer = setTimeout(() => {
      this.taskSummaryTimer = null;
      if (!this.pageAlive || !this.pageVisible) return;
      if (this.data.renderSubmitting || this.renderOperationActive) {
        this.scheduleTaskSummaryRefresh();
        return;
      }
      void this.handleRetryRestore();
    }, 5000) as unknown as number;
  },

  /** 历史来源改变时重新核实家具；房间 ID 相同不代表仍是同一份资源。 */
  refreshRestoredActiveSpace(previousResourceKey: string): void {
    const roomId = this.data.activeRoomId;
    if (!roomId) return;
    const resourceChanged = previousResourceKey !== this.roomFurnitureKey(roomId);
    if (resourceChanged) {
      this.furnitureRequestGenerations[roomId] = (this.furnitureRequestGenerations[roomId] ?? 0) + 1;
      this.furnitureLoadedRoomId = "";
      this.previewModelsPending = false;
      this.clearFurnitureLoadTimer();
    }
    const preserveThreeD = this.data.viewingThreeD && Boolean(this.userAdjustedCameraRooms[roomId]);
    this.activateSpace(roomId);
    if (preserveThreeD) this.setData({ viewingThreeD: true });
    this.syncStage();
    if (this.furnitureLoadedRoomId !== roomId
      && !this.furnitureResourceFailures[roomId]
      && this.data.active?.state !== "rendering" && !this.data.showImage) {
      void this.loadPreviewFurniture(roomId);
    }
  },

  async restoreLegacyRenderStates(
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
      const uncertainRooms: Record<string, true> = {};
      const processedRooms = new Set<string>();
      const concurrency = 4;
      const requests = new Map<number, Promise<RenderJobResult | null>>();
      const startRequest = (index: number): void => {
        const candidate = candidates[index];
        if (!candidate) {
          return;
        }
        requests.set(index, getRenderJob(candidate.id).catch(() => null));
      };
      for (let index = 0; index < Math.min(concurrency, candidates.length); index += 1) {
        startRequest(index);
      }
      for (let index = 0; index < candidates.length; index += 1) {
        const job = await requests.get(index)!;
        requests.delete(index);
        startRequest(index + concurrency);
        if (!this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)) {
          return false;
        }
        if (!job) {
          // 当前候选可能包含所有尚未确认的空间。低优先级详情不能证明它们的
          // 最新状态，保留失败之前已确认的空间，其余等待重试，禁止回填旧任务。
          for (const roomId of roomIds) {
            if (!processedRooms.has(roomId)) {
              uncertainRooms[roomId] = true;
            }
          }
          break;
        }
        // 详情同时对齐当前结构快照与风格，避免旧任务污染首次进页。
        if (!isRenderJobRestoreCompatible(job, snapshotId, styleId)) {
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
        // 已按新旧顺序确认全部当前空间后，旧详情不再具有覆盖权，也无需继续等待。
        if (processedRooms.size === roomIds.size) {
          break;
        }
      }
      this.restoreUncertainRoomIds = uncertainRooms;
      // 恢复后刷新当前舞台：若被恢复为 done，大图落到出图机位展示效果图
      if (this.data.activeRoomId) {
        this.activateSpace(this.data.activeRoomId);
      }
      return !this.restoreUncertainRoomIds[this.data.activeRoomId];
    } catch {
      if (!this.isSpacePresentationActive(lifecycleGeneration, presentationGeneration)) {
        return false;
      }
      this.restoreUncertainRoomIds = Object.fromEntries(
        this.data.spaces.map((space) => [space.roomId, true]),
      );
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
      restoreErrorText: restored
        ? Object.keys(this.restoreUncertainRoomIds).length > 0
          ? "部分空间任务状态未同步，进入对应空间后可重试"
          : ""
        : "当前空间任务状态同步失败，请重试后再渲染",
    });
    this.syncStage();
    this.scheduleThumbnailWork(this.data.activeRoomId, this.thumbnailGeneration);
  },

  // 已完成任务恢复到空间：效果图只与当时提交的用户相机指纹绑定。
  applyRestoredDone(
    space: SpaceItem,
    job: RestoredRenderJob,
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
    // defaultThumbnailUrl 保留唯一当前机位的 3D 截图；缺省时由 imageUrl 动态回退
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
    // 用户主动进入缺少默认图的空间时，允许重新开启一轮有界补图尝试。
    if (!found.defaultThumbnailUrl || this.thumbnailDirtyRooms[roomId]) {
      delete this.thumbnailRetryCounts[roomId];
    }
    const roomChanged = roomId !== this.data.activeRoomId;
    if (roomChanged) {
      this.stopCameraMove();
      this.clearCameraCompositionAdvice();
      this.clearCameraThumbnailTimer();
      this.setData({ cameraGestureActive: false, navigationNotice: "" });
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
    // 历史恢复只刷新展示，不会发起资源请求；失败状态不能因此变成虚假的加载中。
    const resourceFailed = Boolean(this.furnitureResourceFailures[roomId]);
    const prepareFurnitureLoad = reload.shouldReload && !resourceFailed;
    const continueVisibleFurnitureLoad = Boolean(
      prepareFurnitureLoad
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
    if (resourceFailed) {
      this.stopFurnitureArtifactProgress();
      furnitureProgress = this.resetFurnitureProgress(furnitureProgress);
    } else if (prepareFurnitureLoad && !continueVisibleFurnitureLoad) {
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
      && !resourceFailed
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
    const visibleFurniture = this.sceneCameraDiagnostics[roomId]?.measurements ?? space.furniturePoints;
    this.setData({
      spaces,
      active: space,
      activeRoomId: roomId,
      navigationNotice: camera && (foregroundOcclusionCoverage(camera, visibleFurniture, space.cameraObstacles) > 0.2
        || subjectVisibilityRatio(camera, visibleFurniture, space.cameraObstacles) < 0.75)
        ? "当前构图有遮挡，可移动位置或调整方向" : "",
      sceneData: this.structure ? toThreeSceneData(this.structure, roomId) : null,
      furniture: reload.shouldReload ? [] : this.data.furniture,
      furnitureLoading: resourceFailed ? false : prepareFurnitureLoad ? true : this.data.furnitureLoading,
      furnitureErrorText: resourceFailed
        ? "家具资源加载失败，请重试"
        : "",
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
    if (prepareFurnitureLoad) {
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
      if (this.furnitureResourceFailures[roomId]) {
        this.handleRetryFurniture();
        return;
      }
      this.previewModelsPending = false;
      this.setData({ furnitureErrorText: "" });
      void this.loadPreviewFurniture(roomId).then((applied) => {
        if (
          applied
          && shouldScheduleThumbnailCapture({
            restoringRenderStates: this.data.restoringRenderStates,
            furnitureAppliedForRoom: true,
          })
        ) {
          this.scheduleThumbnailWork(roomId, captureGeneration);
        } else if (applied) {
          this.markPendingDefaultThumbnail(roomId);
        }
      });
      return;
    }
    this.scheduleThumbnailWork(roomId, captureGeneration);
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
    const sources = getLayoutPreviewSources(snapshotId, layout, roomId);
    if (!space?.jobId && localFurniture.every((item) => item.slotId && sources.has(item.slotId))) {
      return applyPreviewLodToFurniture(localFurniture, sources);
    }
    let artifact;
    if (space?.jobId && space.sceneId) {
      try {
        artifact = await putScenePreviewArtifact(space.jobId, space.sceneId);
      } catch (sceneError) {
        // 网络或编译超时仍可能在服务端执行，不能再发起另一笔昂贵编译。
        if (!(sceneError instanceof ApiError) || ![404, 410].includes(sceneError.statusCode)) {
          throw sceneError;
        }
        console.warn(
          `[render-space] scene preview-artifact 失败，回退快照预览: ${roomId}`,
          sceneError,
        );
        artifact = await postRoomPreviewArtifact(snapshotId, roomId, layout.dependency_hash);
      }
    } else {
      artifact = await postRoomPreviewArtifact(snapshotId, roomId, layout.dependency_hash);
    }
    if (artifact.dependency_hash && layout.dependency_hash
      && artifact.dependency_hash !== layout.dependency_hash) {
      throw new ApiError("预览资源对应的布局已变化", 409, { code: "preview_dependency_changed" });
    }
    if (!space?.jobId) {
      rememberLayoutPreviewSources(snapshotId, layout, previewLodSourcesBySlot(artifact));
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
      if (this.layout) forgetLayoutPreviewSources(this.data.snapshotId, this.layout);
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
   * 拉取或复用 preview-artifact，并把家具应用到仍然有效的当前房间。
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
    const startedAt = Date.now();
    const requestGeneration = (this.furnitureRequestGenerations[roomId] ?? 0) + 1;
    this.furnitureRequestGenerations[roomId] = requestGeneration;
    try {
      const furniture = await withTimeout(
        this.resolveRoomFurniture(roomId, {
          forceRefresh: options?.forceRefresh,
        }),
        FURNITURE_RESOURCE_TIMEOUT_MS,
        "家具资源加载超时",
      );
      if (
        this.furnitureRequestGenerations[roomId] !== requestGeneration
        || !this.pageAlive
        || !canApplyPreviewFurnitureForRoom({
          activeRoomId: this.data.activeRoomId,
          roomId,
          requestPresentationGeneration,
          currentPresentationGeneration: this.spacePresentationGeneration,
          thumbnailWarmupActive: this.data.thumbnailWarmupActive,
          warmupGeneration: options?.warmupGeneration,
          thumbnailGeneration: this.thumbnailGeneration,
        })
      ) {
        return false;
      }
      delete this.furnitureResourceFailures[roomId];
      this.recordLoadingPhase("preview_resource", startedAt);
      if (this.data.activeRoomId === roomId) {
        this.setData({ furnitureErrorText: "" });
      }
      this.applyFurnitureAfterArtifact(
        roomId,
        furniture,
        this.nextFurnitureLoadKey(),
      );
      return true;
    } catch (error) {
      const cacheKey = this.roomFurnitureKey(roomId);
      if (cacheKey) {
        // 超时的底层请求不能继续占据缓存；晚到结果也不会回填已删除的 entry。
        this.roomFurnitureCache.invalidate(cacheKey);
      }
      if (
        this.furnitureRequestGenerations[roomId] !== requestGeneration
        || !this.pageAlive
        || !canApplyPreviewFurnitureForRoom({
          activeRoomId: this.data.activeRoomId,
          roomId,
          requestPresentationGeneration,
          currentPresentationGeneration: this.spacePresentationGeneration,
          thumbnailWarmupActive: this.data.thumbnailWarmupActive,
          warmupGeneration: options?.warmupGeneration,
          thumbnailGeneration: this.thumbnailGeneration,
        })
      ) {
        return false;
      }
      console.warn(`[render-space] preview-artifact 不可用，降级展示结构: ${roomId}`, error);
      this.recordLoadingPhase("preview_resource", startedAt, "failed");
      this.handleFurnitureResourceFailure(roomId, error);
      if (getApiErrorCode(error) === "preview_dependency_changed") {
        this.setData({ layoutFreshnessErrorText: "布局已更新，正在重新校验" });
        this.handleRetryLayoutFreshness();
      }
      return false;
    }
  },

  /** 资源失败允许展示结构，但保留失败状态，原地点击重试时会重新请求。 */
  handleFurnitureResourceFailure(roomId: string, error: unknown): void {
    if (!this.pageAlive || this.data.activeRoomId !== roomId) {
      return;
    }
    this.clearFurnitureLoadTimer();
    this.stopFurnitureArtifactProgress();
    this.previewModelsPending = false;
    this.furnitureLoadedRoomId = "";
    this.furnitureResourceFailures[roomId] = true;
    this.markPendingDefaultThumbnail(roomId);
    const spaces = this.data.spaces.map((space) =>
      space.roomId === roomId ? { ...space, previewLoading: false } : space,
    );
    const active = spaces.find((space) => space.roomId === roomId) ?? this.data.active;
    this.spaceSwitchLoadingRoomId = "";
    this.setData({
      active,
      spaces,
      furniture: [],
      furnitureLoadKey: this.nextFurnitureLoadKey(),
      furnitureLoaded: 0,
      furnitureTotal: 0,
      furnitureLoading: false,
      furnitureProgress: this.resetFurnitureProgress(this.data.furnitureProgress),
      furnitureErrorText: getErrorMessage(error, "家具资源加载失败，请重试"),
      firstSpaceReady: true,
      stageBootstrapping: false,
      thumbnailFreezeUrl: "",
    }, () => {
      wx.nextTick(() => {
        const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
        viewer?.relayoutCanvas();
      });
    });
    this.syncStage();
  },

  handleRetryFurniture(): void {
    const roomId = this.data.activeRoomId;
    if (!this.pageAlive || !roomId || this.data.furnitureLoading) {
      return;
    }
    delete this.furnitureResourceFailures[roomId];
    this.furnitureLoadedRoomId = "";
    const spaces = this.data.spaces.map((space) =>
      space.roomId === roomId ? { ...space, previewLoading: true } : space,
    );
    this.setData({
      active: spaces.find((space) => space.roomId === roomId) ?? this.data.active,
      spaces,
      furnitureErrorText: "",
      furnitureLoading: true,
    });
    this.startFurnitureArtifactProgress(roomId);
    void this.loadPreviewFurniture(roomId, { forceRefresh: true }).then((applied) => {
      if (applied) {
        this.scheduleThumbnailWork(roomId, this.thumbnailGeneration);
      }
    });
  },

  /** 首屏恢复完成后按并发 2 预取其它空间 artifact，不改写当前 Viewer。 */
  scheduleFurniturePrefetch(): void {
    if (!this.pageAlive || !this.pageVisible || !this.data.firstSpaceReady
      || this.data.furnitureLoading || this.data.furnitureErrorText
      || this.data.restoringRenderStates || this.data.layoutFreshnessChecking
      || this.data.layoutFreshnessErrorText
      || this.prefetchPresentationGeneration === this.spacePresentationGeneration) return;
    this.prefetchPresentationGeneration = this.spacePresentationGeneration;
    void this.prefetchRoomFurniture(
      this.data.activeRoomId, this.lifecycleGeneration, this.spacePresentationGeneration,
    );
  },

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
        && this.pageVisible
        && !this.data.furnitureLoading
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
    delete this.furnitureResourceFailures[roomId];
    const modelCount = furniture.filter((item) => Boolean(item.modelUrl)).length;
    const isActiveRoom = roomId === this.data.activeRoomId;
    if (isActiveRoom) {
      this.stopFurnitureArtifactProgress();
      this.setData({ furnitureErrorText: "" });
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
    this.furnitureModelsStartedAt = Date.now();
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
    const roomId = this.furnitureLoadedRoomId;
    const loadKey = this.data.furnitureLoadKey;
    if (!this.pageAlive || !roomId) {
      return;
    }
    this.furnitureLoadTimer = setTimeout(() => {
      this.furnitureLoadTimer = null;
      if (
        !this.pageAlive
        || this.furnitureLoadedRoomId !== roomId
        || this.data.furnitureLoadKey !== loadKey
      ) {
        return;
      }
      this.handleFurnitureResourceFailure(roomId, new Error("模型加载超时，请重试"));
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
    // 独立后台 Viewer 不持有主舞台冻结帧，当前房间完成后立即揭开。
    const clearSwitchFreeze = this.spaceSwitchLoadingRoomId === roomId;
    if (clearSwitchFreeze) {
      this.spaceSwitchLoadingRoomId = "";
    }
    const completedProgress = this.resetFurnitureProgress(100);
    this.recordLoadingPhase("models", this.furnitureModelsStartedAt);
    this.furnitureModelsStartedAt = 0;
    if (!this.data.firstSpaceReady) this.recordLoadingPhase("preview_first_frame", this.previewStartedAt);
    this.setData({
      active,
      firstSpaceReady: true,
      stageBootstrapping: false,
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
    // 资源失败曾禁用渲染入口；真实空房与模型加载完成都要重新计算派生状态。
    this.syncStage();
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
      await viewer.waitSceneReady(roomId, this.data.furnitureLoadKey, FURNITURE_LOAD_TIMEOUT_MS);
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
      if (
        this.furnitureLoadedRoomId === this.data.activeRoomId
        && e.detail.loadKey === this.data.furnitureLoadKey
      ) {
        this.calibrateVisibleRoomCamera();
        this.scheduleThumbnailWork(this.data.activeRoomId, this.thumbnailGeneration);
      }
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
      // 签名 URL 过期或短暂下载失败时刷新一次 artifact。第二次仍失败则展示结构
      // 和明确重试入口，避免把缺失家具当作加载成功。
      this.modelRefreshAttempted[cacheKey] = true;
      this.previewModelsPending = false;
      this.furnitureLoadedRoomId = "";
      this.roomFurnitureCache.invalidate(cacheKey);
      this.stopFurnitureArtifactProgress();
      this.resetFurnitureProgress(this.data.furnitureProgress);
      this.startFurnitureArtifactProgress(roomId);
      void this.loadPreviewFurniture(roomId, { forceRefresh: true });
      return;
    }
    if (e.detail.failed > 0) {
      this.handleFurnitureResourceFailure(roomId, new Error(`${e.detail.failed} 件家具模型加载失败，请重试`));
      return;
    }
    this.calibrateVisibleRoomCamera();
    this.setData({
      furnitureLoaded: e.detail.loaded,
      furnitureTotal: e.detail.total,
    });
    this.completeFurnitureLoad();
    this.scheduleThumbnailWork(roomId, this.thumbnailGeneration);
  },

  calibrateVisibleRoomCamera(): void {
    const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
    const roomId = this.data.activeRoomId;
    this.calibrateDefaultCamera(roomId,
      viewer?.getFurnitureMeasurements?.(roomId, this.data.furnitureLoadKey) ?? null);
  },

  /** 默认机位在真实模型就绪后校准；用户已调整的唯一机位始终优先。 */
  calibrateDefaultCamera(roomId: string, measurements: FurnitureModelMeasurement[] | null): void {
    if (!this.pageAlive || !measurements || measurements.length === 0) return;
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!space) return;
    const measurementKey = JSON.stringify(measurements);
    if (this.sceneCameraDiagnostics[roomId]?.measurementKey === measurementKey) return;
    const camera = roomDefaultRenderCamera(
      space.worldPolygon, space.furniturePoints, space.cameraObstacles, measurements,
    );
    const framing = camera ? defaultCameraFraming(camera, measurements)
      : { acceptable: false, penalty: 3, subjectWidthRatio: 0, centerOffset: 1 };
    const wallCoverage = camera ? foregroundWallCoverage(camera, space.cameraObstacles) : 1;
    const foregroundCoverage = camera
      ? foregroundOcclusionCoverage(camera, measurements, space.cameraObstacles) : 1;
    const subjectVisibility = camera
      ? subjectVisibilityRatio(camera, measurements, space.cameraObstacles) : 0;
    this.sceneCameraDiagnostics[roomId] = {
      measurementKey, measurements, camera, framing, wallCoverage, foregroundCoverage, subjectVisibility,
    };
    if (!camera || !isSpaceCameraSafe(space, camera)) return;
    const previous = selectedCameraForSpace(space, this.cameraByRoom);
    const isActive = this.data.activeRoomId === roomId;
    const canReplaceSelected = !this.userAdjustedCameraRooms[roomId]
      && !(isActive && (this.data.cameraGestureActive || this.data.cameraMoving
        || this.data.renderSubmitting || this.renderOperationActive || space.state === "rendering"));
    const changed = canReplaceSelected && cameraKeyOf(previous) !== cameraKeyOf(camera);
    if (canReplaceSelected) this.cameraByRoom[roomId] = camera;
    const spaces = this.data.spaces.map((item) => item.roomId === roomId
      ? { ...item, initialCamera: camera } : item);
    if (changed) {
      this.thumbnailDirtyRooms[roomId] = true;
      delete this.thumbnailRetryCounts[roomId];
    }
    this.setData({
      spaces,
      ...(isActive ? { active: spaces.find((item) => item.roomId === roomId)! } : {}),
      ...(isActive && canReplaceSelected ? {
        viewerCamera: camera,
        currentViewCameraSafe: true,
        navigationNotice: foregroundCoverage > 0.08 || subjectVisibility < 0.85 || !framing.acceptable
          ? "当前构图受空间或家具限制，可移动位置或调整布局" : "",
      } : {}),
    });
  },

  handleCameraChange(e: WechatMiniprogram.CustomEvent<UserCamera>): void {
    this.clearCameraCompositionAdvice();
    this.setData({ cameraGestureActive: false });
    if (!this.canAdjustCamera()) {
      this.syncStage();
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
      this.setData({ navigationNotice: "当前方向无法渲染，可转向空间内或调整位置" });
      this.syncStage();
      return;
    }
    const changed = cameraKeyOf(this.cameraByRoom[roomId] ?? space.initialCamera) !== cameraKeyOf(e.detail);
    this.cameraByRoom[roomId] = e.detail;
    if (changed) this.userAdjustedCameraRooms[roomId] = true;
    this.setData({ viewerCamera: e.detail, lensPresentation: cameraLensPresentation(e.detail.fovHorizontalDeg), navigationNotice:
      foregroundOcclusionCoverage(e.detail,
        this.sceneCameraDiagnostics[roomId]?.measurements ?? space.furniturePoints,
        space.cameraObstacles) > 0.2
        ? "近处墙体或家具遮挡较多，可移动位置或调整方向" : "" });
    if (changed) {
      this.thumbnailDirtyRooms[roomId] = true;
      delete this.thumbnailRetryCounts[roomId];
    }
    if (!this.data.cameraMoving) {
      this.scheduleCurrentCameraThumbnail();
      this.writeStoredCameras();
      this.scheduleCameraCompositionAdvice();
    }
    this.syncStage();
  },

  // 用户相机按结构/布局版本持久化；结构变化后旧值不会复用。
  writeStoredCameras(): void {
    if (!this.cameraCacheScope) {
      return;
    }
    // 自动机位由当前模型重新计算，不能混入用户缓存，在下次进入时压过模型校准。
    writeStoredCameras(this.cameraCacheScope, Object.fromEntries(
      Object.entries(this.cameraByRoom).filter(([roomId]) => this.userAdjustedCameraRooms[roomId]),
    ));
  },

  /** 当前可见空间稳定后生成唯一当前机位缩略图；保留旧图直到新图完成。 */
  async ensureDefaultThumbnail(roomId: string, generation: number): Promise<void> {
    if (
      !this.pageAlive
      || !roomId
      || this.thumbnailGeneration !== generation
      || this.data.activeRoomId !== roomId
    ) {
      return;
    }
    if (this.data.restoringRenderStates) {
      this.markPendingDefaultThumbnail(roomId);
      return;
    }
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!space?.initialCamera || (space.defaultThumbnailUrl && !this.thumbnailDirtyRooms[roomId])) {
      this.clearPendingDefaultThumbnail(roomId);
      return;
    }
    if ((this.thumbnailRetryCounts[roomId] ?? 0) >= MAX_THUMBNAIL_FAILURES) {
      this.markPendingDefaultThumbnail(roomId);
      return;
    }
    if (
      !this.data.showViewer
      || this.furnitureLoadedRoomId !== roomId
      || this.furnitureResourceFailures[roomId]
    ) {
      this.markPendingDefaultThumbnail(roomId);
      return;
    }
    const loadKey = this.data.furnitureLoadKey;
    const camera = selectedCameraForSpace(space, this.cameraByRoom)!;
    const cameraKey = cameraKeyOf(camera);
    try {
      const thumbnailUrl = await this.thumbnailQueue.enqueue(
        roomId,
        generation,
        () => this.snapshotDefaultView(
          generation,
          camera,
          roomId,
          loadKey,
          "#space-viewer",
        ),
      );
      if (
        !this.pageAlive
        || !thumbnailUrl
        || this.thumbnailGeneration !== generation
        || this.data.activeRoomId !== roomId
      ) {
        return;
      }
      const current = this.data.spaces.find((item) => item.roomId === roomId);
      if (!current || cameraKeyOf(selectedCameraForSpace(current, this.cameraByRoom)) !== cameraKey
        || (current.defaultThumbnailUrl && !this.thumbnailDirtyRooms[roomId])) {
        return;
      }
      this.clearPendingDefaultThumbnail(roomId);
      delete this.thumbnailDirtyRooms[roomId];
      this.setData({
        spaces: this.data.spaces.map((item) =>
          item.roomId === roomId ? { ...item, defaultThumbnailUrl: thumbnailUrl } : item,
        ),
      });
    } catch (error) {
      if (this.pageAlive && this.thumbnailGeneration === generation
        && cameraKeyOf(this.cameraByRoom[roomId] ?? space.initialCamera) === cameraKey) {
        this.recordThumbnailFailure(roomId, error);
      }
    }
  },

  clearPendingDefaultThumbnail(roomId: string): void {
    const next = { ...this.pendingDefaultThumbnails };
    delete next[roomId];
    this.pendingDefaultThumbnails = next;
    // 导出完成不代表图片可显示；失败次数由当前图片的 bindload 成功后清除。
  },

  markPendingDefaultThumbnail(roomId: string): void {
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!space?.initialCamera || (space.defaultThumbnailUrl && !this.thumbnailDirtyRooms[roomId])) {
      return;
    }
    this.pendingDefaultThumbnails[roomId] = true;
  },

  recordThumbnailFailure(roomId: string, error: unknown): void {
    this.markPendingDefaultThumbnail(roomId);
    this.thumbnailRetryCounts[roomId] = (this.thumbnailRetryCounts[roomId] ?? 0) + 1;
    console.warn(`[render-space] 默认视角缩略图生成失败: ${roomId}`, error);
  },

  /** 所有可恢复入口汇入同一个调度点，并始终沿用调用时的代次。 */
  scheduleThumbnailWork(roomId: string, generation: number): void {
    if (
      !this.pageAlive
      || !this.pageVisible
      || !roomId
      || this.thumbnailGeneration !== generation
      || this.data.activeRoomId !== roomId
      || this.data.restoringRenderStates
      || this.data.layoutFreshnessChecking
      || this.data.furnitureLoading
      || this.previewModelsPending
      || Boolean(this.data.furnitureErrorText)
      || this.data.cameraGestureActive
      || this.data.cameraMoving
      || this.cameraThumbnailTimer !== null
    ) {
      return;
    }
    this.markPendingDefaultThumbnail(roomId);
    void this.ensureDefaultThumbnail(roomId, generation).then(() => {
      if (
        this.pageAlive
        && this.thumbnailGeneration === generation
        && this.data.activeRoomId === roomId
      ) {
        void this.runThumbnailWarmup(roomId, generation);
      }
    });
  },

  flushPendingDefaultThumbnail(roomId: string): void {
    if (this.pendingDefaultThumbnails[roomId]) {
      this.scheduleThumbnailWork(roomId, this.thumbnailGeneration);
    }
  },

  /** 后台补图使用独立 Viewer，不再冻结或改写当前空间的主画布。 */
  async runThumbnailWarmup(anchorRoomId: string, generation: number): Promise<void> {
    if (
      !this.pageAlive
      || !shouldContinueThumbnailWarmup({
        warmupGeneration: generation,
        currentGeneration: this.thumbnailGeneration,
      })
      || this.data.activeRoomId !== anchorRoomId
      || this.data.thumbnailWarmupActive
      || this.data.restoringRenderStates
      || !this.structure
    ) {
      return;
    }
    const pending = this.data.spaces
      .filter((space) =>
        Boolean(space.initialCamera)
        && (!space.defaultThumbnailUrl || this.thumbnailDirtyRooms[space.roomId])
        && !this.furnitureResourceFailures[space.roomId]
        && (!spaceStripDisplayUrl(space) || this.thumbnailDisplayFailures[space.roomId] || this.thumbnailDirtyRooms[space.roomId]),
      )
      .map((space) => space.roomId)
      .filter((roomId) => (this.thumbnailRetryCounts[roomId] ?? 0) < MAX_THUMBNAIL_FAILURES);
    if (pending.length === 0) {
      return;
    }
    // 在第一次 await 前取得唯一所有权，避免两个补图任务同时创建隐藏 Viewer。
    this.setData({ thumbnailWarmupActive: true });
    try {
      for (const roomId of pending) {
        if (!canMutateWarmupViewerState({
          thumbnailWarmupActive: this.data.thumbnailWarmupActive,
          warmupGeneration: generation,
          thumbnailGeneration: this.thumbnailGeneration,
        })) {
          break;
        }
        await this.captureWarmupThumbnail(roomId, generation);
      }
    } finally {
      if (
        this.pageAlive
        && canMutateWarmupViewerState({
          thumbnailWarmupActive: this.data.thumbnailWarmupActive,
          warmupGeneration: generation,
          thumbnailGeneration: this.thumbnailGeneration,
        })
      ) {
        this.setData({
          thumbnailWarmupActive: false,
          thumbnailSceneData: null,
          thumbnailFurniture: [],
          thumbnailCamera: null,
          thumbnailRoomId: "",
        });
      }
    }
  },

  async captureWarmupThumbnail(roomId: string, generation: number): Promise<void> {
    const canContinue = (): boolean => this.pageAlive && canMutateWarmupViewerState({
      thumbnailWarmupActive: this.data.thumbnailWarmupActive,
      warmupGeneration: generation,
      thumbnailGeneration: this.thumbnailGeneration,
    });
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (
      !canContinue()
      || !space?.initialCamera
      || (this.thumbnailRetryCounts[roomId] ?? 0) >= MAX_THUMBNAIL_FAILURES
      || (space.defaultThumbnailUrl && !this.thumbnailDirtyRooms[roomId])
      || (spaceStripDisplayUrl(space) && !this.thumbnailDisplayFailures[roomId] && !this.thumbnailDirtyRooms[roomId])
      || !this.structure
    ) {
      return;
    }
    let camera = selectedCameraForSpace(space, this.cameraByRoom)!;
    let cameraKey = cameraKeyOf(camera);
    try {
      const furniture = await withTimeout(
        this.resolveRoomFurniture(roomId),
        FURNITURE_RESOURCE_TIMEOUT_MS,
        "后台家具资源加载超时",
      );
      if (!canContinue()) {
        return;
      }
      const loadKey = this.nextFurnitureLoadKey();
      this.setData({
        thumbnailSceneData: toThreeSceneData(this.structure, roomId),
        thumbnailFurniture: furniture,
        thumbnailFurnitureLoadKey: loadKey,
        thumbnailCamera: camera,
        thumbnailRoomId: roomId,
      });
      const viewer = await this.waitForSnapshotViewer(generation, roomId, loadKey, "#thumbnail-viewer");
      if (!viewer || !canContinue()) return;
      this.calibrateDefaultCamera(roomId, viewer.getFurnitureMeasurements?.(roomId, loadKey) ?? null);
      const calibratedSpace = this.data.spaces.find((item) => item.roomId === roomId)!;
      camera = selectedCameraForSpace(calibratedSpace, this.cameraByRoom)!;
      cameraKey = cameraKeyOf(camera);
      this.setData({ thumbnailCamera: camera });
      const thumbnailUrl = await this.thumbnailQueue.enqueue(
        roomId,
        generation,
        () => this.snapshotDefaultView(
          generation,
          camera,
          roomId,
          loadKey,
          "#thumbnail-viewer",
        ),
      );
      if (!canContinue() || !thumbnailUrl) {
        return;
      }
      const current = this.data.spaces.find((item) => item.roomId === roomId);
      if (!current || cameraKeyOf(selectedCameraForSpace(current, this.cameraByRoom)) !== cameraKey
        || (current.defaultThumbnailUrl && !this.thumbnailDirtyRooms[roomId])) {
        return;
      }
      this.clearPendingDefaultThumbnail(roomId);
      delete this.thumbnailDirtyRooms[roomId];
      this.setData({
        spaces: this.data.spaces.map((item) =>
          item.roomId === roomId ? { ...item, defaultThumbnailUrl: thumbnailUrl } : item,
        ),
      });
    } catch (error) {
      if (canContinue()) {
        this.recordThumbnailFailure(roomId, error);
      }
    }
  },

  async snapshotDefaultView(
    generation: number,
    camera: UserCamera,
    roomId?: string,
    furnitureLoadKey?: number,
    selector = "#space-viewer",
  ): Promise<string> {
    const targetRoomId = roomId ?? this.data.activeRoomId;
    const targetLoadKey = furnitureLoadKey ?? this.data.furnitureLoadKey;
    const viewer = await this.waitForSnapshotViewer(generation, targetRoomId, targetLoadKey, selector);
    if (!viewer) return "";
    try {
      return await withTimeout(
        viewer.snapshotView(camera, targetRoomId, targetLoadKey),
        THUMBNAIL_SNAPSHOT_TIMEOUT_MS,
        "3D 默认机位缩略图导出超时",
      );
    } catch (error) {
      viewer.cancelSnapshot();
      throw error;
    }
  },

  async waitForSnapshotViewer(
    generation: number, targetRoomId: string, targetLoadKey: number, selector: string,
  ): Promise<SnapshotViewerInstance | null> {
    const notReadyError = new Error("3D 缩略图组件未就绪");
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (!this.pageAlive || this.thumbnailGeneration !== generation) {
        return null;
      }
      const viewer = this.selectComponent(selector) as unknown as SnapshotViewerInstance | null;
      if (!viewer) {
        await new Promise<void>((resolve) => setTimeout(resolve, 80));
        continue;
      }
      const ready = await viewer.waitSceneReady(
        targetRoomId,
        targetLoadKey,
        FURNITURE_LOAD_TIMEOUT_MS,
      );
      if (!ready) {
        throw new Error("目标空间首帧未在时限内完成");
      }
      if (!this.pageAlive || this.thumbnailGeneration !== generation) {
        viewer.cancelSnapshot();
        return null;
      }
      return viewer;
    }
    throw notReadyError;
  },

  handleThumbnailImageError(e: {
    currentTarget: { dataset: { imageUrl?: string; roomId?: string } };
  }): void {
    const roomId = String(e.currentTarget.dataset.roomId ?? "");
    const imageUrl = String(e.currentTarget.dataset.imageUrl ?? "");
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!space || spaceStripDisplayUrl(space) !== imageUrl) {
      return;
    }
    if (space.defaultThumbnailUrl === imageUrl) {
      this.setData({
        spaces: this.data.spaces.map((item) =>
          item.roomId === roomId ? { ...item, defaultThumbnailUrl: "" } : item,
        ),
      });
    }
    this.thumbnailDisplayFailures[roomId] = true;
    this.thumbnailRetryCounts[roomId] = (this.thumbnailRetryCounts[roomId] ?? 0) + 1;
    this.markPendingDefaultThumbnail(roomId);
    this.scheduleThumbnailWork(this.data.activeRoomId, this.thumbnailGeneration);
  },

  handleThumbnailImageLoad(e: {
    currentTarget: { dataset: { imageUrl?: string; roomId?: string } };
  }): void {
    const roomId = String(e.currentTarget.dataset.roomId ?? "");
    const imageUrl = String(e.currentTarget.dataset.imageUrl ?? "");
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!space || !imageUrl || spaceStripDisplayUrl(space) !== imageUrl) {
      return;
    }
    delete this.thumbnailDisplayFailures[roomId];
    // 回退效果图可显示，不代表新生成的缩略图已恢复，不能因此重开自动补图预算。
    if (space.defaultThumbnailUrl === imageUrl) {
      delete this.thumbnailRetryCounts[roomId];
    }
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
    this.stopCameraMove();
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

  handleSelectThreeDMode(
    e: WechatMiniprogram.TouchEvent | WechatMiniprogram.CustomEvent<{ mode?: string }>,
  ): void {
    const mode = String(
      (e.detail as { mode?: string })?.mode
      ?? (e.currentTarget.dataset as { mode?: string }).mode ?? "",
    ) as ThreeDViewMode;
    if (mode !== "interior" && mode !== "roomOverview") {
      return;
    }
    void this.selectThreeDViewMode(mode);
  },

  async selectThreeDViewMode(mode: ThreeDViewMode): Promise<void> {
    this.stopCameraMove();
    this.setData({ cameraGestureActive: false });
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
    wx.nextTick(() => {
      if (!this.pageAlive) return;
      const viewer = this.selectComponent("#space-viewer") as unknown as SnapshotViewerInstance | null;
      viewer?.relayoutCanvas();
    });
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
    if (this.data.cameraMoving || this.data.cameraGestureActive || this.data.furnitureLoading || this.previewModelsPending) return;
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
    if (this.restoreUncertainRoomIds[this.data.activeRoomId]) {
      wx.showToast({ title: "请先重新同步任务状态", icon: "none" });
      return;
    }
    if (this.data.furnitureErrorText) {
      wx.showToast({ title: "请先重新加载家具资源", icon: "none" });
      this.handleRetryFurniture();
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
    this.clearCameraThumbnailTimer();
    this.abortThumbnailWorkOnRoomChange();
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
        if (error instanceof RenderLayoutReconfirmationRequired) {
          this.setData({ layoutFreshnessErrorText: error.message });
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
      this.syncStage();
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
        this.scheduleThumbnailWork(this.data.activeRoomId, this.thumbnailGeneration);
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
    const activeRestoreUncertain = Boolean(
      active && this.restoreUncertainRoomIds[active.roomId],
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
    const showViewer = Boolean(
      this.data.sceneData
      && active
      && activeThreeDCameraAvailable
      && !showImage
      && !isRendering,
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
      cameraInteractionEnabled: Boolean(showViewer && !this.data.loading
        && !this.data.furnitureLoading && !this.previewModelsPending
        && !this.data.thumbnailFreezeUrl && !this.data.furnitureErrorText
        && !this.data.stageBootstrapping
        && !this.data.renderSubmitting && !this.renderOperationActive),
      showImage,
      ...((showImage || isRendering) ? { stageBootstrapping: false } : {}),
      showEmptyStage,
      canShowResult,
      viewerEyeHeightMm: selectedCamera
        ? userCameraEyeHeightMm(selectedCamera)
        : DEFAULT_USER_CAMERA_EYE_HEIGHT_MM,
      viewerTargetHeightMm: selectedCamera
        ? userCameraTargetHeightMm(selectedCamera)
        : DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM,
      renderDisabled:
        this.data.cameraMoving || this.data.cameraGestureActive
        || this.data.furnitureLoading || this.previewModelsPending
        || this.data.stageBootstrapping
        || this.data.layoutFreshnessChecking
        || Boolean(this.data.layoutFreshnessErrorText)
        || this.data.restoringRenderStates
        || activeRestoreUncertain
        || Boolean(this.data.furnitureErrorText)
        || this.data.renderSubmitting
        || !active
        || !hasSafeCamera
        || this.data.threeDViewMode === "roomOverview"
        || Boolean(renderingSpace)
        || this.data.activeSummaryJobIds.length > 0
        || quotaBlocksNewJob
        || quotaUnavailableBlocksNewJob,
      renderButtonText:
        this.data.cameraGestureActive || this.data.cameraMoving
          ? "调整视角中…"
          : this.data.furnitureLoading || this.previewModelsPending
          ? "正在加载空间…"
          : this.data.layoutFreshnessChecking
          ? "正在校验最新布局…"
          : this.data.layoutFreshnessErrorText
          ? "请先校验最新布局"
          : this.data.stageBootstrapping || this.data.restoringRenderStates
          ? "同步任务中…"
          : activeRestoreUncertain
          ? "请先同步任务"
          : this.data.furnitureErrorText
          ? "请先加载家具"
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
          ? `渲染中：「${renderingSpace.label}」`
          : this.data.activeSummaryJobIds.length > 0
          ? "请等已有渲染任务完成"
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
    if (!this.data.cameraInteractionEnabled && (this.joystickSession || this.cameraMoveSession || this.data.lensPanelOpen)) {
      this.stopCameraMove();
    }
    this.scheduleFurniturePrefetch();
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
