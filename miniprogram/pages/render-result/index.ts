import type { RenderJob } from "../../models/render";
import { getResultStatusCopy } from "../../models/render";
import { env } from "../../config/env";
import {
  ApiError,
  createIdempotencyKey,
  createPlanRenderJob,
  getApiErrorCode,
  getErrorMessage,
  getLatestRenderJob,
  getRenderJob,
  getRenderSpaceTaskSummary,
  getSelectedPlan,
  getSelectedStyleTemplate,
  getSession,
  previewPlanRenderCameras,
  retryRenderScene,
  saveLatestRenderJob,
} from "../../services/api";
import { planStorage } from "../../services/plan-document/local";
import type { Document } from "../../services/plan-document/model";
import type { PlanRenderCamera } from "../../services/api";
import { formatArea, toJobRooms } from "./job-rooms";
import type { PlanRoomTask, PointSafeCheck, RoomView } from "./plan-rooms";
import {
  adjustCameraView,
  cameraMatches,
  camerasEqual,
  estimateProgress,
  moveCameraPosition,
  planRoomView,
  planRooms,
  planTaskState,
  planTasksFromJobs,
  sanitizeDocumentForRender,
} from "./plan-rooms";
// 仅类型引用：缩略图与实时 3D 预览渲染器在设计分包内，运行时经 require.async 按需加载。
import type { RoomCameraPreviewer, RoomThumbnailRenderer } from "../../pkg-design/lib/plan-editor/view3d/thumbnails";
import { loadThumbnailModule, type ThumbnailModule } from "./thumbnail-loader";

// 严格只保留 PlanRenderCamera 协议定义的 5 个字段，避免后端 additionalProperties: false 校验失败。
const cloneCamera = (camera: PlanRenderCamera): PlanRenderCamera => ({
  eye: { x: camera.eye.x, y: camera.eye.y },
  target: { x: camera.target.x, y: camera.target.y },
  eye_height_mm: camera.eye_height_mm,
  target_height_mm: camera.target_height_mm,
  fov_horizontal_deg: camera.fov_horizontal_deg,
});

const touchDistance = (touches: { clientX: number; clientY: number }[]): number =>
  Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

