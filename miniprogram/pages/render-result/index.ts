import type { RenderJob } from "../../models/render";
import { getJobBaseImageUrl, getJobResultImageUrl, getResultStatusCopy } from "../../models/render";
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
  listUserRenderJobs,
  saveLatestRenderJob,
  type RenderJobListItem,
} from "../../services/api";
import { planStorage } from "../../services/plan-document/local";
import type { Document } from "../../services/plan-document/model";
import { formatArea, toJobRooms } from "./job-rooms";
import type {
  AdjustableCamera,
  PlanRoomEntry,
  PlanRoomTask,
  PointSafeCheck,
  RoomVersionItem,
  RoomView,
} from "./plan-rooms";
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
} from "./plan-rooms";
// 仅类型引用：缩略图、4:3 离屏底图与实时 3D 预览渲染器在设计分包内，运行时经 require.async 按需加载。
import type { RoomCameraPreviewer, RoomThumbnailRenderer } from "../../pkg-design/lib/plan-editor/view3d/thumbnails";
import { loadThumbnailModule, type ThumbnailModule } from "./thumbnail-loader";

const cloneCamera = (camera: AdjustableCamera): AdjustableCamera => ({
  eye: { x: camera.eye.x, y: camera.eye.y },
  target: { x: camera.target.x, y: camera.target.y },
  eye_height_mm: camera.eye_height_mm,
  target_height_mm: camera.target_height_mm,
  fov_horizontal_deg: camera.fov_horizontal_deg,
});

const touchDistance = (touches: { clientX: number; clientY: number }[]): number =>
  Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

const isHttpUrl = (url?: string | null): boolean =>
  Boolean(url && (url.startsWith("http://") || url.startsWith("https://")));

