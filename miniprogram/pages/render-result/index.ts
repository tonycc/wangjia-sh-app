import type { RenderAsset, RenderJob, RenderScene } from "../../models/render";
import {
  getResultSourceLabel,
  getResultStatusCopy,
  getSceneFailureCopy,
  getSceneResultKind,
  getSceneStatusText,
  getShadowQualityText,
  getSelectedRenderAssets,
  getSelectedSceneAsset,
} from "../../models/render";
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
  previewPlanRenderCameras,
  retryRenderScene,
  saveLatestRenderJob,
} from "../../services/api";
import { planStorage } from "../../services/plan-document/local";
import type { Document } from "../../services/plan-document/model";
import type { PlanRenderCamera } from "../../services/api";
import type { PlanRoomTask, RoomView } from "./plan-rooms";
import { estimateProgress, planRoomView, planRooms, planTaskState, planTasksFromJobs } from "./plan-rooms";
// 仅类型引用：缩略图渲染器在设计分包内，运行时经 require.async 按需加载。
import type { RoomThumbnailRenderer } from "../../pkg-design/lib/plan-editor/view3d/thumbnails";
import { loadThumbnailModule, type ThumbnailModule } from "./thumbnail-loader";


const ROOM_TYPE_TEXT: Record<string, string> = {
  balcony: "阳台",
  bathroom: "卫生间",
  bedroom: "主卧",
  dining_room: "餐厅",
  kitchen: "厨房",
  living_room: "客厅",
  restaurant: "餐厅",
  second_bedroom: "次卧",
  study: "书房",
};

const ROOM_SHORT_TEXT: Record<string, string> = {
  balcony: "阳",
  bathroom: "卫",
  bedroom: "卧",
  dining_room: "餐",
  kitchen: "厨",
  living_room: "厅",
  restaurant: "餐",
  second_bedroom: "卧",
  study: "书",
};

function getRoomName(scene: RenderScene, index: number): string {
  return ROOM_TYPE_TEXT[scene.room_type] || scene.room_type || `空间 ${index + 1}`;
}

function getShortName(scene: RenderScene, roomName: string): string {
  return ROOM_SHORT_TEXT[scene.room_type] || roomName.charAt(0) || "图";
}

function isDisplayableImageUrl(imageUrl: string): boolean {
  return imageUrl.startsWith("http://") || imageUrl.startsWith("https://");
}

function toRooms(
  job: RenderJob,
  recentByRoom: Record<string, RenderAsset> = {},
): RoomView[] {
  const scenes = job.scenes ?? [];

  if (scenes.length === 0) {
    return getSelectedRenderAssets(job)
      .filter((asset) => isDisplayableImageUrl(asset.image_url))
      .map((asset, index) => ({
        id: asset.id,
        roomName: `空间 ${index + 1}`,
        shortName: "图",
        imageUrl: asset.image_url,
        previewUrl: asset.image_url,
        isReady: true,
        placeholderTitle: "效果图已生成",
        qualityText: "尚无质量报告",
        resultKind: "ai_result",
        sourceLabel: "AI 效果图",
        statusText: "完成",
        sizeText: `${asset.width} × ${asset.height}`,
      }));
  }

  return scenes.map((scene, index) => {
    const selectedAsset = getSelectedSceneAsset(scene);
    const recentAsset = scene.structure_room_id
      ? recentByRoom[scene.structure_room_id]
      : undefined;
    const resultKind = getSceneResultKind(scene, recentAsset);
    const chosenAsset = selectedAsset ?? recentAsset;
    const asset = chosenAsset && isDisplayableImageUrl(chosenAsset.image_url)
      ? selectedAsset
        ? selectedAsset
        : recentAsset
      : undefined;
    const isReady = Boolean(asset);
    const roomName = getRoomName(scene, index);
    const failureCopy = !asset && (
      scene.status === "FAILED" || scene.status === "SUCCEEDED"
    )
      ? getSceneFailureCopy(scene)
      : null;

    return {
      id: scene.id,
      roomName,
      shortName: getShortName(scene, roomName),
      imageUrl: asset?.image_url ?? "",
      previewUrl: asset?.image_url ?? "",
      isReady,
      placeholderTitle: (
        resultKind === "camera_preview"
          ? "当前机位预览已保留"
          : failureCopy?.title ?? `我的${roomName}效果图`
      ),
      qualityText: getShadowQualityText(scene),
      resultKind,
      sourceLabel: getResultSourceLabel(resultKind),
      statusText: (
        resultKind === "recent_result"
          ? "当前任务未生成新图，正在展示最近一次结果"
          : failureCopy?.note ?? getSceneStatusText(scene)
      ),
      sizeText: asset ? `${asset.width} × ${asset.height}` : "",
    };
  });
}