Page({
  data: {
    activeRoom: null as RoomView | null,
    areaText: "--",
    counterText: "",
    currentIndex: 0,
    errorMessage: "",
    // image：效果图；floorplan：我的户型图；live3d：可直接拖动调节的实时 3D 视角；placeholder：未出图占位或生成中进度。
    heroMode: "placeholder" as "image" | "floorplan" | "live3d" | "placeholder",
    live3dActive: false,
    cameraMode: "rotate" as "rotate" | "move",
    liveFovText: "",
    heroThumb: "",
    // 方案模式：当前房间的视角缩略图仍在绘制（机位未取回或截图未完成），显示加载效果代替静态占位。
    heroLoading: false,
    floorplanUrl: "",
    // 方案模式：当前房间正在生成时显示进度（按等待时间估算）。
    rendering: false,
    renderPercent: 0,
    renderStage: "",
    // 方案模式底部栏：已自定义视角标记、已出图房间是否支持切回 3D 换视角、右侧渲染按钮文案。
    hasCustomCamera: false,
    canToggleLive3d: false,
    renderAction: "",
    isFavorited: false,
    job: null as RenderJob | null,
    jobId: "",
    // job：查看已有渲染任务；plan：从风格页进入，按本机方案的房间逐个生成。
    mode: "job" as "job" | "plan",
    planName: "",
    styleName: "",
    // 方案模式：提交请求进行中，防止连点重复扣额。
    generating: false,
    loading: false,
    placeholderSub: "效果图生成后将在此展示",
    placeholderTitle: "效果图准备中",
    navPaddingRight: 16,
    rooms: [] as RoomView[],
    showFloorplan: false,
    statusBarHeight: 44,
  },

  planDocument: null as Document | null,
  planTasks: {} as Record<string, PlanRoomTask>,
  planTimer: null as number | null,
  planPollInFlight: false,
  pageVisible: false,
  // 方案模式视角缩略图：房间 ID → 本地图片；渲染器在页面卸载时释放。
  planThumbs: {} as Record<string, string>,
  thumbRenderer: null as RoomThumbnailRenderer | null,
  thumbRun: 0,
  unloaded: false,
  thumbModule: null as Promise<ThumbnailModule | null> | null,
  // 户型图：房间 ID → 本地图片（高亮该房间）；生成中的房间 ID → 进度起点。
  floorplans: {} as Record<string, string>,
  floorplanPending: "",
  progressStart: {} as Record<string, number>,
  progressTimer: null as number | null,
  // 每个空间的默认推荐机位（服务端单视角返回）与用户自定义机位。
  defaultCameras: {} as Record<string, PlanRenderCamera>,
  customCameras: {} as Record<string, PlanRenderCamera>,
  thumbCapturing: {} as Record<string, boolean>,
  // 用户手动切到 3D 调视角的已出图房间；未切时已出图房间默认显示效果图。
  pickedAngle: {} as Record<string, boolean>,
  // 服务端取不到机位的房间 → 错误码（如 no_safe_camera），用于提示原因并隐藏渲染按钮。
  cameraErrors: {} as Record<string, string>,
  // 机位预览请求已结束（成功或失败）；之前所有房间都视为视角加载中。
  camerasLoaded: false,
  // 截图失败或渲染器不可用的房间，不再显示加载中。
  thumbFailed: {} as Record<string, boolean>,
  // 主视图实时 3D 预览器（直接在默认视角页拖动调节）。
  livePreviewer: null as RoomCameraPreviewer | null,
  liveMounting: false,
  live3dUnsupported: false,
  liveDrag: null as { x: number; y: number; pinchDist: number } | null,
  dirtyThumbRoomId: "",
  safePointCheckers: {} as Record<string, PointSafeCheck>,
  loadedThumbModule: null as ThumbnailModule | null,

  onShow() {
    this.pageVisible = true;
    this.syncPlanPolling();
    this.syncProgress();
  },

  onHide() {
    this.pageVisible = false;
    this.stopPlanPolling();
    this.stopProgress();
  },

  onUnload() {
    this.pageVisible = false;
    this.unloaded = true;
    this.stopPlanPolling();
    this.stopProgress();
    this.thumbRun += 1;
    this.disposeLivePreviewer();
    this.thumbRenderer?.dispose();
    this.thumbRenderer = null;
  },

  onLoad(options: Record<string, string | undefined>) {
    // 原地修改的缓存对象每个页面实例单独创建，避免多次进入结果页时串用。
    this.planThumbs = {};
    this.floorplans = {};
    this.progressStart = {};
    this.defaultCameras = {};
    this.customCameras = {};
    this.thumbCapturing = {};
    this.pickedAngle = {};
    this.cameraErrors = {};
    this.camerasLoaded = false;
    this.thumbFailed = {};
    this.livePreviewer = null;
    this.liveMounting = false;
    this.live3dUnsupported = false;
    this.liveDrag = null;
    this.dirtyThumbRoomId = "";
    this.safePointCheckers = {};
    this.loadedThumbModule = null;
    const { statusBarHeight, windowWidth } = wx.getWindowInfo();
    const menu = wx.getMenuButtonBoundingClientRect();
    this.setData({
      navPaddingRight: windowWidth - menu.left + 16,
      statusBarHeight,
    });

    if (options.mode === "plan") {
      this.setData({ mode: "plan" });
      this.loadPlanRooms();
      return;
    }

    const latestJob = getLatestRenderJob();
    const jobId = options.jobId ? decodeURIComponent(options.jobId) : latestJob?.id ?? "";

    if (!jobId) {
      this.setData({ errorMessage: "暂时无法找到渲染任务" });
      return;
    }

    this.setData({ jobId });

    if (latestJob?.id === jobId) {
      this.renderJob(latestJob);
    }

    void this.loadJob();
  },

  async onPullDownRefresh() {
    try {
      if (this.data.mode === "plan") {
        this.loadPlanRooms();
        return;
      }
      await this.loadJob();
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  handleBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: "/pages/home/index" });
    }
  },

  handlePrev() {
    const total = this.data.rooms.length;
    if (total < 2) {
      return;
    }
    const next = (this.data.currentIndex - 1 + total) % total;
    this.applyIndex(next);
  },

  handleNext() {
    const total = this.data.rooms.length;
    if (total < 2) {
      return;
    }
    const next = (this.data.currentIndex + 1) % total;
    this.applyIndex(next);
  },

  handleSelectIndex(event: WechatMiniprogram.TouchEvent) {
    const index = Number(event.currentTarget.dataset.index ?? -1);
    if (Number.isNaN(index) || index < 0 || index >= this.data.rooms.length) {
      return;
    }
    this.applyIndex(index);
  },

  handleToggleFloorplan() {
    const showFloorplan = !this.data.showFloorplan;
    this.setData({ showFloorplan });
    this.refreshHero(this.data.currentIndex, showFloorplan);
  },

  handleToggleFavorite() {
    const isFavorited = !this.data.isFavorited;
    this.setData({ isFavorited });
    wx.showToast({
      title: isFavorited ? "已收藏" : "已取消收藏",
      icon: "none",
    });
  },

  async handleSaveImage() {
    const imageUrl = this.data.activeRoom?.imageUrl;
    if (!imageUrl) {
      wx.showToast({ title: "暂无可保存的效果图", icon: "none" });
      return;
    }

    wx.showLoading({ title: "保存中..." });

    try {
      const downloadRes = await new Promise<{ tempFilePath: string }>((resolve, reject) => {
        wx.downloadFile({ url: imageUrl, success: resolve, fail: reject });
      });

      await new Promise<void>((resolve, reject) => {
        wx.saveImageToPhotosAlbum({
          filePath: downloadRes.tempFilePath,
          success: () => resolve(),
          fail: reject,
        });
      });

      wx.hideLoading();
      wx.showToast({ title: "已保存到相册", icon: "success" });
    } catch {
      wx.hideLoading();
      wx.showToast({ title: "保存失败，请检查相册权限", icon: "none" });
    }
  },

  // 方案模式：房间来自本机保存的户型方案，再按服务端记录恢复各房间最近一次生成。
  loadPlanRooms() {
    const plan = getSelectedPlan();
    const owner = getSession()?.user_id;
    const record = plan && owner ? planStorage(owner, plan.plan_id).read() : null;
    if (!plan || !record) {
      this.setData({ errorMessage: "本机没有该户型的布局，请返回户型编辑器" });
      return;
    }
    this.planDocument = record.document;
    this.setData({
      areaText: formatArea(plan.area_square_meters ?? 0),
      errorMessage: "",
      planName: plan.name ?? "",
      styleName: getSelectedStyleTemplate()?.name ?? "",
    });
    this.renderPlanRooms();
    void this.restorePlanTasks();
    void this.loadPlanThumbnails();
  },

  renderPlanRooms() {
    const document = this.planDocument;
    if (!document) return;
    const allRooms = planRooms(document);
    // 自动过滤掉后端判定 no_safe_camera 且无历史任务的不可渲染小空间；若全部不可渲染则保留以便提示原因。
    const visible = this.camerasLoaded
      ? allRooms.filter(room => !(this.cameraErrors[room.id] === "no_safe_camera" && !this.planTasks[room.id]))
      : allRooms;
    const targetRooms = visible.length > 0 ? visible : allRooms;
    const prevId = this.data.activeRoom?.id;
    const rooms = targetRooms.map(room => {
      const view = planRoomView(room.id, room.name, this.planTasks[room.id], this.planThumbs[room.id]);
      return { ...view, thumbLoading: !view.thumbUrl && this.viewPending(room.id) };
    });
    const keptIdx = prevId ? rooms.findIndex(r => r.id === prevId) : -1;
    const nextIdx = keptIdx >= 0 ? keptIdx : Math.min(this.data.currentIndex, Math.max(rooms.length - 1, 0));
    this.setData({ rooms });
    this.applyIndex(nextIdx);
  },

  /** 单张房间缩略图到达或失败时做局部更新，避免触发整页 rooms 数组全量重算。 */
  patchRoomThumb(roomId: string, thumbUrl: string, thumbLoading: boolean) {
    const idx = this.data.rooms.findIndex(r => r.id === roomId);
    if (idx < 0) return;
    const updated = { ...this.data.rooms[idx], thumbUrl, thumbLoading };
    this.data.rooms[idx] = updated;
    const patch: Record<string, unknown> = {
      [`rooms[${idx}].thumbUrl`]: thumbUrl,
      [`rooms[${idx}].thumbLoading`]: thumbLoading,
    };
    if (idx === this.data.currentIndex) {
      patch.activeRoom = updated;
      if (this.data.heroMode === "placeholder" && !this.data.showFloorplan) {
        patch.heroThumb = thumbUrl;
        patch.heroLoading = !thumbUrl && thumbLoading;
      }
    }
    this.setData(patch);
  },

  async restorePlanTasks() {
    const document = this.planDocument;
    const style = getSelectedStyleTemplate();
    if (!document || !style) return;
    try {
      const summary = await getRenderSpaceTaskSummary(document.source.structureSnapshotId, style.id);
      this.planTasks = planTasksFromJobs(summary.jobs ?? []);
      this.renderPlanRooms();
      this.syncPlanPolling();
    } catch {
      // 恢复历史结果是非阻断兜底；房间仍可直接生成。
    }
  },

  // 默认只向服务端申请 1 个推荐机位：当前房间直接在主画布展示可交互 3D 视角，
  // 同时后台逐房间截取单张缩略图供底部空间栏与生成中占位使用。
  async loadPlanThumbnails() {
    const document = this.planDocument;
    if (!document) return;
    const run = ++this.thumbRun;
    const rooms = planRooms(document);
    try {
      const preview = await previewPlanRenderCameras({
        plan_id: document.source.kujialePlanId,
        document,
        room_ids: rooms.map(room => room.id),
        candidate_count: 1,
      });
      const defaults: Record<string, PlanRenderCamera> = {};
      const errors: Record<string, string> = {};
      for (const item of preview.cameras ?? []) {
        const camera = item.camera ?? item.candidates?.[0];
        if (camera) defaults[item.room_id] = camera;
        else if (item.error_code) errors[item.room_id] = item.error_code;
      }
      this.defaultCameras = defaults;
      this.cameraErrors = errors;
      this.safePointCheckers = {};
      this.thumbCapturing = {};
      this.thumbFailed = {};
      this.camerasLoaded = true;
    } catch {
      // 取不到机位时结束加载效果，回到文字占位。
      if (run === this.thumbRun) { this.camerasLoaded = true; this.renderPlanRooms(); }
      return;
    }
    if (run !== this.thumbRun || this.planDocument !== document) return;
    this.renderPlanRooms();
    // 当前查看的房间优先截图，其余房间后台依次补齐。
    const current = this.data.rooms[this.data.currentIndex]?.id;
    const ordered = [...rooms].sort((a, b) => Number(b.id === current) - Number(a.id === current));
    for (const room of ordered) {
      if (run !== this.thumbRun) return;
      await this.captureRoomThumb(room.id);
    }
  },

  activeCameraFor(roomId: string): PlanRenderCamera | undefined {
    return this.customCameras[roomId] ?? this.defaultCameras[roomId];
  },

  // 绘制某房间当前生效机位（默认或自定义）的缩略图并缓存。
  async captureRoomThumb(roomId: string, force = false): Promise<string> {
    const document = this.planDocument;
    const camera = this.activeCameraFor(roomId);
    const cached = this.planThumbs[roomId];
    if ((!force && cached) || !document || !camera) return cached ?? "";
    if (this.thumbCapturing[roomId] && !force) return "";
    this.thumbCapturing[roomId] = true;
    const renderer = await this.ensureThumbRenderer();
    if (!renderer) {
      delete this.thumbCapturing[roomId];
      this.markThumbFailed(roomId);
      return "";
    }
    try {
      const url = await renderer.capture(document, camera, document.rooms[roomId]?.floorElevation ?? 0);
      delete this.thumbCapturing[roomId];
      if (this.planDocument !== document || this.activeCameraFor(roomId) !== camera) return "";
      delete this.thumbFailed[roomId];
      this.planThumbs = { ...this.planThumbs, [roomId]: url };
      this.patchRoomThumb(roomId, url, false);
      return url;
    } catch {
      delete this.thumbCapturing[roomId];
      this.markThumbFailed(roomId);
      return "";
    }
  },

  markThumbFailed(roomId: string) {
    this.thumbFailed[roomId] = true;
    if (this.unloaded) return;
    this.patchRoomThumb(roomId, "", false);
  },

  /** 房间当前视角的缩略图是否仍在路上：机位未取回，或有机位但截图既未完成也未失败。 */
  viewPending(roomId: string): boolean {
    if (this.data.mode !== "plan") return false;
    if (!this.camerasLoaded) return true;
    if (this.cameraErrors[roomId] || !this.activeCameraFor(roomId)) return false;
    return !this.planThumbs[roomId] && !this.thumbFailed[roomId];
  },

  refreshRoomControls() {
    const room = this.data.activeRoom;
    const inPlanHero = this.data.mode === "plan" && !this.data.showFloorplan && !!room;
    const camera = room ? this.activeCameraFor(room.id) : undefined;
    const canToggleLive3d = inPlanHero && !this.data.generating && Boolean(room.isReady) && Boolean(camera)
      && !this.live3dUnsupported;
    this.setData({
      canToggleLive3d,
      hasCustomCamera: Boolean(room && this.customCameras[room.id]),
      liveFovText: camera ? `${Math.round(camera.fov_horizontal_deg)}°` : "",
      renderAction: inPlanHero ? this.renderActionFor(room) : "",
    });
  },

  // 右下角按钮：未生成「渲染」；失败同视角「重试」、换了视角「重新渲染」；已出图「重新渲染」；生成中不显示。
  renderActionFor(room: RoomView): string {
    if (this.data.generating) return "提交中…";
    if (room.planState === "idle" && this.cameraErrors[room.id]) return "";
    if (room.planState === "running") return "";
    if (room.planState === "failed") return this.sameTaskAngle(room.id) ? "重试" : "重新渲染";
    if (room.planState === "ready") return "重新渲染";
    return "渲染";
  },

  /** 当前生效视角与最近任务所用机位是否相同（决定能否走沿用原机位的免费重试）。 */
  sameTaskAngle(roomId: string): boolean {
    const params = this.planTasks[roomId]?.scene.camera_params as { selection_mode?: string } | null | undefined;
    const custom = this.customCameras[roomId];
    if (!params) return !custom;
    if (custom) return params.selection_mode === "user" && cameraMatches(params, custom);
    if (params.selection_mode !== "user") return true;
    const def = this.defaultCameras[roomId];
    return Boolean(def && cameraMatches(params, def));
  },

  /** 用户调整过的自定义机位作为建单机位；未调整时返回 undefined，由服务端自动取景。 */
  chosenCamera(roomId: string): PlanRenderCamera | undefined {
    return this.customCameras[roomId];
  },

  // ── 主视图实时 3D 视角直接调节 ──

  ensureLivePreviewer() {
    if (this.livePreviewer) {
      this.renderLiveFrame();
      return;
    }
    if (this.liveMounting || this.live3dUnsupported) return;
    this.liveMounting = true;
    const mount = () => { void this.mountLivePreviewer(); };
    if (typeof wx.nextTick === "function") wx.nextTick(mount);
    else setTimeout(mount, 0);
  },

  async mountLivePreviewer() {
    try {
      if (!this.data.live3dActive || this.unloaded) return;
      const module = await this.loadThumbModule();
      this.loadedThumbModule = module;
      if (!module?.RoomCameraPreviewer) {
        this.live3dUnsupported = true;
        if (!this.unloaded) this.refreshHero(this.data.currentIndex, this.data.showFloorplan);
        return;
      }
      const canvas = await this.canvasNode("#view3d");
      if (!this.data.live3dActive || this.unloaded || !canvas) return;
      this.disposeLivePreviewer();
      this.livePreviewer = new module.RoomCameraPreviewer(
        canvas.node,
        canvas.width,
        canvas.height,
        Math.min(2, wx.getWindowInfo().pixelRatio || 1),
      );
      this.renderLiveFrame();
    } catch {
      this.live3dUnsupported = true;
      this.disposeLivePreviewer();
      if (!this.unloaded) this.refreshHero(this.data.currentIndex, this.data.showFloorplan);
    } finally {
      this.liveMounting = false;
    }
  },

  renderLiveFrame() {
    const document = this.planDocument;
    const room = this.data.activeRoom;
    const camera = room ? this.activeCameraFor(room.id) : undefined;
    if (!document || !room || !camera || !this.data.live3dActive) return;
    const elevation = document.rooms[room.id]?.floorElevation ?? 0;
    try {
      this.livePreviewer?.render(document, camera, elevation);
    } catch {
      // 忽略单帧绘制异常，保留机位参数。
    }
    const fovText = `${Math.round(camera.fov_horizontal_deg)}°`;
    const hasCustom = Boolean(this.customCameras[room.id]);
    const patch: Record<string, unknown> = {};
    if (fovText !== this.data.liveFovText) patch.liveFovText = fovText;
    if (hasCustom !== this.data.hasCustomCamera) patch.hasCustomCamera = hasCustom;
    if (Object.keys(patch).length) this.setData(patch);
  },

  applyRoomCamera(roomId: string, next: PlanRenderCamera, syncThumbNow = false) {
    const def = this.defaultCameras[roomId];
    if (def && camerasEqual(next, def)) {
      delete this.customCameras[roomId];
    } else {
      this.customCameras[roomId] = cloneCamera(next);
    }
    this.dirtyThumbRoomId = roomId;
    this.renderLiveFrame();
    this.refreshRoomControls();
    if (syncThumbNow) this.flushDirtyThumb(roomId);
  },

  flushDirtyThumb(roomId: string) {
    if (!roomId || this.dirtyThumbRoomId !== roomId) return;
    this.dirtyThumbRoomId = "";
    delete this.planThumbs[roomId];
    delete this.thumbFailed[roomId];
    void this.captureRoomThumb(roomId, true);
  },

  handleViewTouchStart(event: WechatMiniprogram.TouchEvent) {
    const room = this.data.activeRoom;
    if (!this.data.live3dActive || !room || !this.activeCameraFor(room.id) || this.data.generating) return;
    const touches = event.touches ?? [];
    if (touches.length >= 2) {
      this.liveDrag = { x: 0, y: 0, pinchDist: touchDistance(touches) };
    } else if (touches.length === 1) {
      this.liveDrag = { x: touches[0].clientX, y: touches[0].clientY, pinchDist: 0 };
    }
  },

  handleViewTouchMove(event: WechatMiniprogram.TouchEvent) {
    const room = this.data.activeRoom;
    const current = room ? this.activeCameraFor(room.id) : undefined;
    if (!this.data.live3dActive || !room || !current || !this.liveDrag || this.data.generating) return;
    const touches = event.touches ?? [];
    if (touches.length >= 2) {
      const dist = touchDistance(touches);
      if (this.liveDrag.pinchDist > 0) {
        const deltaFov = (this.liveDrag.pinchDist - dist) * 0.12;
        this.applyRoomCamera(room.id, adjustCameraView(current, 0, 0, deltaFov));
      }
      this.liveDrag.pinchDist = dist;
      return;
    }
    if (touches.length === 1) {
      const dx = touches[0].clientX - this.liveDrag.x;
      const dy = touches[0].clientY - this.liveDrag.y;
      this.liveDrag = { x: touches[0].clientX, y: touches[0].clientY, pinchDist: 0 };
      if (this.data.cameraMode === "move") {
        this.applyRoomCamera(room.id, moveCameraPosition(current, -dy * 10, -dx * 10, this.roomSafeChecker(room.id)));
      } else {
        this.applyRoomCamera(room.id, adjustCameraView(current, dx * 0.006, dy * 4, 0));
      }
    }
  },

  roomSafeChecker(roomId: string): PointSafeCheck | undefined {
    if (this.safePointCheckers[roomId]) return this.safePointCheckers[roomId];
    const document = this.planDocument;
    const factory = this.loadedThumbModule?.createRoomSafePointChecker;
    if (!document || !factory) return undefined;
    const checker = factory(document, roomId, this.defaultCameras[roomId]?.eye);
    this.safePointCheckers[roomId] = checker;
    return checker;
  },

  handleCameraMode(event: WechatMiniprogram.TouchEvent) {
    const mode = event.currentTarget.dataset.mode;
    if (mode !== "rotate" && mode !== "move") return;
    if (mode !== this.data.cameraMode) this.setData({ cameraMode: mode });
  },

  handleViewTouchEnd(event: WechatMiniprogram.TouchEvent) {
    const touches = event.touches ?? [];
    if (touches.length === 1) {
      this.liveDrag = { x: touches[0].clientX, y: touches[0].clientY, pinchDist: 0 };
      return;
    }
    this.liveDrag = null;
    const roomId = this.data.activeRoom?.id;
    if (roomId) this.flushDirtyThumb(roomId);
  },

  handleViewFovStep(event: WechatMiniprogram.TouchEvent) {
    const room = this.data.activeRoom;
    const current = room ? this.activeCameraFor(room.id) : undefined;
    if (!this.data.live3dActive || !room || !current || this.data.generating) return;
    const delta = Number(event.currentTarget.dataset.delta ?? 0);
    if (!delta) return;
    this.applyRoomCamera(room.id, adjustCameraView(current, 0, 0, delta), true);
  },

  handleResetCamera() {
    const room = this.data.activeRoom;
    const def = room ? this.defaultCameras[room.id] : undefined;
    if (!room || !def || !this.customCameras[room.id] || this.data.generating) return;
    this.applyRoomCamera(room.id, cloneCamera(def), true);
  },

  /** 已出图房间在「效果图」与「可拖拽 3D 视角」之间切换。 */
  handleToggleLive3d() {
    const room = this.data.activeRoom;
    if (!room?.isReady || this.data.generating || this.data.showFloorplan) return;
    this.pickedAngle[room.id] = !this.pickedAngle[room.id];
    this.refreshHero(this.data.currentIndex, false);
  },

  disposeLivePreviewer() {
    this.livePreviewer?.dispose();
    this.livePreviewer = null;
    this.liveDrag = null;
  },

  loadThumbModule(): Promise<ThumbnailModule | null> {
    if (!this.thumbModule) this.thumbModule = loadThumbnailModule().catch(() => null);
    return this.thumbModule;
  },

  canvasNode(selector: string): Promise<{ node: WechatMiniprogram.Canvas; width: number; height: number } | null> {
    return new Promise(resolve => {
      wx.createSelectorQuery().select(selector).fields({ node: true, size: true }).exec(
        (result: { node?: WechatMiniprogram.Canvas; width: number; height: number }[]) => {
          const item = result[0];
          resolve(item?.node && !this.unloaded ? { node: item.node, width: item.width, height: item.height } : null);
        },
      );
    });
  },

  // 「我的户型图」：按本机方案绘制整户平面并高亮当前房间，导出后缓存。
  async loadFloorplan(roomId: string) {
    const document = this.planDocument;
    if (!document || this.floorplans[roomId] || this.floorplanPending === roomId) return;
    this.floorplanPending = roomId;
    try {
      const module = await this.loadThumbModule();
      const canvas = module ? await this.canvasNode("#plan2d") : null;
      if (!module || !canvas) return;
      this.floorplans[roomId] = await module.exportFloorplan(
        canvas.node, canvas.width, canvas.height, wx.getWindowInfo().pixelRatio, document, roomId,
      );
    } catch {
      return;
    } finally {
      if (this.floorplanPending === roomId) this.floorplanPending = "";
    }
    if (this.data.showFloorplan && this.data.activeRoom?.id === roomId) this.refreshHero(this.data.currentIndex, true);
  },

  ensureThumbRenderer(): Promise<RoomThumbnailRenderer | null> {
    if (this.thumbRenderer) return Promise.resolve(this.thumbRenderer);
    return new Promise(resolve => {
      this.loadThumbModule()
        .then(loaded => {
          if (!loaded) { resolve(null); return; }
          const Renderer = loaded.RoomThumbnailRenderer;
          wx.createSelectorQuery().select("#thumb3d").fields({ node: true, size: true }).exec(
            (result: { node?: WechatMiniprogram.Canvas; width: number; height: number }[]) => {
              const item = result[0];
              if (!item?.node || this.unloaded) { resolve(null); return; }
              try {
                // 截图画布像素比上限 2，导出尺寸已固定，使用参数化 3D 立即出图。
                this.thumbRenderer = new Renderer(item.node, item.width, item.height, Math.min(2, wx.getWindowInfo().pixelRatio));
                resolve(this.thumbRenderer);
              } catch {
                resolve(null);
              }
            },
          );
        })
        .catch(() => resolve(null));
    });
  },

  attachPlanJob(job: RenderJob) {
    const tasks = planTasksFromJobs([job]);
    if (!Object.keys(tasks).length) return;
    this.planTasks = { ...this.planTasks, ...tasks };
    this.renderPlanRooms();
    this.syncPlanPolling();
  },

  async handleGenerateRoom() {
    const room = this.data.activeRoom;
    const document = this.planDocument;
    const style = getSelectedStyleTemplate();
    if (this.data.mode !== "plan" || !room || !document || this.data.generating) return;
    if (!style) {
      wx.showToast({ title: "请先返回选择风格", icon: "none" });
      return;
    }
    const task = this.planTasks[room.id];
    const state = planTaskState(task);
    if (state === "running") return;
    this.flushDirtyThumb(room.id);
    const camera = this.chosenCamera(room.id);
    // 换了角度时不能走沿用原机位的免费重试。
    const sameAngle = this.sameTaskAngle(room.id);
    this.progressStart[room.id] = Date.now();
    this.setData({ generating: true });
    this.refreshHero(this.data.currentIndex, this.data.showFloorplan);
    try {
      if (state === "failed" && task && sameAngle) {
        // 失败重试沿用原任务与机位，不另扣额度；重试次数用完或任务不可重试时再询问是否新建。
        try {
          await retryRenderScene(task.jobId, task.scene.id);
          this.attachPlanJob(await getRenderJob(task.jobId));
          return;
        } catch (error) {
          if (!(error instanceof ApiError) || error.statusCode !== 409) throw error;
        }
      }
      if (state !== "idle" && !(await this.confirmNewRender(room.roomName, state))) {
        delete this.progressStart[room.id];
        return;
      }
      const job = await createPlanRenderJob(
        {
          plan_id: document.source.kujialePlanId,
          document: sanitizeDocumentForRender(document),
          room_id: room.id,
          style_template_id: style.id,
          ...(camera ? { camera } : {}),
        },
        createIdempotencyKey(`plan-render-${room.id}`),
      );
      // 新任务即以所选视角为准，之后已出图时直接显示效果图。
      this.pickedAngle[room.id] = false;
      this.attachPlanJob(job);
    } catch (error) {
      console.error("[render-result] createPlanRenderJob failed", error);
      if (getApiErrorCode(error) === "room_render_in_progress") void this.restorePlanTasks();
      else delete this.progressStart[room.id];
      wx.showToast({ title: getErrorMessage(error, "生成失败，请稍后重试"), icon: "none" });
    } finally {
      this.setData({ generating: false });
      this.refreshHero(this.data.currentIndex, this.data.showFloorplan);
    }
  },

  // 当前房间提交中或生成中时，按等待时间刷新进度；其余情况停止计时。
  syncProgress() {
    const room = this.data.activeRoom;
    const rendering = this.data.mode === "plan" && !this.data.showFloorplan && !!room
      && (room.planState === "running" || (this.data.generating && room.planState !== "ready"));
    if (!rendering || !room) {
      this.stopProgress();
      if (this.data.rendering) this.setData({ rendering: false });
      return;
    }
    const startedAt = this.progressStart[room.id] ?? this.planTasks[room.id]?.startedAt ?? Date.now();
    this.progressStart[room.id] = startedAt;
    const { percent, stage } = estimateProgress(Date.now() - startedAt);
    this.setData({ rendering: true, renderPercent: percent, renderStage: stage });
    if (this.progressTimer === null && this.pageVisible) {
      this.progressTimer = setInterval(() => this.syncProgress(), 1000) as unknown as number;
    }
  },

  stopProgress() {
    if (this.progressTimer !== null) {
      clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  },

  confirmNewRender(roomName: string, state: string): Promise<boolean> {
    const content = state === "ready"
      ? `将为${roomName}重新生成一张效果图，消耗 1 次生成次数。`
      : `${roomName}已无法继续重试，重新生成将消耗 1 次生成次数。`;
    return new Promise(resolve => wx.showModal({
      title: "重新生成",
      content,
      confirmText: "生成",
      success: result => resolve(result.confirm),
      fail: () => resolve(false),
    }));
  },

  syncPlanPolling() {
    const running = Object.values(this.planTasks).some(task => planTaskState(task) === "running");
    if (!running || !this.pageVisible) {
      this.stopPlanPolling();
      return;
    }
    if (this.planTimer === null) {
      this.planTimer = setInterval(() => { void this.pollPlanTasks(); }, env.pollingIntervalMs) as unknown as number;
    }
  },

  stopPlanPolling() {
    if (this.planTimer !== null) {
      clearInterval(this.planTimer);
      this.planTimer = null;
    }
  },

  async pollPlanTasks() {
    if (this.planPollInFlight) return;
    this.planPollInFlight = true;
    try {
      const jobIds = [...new Set(Object.values(this.planTasks)
        .filter(task => planTaskState(task) === "running")
        .map(task => task.jobId))];
      const results = await Promise.all(
        jobIds.map(jobId => getRenderJob(jobId).catch(() => null)),
      );
      let changed = false;
      for (const job of results) {
        if (!job) continue;
        const tasks = planTasksFromJobs([job]);
        if (Object.keys(tasks).length) {
          this.planTasks = { ...this.planTasks, ...tasks };
          changed = true;
        }
      }
      if (changed) this.renderPlanRooms();
    } finally {
      this.planPollInFlight = false;
      this.syncPlanPolling();
    }
  },

  // ── 历史任务查看模式（mode === "job"） ──

  async loadJob() {
    const jobId = this.data.jobId;

    if (!jobId) {
      return;
    }

    this.setData({ errorMessage: "", loading: true });

    try {
      const job = await getRenderJob(jobId);
      saveLatestRenderJob(job);
      this.renderJob(job);
    } catch (error) {
      this.setData({
        errorMessage: getErrorMessage(error, "结果刷新失败"),
      });
    } finally {
      this.setData({ loading: false });
    }
  },

  renderJob(job: RenderJob) {
    const rooms = toJobRooms(job);
    const area = job.floor_plan_snapshot?.area_square_meters ?? 0;
    const index = Math.min(this.data.currentIndex, Math.max(rooms.length - 1, 0));

    this.setData({
      areaText: formatArea(area),
      job,
      rooms,
    });

    this.applyIndex(index);
  },

  applyIndex(index: number) {
    const prevRoomId = this.data.activeRoom?.id;
    const rooms = this.data.rooms;
    const total = rooms.length;
    const counterText = total > 0 ? `${index + 1} / ${total}` : "";
    if (prevRoomId && rooms[index]?.id !== prevRoomId) this.flushDirtyThumb(prevRoomId);

    this.setData({ currentIndex: index, counterText });
    this.refreshHero(index, this.data.showFloorplan);
  },

  refreshHero(index: number, showFloorplan: boolean) {
    const activeRoom = this.data.rooms[index] ?? null;

    if (showFloorplan) {
      this.disposeLivePreviewer();
      const job = this.data.job;
      const floorplanUrl = activeRoom ? this.floorplans[activeRoom.id] ?? "" : "";
      if (this.data.mode === "plan" && floorplanUrl) {
        this.setData({
          activeRoom, heroMode: "floorplan", live3dActive: false, floorplanUrl, heroThumb: "", heroLoading: false,
        });
        this.syncProgress();
        this.refreshRoomControls();
        return;
      }
      if (this.data.mode === "plan" && activeRoom) void this.loadFloorplan(activeRoom.id);
      this.setData({
        activeRoom,
        heroMode: "placeholder",
        live3dActive: false,
        heroThumb: "",
        heroLoading: false,
        placeholderTitle: this.data.mode === "plan" ? "户型图绘制中" : "原始户型图",
        placeholderSub: (this.data.mode === "plan" ? this.data.planName : job?.floor_plan_snapshot?.name) || "户型结构图",
      });
      this.syncProgress();
      this.refreshRoomControls();
      return;
    }

    // 已出图房间：未主动切到 3D 换视角时显示效果图。
    const showImage = !!activeRoom?.isReady && !this.pickedAngle[activeRoom.id];
    if (activeRoom && showImage) {
      this.disposeLivePreviewer();
      this.setData({ activeRoom, heroMode: "image", live3dActive: false, heroThumb: "", heroLoading: false });
      this.syncProgress();
      this.refreshRoomControls();
      return;
    }

    // 方案模式：非生成中且已拿到机位时，直接在主视图展示可拖拽的实时 3D 画布。
    const busy = !!activeRoom && (activeRoom.planState === "running" || (this.data.generating && activeRoom.planState !== "ready"));
    const liveCamera = this.data.mode === "plan" && activeRoom && !busy && !this.live3dUnsupported
      ? this.activeCameraFor(activeRoom.id)
      : undefined;
    if (activeRoom && liveCamera) {
      this.setData({
        activeRoom,
        heroMode: "live3d",
        live3dActive: true,
        heroThumb: activeRoom.thumbUrl ?? "",
        heroLoading: false,
      });
      this.syncProgress();
      this.refreshRoomControls();
      this.ensureLivePreviewer();
      return;
    }

    this.disposeLivePreviewer();
    this.setData({
      activeRoom,
      heroMode: "placeholder",
      live3dActive: false,
      heroThumb: activeRoom?.thumbUrl ?? "",
      heroLoading: !activeRoom?.thumbUrl && !!activeRoom && this.viewPending(activeRoom.id),
      placeholderTitle: activeRoom?.placeholderTitle ?? (this.data.job ? getResultStatusCopy(this.data.job).title : "效果图准备中"),
      placeholderSub: this.cameraHint(activeRoom)
        ?? activeRoom?.statusText ?? (this.data.job ? getResultStatusCopy(this.data.job).note : "效果图生成后将在此展示"),
    });
    this.syncProgress();
    this.refreshRoomControls();
  },

  /** 未生成且服务端取不到机位的房间，说明原因代替「点击下方按钮」。 */
  cameraHint(room: RoomView | null): string | undefined {
    const code = room && room.planState === "idle" ? this.cameraErrors[room.id] : undefined;
    if (!code) return undefined;
    return code === "no_safe_camera"
      ? "空间太小或家具太密，暂时找不到合适的出图视角，可回编辑器调整布局后再试"
      : "该空间暂不支持生成效果图，可回编辑器检查房间划分";
  },
});