Page({
  data: {
    activeRoom: null as RoomView | null,
    activeVersions: [] as RoomVersionItem[],
    activeVersionJobId: "",
    areaText: "--",
    canCompareBase: false,
    canRefine: false,
    canToggleLive3d: false,
    cameraMode: "rotate" as "rotate" | "move",
    compareBaseUrl: "",
    counterText: "",
    currentIndex: 0,
    errorMessage: "",
    floorplanUrl: "",
    generating: false,
    hasCustomCamera: false,
    heroLoading: false,
    // image：效果图；floorplan：我的户型图；live3d：可拖拽实时 3D 视角；placeholder：未出图占位或生成中进度。
    heroMode: "placeholder" as "image" | "floorplan" | "live3d" | "placeholder",
    heroThumb: "",
    isFavorited: false,
    job: null as RenderJob | null,
    jobId: "",
    live3dActive: false,
    liveFovText: "",
    loading: false,
    // job：查看已有渲染任务；plan：从风格页进入，按本机方案的房间/焦点逐个生成。
    mode: "job" as "job" | "plan",
    navPaddingRight: 16,
    placeholderSub: "效果图生成后将在此展示",
    placeholderTitle: "效果图准备中",
    planName: "",
    refineOpen: false,
    refinePrompt: "",
    renderAction: "",
    renderPercent: 0,
    renderStage: "",
    rendering: false,
    rooms: [] as RoomView[],
    showBaseCompare: false,
    showFloorplan: false,
    statusBarHeight: 44,
    styleName: "",
  },

  planDocument: null as Document | null,
  planEntries: [] as PlanRoomEntry[],
  planTasks: {} as Record<string, PlanRoomTask>,
  roomVersions: {} as Record<string, RoomVersionItem[]>,
  selectedVersionJobId: {} as Record<string, string>,
  planTimer: null as number | null,
  planPollInFlight: false,
  pageVisible: false,
  // 方案模式视角缩略图：视图 key → 本地 4:3 图片；渲染器在页面卸载时释放。
  planThumbs: {} as Record<string, string>,
  thumbRenderer: null as RoomThumbnailRenderer | null,
  thumbRun: 0,
  unloaded: false,
  thumbModule: null as Promise<ThumbnailModule | null> | null,
  // 户型图：房间 ID → 本地图片（高亮该房间）；生成中的视图 key → 进度起点。
  floorplans: {} as Record<string, string>,
  floorplanPending: "",
  progressStart: {} as Record<string, number>,
  progressTimer: null as number | null,
  // 每个视图的本地推荐 4:3 机位与用户自定义机位。
  defaultCameras: {} as Record<string, AdjustableCamera>,
  customCameras: {} as Record<string, AdjustableCamera>,
  thumbCapturing: {} as Record<string, boolean>,
  // 用户手动切到 3D 调视角的已出图房间；未切时已出图房间默认显示效果图。
  pickedAngle: {} as Record<string, boolean>,
  camerasLoaded: false,
  thumbFailed: {} as Record<string, boolean>,
  // 主视图实时 3D 预览器（直接在默认视角页拖动调节）。
  livePreviewer: null as RoomCameraPreviewer | null,
  liveMounting: false,
  live3dUnsupported: false,
  liveDrag: null as { x: number; y: number; pinchDist: number } | null,
  dirtyThumbViewId: "",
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
    this.planEntries = [];
    this.planTasks = {};
    this.roomVersions = {};
    this.selectedVersionJobId = {};
    this.planThumbs = {};
    this.floorplans = {};
    this.progressStart = {};
    this.defaultCameras = {};
    this.customCameras = {};
    this.thumbCapturing = {};
    this.pickedAngle = {};
    this.camerasLoaded = false;
    this.thumbFailed = {};
    this.livePreviewer = null;
    this.liveMounting = false;
    this.live3dUnsupported = false;
    this.liveDrag = null;
    this.dirtyThumbViewId = "";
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
    if (total < 2) return;
    this.applyIndex((this.data.currentIndex - 1 + total) % total);
  },

  handleNext() {
    const total = this.data.rooms.length;
    if (total < 2) return;
    this.applyIndex((this.data.currentIndex + 1) % total);
  },

  handleSelectIndex(event: WechatMiniprogram.TouchEvent) {
    const index = Number(event.currentTarget.dataset.index ?? -1);
    if (Number.isNaN(index) || index < 0 || index >= this.data.rooms.length) return;
    this.applyIndex(index);
  },

  handleToggleFloorplan() {
    const showFloorplan = !this.data.showFloorplan;
    this.setData({ showFloorplan, showBaseCompare: false, refineOpen: false });
    this.refreshHero(this.data.currentIndex, showFloorplan);
  },

  handleToggleBaseCompare() {
    if (!this.data.canCompareBase) return;
    this.setData({ showBaseCompare: !this.data.showBaseCompare });
  },

  handleToggleFavorite() {
    const isFavorited = !this.data.isFavorited;
    this.setData({ isFavorited });
    wx.showToast({
      title: isFavorited ? "已收藏" : "已取消收藏",
      icon: "none",
    });
  },

  handleConsultLead() {
    const active = this.data.activeRoom;
    const job = this.data.job;
    const style = getSelectedStyleTemplate();
    const renderJobId = this.data.activeVersionJobId || active?.jobId || job?.id || "";
    const snapshotId = this.planDocument?.source.structureSnapshotId
      || job?.floor_plan_snapshot?.id
      || "";
    const styleTemplateId = style?.id || job?.style_template?.id || "";

    const params: string[] = [];
    if (renderJobId) params.push(`render_job_id=${encodeURIComponent(renderJobId)}`);
    if (snapshotId) params.push(`floor_plan_snapshot_id=${encodeURIComponent(snapshotId)}`);
    if (styleTemplateId) params.push(`style_template_id=${encodeURIComponent(styleTemplateId)}`);
    const query = params.length ? `?${params.join("&")}` : "";
    wx.navigateTo({ url: `/pages/lead-submit/index${query}` });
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
      wx.showToast({ title: "已保存到相册（AI 生成效果图，仅供参考）", icon: "none", duration: 2400 });
    } catch {
      wx.hideLoading();
      wx.showToast({ title: "保存失败，请检查相册权限", icon: "none" });
    }
  },

  // ── 方案模式（mode === "plan"） ──

  loadPlanRooms() {
    const plan = getSelectedPlan();
    const owner = getSession()?.user_id;
    const record = plan && owner ? planStorage(owner, plan.plan_id).read() : null;
    if (!plan || !record) {
      this.setData({ errorMessage: "本机没有该户型的布局，请返回户型编辑器" });
      return;
    }
    this.planDocument = record.document;
    this.planEntries = planRooms(record.document);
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

  taskForEntry(entry: PlanRoomEntry): PlanRoomTask | undefined {
    return this.planTasks[entry.id] ?? this.planTasks[entry.roomId];
  },

  versionsForKey(key: string, roomId?: string): RoomVersionItem[] {
    return this.roomVersions[key] ?? (roomId ? this.roomVersions[roomId] : undefined) ?? [];
  },

  recordJobVersion(key: string, roomId: string | undefined, item: RoomVersionItem) {
    if (!item.jobId || !isHttpUrl(item.imageUrl)) return;
    const list = [...this.versionsForKey(key, roomId)];
    const existingIdx = list.findIndex(v => v.jobId === item.jobId);
    if (existingIdx >= 0) list[existingIdx] = item;
    else list.push(item);
    list.sort((a, b) => a.version - b.version);
    this.roomVersions[key] = list;
    if (roomId && roomId !== key) this.roomVersions[roomId] = list;
  },

  renderPlanRooms() {
    const document = this.planDocument;
    if (!document) return;
    const entries = this.planEntries.length ? this.planEntries : planRooms(document);
    const prevId = this.data.activeRoom?.id;
    const rooms = entries.map(entry => {
      const task = this.taskForEntry(entry);
      const versions = this.versionsForKey(entry.id, entry.roomId);
      const selectedId = this.selectedVersionJobId[entry.id];
      const chosenVersion = selectedId ? versions.find(v => v.jobId === selectedId) : undefined;
      let view = planRoomView(entry, task, this.planThumbs[entry.id]);
      if (chosenVersion && planTaskState(task) !== "running") {
        view = {
          ...view,
          imageUrl: chosenVersion.imageUrl,
          previewUrl: chosenVersion.imageUrl,
          baseImageUrl: chosenVersion.baseImageUrl || view.baseImageUrl,
          isReady: true,
          jobId: chosenVersion.jobId,
          version: chosenVersion.version,
          userPrompt: chosenVersion.userPrompt,
          planState: "ready",
          resultKind: "ai_result",
          sourceLabel: "AI 效果图",
          statusText: "已生成",
          actionText: "重新生成",
        };
      }
      return { ...view, thumbLoading: !view.thumbUrl && this.viewPending(entry.id) };
    });
    const keptIdx = prevId ? rooms.findIndex(r => r.id === prevId) : -1;
    const nextIdx = keptIdx >= 0 ? keptIdx : Math.min(this.data.currentIndex, Math.max(rooms.length - 1, 0));
    this.setData({ rooms });
    this.applyIndex(nextIdx);
  },

  patchRoomThumb(viewId: string, thumbUrl: string, thumbLoading: boolean) {
    const idx = this.data.rooms.findIndex(r => r.id === viewId);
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
      const fromSummary = planTasksFromSpaceSummary(summary);
      this.planTasks = { ...this.planTasks, ...fromSummary };
      for (const task of Object.values(fromSummary)) {
        if (isHttpUrl(task.resultImageUrl)) {
          this.recordJobVersion(task.roomId, task.roomId, {
            jobId: task.jobId,
            version: task.version,
            imageUrl: task.resultImageUrl!,
            baseImageUrl: task.baseImageUrl ?? "",
            userPrompt: task.userPrompt ?? "",
            status: task.jobStatus,
          });
        }
      }
      this.renderPlanRooms();
      this.syncPlanPolling();
      void this.hydratePlanVersions(style.id);
    } catch {
      // 恢复历史结果是非阻断兜底；房间仍可直接生成。
    }
  },

  /** 非阻断拉取用户近期任务，补全同房间 v1/v2/v3 版本历史与原视角底图 URL。 */
  async hydratePlanVersions(styleId: string) {
    try {
      const list = await listUserRenderJobs();
      let changed = false;
      for (const item of list) {
        if (item.style_template?.id && item.style_template.id !== styleId) continue;
        if (!item.room_id || !isHttpUrl(item.result_image_url)) continue;
        const viewKey = item.focal_zone ? `${item.room_id}:${item.focal_zone}` : item.room_id;
        this.recordJobVersion(viewKey, item.room_id, {
          jobId: item.id,
          version: item.version ?? 1,
          imageUrl: item.result_image_url!,
          baseImageUrl: item.preview_image_url || item.base_image_url || "",
          userPrompt: item.user_prompt ?? "",
          status: item.status,
        });
        const existing = this.planTasks[viewKey] ?? this.planTasks[item.room_id];
        if (existing && existing.jobId === item.id) {
          existing.version = item.version ?? existing.version;
          existing.baseImageUrl = item.preview_image_url || item.base_image_url || existing.baseImageUrl;
          existing.userPrompt = item.user_prompt ?? existing.userPrompt;
          changed = true;
        }
      }
      if (changed || Object.keys(this.roomVersions).length > 0) {
        this.renderPlanRooms();
      }
    } catch {
      // 忽略非阻断版本补全失败。
    }
  },

  // 本地零网络请求计算 4:3 室内焦点机位（@tonycc/plan-editor recommendRoomCameras），再后台补齐 4:3 缩略图。
  async loadPlanThumbnails() {
    const document = this.planDocument;
    if (!document) return;
    const run = ++this.thumbRun;
    try {
      const module = await this.loadThumbModule();
      this.loadedThumbModule = module;
      if (run !== this.thumbRun || this.planDocument !== document) return;
      const presets = module?.recommendRoomCameraViews?.(document) ?? [];
      const defaults: Record<string, AdjustableCamera> = {};
      if (presets.length > 0) {
        this.planEntries = presets.map(p => ({
          id: p.id,
          roomId: p.roomId,
          roomType: p.roomType,
          name: p.label,
          focalZone: p.focalZone,
        }));
        for (const p of presets) {
          defaults[p.id] = cloneCamera(p.camera);
        }
      }
      this.defaultCameras = defaults;
      this.safePointCheckers = {};
      this.thumbCapturing = {};
      this.thumbFailed = {};
      this.camerasLoaded = true;
    } catch {
      if (run === this.thumbRun) {
        this.camerasLoaded = true;
        this.renderPlanRooms();
      }
      return;
    }
    if (run !== this.thumbRun || this.planDocument !== document) return;
    this.renderPlanRooms();
    const current = this.data.rooms[this.data.currentIndex]?.id;
    const entries = [...this.planEntries].sort((a, b) => Number(b.id === current) - Number(a.id === current));
    for (const entry of entries) {
      if (run !== this.thumbRun) return;
      await this.captureRoomThumb(entry.id, entry.roomId);
    }
  },

  activeCameraFor(viewId: string): AdjustableCamera | undefined {
    return this.customCameras[viewId] ?? this.defaultCameras[viewId];
  },

  async captureRoomThumb(viewId: string, roomId?: string, force = false): Promise<string> {
    const document = this.planDocument;
    const camera = this.activeCameraFor(viewId);
    const cached = this.planThumbs[viewId];
    if ((!force && cached) || !document || !camera) return cached ?? "";
    if (this.thumbCapturing[viewId] && !force) return "";
    this.thumbCapturing[viewId] = true;
    const renderer = await this.ensureThumbRenderer();
    if (!renderer) {
      delete this.thumbCapturing[viewId];
      this.markThumbFailed(viewId);
      return "";
    }
    try {
      const actualRoomId = roomId ?? viewId.split(":")[0];
      const url = await renderer.capture(document, camera, document.rooms[actualRoomId]?.floorElevation ?? 0);
      delete this.thumbCapturing[viewId];
      if (this.planDocument !== document || this.activeCameraFor(viewId) !== camera) return "";
      delete this.thumbFailed[viewId];
      this.planThumbs = { ...this.planThumbs, [viewId]: url };
      this.patchRoomThumb(viewId, url, false);
      return url;
    } catch {
      delete this.thumbCapturing[viewId];
      this.markThumbFailed(viewId);
      return "";
    }
  },

  markThumbFailed(viewId: string) {
    this.thumbFailed[viewId] = true;
    if (this.unloaded) return;
    this.patchRoomThumb(viewId, "", false);
  },

  viewPending(viewId: string): boolean {
    if (this.data.mode !== "plan") return false;
    if (!this.camerasLoaded) return true;
    if (!this.activeCameraFor(viewId)) return false;
    return !this.planThumbs[viewId] && !this.thumbFailed[viewId];
  },

  refreshRoomControls() {
    const room = this.data.activeRoom;
    const inPlanHero = this.data.mode === "plan" && !this.data.showFloorplan && !!room;
    const camera = room ? this.activeCameraFor(room.id) : undefined;
    const canToggleLive3d = inPlanHero && !this.data.generating && Boolean(room.isReady) && Boolean(camera)
      && !this.live3dUnsupported;
    const compareBaseUrl = room?.baseImageUrl || room?.thumbUrl || "";
    const canCompareBase = !this.data.showFloorplan && this.data.heroMode === "image" && Boolean(room?.isReady) && Boolean(compareBaseUrl);
    const canRefine = !this.data.showFloorplan && !this.data.generating && Boolean(room?.isReady) && Boolean(room?.jobId);
    const versions = room ? this.versionsForKey(room.id, room.roomId) : [];

    this.setData({
      activeVersions: versions,
      activeVersionJobId: room?.jobId ?? "",
      canCompareBase,
      canRefine,
      canToggleLive3d,
      compareBaseUrl,
      hasCustomCamera: Boolean(room && this.customCameras[room.id]),
      liveFovText: camera ? `${Math.round(camera.fov_horizontal_deg)}°` : "",
      renderAction: inPlanHero ? this.renderActionFor(room) : "",
    });
  },

  renderActionFor(room: RoomView): string {
    if (this.data.generating) return "提交中…";
    if (room.planState === "running") return "";
    if (room.planState === "failed" || room.planState === "ready") return "重新生成";
    return "生成效果图";
  },

  chosenCamera(viewId: string): AdjustableCamera | undefined {
    return this.customCameras[viewId];
  },

  // ── 版本切换与多轮微调 ──

  handleSelectVersion(event: WechatMiniprogram.TouchEvent) {
    const jobId = String(event.currentTarget.dataset.jobId ?? "");
    const room = this.data.activeRoom;
    if (!jobId || !room) return;
    const versions = this.versionsForKey(room.id, room.roomId);
    const target = versions.find(v => v.jobId === jobId);
    if (!target) return;

    this.selectedVersionJobId[room.id] = jobId;
    this.setData({ showBaseCompare: false });

    if (this.data.mode === "plan") {
      this.renderPlanRooms();
      return;
    }

    const updated: RoomView = {
      ...room,
      imageUrl: target.imageUrl,
      previewUrl: target.imageUrl,
      baseImageUrl: target.baseImageUrl || room.baseImageUrl,
      jobId: target.jobId,
      version: target.version,
      userPrompt: target.userPrompt,
    };
    const rooms = [...this.data.rooms];
    rooms[this.data.currentIndex] = updated;
    this.setData({ rooms, activeRoom: updated, activeVersionJobId: target.jobId });
    this.refreshRoomControls();
  },

  handleToggleRefine() {
    if (!this.data.canRefine) return;
    this.setData({ refineOpen: !this.data.refineOpen });
  },

  handleRefineInput(event: WechatMiniprogram.Input) {
    this.setData({ refinePrompt: String(event.detail.value ?? "") });
  },

  async handleSubmitRefine() {
    const room = this.data.activeRoom;
    const prompt = this.data.refinePrompt.trim();
    if (!room?.jobId || this.data.generating) return;
    if (!prompt) {
      wx.showToast({ title: "请输入具体微调要求", icon: "none" });
      return;
    }
    const style = getSelectedStyleTemplate();
    const styleTemplateId = style?.id || this.data.job?.style_template?.id || "";
    const planKey = this.planDocument?.source.kujialePlanId || this.data.job?.floor_plan_snapshot?.source_plan_id || "";
    const snapshotId = this.planDocument?.source.structureSnapshotId || this.data.job?.floor_plan_snapshot?.id || undefined;
    if (!styleTemplateId) {
      wx.showToast({ title: "缺少风格信息，请重新选择风格", icon: "none" });
      return;
    }

    const viewKey = room.id;
    this.progressStart[viewKey] = Date.now();
    this.setData({ generating: true, refineOpen: false, showBaseCompare: false });
    if (this.data.mode === "plan") {
      this.refreshHero(this.data.currentIndex, this.data.showFloorplan);
    }

    try {
      const nextJob = await createPlanRenderJob(
        {
          payload: {
            plan_id: planKey || "local-plan",
            structure_snapshot_id: snapshotId,
            room_id: room.roomId ?? room.id.split(":")[0],
            room_type: room.roomType ?? undefined,
            room_label: room.roomName,
            focal_zone: room.focalZone ?? "default",
            style_template_id: styleTemplateId,
            parent_job_id: room.jobId,
            user_prompt: prompt,
          },
        },
        createIdempotencyKey(`plan-refine-${room.jobId}`),
      );
      this.setData({ refinePrompt: "" });
      delete this.selectedVersionJobId[viewKey];
      if (this.data.mode === "plan") {
        this.pickedAngle[viewKey] = false;
        this.attachPlanJob(nextJob, viewKey);
      } else {
        this.setData({ jobId: nextJob.id });
        saveLatestRenderJob(nextJob);
        this.renderJob(nextJob);
        wx.showToast({ title: "微调任务已提交，正在生成", icon: "none" });
      }
    } catch (error) {
      delete this.progressStart[viewKey];
      this.handleRenderApiError(error, viewKey);
    } finally {
      this.setData({ generating: false });
      this.refreshHero(this.data.currentIndex, this.data.showFloorplan);
    }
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
    const actualRoomId = room.roomId ?? room.id.split(":")[0];
    const elevation = document.rooms[actualRoomId]?.floorElevation ?? 0;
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

  applyRoomCamera(viewId: string, next: AdjustableCamera, syncThumbNow = false) {
    const def = this.defaultCameras[viewId];
    if (def && camerasEqual(next, def)) {
      delete this.customCameras[viewId];
    } else {
      this.customCameras[viewId] = cloneCamera(next);
    }
    this.dirtyThumbViewId = viewId;
    this.renderLiveFrame();
    this.refreshRoomControls();
    if (syncThumbNow) this.flushDirtyThumb(viewId);
  },

  flushDirtyThumb(viewId: string) {
    if (!viewId || this.dirtyThumbViewId !== viewId) return;
    this.dirtyThumbViewId = "";
    delete this.planThumbs[viewId];
    delete this.thumbFailed[viewId];
    void this.captureRoomThumb(viewId, undefined, true);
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
        const actualRoomId = room.roomId ?? room.id.split(":")[0];
        this.applyRoomCamera(room.id, moveCameraPosition(current, -dy * 10, -dx * 10, this.roomSafeChecker(actualRoomId, room.id)));
      } else {
        this.applyRoomCamera(room.id, adjustCameraView(current, dx * 0.006, dy * 4, 0));
      }
    }
  },

  roomSafeChecker(roomId: string, viewId: string): PointSafeCheck | undefined {
    if (this.safePointCheckers[viewId]) return this.safePointCheckers[viewId];
    const document = this.planDocument;
    const factory = this.loadedThumbModule?.createRoomSafePointChecker;
    if (!document || !factory) return undefined;
    const checker = factory(document, roomId, this.defaultCameras[viewId]?.eye);
    this.safePointCheckers[viewId] = checker;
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
    const viewId = this.data.activeRoom?.id;
    if (viewId) this.flushDirtyThumb(viewId);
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

  handleToggleLive3d() {
    const room = this.data.activeRoom;
    if (!room?.isReady || this.data.generating || this.data.showFloorplan) return;
    this.pickedAngle[room.id] = !this.pickedAngle[room.id];
    this.setData({ showBaseCompare: false, refineOpen: false });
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
    const activeRoomId = this.data.activeRoom?.roomId ?? this.data.activeRoom?.id.split(":")[0];
    if (this.data.showFloorplan && activeRoomId === roomId) {
      this.refreshHero(this.data.currentIndex, true);
    }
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

  attachPlanJob(job: RenderJob, preferredViewKey?: string) {
    const tasks = planTasksFromJobs([job]);
    const roomId = job.room_id || job.scenes?.[0]?.plan_room_id || "";
    const focalKey = preferredViewKey || (roomId && job.focal_zone ? `${roomId}:${job.focal_zone}` : roomId);
    const task = tasks[focalKey] ?? tasks[roomId];
    if (!task) return;
    this.planTasks = { ...this.planTasks, ...tasks, ...(preferredViewKey ? { [preferredViewKey]: task } : {}) };
    if (isHttpUrl(task.resultImageUrl)) {
      this.recordJobVersion(focalKey, roomId || undefined, {
        jobId: task.jobId,
        version: task.version,
        imageUrl: task.resultImageUrl!,
        baseImageUrl: task.baseImageUrl ?? "",
        userPrompt: task.userPrompt ?? "",
        status: task.jobStatus,
      });
    }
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
    const actualRoomId = room.roomId ?? room.id.split(":")[0];
    const task = this.planTasks[room.id] ?? this.planTasks[actualRoomId];
    const state = planTaskState(task);
    if (state === "running") return;

    if (state === "ready" && !(await this.confirmNewRender(room.roomName))) {
      return;
    }

    this.flushDirtyThumb(room.id);
    const camera = this.activeCameraFor(room.id);
    if (!camera) {
      wx.showToast({ title: "正在准备 3D 视角，请稍后再试", icon: "none" });
      return;
    }

    this.progressStart[room.id] = Date.now();
    this.setData({ generating: true, showBaseCompare: false, refineOpen: false });
    this.refreshHero(this.data.currentIndex, this.data.showFloorplan);

    try {
      const renderer = await this.ensureThumbRenderer();
      if (!renderer) {
        throw new Error("3D 离屏渲染器初始化失败，请重试");
      }
      const elevation = document.rooms[actualRoomId]?.floorElevation ?? 0;
      const capture = await renderer.captureAiBaseFrame(document, camera, elevation);

      const nextJob = await createPlanRenderJob(
        {
          baseImagePath: capture.filePath,
          payload: {
            plan_id: document.source.kujialePlanId,
            structure_snapshot_id: document.source.structureSnapshotId,
            room_id: actualRoomId,
            room_type: room.roomType || document.rooms[actualRoomId]?.type || undefined,
            room_label: room.roomName,
            focal_zone: room.focalZone ?? "default",
            style_template_id: style.id,
            clay_categories: capture.clayCategories,
          },
        },
        createIdempotencyKey(`plan-render-${room.id}`),
      );
      this.pickedAngle[room.id] = false;
      delete this.selectedVersionJobId[room.id];
      this.attachPlanJob(nextJob, room.id);
    } catch (error) {
      console.error("[render-result] createPlanRenderJob failed", error);
      delete this.progressStart[room.id];
      this.handleRenderApiError(error, room.id);
    } finally {
      this.setData({ generating: false });
      this.refreshHero(this.data.currentIndex, this.data.showFloorplan);
    }
  },

  handleRenderApiError(error: unknown, viewKey: string) {
    const code = getApiErrorCode(error);
    if (code === "base_image_blank") {
      this.pickedAngle[viewKey] = true;
      wx.showModal({
        title: "请调整 3D 视角",
        content: "当前镜头画面为空白，未消耗生成次数。请将 3D 视角对准房间内部后重拍。",
        showCancel: false,
        confirmText: "去调整",
      });
      return;
    }
    if (
      code === "base_image_too_large"
      || code === "base_image_invalid_dimensions"
      || code === "refinement_prompt_required"
    ) {
      wx.showToast({ title: getErrorMessage(error, "底图校验未通过，请重试"), icon: "none", duration: 2800 });
      return;
    }
    if (code === "room_render_in_progress") {
      void this.restorePlanTasks();
      wx.showToast({ title: getErrorMessage(error, "该房间正在生成中，请稍候"), icon: "none" });
      return;
    }
    if (error instanceof ApiError && error.statusCode === 409) {
      wx.showModal({
        title: "今日免费次数已用完",
        content: "今日免费生成次数（每日 5 次）已用完，请明日再试，或预约设计师为您定制方案。",
        cancelText: "明天再试",
        confirmText: "预约设计师",
        success: result => {
          if (result.confirm) this.handleConsultLead();
        },
      });
      return;
    }
    wx.showToast({ title: getErrorMessage(error, "生成失败，请稍后重试"), icon: "none" });
  },

  syncProgress() {
    const room = this.data.activeRoom;
    const rendering = this.data.mode === "plan" && !this.data.showFloorplan && !!room
      && (room.planState === "running" || (this.data.generating && room.planState !== "ready"));
    if (!rendering || !room) {
      this.stopProgress();
      if (this.data.rendering) this.setData({ rendering: false });
      return;
    }
    const actualRoomId = room.roomId ?? room.id.split(":")[0];
    const startedAt = this.progressStart[room.id] ?? (this.planTasks[room.id] ?? this.planTasks[actualRoomId])?.startedAt ?? Date.now();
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

  confirmNewRender(roomName: string): Promise<boolean> {
    return new Promise(resolve => wx.showModal({
      title: "重新生成",
      content: `将为${roomName}重新生成一张 4:3 效果图，消耗 1 次生成次数。`,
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
        const roomId = job.room_id || job.scenes?.[0]?.plan_room_id || "";
        if (Object.keys(tasks).length) {
          for (const [k, existing] of Object.entries(this.planTasks)) {
            if (existing.jobId === job.id) {
              const updated = tasks[k] ?? tasks[roomId];
              if (updated) this.planTasks[k] = updated;
            }
          }
          this.planTasks = { ...this.planTasks, ...tasks };
          const directUrl = getJobResultImageUrl(job);
          if (isHttpUrl(directUrl)) {
            const viewKey = job.focal_zone && roomId ? `${roomId}:${job.focal_zone}` : roomId;
            this.recordJobVersion(viewKey, roomId || undefined, {
              jobId: job.id,
              version: job.version ?? 1,
              imageUrl: directUrl,
              baseImageUrl: getJobBaseImageUrl(job),
              userPrompt: job.user_prompt ?? "",
              status: job.status,
            });
          }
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
    if (!jobId) return;

    this.setData({ errorMessage: "", loading: true });

    try {
      const job = await getRenderJob(jobId);
      saveLatestRenderJob(job);
      this.renderJob(job);
      void this.hydrateJobVersions(job);
    } catch (error) {
      this.setData({
        errorMessage: getErrorMessage(error, "结果刷新失败"),
      });
    } finally {
      this.setData({ loading: false });
    }
  },

  async hydrateJobVersions(job: RenderJob) {
    const rootId = job.root_job_id || job.id;
    const key = job.room_id || job.id;
    const currentUrl = getJobResultImageUrl(job);
    if (isHttpUrl(currentUrl)) {
      this.recordJobVersion(key, job.room_id || undefined, {
        jobId: job.id,
        version: job.version ?? 1,
        imageUrl: currentUrl,
        baseImageUrl: getJobBaseImageUrl(job),
        userPrompt: job.user_prompt ?? "",
        status: job.status,
      });
    }
    try {
      const list = await listUserRenderJobs();
      const family = list.filter(
        (item: RenderJobListItem) => (item.root_job_id || item.id) === rootId && isHttpUrl(item.result_image_url),
      );
      for (const item of family) {
        this.recordJobVersion(key, job.room_id || undefined, {
          jobId: item.id,
          version: item.version ?? 1,
          imageUrl: item.result_image_url!,
          baseImageUrl: item.preview_image_url || item.base_image_url || "",
          userPrompt: item.user_prompt ?? "",
          status: item.status,
        });
      }
      this.refreshRoomControls();
    } catch {
      // 忽略非阻断版本加载失败。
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
      styleName: job.style_template?.name ?? this.data.styleName,
    });

    this.applyIndex(index);
  },

  applyIndex(index: number) {
    const prevViewId = this.data.activeRoom?.id;
    const rooms = this.data.rooms;
    const total = rooms.length;
    const counterText = total > 0 ? `${index + 1} / ${total}` : "";
    if (prevViewId && rooms[index]?.id !== prevViewId) {
      this.flushDirtyThumb(prevViewId);
      this.setData({ showBaseCompare: false, refineOpen: false });
    }

    this.setData({ currentIndex: index, counterText });
    this.refreshHero(index, this.data.showFloorplan);
  },

  refreshHero(index: number, showFloorplan: boolean) {
    const activeRoom = this.data.rooms[index] ?? null;

    if (showFloorplan) {
      this.disposeLivePreviewer();
      const job = this.data.job;
      const actualRoomId = activeRoom ? (activeRoom.roomId ?? activeRoom.id.split(":")[0]) : "";
      const floorplanUrl = actualRoomId ? this.floorplans[actualRoomId] ?? "" : "";
      if (this.data.mode === "plan" && floorplanUrl) {
        this.setData({
          activeRoom, heroMode: "floorplan", live3dActive: false, floorplanUrl, heroThumb: "", heroLoading: false,
        });
        this.syncProgress();
        this.refreshRoomControls();
        return;
      }
      if (this.data.mode === "plan" && actualRoomId) void this.loadFloorplan(actualRoomId);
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

    const showImage = !!activeRoom?.isReady && !this.pickedAngle[activeRoom.id];
    if (activeRoom && showImage) {
      this.disposeLivePreviewer();
      this.setData({ activeRoom, heroMode: "image", live3dActive: false, heroThumb: "", heroLoading: false });
      this.syncProgress();
      this.refreshRoomControls();
      return;
    }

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
      placeholderSub: activeRoom?.statusText ?? (this.data.job ? getResultStatusCopy(this.data.job).note : "效果图生成后将在此展示"),
    });
    this.syncProgress();
    this.refreshRoomControls();
  },
});