function formatArea(area: number): string {
  if (area <= 0) {
    return "--";
  }
  return `${Math.round(area)}㎡`;
}

Page({
  data: {
    activeRoom: null as RoomView | null,
    areaText: "--",
    counterText: "",
    currentIndex: 0,
    errorMessage: "",
    // image：效果图；floorplan：我的户型图；placeholder：未出图（有视角缩略图时以其为底）。
    heroMode: "placeholder" as "image" | "floorplan" | "placeholder",
    heroThumb: "",
    floorplanUrl: "",
    // 方案模式：当前房间正在生成时显示进度（按等待时间估算）。
    rendering: false,
    renderPercent: 0,
    renderStage: "",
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

  recentByRoom: {} as Record<string, RenderAsset>,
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
    this.thumbRenderer?.dispose();
    this.thumbRenderer = null;
  },

  onLoad(options: Record<string, string | undefined>) {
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
    const rooms = planRooms(document).map(room => planRoomView(
      room.id, room.name, this.planTasks[room.id], this.planThumbs[room.id],
    ));
    this.setData({ rooms });
    this.applyIndex(Math.min(this.data.currentIndex, Math.max(rooms.length - 1, 0)));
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

  // 按服务端自动取景的机位（与建单时一致）在本机逐房间截图，填入底部空间栏；失败时保留文字占位。
  async loadPlanThumbnails() {
    const document = this.planDocument;
    if (!document) return;
    const run = ++this.thumbRun;
    const rooms = planRooms(document);
    const cameras: Record<string, PlanRenderCamera> = {};
    try {
      const preview = await previewPlanRenderCameras({
        plan_id: document.source.kujialePlanId,
        document,
        room_ids: rooms.map(room => room.id),
      });
      for (const item of preview.cameras ?? []) {
        if (item.camera) cameras[item.room_id] = item.camera;
      }
    } catch {
      return;
    }
    if (run !== this.thumbRun || this.planDocument !== document) return;
    const renderer = await this.ensureThumbRenderer();
    if (!renderer) return;
    // 当前查看的房间优先截图。
    const current = this.data.rooms[this.data.currentIndex]?.id;
    const ordered = [...rooms].sort((a, b) => Number(b.id === current) - Number(a.id === current));
    for (const room of ordered) {
      const camera = cameras[room.id];
      if (!camera) continue;
      try {
        const url = await renderer.capture(document, camera, document.rooms[room.id]?.floorElevation ?? 0);
        if (run !== this.thumbRun) return;
        this.planThumbs = { ...this.planThumbs, [room.id]: url };
        this.renderPlanRooms();
      } catch {
        // 单个房间截图失败不影响其余房间。
      }
    }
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
                // 截图画布像素比上限 2，导出尺寸已固定，更高只会增加显存占用。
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
    this.progressStart[room.id] = Date.now();
    this.setData({ generating: true });
    this.syncProgress();
    try {
      if (state === "failed" && task) {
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
        { plan_id: document.source.kujialePlanId, document, room_id: room.id, style_template_id: style.id },
        createIdempotencyKey(`plan-render-${room.id}`),
      );
      this.attachPlanJob(job);
    } catch (error) {
      if (getApiErrorCode(error) === "room_render_in_progress") void this.restorePlanTasks();
      else delete this.progressStart[room.id];
      wx.showToast({ title: getErrorMessage(error, "生成失败，请稍后重试"), icon: "none" });
    } finally {
      this.setData({ generating: false });
      this.syncProgress();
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
      for (const jobId of jobIds) {
        try {
          this.attachPlanJob(await getRenderJob(jobId));
        } catch {
          // 单次轮询失败等待下一轮。
        }
      }
    } finally {
      this.planPollInFlight = false;
      this.syncPlanPolling();
    }
  },

  // ── Data loading ──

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
      void this.loadRecentResults(job);
    } catch (error) {
      this.setData({
        errorMessage: getErrorMessage(error, "结果刷新失败"),
      });
    } finally {
      this.setData({ loading: false });
    }
  },

  renderJob(job: RenderJob) {
    const rooms = toRooms(job, this.recentByRoom);
    const area = job.floor_plan_snapshot?.area_square_meters ?? 0;
    const index = Math.min(this.data.currentIndex, Math.max(rooms.length - 1, 0));

    this.setData({
      areaText: formatArea(area),
      job,
      rooms,
    });

    this.applyIndex(index);
  },

  async loadRecentResults(job: RenderJob) {
    const missingRoomIds = new Set(
      (job.scenes ?? [])
        .filter((scene) => !getSelectedSceneAsset(scene))
        .map((scene) => scene.structure_room_id)
        .filter((roomId): roomId is string => Boolean(roomId)),
    );
    if (missingRoomIds.size === 0) return;

    try {
      const sourcePlanId = job.floor_plan_snapshot?.source_plan_id;
      if (!sourcePlanId) return;
      const jobs = await listUserRenderJobs();
      for (const item of jobs.slice(0, 8)) {
        if (item.id === job.id) continue;
        if (item.floor_plan_snapshot?.source_plan_id !== sourcePlanId) continue;
        const previous = await getRenderJob(item.id);
        for (const scene of previous.scenes ?? []) {
          const roomId = scene.structure_room_id;
          const asset = getSelectedSceneAsset(scene);
          if (roomId && missingRoomIds.has(roomId) && asset) {
            this.recentByRoom[roomId] = asset;
            missingRoomIds.delete(roomId);
          }
        }
        if (missingRoomIds.size === 0) break;
      }
      this.renderJob(job);
    } catch {
      // 最近结果是非阻断兜底；当前任务状态仍可正常展示。
    }
  },

  applyIndex(index: number) {
    const rooms = this.data.rooms;
    const total = rooms.length;
    const counterText = total > 0 ? `${index + 1} / ${total}` : "";

    this.setData({ currentIndex: index, counterText });
    this.refreshHero(index, this.data.showFloorplan);
  },

  refreshHero(index: number, showFloorplan: boolean) {
    const activeRoom = this.data.rooms[index] ?? null;

    if (showFloorplan) {
      const job = this.data.job;
      const floorplanUrl = activeRoom ? this.floorplans[activeRoom.id] ?? "" : "";
      if (this.data.mode === "plan" && floorplanUrl) {
        this.setData({ activeRoom, heroMode: "floorplan", floorplanUrl, heroThumb: "" });
        this.syncProgress();
        return;
      }
      if (this.data.mode === "plan" && activeRoom) void this.loadFloorplan(activeRoom.id);
      this.setData({
        activeRoom,
        heroMode: "placeholder",
        heroThumb: "",
        placeholderTitle: this.data.mode === "plan" ? "户型图绘制中" : "原始户型图",
        placeholderSub: (this.data.mode === "plan" ? this.data.planName : job?.floor_plan_snapshot?.name) || "户型结构图",
      });
      this.syncProgress();
      return;
    }

    if (activeRoom && activeRoom.isReady) {
      this.setData({ activeRoom, heroMode: "image", heroThumb: "" });
      this.syncProgress();
      return;
    }

    this.setData({
      activeRoom,
      heroMode: "placeholder",
      heroThumb: activeRoom?.thumbUrl ?? "",
      placeholderTitle: activeRoom?.placeholderTitle ?? (this.data.job ? getResultStatusCopy(this.data.job).title : "效果图准备中"),
      placeholderSub: activeRoom?.statusText ?? (this.data.job ? getResultStatusCopy(this.data.job).note : "效果图生成后将在此展示"),
    });
    this.syncProgress();
  },
});
