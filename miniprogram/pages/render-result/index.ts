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
import {
  buildGalleryFromJobs,
  loadStudioChat,
  mergeServerGalleryIntoChat,
  saveStudioChat,
  type StudioChatMessage,
  type StudioGalleryItem,
} from "./chat-store";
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

interface RefineTarget {
  jobId: string;
  roomId: string;
  roomLabel: string;
  roomType: string;
  focalZone: string;
  version: number;
  styleTemplateId: string;
}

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

const nextMessageId = (prefix: string): string =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

Page({
  data: {
    activePromptMap: {} as Record<string, boolean>,
    activeRoom: null as RoomView | null,
    activeVersions: [] as RoomVersionItem[],
    activeVersionJobId: "",
    areaText: "--",
    cameraMode: "rotate" as "rotate" | "move",
    chatScrollIntoView: "",
    counterText: "",
    currentIndex: 0,
    detailPrompts: DETAIL_PROMPTS,
    draftPrompt: "",
    errorMessage: "",
    floorplanUrl: "",
    galleryCount: 0,
    generating: false,
    hasCustomCamera: false,
    heroLoading: false,
    heroMode: "placeholder" as "image" | "floorplan" | "live3d" | "placeholder",
    heroThumb: "",
    job: null as RenderJob | null,
    jobId: "",
    lightingPrompts: LIGHTING_PROMPTS,
    live3dActive: false,
    liveFovText: "",
    loading: false,
    mode: "job" as "job" | "plan",
    navPaddingRight: 16,
    onlyCurrentRoom: false,
    placeholderSub: "调好 3D 视角后点击下方「生成」即可开始",
    placeholderTitle: "准备 3D 视角中",
    planName: "",
    quota: null as QuotaSummary | null,
    refinePrompts: REFINE_PROMPTS,
    refineTarget: null as RefineTarget | null,
    renderPercent: 0,
    renderStage: "",
    rendering: false,
    rooms: [] as RoomView[],
    selectedStyleId: "",
    sheetOpen: false,
    sheetStatusText: "点击展开对话与效果图",
    sheetTab: "chat" as "chat" | "gallery",
    showFloorplan: false,
    statusBarHeight: 44,
    styleName: "",
    styles: [] as StyleTemplate[],
    viewerCompareOn: true,
    viewerCounterText: "",
    viewerItem: null as StudioGalleryItem | null,
    viewerOpen: false,
    viewerSliderPos: 50,
    visibleChatMessages: [] as StudioChatMessage[],
    visibleGalleryItems: [] as StudioGalleryItem[],
  },

  planDocument: null as Document | null,
  planEntries: [] as PlanRoomEntry[],
  planTasks: {} as Record<string, PlanRoomTask>,
  roomVersions: {} as Record<string, RoomVersionItem[]>,
  chatMessages: [] as StudioChatMessage[],
  galleryItems: [] as StudioGalleryItem[],
  viewerItems: [] as StudioGalleryItem[],
  viewerIndex: 0,
  planTimer: null as number | null,
  planPollInFlight: false,
  pageVisible: false,
  planThumbs: {} as Record<string, string>,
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
  thumbCapturing: {} as Record<string, boolean>,
  camerasLoaded: false,
  thumbFailed: {} as Record<string, boolean>,
  livePreviewer: null as RoomCameraPreviewer | null,
  liveMounting: false,
  live3dUnsupported: false,
  liveDrag: null as { x: number; y: number; pinchDist: number } | null,
  dirtyThumbViewId: "",
  safePointCheckers: {} as Record<string, PointSafeCheck>,
  loadedThumbModule: null as ThumbnailModule | null,

  noop() {
    // 阻止抽屉与弹层滚动/触摸穿透至底层 WebGL 画布。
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
    this.roomVersions = {};
    this.chatMessages = [];
    this.galleryItems = [];
    this.viewerItems = [];
    this.viewerIndex = 0;
    this.planThumbs = {};
    this.floorplans = {};
    this.progressStart = {};
    this.defaultCameras = {};
    this.customCameras = {};
    this.thumbCapturing = {};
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

    void this.loadQuotaAndStyles();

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

    this.setData({ jobId, sheetOpen: true, sheetTab: "chat" });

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

  handleSelectIndex(event: WechatMiniprogram.TouchEvent) {
    const index = Number(event.currentTarget.dataset.index ?? -1);
    if (Number.isNaN(index) || index < 0 || index >= this.data.rooms.length) return;
    if (this.data.sheetOpen || this.data.showFloorplan) {
      this.setData({ sheetOpen: false, showFloorplan: false });
    }
    this.applyIndex(index);
  },

  handleToggleFloorplan() {
    const showFloorplan = !this.data.showFloorplan;
    this.setData({ showFloorplan, sheetOpen: false });
    this.refreshHero(this.data.currentIndex, showFloorplan);
  },

  // ── 底部抽屉（对话 / 效果图宫格 + 空间筛选） ──

  handleToggleSheet() {
    const nextOpen = !this.data.sheetOpen;
    if (nextOpen) this.disposeLivePreviewer();
    this.setData({ sheetOpen: nextOpen });
    if (!nextOpen) this.refreshHero(this.data.currentIndex, this.data.showFloorplan);
  },

  handleCloseSheet() {
    if (!this.data.sheetOpen) return;
    this.setData({ sheetOpen: false });
    this.refreshHero(this.data.currentIndex, this.data.showFloorplan);
  },

  handleSwitchSheetTab(event: WechatMiniprogram.TouchEvent) {
    const tab = event.currentTarget.dataset.tab;
    if (tab !== "chat" && tab !== "gallery") return;
    this.disposeLivePreviewer();
    this.setData({ sheetOpen: true, sheetTab: tab });
  },

  handleToggleScopeFilter() {
    const onlyCurrentRoom = !this.data.onlyCurrentRoom;
    this.setData({ onlyCurrentRoom });
    this.syncDrawerViews();
  },

  currentPlanStorageKey(): string {
    return this.planDocument?.source.kujialePlanId
      || this.data.job?.floor_plan_snapshot?.source_plan_id
      || this.data.jobId
      || "";
  },

  persistChat() {
    const userId = getSession()?.user_id ?? "";
    const planKey = this.currentPlanStorageKey();
    if (userId && planKey) {
      saveStudioChat(userId, planKey, this.chatMessages);
    }
  },

  pushChatMessage(message: Omit<StudioChatMessage, "id" | "createdAt"> & { id?: string }) {
    const entry: StudioChatMessage = {
      ...message,
      id: message.id ?? nextMessageId(message.role),
      createdAt: Date.now(),
    };
    this.chatMessages = [...this.chatMessages, entry].slice(-60);
    this.persistChat();
    this.syncDrawerViews(entry.id);
  },

  updateChatMessageByJobId(jobId: string, updater: (msg: StudioChatMessage) => StudioChatMessage) {
    let matched = false;
    this.chatMessages = this.chatMessages.map(msg => {
      if (msg.jobId !== jobId) return msg;
      matched = true;
      return updater(msg);
    });
    if (matched) {
      this.persistChat();
      this.syncDrawerViews();
    }
  },

  upsertGalleryItem(item: StudioGalleryItem) {
    if (!item.jobId || !isHttpUrl(item.imageUrl)) return;
    const next = this.galleryItems.filter(existing => existing.jobId !== item.jobId);
    next.unshift(item);
    next.sort((a, b) => b.updatedAt - a.updatedAt || b.version - a.version);
    this.galleryItems = next;
    this.syncDrawerViews();
  },

  syncDrawerViews(scrollToId?: string) {
    const activeRoom = this.data.activeRoom;
    const activeRoomId = activeRoom?.roomId ?? activeRoom?.id.split(":")[0] ?? "";
    const activeRoomName = activeRoom?.roomName ?? "";
    const filterByRoom = this.data.onlyCurrentRoom && Boolean(activeRoomId || activeRoomName);

    const visibleChatMessages = filterByRoom
      ? this.chatMessages.filter(
        msg => (msg.roomId && msg.roomId === activeRoomId)
          || (msg.roomLabel && msg.roomLabel === activeRoomName),
      )
      : this.chatMessages;

    const visibleGalleryItems = filterByRoom
      ? this.galleryItems.filter(
        item => (item.roomId && item.roomId === activeRoomId)
          || (item.roomLabel && item.roomLabel === activeRoomName),
      )
      : this.galleryItems;

    const count = this.galleryItems.length;
    const hasRunning = Object.values(this.planTasks).some(t => planTaskState(t) === "running");
    const sheetStatusText = hasRunning
      ? `正在生成效果图 (${this.data.renderPercent}%) · 点击查看进度`
      : count > 0
        ? `已生成 ${count} 张效果图 · 点击展开对话/效果图`
        : "对话与效果图 · 调好视角直接点下方「生成」";

    const patch: Record<string, unknown> = {
      galleryCount: count,
      sheetStatusText,
      visibleChatMessages,
      visibleGalleryItems,
    };
    if (scrollToId) patch.chatScrollIntoView = scrollToId;
    this.setData(patch);
  },

  // ── 风格与快捷提示词（底部常驻创作栏） ──

  handleSelectStyle(event: WechatMiniprogram.TouchEvent) {
    const styleId = String(event.currentTarget.dataset.id ?? "");
    const target = this.data.styles.find(s => s.id === styleId);
    if (!target || target.id === this.data.selectedStyleId) return;
    saveSelectedStyleTemplate(target);
    this.setData({ selectedStyleId: target.id, styleName: target.name });
  },

  updateDraftPrompt(next: string) {
    const chips = this.data.refineTarget
      ? REFINE_PROMPTS
      : [...LIGHTING_PROMPTS, ...DETAIL_PROMPTS];
    this.setData({
      draftPrompt: next,
      activePromptMap: activeChipMap(next, chips),
    });
  },

  handleDraftInput(event: WechatMiniprogram.Input) {
    this.updateDraftPrompt(String(event.detail.value ?? ""));
  },

  handleToggleLightingPrompt(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id ?? "");
    const chip = LIGHTING_PROMPTS.find(c => c.id === id);
    if (!chip || this.data.generating) return;
    this.updateDraftPrompt(toggleExclusivePromptInDraft(this.data.draftPrompt, chip, LIGHTING_PROMPTS));
  },

  handleToggleDetailPrompt(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id ?? "");
    const chip = DETAIL_PROMPTS.find(c => c.id === id);
    if (!chip || this.data.generating) return;
    this.updateDraftPrompt(togglePromptInDraft(this.data.draftPrompt, chip));
  },

  handleToggleRefinePrompt(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id ?? "");
    const chip = REFINE_PROMPTS.find(c => c.id === id);
    if (!chip || this.data.generating) return;
    this.updateDraftPrompt(togglePromptInDraft(this.data.draftPrompt, chip));
  },

  handleStartRefine(event: WechatMiniprogram.TouchEvent) {
    const jobId = String(event.currentTarget.dataset.jobId ?? "");
    if (!jobId) return;
    const fromGallery = this.galleryItems.find(item => item.jobId === jobId);
    const fromChat = this.chatMessages.find(msg => msg.jobId === jobId);
    const active = this.data.activeRoom;
    const target: RefineTarget = {
      jobId,
      roomId: fromGallery?.roomId || fromChat?.roomId || active?.roomId || active?.id.split(":")[0] || "",
      roomLabel: fromGallery?.roomLabel || fromChat?.roomLabel || active?.roomName || "空间",
      roomType: fromGallery?.roomType || active?.roomType || "",
      focalZone: fromGallery?.focalZone || active?.focalZone || "default",
      version: fromGallery?.version || fromChat?.version || active?.version || 1,
      styleTemplateId: fromGallery?.styleTemplateId || fromChat?.styleTemplateId || this.data.selectedStyleId || "",
    };
    this.disposeLivePreviewer();
    this.setData({
      refineTarget: target,
      draftPrompt: "",
      activePromptMap: {},
      viewerOpen: false,
      sheetOpen: true,
      sheetTab: "chat",
    });
  },

  handleCancelRefine() {
    this.setData({
      refineTarget: null,
      draftPrompt: "",
      activePromptMap: {},
    });
  },

  // ── 高清查看弹层 + 滑动拉杆「对比 3D」 + 左右翻页 ──

  handleOpenViewer(event: WechatMiniprogram.TouchEvent) {
    const jobId = String(event.currentTarget.dataset.jobId ?? "");
    const sourceList = this.data.visibleGalleryItems.length > 0
      ? this.data.visibleGalleryItems
      : this.galleryItems;
    if (sourceList.length === 0) return;
    const idx = jobId ? sourceList.findIndex(item => item.jobId === jobId) : 0;
    this.viewerItems = [...sourceList];
    this.viewerIndex = idx >= 0 ? idx : 0;
    this.syncViewerState(true);
  },

  syncViewerState(resetSlider = false) {
    const item = this.viewerItems[this.viewerIndex] ?? null;
    if (!item) {
      this.setData({ viewerOpen: false, viewerItem: null });
      return;
    }
    const canCompare = Boolean(item.baseImageUrl);
    this.disposeLivePreviewer();
    this.setData({
      viewerOpen: true,
      viewerItem: item,
      viewerCounterText: `${this.viewerIndex + 1}/${this.viewerItems.length}`,
      viewerCompareOn: resetSlider ? canCompare : (canCompare && this.data.viewerCompareOn),
      ...(resetSlider ? { viewerSliderPos: 50 } : {}),
    });
  },

  handleCloseViewer() {
    this.setData({ viewerOpen: false });
    if (!this.data.sheetOpen) {
      this.refreshHero(this.data.currentIndex, this.data.showFloorplan);
    }
  },

  handleViewerPrev() {
    if (this.viewerItems.length < 2) return;
    this.viewerIndex = (this.viewerIndex - 1 + this.viewerItems.length) % this.viewerItems.length;
    this.syncViewerState(true);
  },

  handleViewerNext() {
    if (this.viewerItems.length < 2) return;
    this.viewerIndex = (this.viewerIndex + 1) % this.viewerItems.length;
    this.syncViewerState(true);
  },

  handleViewerToggleCompare() {
    if (!this.data.viewerItem?.baseImageUrl) {
      wx.showToast({ title: "该效果图暂无 3D 原视角底图", icon: "none" });
      return;
    }
    this.setData({ viewerCompareOn: !this.data.viewerCompareOn });
  },

  handleViewerSliderChange(event: WechatMiniprogram.SliderChange | WechatMiniprogram.SliderChanging) {
    const pos = Number(event.detail.value ?? 50);
    if (!Number.isNaN(pos)) {
      this.setData({ viewerSliderPos: Math.max(0, Math.min(100, pos)) });
    }
  },

  handleViewerRefine() {
    const item = this.data.viewerItem;
    if (!item) return;
    this.setData({
      viewerOpen: false,
      refineTarget: {
        jobId: item.jobId,
        roomId: item.roomId,
        roomLabel: item.roomLabel,
        roomType: item.roomType,
        focalZone: item.focalZone,
        version: item.version,
        styleTemplateId: item.styleTemplateId || this.data.selectedStyleId,
      },
      draftPrompt: "",
      activePromptMap: {},
      sheetOpen: true,
      sheetTab: "chat",
    });
  },

  async handleSaveImage(event?: WechatMiniprogram.TouchEvent) {
    const urlFromData = event?.currentTarget?.dataset?.url as string | undefined;
    const imageUrl = urlFromData || this.data.viewerItem?.imageUrl || this.data.activeRoom?.imageUrl;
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

  handleConsultLead(event?: WechatMiniprogram.TouchEvent) {
    const jobIdFromBtn = event?.currentTarget?.dataset?.jobId as string | undefined;
    const styleFromBtn = event?.currentTarget?.dataset?.styleId as string | undefined;
    const renderJobId = jobIdFromBtn
      || this.data.viewerItem?.jobId
      || this.data.activeVersionJobId
      || this.data.activeRoom?.jobId
      || this.data.job?.id
      || "";
    const snapshotId = this.planDocument?.source.structureSnapshotId
      || this.data.job?.floor_plan_snapshot?.id
      || "";
    const styleTemplateId = styleFromBtn
      || this.data.viewerItem?.styleTemplateId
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
    this.chatMessages = owner ? loadStudioChat(owner, plan.plan_id) : [];

    this.setData({
      areaText: formatArea(plan.area_square_meters ?? 0),
      errorMessage: "",
      planName: plan.name ?? "",
      selectedStyleId: savedStyle?.id ?? this.data.selectedStyleId,
      styleName: savedStyle?.name ?? this.data.styleName,
    });
    this.renderPlanRooms();
    this.syncDrawerViews();
    void this.restorePlanTasks();
    void this.loadPlanThumbnails();
  },

  taskForEntry(entry: PlanRoomEntry): PlanRoomTask | undefined {
    return this.planTasks[entry.id] ?? this.planTasks[entry.roomId];
  },

  renderPlanRooms() {
    const document = this.planDocument;
    if (!document) return;
    const entries = this.planEntries.length ? this.planEntries : planRooms(document);
    const prevId = this.data.activeRoom?.id;
    const rooms = entries.map(entry => {
      const task = this.taskForEntry(entry);
      const view = planRoomView(entry, task, this.planThumbs[entry.id]);
      return { ...view, thumbLoading: !view.thumbUrl && this.viewPending(entry.id) };
    });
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
        const fromSummary = planTasksFromSpaceSummary(summary);
        this.planTasks = { ...this.planTasks, ...fromSummary };
      }
      this.renderPlanRooms();
      this.syncPlanPolling();
      await this.hydratePlanHistory();
    } catch {
      // 历史恢复是非阻断兜底。
    }
  },

  async hydratePlanHistory() {
    const document = this.planDocument;
    if (!document) return;
    try {
      const list = await listUserRenderJobs();
      const gallery = buildGalleryFromJobs(
        list,
        document.source.structureSnapshotId,
        document.source.kujialePlanId,
      );
      this.galleryItems = gallery;
      this.chatMessages = mergeServerGalleryIntoChat(this.chatMessages, gallery);
      this.persistChat();
      this.syncDrawerViews();
    } catch {
      // 忽略非阻断历史加载失败。
    }
  },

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
  },

  activeCameraFor(viewId: string): AdjustableCamera | undefined {
    return this.customCameras[viewId] ?? this.defaultCameras[viewId];
  },

  viewPending(viewId: string): boolean {
    if (this.data.mode !== "plan") return false;
    if (!this.camerasLoaded) return true;
    if (!this.activeCameraFor(viewId)) return false;
    return !this.planThumbs[viewId] && !this.thumbFailed[viewId];
  },

  // ── 统一提交入口：首图直出 或 多轮微调（原地触发，自动拉起对话抽屉） ──

  async handleSubmitStudio() {
    if (this.data.refineTarget) {
      await this.handleSubmitRefine();
      return;
    }
    await this.handleGenerateRoom();
  },

  async handleGenerateRoom() {
    const room = this.data.activeRoom;
    const document = this.planDocument;
    const styleId = this.data.selectedStyleId || getSelectedStyleTemplate()?.id || "";
    const styleLabel = this.data.styleName || getSelectedStyleTemplate()?.name || "默认风格";
    if (this.data.mode !== "plan" || !room || !document || this.data.generating) return;
    if (!styleId) {
      wx.showToast({ title: "请先选择装修风格", icon: "none" });
      return;
    }
    const actualRoomId = room.roomId ?? room.id.split(":")[0];
    const task = this.planTasks[room.id] ?? this.planTasks[actualRoomId];
    if (planTaskState(task) === "running") {
      this.setData({ sheetOpen: true, sheetTab: "chat" });
      wx.showToast({ title: "该房间正在生成中，请稍候", icon: "none" });
      return;
    }
    const camera = this.activeCameraFor(room.id);
    if (!camera) {
      wx.showToast({ title: "正在准备 3D 视角，请稍后再试", icon: "none" });
      return;
    }

    const userPrompt = this.data.draftPrompt.trim();
    const pendingMsgId = nextMessageId("ai-pending");
    this.pushChatMessage({
      role: "user",
      text: `${styleLabel} · ${room.roomName}${userPrompt ? ` · ${userPrompt}` : ""}`,
      roomId: actualRoomId,
      roomLabel: room.roomName,
    });
    this.pushChatMessage({
      id: pendingMsgId,
      role: "ai",
      text: `正在绘制「${room.roomName}」4:3 效果图，预计 1～2 分钟…`,
      roomId: actualRoomId,
      roomLabel: room.roomName,
      status: "QUEUED",
    });

    this.progressStart[room.id] = Date.now();
    this.disposeLivePreviewer();
    this.setData({
      generating: true,
      draftPrompt: "",
      activePromptMap: {},
      sheetOpen: true,
      sheetTab: "chat",
      showFloorplan: false,
    });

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
            style_template_id: styleId,
            clay_categories: capture.clayCategories,
            ...(userPrompt ? { user_prompt: userPrompt } : {}),
          },
        },
        createIdempotencyKey(`plan-render-${room.id}`),
      );

      this.chatMessages = this.chatMessages.map(msg =>
        msg.id === pendingMsgId
          ? { ...msg, jobId: nextJob.id, version: nextJob.version ?? 1, styleTemplateId: styleId }
          : msg,
      );
      this.persistChat();
      this.attachPlanJob(nextJob, room.id);
      void this.refreshQuota();
    } catch (error) {
      console.error("[render-result] createPlanRenderJob failed", error);
      delete this.progressStart[room.id];
      this.chatMessages = this.chatMessages.map(msg =>
        msg.id === pendingMsgId
          ? { ...msg, text: getErrorMessage(error, "生成失败，请稍后重试"), isError: true, status: "FAILED" }
          : msg,
      );
      this.persistChat();
      this.syncDrawerViews();
      this.handleRenderApiError(error);
    } finally {
      this.setData({ generating: false });
      this.syncProgress();
    }
  },

  async handleSubmitRefine() {
    const target = this.data.refineTarget;
    const prompt = this.data.draftPrompt.trim();
    if (!target || this.data.generating) return;
    if (!prompt) {
      wx.showToast({ title: "请输入具体微调要求", icon: "none" });
      return;
    }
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

    const pendingMsgId = nextMessageId("ai-refine");
    this.pushChatMessage({
      role: "user",
      text: `微调 ${target.roomLabel} v${target.version}：${prompt}`,
      roomId: target.roomId,
      roomLabel: target.roomLabel,
    });
    this.pushChatMessage({
      id: pendingMsgId,
      role: "ai",
      text: `正在基于 v${target.version} 生成新版本，预计 1 分钟…`,
      roomId: target.roomId,
      roomLabel: target.roomLabel,
      status: "QUEUED",
    });

    const viewKey = target.roomId ? `${target.roomId}:${target.focalZone}` : target.jobId;
    this.progressStart[viewKey] = Date.now();
    this.setData({
      generating: true,
      refineTarget: null,
      draftPrompt: "",
      activePromptMap: {},
      sheetOpen: true,
      sheetTab: "chat",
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
      this.chatMessages = this.chatMessages.map(msg =>
        msg.id === pendingMsgId
          ? { ...msg, jobId: nextJob.id, version: nextJob.version ?? target.version + 1, styleTemplateId }
          : msg,
      );
      this.persistChat();
      this.attachPlanJob(nextJob, viewKey);
      void this.refreshQuota();
    } catch (error) {
      delete this.progressStart[viewKey];
      this.chatMessages = this.chatMessages.map(msg =>
        msg.id === pendingMsgId
          ? { ...msg, text: getErrorMessage(error, "微调失败，请稍后重试"), isError: true, status: "FAILED" }
          : msg,
      );
      this.persistChat();
      this.syncDrawerViews();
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
      this.setData({ sheetOpen: false });
      this.refreshHero(this.data.currentIndex, this.data.showFloorplan);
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
    this.syncJobIntoChatAndGallery(job);
    this.renderPlanRooms();
    this.syncPlanPolling();
  },

  syncJobIntoChatAndGallery(job: RenderJob) {
    const imageUrl = getJobResultImageUrl(job);
    const baseImageUrl = getJobBaseImageUrl(job);
    const roomLabel = job.room_label || this.data.activeRoom?.roomName || "空间";
    const version = job.version ?? 1;

    if (job.status === "SUCCEEDED" && isHttpUrl(imageUrl)) {
      this.upsertGalleryItem({
        jobId: job.id,
        roomId: job.room_id || "",
        roomLabel,
        roomType: job.room_type || "",
        focalZone: job.focal_zone || "default",
        version,
        imageUrl,
        baseImageUrl,
        styleTemplateId: job.style_template?.id || this.data.selectedStyleId || "",
        userPrompt: job.user_prompt || "",
        updatedAt: Date.parse(job.updated_at || job.created_at || "") || Date.now(),
      });
      this.updateChatMessageByJobId(job.id, msg => ({
        ...msg,
        text: `${roomLabel} · v${version} 已生成`,
        imageUrl,
        baseImageUrl: baseImageUrl || msg.baseImageUrl,
        version,
        status: "SUCCEEDED",
        isError: false,
      }));
    } else if (job.status === "FAILED" || job.status === "EXPIRED") {
      const copy = getResultStatusCopy(job);
      this.updateChatMessageByJobId(job.id, msg => ({
        ...msg,
        text: `${copy.title}：${copy.note}（已自动退还本次额度）`,
        status: job.status,
        isError: true,
      }));
      void this.refreshQuota();
    }
  },

  // ── 满屏实时 3D 视角手势调节 ──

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
      if (!this.data.live3dActive || this.data.sheetOpen || this.data.viewerOpen || this.unloaded) return;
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
      // 忽略单帧绘制异常。
    }
    const fovText = `${Math.round(camera.fov_horizontal_deg)}°`;
    const hasCustom = Boolean(this.customCameras[room.id]);
    const patch: Record<string, unknown> = {};
    if (fovText !== this.data.liveFovText) patch.liveFovText = fovText;
    if (hasCustom !== this.data.hasCustomCamera) patch.hasCustomCamera = hasCustom;
    if (Object.keys(patch).length) this.setData(patch);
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
    if (this.data.sheetOpen || this.data.viewerOpen) {
      this.handleCloseSheet();
      return;
    }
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
        this.applyRoomCamera(room.id, adjustCameraView(current, 0, 0, (this.liveDrag.pinchDist - dist) * 0.12));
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
  },

  handleViewFovStep(event: WechatMiniprogram.TouchEvent) {
    const room = this.data.activeRoom;
    const current = room ? this.activeCameraFor(room.id) : undefined;
    if (!this.data.live3dActive || !room || !current || this.data.generating) return;
    const delta = Number(event.currentTarget.dataset.delta ?? 0);
    if (!delta) return;
    this.applyRoomCamera(room.id, adjustCameraView(current, 0, 0, delta));
  },

  handleResetCamera() {
    const room = this.data.activeRoom;
    const def = room ? this.defaultCameras[room.id] : undefined;
    if (!room || !def || !this.customCameras[room.id] || this.data.generating) return;
    this.applyRoomCamera(room.id, cloneCamera(def));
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

  // ── 轮询与估算进度 ──

  syncProgress() {
    const runningTask = Object.entries(this.planTasks).find(([, task]) => planTaskState(task) === "running");
    const rendering = Boolean(runningTask) || this.data.generating;
    if (!rendering) {
      this.stopProgress();
      if (this.data.rendering) {
        this.setData({ rendering: false });
        this.syncDrawerViews();
      }
      return;
    }
    const key = runningTask?.[0] ?? this.data.activeRoom?.id ?? "current";
    const startedAt = this.progressStart[key] ?? runningTask?.[1].startedAt ?? Date.now();
    this.progressStart[key] = startedAt;
    const { percent, stage } = estimateProgress(Date.now() - startedAt);
    this.setData({ rendering: true, renderPercent: percent, renderStage: stage });
    this.syncDrawerViews();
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
          this.syncJobIntoChatAndGallery(job);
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
      void this.hydrateJobHistory(job);
    } catch (error) {
      this.setData({ errorMessage: getErrorMessage(error, "结果刷新失败") });
    } finally {
      this.setData({ loading: false });
    }
  },

  async hydrateJobHistory(job: RenderJob) {
    try {
      const list = await listUserRenderJobs();
      const gallery = buildGalleryFromJobs(
        list,
        job.floor_plan_snapshot?.id,
        job.floor_plan_snapshot?.source_plan_id,
      );
      if (gallery.length > 0) {
        this.galleryItems = gallery;
        this.chatMessages = mergeServerGalleryIntoChat(this.chatMessages, gallery);
        this.syncDrawerViews();
      }
    } catch {
      // 忽略非阻断历史任务加载。
    }
  },

  renderJob(job: RenderJob) {
    const rooms = toJobRooms(job);
    const area = job.floor_plan_snapshot?.area_square_meters ?? 0;
    const index = Math.min(this.data.currentIndex, Math.max(rooms.length - 1, 0));

    this.syncJobIntoChatAndGallery(job);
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
    const rooms = this.data.rooms;
    const total = rooms.length;
    const counterText = total > 0 ? `${index + 1} / ${total}` : "";
    this.setData({ currentIndex: index, counterText });
    this.refreshHero(index, this.data.showFloorplan);
    if (this.data.onlyCurrentRoom) this.syncDrawerViews();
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
      return;
    }

    // 方案模式：未展开抽屉/弹层时展示大视野 3D 实时取景；展开时卸载 canvas 避免原生层级遮挡。
    const liveCamera = this.data.mode === "plan" && activeRoom && !this.live3dUnsupported
      ? this.activeCameraFor(activeRoom.id)
      : undefined;
    if (activeRoom && liveCamera) {
      if (this.data.sheetOpen || this.data.viewerOpen) {
        this.disposeLivePreviewer();
        this.setData({ activeRoom, heroMode: "live3d", live3dActive: true, heroLoading: false });
        return;
      }
      this.setData({
        activeRoom,
        heroMode: "live3d",
        live3dActive: true,
        heroLoading: false,
      });
      this.ensureLivePreviewer();
      return;
    }

    // 历史任务模式（mode === "job"）且已出图时，直接展示成品效果图背景。
    if (activeRoom?.isReady) {
      this.disposeLivePreviewer();
      this.setData({ activeRoom, heroMode: "image", live3dActive: false, heroLoading: false });
      return;
    }

    this.disposeLivePreviewer();
    this.setData({
      activeRoom,
      heroMode: "placeholder",
      live3dActive: false,
      heroLoading: !!activeRoom && this.viewPending(activeRoom.id),
      placeholderTitle: activeRoom?.placeholderTitle ?? (this.data.job ? getResultStatusCopy(this.data.job).title : "效果图准备中"),
      placeholderSub: activeRoom?.statusText ?? (this.data.job ? getResultStatusCopy(this.data.job).note : "调好 3D 视角后点击下方「生成」"),
    });
  },
});
