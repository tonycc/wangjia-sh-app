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
  getTodayQuota,
  listStyleTemplates,
  listUserRenderJobs,
  saveLatestRenderJob,
  saveSelectedStyleTemplate,
  type QuotaSummary,
  type StyleTemplate,
} from "../../services/api";
import { planStorage } from "../../services/plan-document/local";
import type { Document } from "../../services/plan-document/model";
import { buildGalleryFromJobs, type StudioGalleryItem } from "./chat-store";
import { formatArea, toJobRooms } from "./job-rooms";
import type {
  AdjustableCamera,
  PlanRoomEntry,
  PlanRoomTask,
  RoomView,
} from "./plan-rooms";
import {
  adjustCameraView,
  camerasEqual,
  estimateProgress,
  planRoomView,
  planRooms,
  planTaskState,
  planTasksFromJobs,
  planTasksFromSpaceSummary,
} from "./plan-rooms";
import {
  DETAIL_PROMPTS,
  LIGHTING_PROMPTS,
  REFINE_PROMPTS,
  activeChipMap,
  toggleExclusivePromptInDraft,
  togglePromptInDraft,
} from "./render-prompts";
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
    activePromptMap: {} as Record<string, boolean>,
    activeResult: null as StudioGalleryItem | null,
    activeRoom: null as RoomView | null,
    activeTab: "3d" as "3d" | "result",
    activeVersions: [] as StudioGalleryItem[],
    areaText: "--",
    compareOn: false,
    compareSliderPos: 50,
    currentIndex: 0,
    detailPrompts: DETAIL_PROMPTS,
    errorMessage: "",
    floorplanUrl: "",
    galleryCount: 0,
    galleryItems: [] as StudioGalleryItem[],
    generating: false,
    hasCustomCamera: false,
    hasPrefPrompt: false,
    heroLoading: false,
    heroMode: "placeholder" as "image" | "floorplan" | "live3d" | "placeholder",
    job: null as RenderJob | null,
    jobId: "",
    lightingPrompts: LIGHTING_PROMPTS,
    live3dActive: false,
    loading: false,
    mode: "job" as "job" | "plan",
    navPaddingRight: 16,
    placeholderSub: "拖动旋转视角 · 选风格直接生成",
    placeholderTitle: "正在准备 3D 视角…",
    planName: "",
    prefPrompt: "",
    quota: null as QuotaSummary | null,
    refinePrompts: REFINE_PROMPTS,
    renderPercent: 0,
    renderStage: "",
    rendering: false,
    resultFilter: "all",
    resultImageStatus: "idle" as "idle" | "loading" | "loaded" | "error" | "retrying",
    resultRoomFilters: [] as string[],
    rooms: [] as RoomView[],
    selectedStyleId: "",
    sheetDraft: "",
    sheetMode: "" as "" | "pref" | "refine",
    showFloorplan: false,
    statusBarHeight: 44,
    styleName: "",
    styles: [] as StyleTemplate[],
  },

  planDocument: null as Document | null,
  planEntries: [] as PlanRoomEntry[],
  planTasks: {} as Record<string, PlanRoomTask>,
  allGallery: [] as StudioGalleryItem[],
  selectedResultJobId: "",
  planTimer: null as number | null,
  planPollInFlight: false,
  pageVisible: false,
  thumbRenderer: null as RoomThumbnailRenderer | null,
  thumbRun: 0,
  unloaded: false,
  thumbModule: null as Promise<ThumbnailModule | null> | null,
  floorplans: {} as Record<string, string>,
  floorplanPending: "",
  progressStart: {} as Record<string, number>,
  progressTimer: null as number | null,
  defaultCameras: {} as Record<string, AdjustableCamera>,
  customCameras: {} as Record<string, AdjustableCamera>,
  camerasLoaded: false,
  livePreviewer: null as RoomCameraPreviewer | null,
  liveMounting: false,
  live3dUnsupported: false,
  liveDrag: null as { x: number; y: number; pinchDist: number } | null,
  loadedThumbModule: null as ThumbnailModule | null,

  noop() {
    // 阻止浮层手势穿透。
  },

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
    this.allGallery = [];
    this.selectedResultJobId = "";
    this.floorplans = {};
    this.progressStart = {};
    this.defaultCameras = {};
    this.customCameras = {};
    this.camerasLoaded = false;
    this.livePreviewer = null;
    this.liveMounting = false;
    this.live3dUnsupported = false;
    this.liveDrag = null;
    this.loadedThumbModule = null;

    const { statusBarHeight, windowWidth } = wx.getWindowInfo();
    const menu = wx.getMenuButtonBoundingClientRect();
    this.setData({
      navPaddingRight: windowWidth - menu.left + 16,
      statusBarHeight,
    });

    void this.loadQuotaAndStyles();

    if (options.mode === "plan") {
      this.setData({ mode: "plan", activeTab: "3d" });
      this.loadPlanRooms();
      return;
    }

    const latestJob = getLatestRenderJob();
    const jobId = options.jobId ? decodeURIComponent(options.jobId) : latestJob?.id ?? "";
    if (!jobId) {
      this.setData({ errorMessage: "暂时无法找到渲染任务" });
      return;
    }

    this.setData({ jobId, mode: "job", activeTab: "result" });
    if (latestJob?.id === jobId) {
      this.renderJob(latestJob);
    }
    void this.loadJob();
  },

  async onPullDownRefresh() {
    try {
      void this.loadQuotaAndStyles();
      if (this.data.mode === "plan") {
        this.loadPlanRooms();
        return;
      }
      await this.loadJob();
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  async loadQuotaAndStyles() {
    const selectedStyle = getSelectedStyleTemplate();
    if (selectedStyle) {
      this.setData({ selectedStyleId: selectedStyle.id, styleName: selectedStyle.name });
    }
    const [quotaRes, stylesRes] = await Promise.allSettled([
      getTodayQuota(),
      listStyleTemplates(),
    ]);
    const patch: Record<string, unknown> = {};
    if (quotaRes.status === "fulfilled" && quotaRes.value) {
      patch.quota = quotaRes.value;
    }
    if (stylesRes.status === "fulfilled" && Array.isArray(stylesRes.value)) {
      patch.styles = stylesRes.value;
      if (!selectedStyle && stylesRes.value.length > 0) {
        patch.selectedStyleId = stylesRes.value[0].id;
        patch.styleName = stylesRes.value[0].name;
      }
    }
    if (Object.keys(patch).length > 0 && !this.unloaded) {
      this.setData(patch);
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

  // ── 顶栏双页签切换：「3D 取景」|「成片 (N)」 ──

  handleSwitchTab(event: WechatMiniprogram.TouchEvent) {
    const tab = event.currentTarget.dataset.tab;
    if (tab !== "3d" && tab !== "result") return;
    if (tab === "3d" && this.data.mode !== "plan") return;
    if (tab === this.data.activeTab) return;

    if (tab === "result") {
      this.disposeLivePreviewer();
      const activeName = this.data.activeRoom?.roomName ?? "";
      const hasForCurrent = activeName && this.allGallery.some(i => i.roomLabel === activeName);
      const nextFilter = hasForCurrent
        ? activeName
        : (this.allGallery[0]?.roomLabel ?? "all");
      this.setData({
        activeTab: "result",
        compareOn: false,
        compareSliderPos: 50,
        resultFilter: nextFilter,
        showFloorplan: false,
      });
      this.syncResultView();
      return;
    }

    this.setData({
      activeTab: "3d",
      compareOn: false,
      showFloorplan: false,
    });
    this.refreshHero(this.data.currentIndex, false);
  },

  handleSelectIndex(event: WechatMiniprogram.TouchEvent) {
    const index = Number(event.currentTarget.dataset.index ?? -1);
    if (Number.isNaN(index) || index < 0 || index >= this.data.rooms.length) return;
    if (this.data.activeTab !== "3d" || this.data.showFloorplan) {
      this.setData({ activeTab: "3d", showFloorplan: false, compareOn: false });
    }
    this.applyIndex(index);
  },

  handleSelectResultFilter(event: WechatMiniprogram.TouchEvent) {
    const filter = String(event.currentTarget.dataset.filter ?? "all");
    this.setData({ resultFilter: filter, compareOn: false, compareSliderPos: 50 });
    this.syncResultView();
  },

  handleSelectGalleryCard(event: WechatMiniprogram.TouchEvent) {
    const jobId = String(event.currentTarget.dataset.jobId ?? "");
    const target = this.allGallery.find(item => item.jobId === jobId);
    if (!target) return;
    this.selectedResultJobId = target.jobId;
    this.setData({
      activeTab: "result",
      resultFilter: target.roomLabel,
      compareOn: false,
      compareSliderPos: 50,
    });
    this.syncResultView();
  },

  handleSelectVersion(event: WechatMiniprogram.TouchEvent) {
    const jobId = String(event.currentTarget.dataset.jobId ?? "");
    if (!jobId) return;
    this.selectedResultJobId = jobId;
    this.setData({ compareOn: false, compareSliderPos: 50 });
    this.syncResultView();
  },

  syncResultView() {
    const roomFilters: string[] = [];
    for (const item of this.allGallery) {
      if (item.roomLabel && !roomFilters.includes(item.roomLabel)) {
        roomFilters.push(item.roomLabel);
      }
    }

    let filter = this.data.resultFilter;
    if (filter !== "all" && !roomFilters.includes(filter)) {
      filter = roomFilters[0] ?? "all";
    }

    const sameRoom = filter === "all"
      ? []
      : this.allGallery
        .filter(item => item.roomLabel === filter)
        .sort((a, b) => a.version - b.version || a.updatedAt - b.updatedAt);

    const activeResult = filter === "all"
      ? null
      : (sameRoom.find(i => i.jobId === this.selectedResultJobId) ?? sameRoom[sameRoom.length - 1] ?? null);

    if (activeResult) {
      this.selectedResultJobId = activeResult.jobId;
    }

    const prevImageUrl = this.data.activeResult?.imageUrl ?? "";
    const nextImageUrl = activeResult?.imageUrl ?? "";
    let resultImageStatus = this.data.resultImageStatus;
    if (!nextImageUrl) {
      resultImageStatus = "idle";
    } else if (nextImageUrl !== prevImageUrl || resultImageStatus === "idle" || resultImageStatus === "retrying") {
      resultImageStatus = "loading";
    }

    this.setData({
      activeResult,
      activeVersions: sameRoom,
      galleryCount: this.allGallery.length,
      galleryItems: this.allGallery,
      resultFilter: filter,
      resultImageStatus,
      resultRoomFilters: roomFilters,
    });
  },

  handleResultImageLoad() {
    if (this.data.resultImageStatus !== "loaded") {
      this.setData({ resultImageStatus: "loaded" });
    }
  },

  handleResultImageError() {
    if (this.data.resultImageStatus !== "error") {
      this.setData({ resultImageStatus: "error" });
    }
  },

  async handleRetryResultImage() {
    const active = this.data.activeResult;
    if (!active?.jobId) return;
    this.setData({ resultImageStatus: "retrying" });
    try {
      const fresh = await getRenderJob(active.jobId);
      if (this.unloaded) return;
      this.syncJobToGallery(fresh);
      if (this.data.resultImageStatus === "retrying") {
        this.setData({ resultImageStatus: "loading" });
      }
    } catch {
      if (!this.unloaded) {
        this.setData({ resultImageStatus: "error" });
        wx.showToast({ title: "刷新图片失败，请稍后重试", icon: "none" });
      }
    }
  },

  upsertGalleryItem(item: StudioGalleryItem) {
    if (!item.jobId || !isHttpUrl(item.imageUrl)) return;
    const next = this.allGallery.filter(existing => existing.jobId !== item.jobId);
    next.unshift(item);
    next.sort((a, b) => b.updatedAt - a.updatedAt || b.version - a.version);
    this.allGallery = next;
    this.syncResultView();
  },

  // ── 风格切换、偏好弹层与改一改微调弹层 ──

  handleSelectStyle(event: WechatMiniprogram.TouchEvent) {
    const styleId = String(event.currentTarget.dataset.id ?? "");
    const target = this.data.styles.find(s => s.id === styleId);
    if (!target || target.id === this.data.selectedStyleId) return;
    saveSelectedStyleTemplate(target);
    this.setData({ selectedStyleId: target.id, styleName: target.name });
  },

  handleOpenPrefSheet() {
    this.disposeLivePreviewer();
    const draft = this.data.prefPrompt;
    this.setData({
      sheetMode: "pref",
      sheetDraft: draft,
      activePromptMap: activeChipMap(draft, [...LIGHTING_PROMPTS, ...DETAIL_PROMPTS]),
    });
  },

  handleOpenRefineSheet() {
    if (!this.data.activeResult?.jobId || this.data.generating) return;
    this.setData({
      sheetMode: "refine",
      sheetDraft: "",
      activePromptMap: {},
    });
  },

  handleCloseSheet() {
    const wasPref = this.data.sheetMode === "pref";
    this.setData({ sheetMode: "", sheetDraft: "", activePromptMap: {} });
    if (wasPref && this.data.activeTab === "3d" && !this.data.showFloorplan) {
      this.refreshHero(this.data.currentIndex, false);
    }
  },

  updateSheetDraft(next: string) {
    const chips = this.data.sheetMode === "refine"
      ? REFINE_PROMPTS
      : [...LIGHTING_PROMPTS, ...DETAIL_PROMPTS];
    this.setData({
      sheetDraft: next,
      activePromptMap: activeChipMap(next, chips),
    });
  },

  handleSheetInput(event: WechatMiniprogram.Input) {
    this.updateSheetDraft(String(event.detail.value ?? ""));
  },

  handleToggleLightingPrompt(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id ?? "");
    const chip = LIGHTING_PROMPTS.find(c => c.id === id);
    if (!chip) return;
    this.updateSheetDraft(toggleExclusivePromptInDraft(this.data.sheetDraft, chip, LIGHTING_PROMPTS));
  },

  handleToggleDetailPrompt(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id ?? "");
    const chip = DETAIL_PROMPTS.find(c => c.id === id);
    if (!chip) return;
    this.updateSheetDraft(togglePromptInDraft(this.data.sheetDraft, chip));
  },

  handleToggleRefinePrompt(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id ?? "");
    const chip = REFINE_PROMPTS.find(c => c.id === id);
    if (!chip) return;
    this.updateSheetDraft(togglePromptInDraft(this.data.sheetDraft, chip));
  },

  async handleConfirmSheet() {
    const mode = this.data.sheetMode;
    const text = this.data.sheetDraft.trim();
    if (mode === "pref") {
      this.setData({
        prefPrompt: text,
        hasPrefPrompt: Boolean(text),
        sheetMode: "",
        sheetDraft: "",
        activePromptMap: {},
      });
      if (this.data.activeTab === "3d" && !this.data.showFloorplan) {
        this.refreshHero(this.data.currentIndex, false);
      }
      return;
    }

    if (mode === "refine") {
      if (!text) {
        wx.showToast({ title: "请输入修改要求", icon: "none" });
        return;
      }
      this.setData({ sheetMode: "", sheetDraft: "", activePromptMap: {} });
      await this.submitRefine(text);
    }
  },

  // ── 成片对比 3D、保存相册与预约设计师 ──

  handleToggleCompare() {
    if (!this.data.activeResult?.baseImageUrl) {
      wx.showToast({ title: "该成片暂无 3D 原视角底图", icon: "none" });
      return;
    }
    this.setData({ compareOn: !this.data.compareOn, compareSliderPos: 50 });
  },

  handleCompareSliderChange(event: WechatMiniprogram.SliderChange | WechatMiniprogram.SliderChanging) {
    const pos = Number(event.detail.value ?? 50);
    if (!Number.isNaN(pos)) {
      this.setData({ compareSliderPos: Math.max(0, Math.min(100, pos)) });
    }
  },

  async handleSaveImage() {
    const imageUrl = this.data.activeResult?.imageUrl || this.data.activeRoom?.imageUrl;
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

  handleConsultLead() {
    const active = this.data.activeResult;
    const renderJobId = active?.jobId || this.data.activeRoom?.jobId || this.data.job?.id || "";
    const snapshotId = this.planDocument?.source.structureSnapshotId
      || this.data.job?.floor_plan_snapshot?.id
      || "";
    const styleTemplateId = active?.styleTemplateId
      || this.data.selectedStyleId
      || getSelectedStyleTemplate()?.id
      || this.data.job?.style_template?.id
      || "";

    const params: string[] = [];
    if (renderJobId) params.push(`render_job_id=${encodeURIComponent(renderJobId)}`);
    if (snapshotId) params.push(`floor_plan_snapshot_id=${encodeURIComponent(snapshotId)}`);
    if (styleTemplateId) params.push(`style_template_id=${encodeURIComponent(styleTemplateId)}`);
    const query = params.length ? `?${params.join("&")}` : "";
    wx.navigateTo({ url: `/pages/lead-submit/index${query}` });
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
    const savedStyle = getSelectedStyleTemplate();
    this.setData({
      areaText: formatArea(plan.area_square_meters ?? 0),
      errorMessage: "",
      planName: plan.name ?? "",
      selectedStyleId: savedStyle?.id ?? this.data.selectedStyleId,
      styleName: savedStyle?.name ?? this.data.styleName,
    });
    this.renderPlanRooms();
    void this.restorePlanTasks();
    void this.loadLocalCameras();
  },

  taskForEntry(entry: PlanRoomEntry): PlanRoomTask | undefined {
    return this.planTasks[entry.id] ?? this.planTasks[entry.roomId];
  },

  renderPlanRooms() {
    const document = this.planDocument;
    if (!document) return;
    const entries = this.planEntries.length ? this.planEntries : planRooms(document);
    const prevId = this.data.activeRoom?.id;
    const rooms = entries.map(entry => planRoomView(entry, this.taskForEntry(entry)));
    const keptIdx = prevId ? rooms.findIndex(r => r.id === prevId) : -1;
    const nextIdx = keptIdx >= 0 ? keptIdx : Math.min(this.data.currentIndex, Math.max(rooms.length - 1, 0));
    this.setData({ rooms });
    this.applyIndex(nextIdx);
  },

  async restorePlanTasks() {
    const document = this.planDocument;
    const styleId = this.data.selectedStyleId || getSelectedStyleTemplate()?.id || "";
    if (!document) return;
    try {
      if (styleId) {
        const summary = await getRenderSpaceTaskSummary(document.source.structureSnapshotId, styleId);
        this.planTasks = { ...this.planTasks, ...planTasksFromSpaceSummary(summary) };
      }
      this.renderPlanRooms();
      this.syncPlanPolling();
      const list = await listUserRenderJobs();
      this.allGallery = buildGalleryFromJobs(
        list,
        document.source.structureSnapshotId,
        document.source.kujialePlanId,
      );
      this.syncResultView();
    } catch {
      // 历史恢复是非阻断兜底。
    }
  },

  async loadLocalCameras() {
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
  },

  activeCameraFor(viewId: string): AdjustableCamera | undefined {
    return this.customCameras[viewId] ?? this.defaultCameras[viewId];
  },

  // ── 首图生成与多轮微调 ──

  async handleGenerateRoom() {
    const room = this.data.activeRoom;
    const document = this.planDocument;
    const styleId = this.data.selectedStyleId || getSelectedStyleTemplate()?.id || "";
    if (this.data.mode !== "plan" || !room || !document || this.data.generating) return;
    if (!styleId) {
      wx.showToast({ title: "请先选择装修风格", icon: "none" });
      return;
    }
    const actualRoomId = room.roomId ?? room.id.split(":")[0];
    const task = this.planTasks[room.id] ?? this.planTasks[actualRoomId];
    if (planTaskState(task) === "running") {
      wx.showToast({ title: "该空间正在生成中，请稍候", icon: "none" });
      return;
    }
    const camera = this.activeCameraFor(room.id);
    if (!camera) {
      wx.showToast({ title: "正在准备 3D 视角，请稍后再试", icon: "none" });
      return;
    }

    const userPrompt = this.data.prefPrompt.trim();
    this.progressStart[room.id] = Date.now();
    this.disposeLivePreviewer();
    this.setData({
      generating: true,
      rendering: true,
      renderPercent: 2,
      renderStage: "正在导出 3:4 3D 底图…",
      showFloorplan: false,
      activeTab: "result",
      resultFilter: room.roomName,
    });

    try {
      const renderer = await this.ensureThumbRenderer();
      if (!renderer) throw new Error("3D 离屏渲染器初始化失败，请重试");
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
            style_template_id: styleId,
            clay_categories: capture.clayCategories,
            ...(userPrompt ? { user_prompt: userPrompt } : {}),
          },
        },
        createIdempotencyKey(`plan-render-${room.id}`),
      );
      this.attachPlanJob(nextJob, room.id);
      void this.refreshQuota();
    } catch (error) {
      console.error("[render-result] createPlanRenderJob failed", error);
      delete this.progressStart[room.id];
      this.setData({ rendering: false });
      this.handleRenderApiError(error);
    } finally {
      this.setData({ generating: false });
      this.syncProgress();
    }
  },

  async submitRefine(prompt: string) {
    const target = this.data.activeResult;
    if (!target || this.data.generating) return;
    const styleTemplateId = target.styleTemplateId
      || this.data.selectedStyleId
      || getSelectedStyleTemplate()?.id
      || this.data.job?.style_template?.id
      || "";
    const planKey = this.planDocument?.source.kujialePlanId
      || this.data.job?.floor_plan_snapshot?.source_plan_id
      || "local-plan";
    const snapshotId = this.planDocument?.source.structureSnapshotId
      || this.data.job?.floor_plan_snapshot?.id
      || undefined;

    const viewKey = target.roomId ? `${target.roomId}:${target.focalZone}` : target.jobId;
    this.progressStart[viewKey] = Date.now();
    this.setData({
      generating: true,
      rendering: true,
      renderPercent: 5,
      renderStage: `正在基于 v${target.version} 生成新版本…`,
      compareOn: false,
    });

    try {
      const nextJob = await createPlanRenderJob(
        {
          payload: {
            plan_id: planKey,
            structure_snapshot_id: snapshotId,
            room_id: target.roomId || undefined,
            room_type: target.roomType || undefined,
            room_label: target.roomLabel,
            focal_zone: target.focalZone || "default",
            style_template_id: styleTemplateId,
            parent_job_id: target.jobId,
            user_prompt: prompt,
          },
        },
        createIdempotencyKey(`plan-refine-${target.jobId}`),
      );
      this.attachPlanJob(nextJob, viewKey);
      void this.refreshQuota();
    } catch (error) {
      delete this.progressStart[viewKey];
      this.setData({ rendering: false });
      this.handleRenderApiError(error);
    } finally {
      this.setData({ generating: false });
      this.syncProgress();
    }
  },

  async refreshQuota() {
    try {
      const quota = await getTodayQuota();
      if (!this.unloaded) this.setData({ quota });
    } catch {
      // 忽略刷新额度失败。
    }
  },

  handleRenderApiError(error: unknown) {
    const code = getApiErrorCode(error);
    if (code === "base_image_blank") {
      this.setData({ activeTab: "3d" });
      this.refreshHero(this.data.currentIndex, false);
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

  attachPlanJob(job: RenderJob, preferredViewKey?: string) {
    const tasks = planTasksFromJobs([job]);
    const roomId = job.room_id || job.scenes?.[0]?.plan_room_id || "";
    const focalKey = preferredViewKey || (roomId && job.focal_zone ? `${roomId}:${job.focal_zone}` : roomId);
    const task = tasks[focalKey] ?? tasks[roomId];
    if (!task) return;
    this.planTasks = { ...this.planTasks, ...tasks, ...(preferredViewKey ? { [preferredViewKey]: task } : {}) };
    this.syncJobToGallery(job);
    this.renderPlanRooms();
    this.syncPlanPolling();
  },

  syncJobToGallery(job: RenderJob) {
    const imageUrl = getJobResultImageUrl(job);
    if (job.status === "SUCCEEDED" && isHttpUrl(imageUrl)) {
      const roomLabel = job.room_label || this.data.activeRoom?.roomName || "空间";
      const item: StudioGalleryItem = {
        jobId: job.id,
        roomId: job.room_id || "",
        roomLabel,
        roomType: job.room_type || "",
        focalZone: job.focal_zone || "default",
        version: job.version ?? 1,
        imageUrl,
        baseImageUrl: getJobBaseImageUrl(job),
        styleTemplateId: job.style_template?.id || this.data.selectedStyleId || "",
        styleName: job.style_template?.name || this.data.styleName || "",
        userPrompt: job.user_prompt || "",
        updatedAt: Date.parse(job.updated_at || job.created_at || "") || Date.now(),
      };
      this.selectedResultJobId = item.jobId;
      this.setData({ resultFilter: roomLabel, compareOn: false });
      this.upsertGalleryItem(item);
    } else if (job.status === "FAILED" || job.status === "EXPIRED") {
      const copy = getResultStatusCopy(job);
      wx.showToast({ title: `${copy.title}（已自动退还额度）`, icon: "none", duration: 2600 });
      void this.refreshQuota();
    }
  },

  // ── 3D 实时取景手势与辅助操作 ──

  handleToggleFloorplan() {
    const showFloorplan = !this.data.showFloorplan;
    this.setData({ showFloorplan });
    this.refreshHero(this.data.currentIndex, showFloorplan);
  },

  handleResetCamera() {
    const room = this.data.activeRoom;
    const def = room ? this.defaultCameras[room.id] : undefined;
    if (!room || !def || !this.customCameras[room.id] || this.data.generating) return;
    this.applyRoomCamera(room.id, cloneCamera(def));
  },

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
      if (
        !this.data.live3dActive
        || this.data.activeTab !== "3d"
        || this.data.showFloorplan
        || Boolean(this.data.sheetMode)
        || this.unloaded
      ) {
        return;
      }
      const module = await this.loadThumbModule();
      this.loadedThumbModule = module;
      if (!module?.RoomCameraPreviewer) {
        this.live3dUnsupported = true;
        if (!this.unloaded) this.refreshHero(this.data.currentIndex, this.data.showFloorplan);
        return;
      }
      const canvas = await this.canvasNode("#view3d");
      if (!this.data.live3dActive || this.data.activeTab !== "3d" || this.unloaded || !canvas) return;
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
    if (!document || !room || !camera || !this.data.live3dActive || this.data.activeTab !== "3d") return;
    const actualRoomId = room.roomId ?? room.id.split(":")[0];
    const elevation = document.rooms[actualRoomId]?.floorElevation ?? 0;
    try {
      this.livePreviewer?.render(document, camera, elevation);
    } catch {
      // 忽略单帧绘制异常。
    }
    const hasCustom = Boolean(this.customCameras[room.id]);
    if (hasCustom !== this.data.hasCustomCamera) {
      this.setData({ hasCustomCamera: hasCustom });
    }
  },

  applyRoomCamera(viewId: string, next: AdjustableCamera) {
    const def = this.defaultCameras[viewId];
    if (def && camerasEqual(next, def)) {
      delete this.customCameras[viewId];
    } else {
      this.customCameras[viewId] = cloneCamera(next);
    }
    this.renderLiveFrame();
  },

  handleViewTouchStart(event: WechatMiniprogram.TouchEvent) {
    const room = this.data.activeRoom;
    if (!this.data.live3dActive || this.data.activeTab !== "3d" || !room || !this.activeCameraFor(room.id) || this.data.generating) return;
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
    if (!this.data.live3dActive || this.data.activeTab !== "3d" || !room || !current || !this.liveDrag || this.data.generating) return;
    const touches = event.touches ?? [];
    if (touches.length >= 2) {
      const dist = touchDistance(touches);
      if (this.liveDrag.pinchDist > 0) {
        this.applyRoomCamera(room.id, adjustCameraView(current, 0, 0, (this.liveDrag.pinchDist - dist) * 0.12));
      }
      this.liveDrag.pinchDist = dist;
      return;
    }
    if (touches.length === 1) {
      const dx = touches[0].clientX - this.liveDrag.x;
      const dy = touches[0].clientY - this.liveDrag.y;
      this.liveDrag = { x: touches[0].clientX, y: touches[0].clientY, pinchDist: 0 };
      this.applyRoomCamera(room.id, adjustCameraView(current, dx * 0.006, dy * 4, 0));
    }
  },

  handleViewTouchEnd(event: WechatMiniprogram.TouchEvent) {
    const touches = event.touches ?? [];
    if (touches.length === 1) {
      this.liveDrag = { x: touches[0].clientX, y: touches[0].clientY, pinchDist: 0 };
      return;
    }
    this.liveDrag = null;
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
                const dpr = Math.max(2, Math.min(3, wx.getWindowInfo().pixelRatio || 2));
                this.thumbRenderer = new Renderer(item.node, item.width, item.height, dpr);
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

  // ── 轮询与进度估算 ──

  syncProgress() {
    const runningTask = Object.entries(this.planTasks).find(([, task]) => planTaskState(task) === "running");
    const rendering = Boolean(runningTask) || this.data.generating;
    if (!rendering) {
      this.stopProgress();
      if (this.data.rendering) this.setData({ rendering: false });
      return;
    }
    const key = runningTask?.[0] ?? this.data.activeRoom?.id ?? "current";
    const startedAt = this.progressStart[key] ?? runningTask?.[1].startedAt ?? Date.now();
    this.progressStart[key] = startedAt;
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
          this.syncJobToGallery(job);
          changed = true;
        }
      }
      if (changed) this.renderPlanRooms();
    } finally {
      this.planPollInFlight = false;
      this.syncPlanPolling();
      this.syncProgress();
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
      const list = await listUserRenderJobs().catch(() => []);
      const gallery = buildGalleryFromJobs(
        list,
        job.floor_plan_snapshot?.id,
        job.floor_plan_snapshot?.source_plan_id,
      );
      if (gallery.length > 0) {
        this.allGallery = gallery;
        this.syncResultView();
      }
    } catch (error) {
      this.setData({ errorMessage: getErrorMessage(error, "结果刷新失败") });
    } finally {
      this.setData({ loading: false });
    }
  },

  renderJob(job: RenderJob) {
    const rooms = toJobRooms(job);
    const area = job.floor_plan_snapshot?.area_square_meters ?? 0;
    const index = Math.min(this.data.currentIndex, Math.max(rooms.length - 1, 0));
    this.syncJobToGallery(job);
    this.setData({
      areaText: formatArea(area),
      job,
      rooms,
      selectedStyleId: job.style_template?.id ?? this.data.selectedStyleId,
      styleName: job.style_template?.name ?? this.data.styleName,
    });
    this.applyIndex(index);
  },

  applyIndex(index: number) {
    this.setData({ currentIndex: index });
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
        this.setData({ activeRoom, heroMode: "floorplan", live3dActive: false, floorplanUrl, heroLoading: false });
        return;
      }
      if (this.data.mode === "plan" && actualRoomId) void this.loadFloorplan(actualRoomId);
      this.setData({
        activeRoom,
        heroMode: "placeholder",
        live3dActive: false,
        heroLoading: false,
        placeholderTitle: this.data.mode === "plan" ? "户型图绘制中" : "原始户型图",
        placeholderSub: (this.data.mode === "plan" ? this.data.planName : job?.floor_plan_snapshot?.name) || "户型结构图",
      });
      return;
    }

    const liveCamera = this.data.mode === "plan" && activeRoom && !this.live3dUnsupported
      ? this.activeCameraFor(activeRoom.id)
      : undefined;
    if (activeRoom && liveCamera) {
      if (this.data.activeTab !== "3d" || Boolean(this.data.sheetMode)) {
        this.disposeLivePreviewer();
        this.setData({ activeRoom, heroMode: "live3d", live3dActive: true, heroLoading: false });
        return;
      }
      this.setData({ activeRoom, heroMode: "live3d", live3dActive: true, heroLoading: false });
      this.ensureLivePreviewer();
      return;
    }

    this.disposeLivePreviewer();
    this.setData({
      activeRoom,
      heroMode: "placeholder",
      live3dActive: false,
      heroLoading: !this.camerasLoaded && this.data.mode === "plan",
      placeholderTitle: activeRoom?.placeholderTitle ?? "正在准备 3D 视角…",
      placeholderSub: activeRoom?.statusText ?? "拖动旋转视角 · 选风格直接生成",
    });
  },
});
