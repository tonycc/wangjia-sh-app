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
  resolvePlanFurnitureModels,
  previewPlanRenderCameras,
  retryRenderScene,
  saveLatestRenderJob,
} from "../../services/api";
import { planStorage } from "../../services/plan-document/local";
import type { Document } from "../../services/plan-document/model";
import type { PlanRenderCamera } from "../../services/api";
import type { PlanRoomTask, RoomView } from "./plan-rooms";
import {
  angleLabel, cameraMatches, estimateProgress, planRoomView, planRooms, planTaskState, planTasksFromJobs,
} from "./plan-rooms";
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
    // 方案模式：当前房间的视角缩略图仍在绘制（机位未取回或截图未完成），显示加载效果代替静态占位。
    heroLoading: false,
    floorplanUrl: "",
    // 方案模式：当前房间正在生成时显示进度（按等待时间估算）。
    rendering: false,
    renderPercent: 0,
    renderStage: "",
    // 方案模式底部：左侧出图视角候选（done 为已生成效果图的视角），右侧渲染按钮文案（空串不显示）。
    showAngles: false,
    angleOptions: [] as { index: number; label: string; url: string; on: boolean; done: boolean }[],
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
  // 候选机位（第一个为推荐）、用户选中的序号及各候选缩略图。
  planCandidates: {} as Record<string, PlanRenderCamera[]>,
  chosenAngle: {} as Record<string, number>,
  angleThumbs: {} as Record<string, string[]>,
  // 用户本次手动点选过视角的房间；未点选时已出图房间显示效果图。
  pickedAngle: {} as Record<string, boolean>,
  // 服务端取不到机位的房间 → 错误码（如 no_safe_camera），用于提示原因并隐藏渲染按钮。
  cameraErrors: {} as Record<string, string>,
  // 机位预览请求已结束（成功或失败）；之前所有房间都视为视角加载中。
  camerasLoaded: false,
  // 截图失败或渲染器不可用的候选（房间:序号），不再显示加载中。
  thumbFailed: {} as Record<string, boolean>,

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
    // 原地修改的缓存对象每个页面实例单独创建，避免多次进入结果页时串用。
    this.planThumbs = {};
    this.floorplans = {};
    this.progressStart = {};
    this.planCandidates = {};
    this.chosenAngle = {};
    this.angleThumbs = {};
    this.pickedAngle = {};
    this.cameraErrors = {};
    this.camerasLoaded = false;
    this.thumbFailed = {};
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
    const rooms = planRooms(document).map(room => {
      const view = planRoomView(room.id, room.name, this.planTasks[room.id], this.planThumbs[room.id]);
      return { ...view, thumbLoading: !view.thumbUrl && this.viewPending(room.id) };
    });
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
      this.matchTaskAngles();
      this.renderPlanRooms();
      this.syncPlanPolling();
    } catch {
      // 恢复历史结果是非阻断兜底；房间仍可直接生成。
    }
  },

  // 按服务端自动取景的机位（与建单时一致）在本机逐房间截图，填入底部空间栏；失败时保留文字占位。
  // 同时取回「换个角度」候选，候选缩略图在用户展开选择时再绘制。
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
        candidate_count: 4,
      });
      const candidates: Record<string, PlanRenderCamera[]> = {};
      const errors: Record<string, string> = {};
      for (const item of preview.cameras ?? []) {
        const options = item.candidates?.length ? item.candidates : item.camera ? [item.camera] : [];
        if (options.length) candidates[item.room_id] = options;
        else if (item.error_code) errors[item.room_id] = item.error_code;
      }
      this.planCandidates = candidates;
      this.cameraErrors = errors;
      this.angleThumbs = {};
      this.thumbFailed = {};
      this.camerasLoaded = true;
    } catch {
      // 取不到机位时结束加载效果，回到文字占位。
      if (run === this.thumbRun) { this.camerasLoaded = true; this.renderPlanRooms(); }
      return;
    }
    if (run !== this.thumbRun || this.planDocument !== document) return;
    this.matchTaskAngles();
    // 当前查看的房间优先截图。
    const current = this.data.rooms[this.data.currentIndex]?.id;
    const ordered = [...rooms].sort((a, b) => Number(b.id === current) - Number(a.id === current));
    for (const room of ordered) {
      if (run !== this.thumbRun) return;
      await this.captureAngle(room.id, this.chosenAngle[room.id] ?? 0);
    }
    this.refreshAngleOptions();
    const active = this.data.activeRoom?.id;
    if (active && run === this.thumbRun) this.captureRoomAngles(active);
  },

  // 绘制某房间第 index 个候选的缩略图并缓存；选中的候选同步为该房间的视角缩略图。
  async captureAngle(roomId: string, index: number): Promise<string> {
    const document = this.planDocument;
    const camera = this.planCandidates[roomId]?.[index];
    const cached = this.angleThumbs[roomId]?.[index];
    if (cached || !document || !camera) return cached ?? "";
    const renderer = await this.ensureThumbRenderer();
    if (!renderer) { this.markThumbFailed(roomId, index); return ""; }
    try {
      const url = await renderer.capture(document, camera, document.rooms[roomId]?.floorElevation ?? 0);
      if (this.planDocument !== document || this.planCandidates[roomId]?.[index] !== camera) return "";
      const thumbs = [...(this.angleThumbs[roomId] ?? [])];
      thumbs[index] = url;
      this.angleThumbs = { ...this.angleThumbs, [roomId]: thumbs };
      if ((this.chosenAngle[roomId] ?? 0) === index) {
        this.planThumbs = { ...this.planThumbs, [roomId]: url };
        this.renderPlanRooms();
      } else if (this.data.activeRoom?.id === roomId) {
        this.refreshAngleOptions();
      }
      return url;
    } catch {
      // 单个截图失败不影响其余房间与候选。
      this.markThumbFailed(roomId, index);
      return "";
    }
  },

  markThumbFailed(roomId: string, index: number) {
    this.thumbFailed[`${roomId}:${index}`] = true;
    if ((this.chosenAngle[roomId] ?? 0) === index && !this.unloaded) this.renderPlanRooms();
  },

  /** 房间当前视角的缩略图是否仍在路上：机位未取回，或有机位但截图既未完成也未失败。 */
  viewPending(roomId: string): boolean {
    if (this.data.mode !== "plan") return false;
    if (!this.camerasLoaded) return true;
    if (this.cameraErrors[roomId] || !this.planCandidates[roomId]?.length) return false;
    const index = this.chosenAngle[roomId] ?? 0;
    return !this.angleThumbs[roomId]?.[index] && !this.thumbFailed[`${roomId}:${index}`];
  },

  // 最近任务所用机位对应的候选序号：自动取景记为推荐（0），用户机位按坐标匹配，匹配不到为 -1。
  taskAngle(roomId: string): number {
    const params = this.planTasks[roomId]?.scene.camera_params as { selection_mode?: string } | null | undefined;
    if (!params) return -1;
    if (params.selection_mode !== "user") return 0;
    return (this.planCandidates[roomId] ?? []).findIndex(camera => cameraMatches(params, camera));
  },

  // 已提交过的房间默认选中任务所用视角，保证预览与正在生成或已生成的画面一致。
  matchTaskAngles() {
    for (const roomId of Object.keys(this.planCandidates)) {
      if (this.pickedAngle[roomId]) continue;
      const index = this.taskAngle(roomId);
      if (index > 0) this.chosenAngle[roomId] = index;
    }
  },

  refreshAngleOptions() {
    const room = this.data.activeRoom;
    const options = room && this.data.mode === "plan" ? this.planCandidates[room.id] ?? [] : [];
    const chosen = room ? this.chosenAngle[room.id] ?? 0 : 0;
    const done = room && room.planState === "ready" ? this.taskAngle(room.id) : -1;
    this.setData({
      showAngles: this.data.mode === "plan" && !this.data.showFloorplan && options.length > 0,
      renderAction: room ? this.renderActionFor(room) : "",
      angleOptions: options.map((_, index) => ({
        index,
        label: angleLabel(index),
        url: room ? this.angleThumbs[room.id]?.[index] ?? "" : "",
        on: index === chosen,
        done: index === done,
      })),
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

  /** 当前选中的视角与最近任务所用机位是否相同（决定能否走沿用原机位的免费重试）。 */
  sameTaskAngle(roomId: string): boolean {
    const task = this.taskAngle(roomId);
    return task >= 0 ? task === (this.chosenAngle[roomId] ?? 0) : !this.pickedAngle[roomId];
  },

  // 当前房间的全部候选在切到该房间时依次绘制。
  captureRoomAngles(roomId: string) {
    const count = this.planCandidates[roomId]?.length ?? 0;
    void (async () => {
      for (let index = 0; index < count; index += 1) {
        if (this.data.activeRoom?.id !== roomId || this.unloaded) return;
        await this.captureAngle(roomId, index);
      }
    })();
  },

  handleSelectAngle(event: WechatMiniprogram.TouchEvent) {
    const room = this.data.activeRoom;
    const index = Number(event.currentTarget.dataset.index ?? -1);
    const options = room ? this.planCandidates[room.id] ?? [] : [];
    if (!room || this.data.generating || room.planState === "running") return;
    if (Number.isNaN(index) || index < 0 || index >= options.length) return;
    this.chosenAngle[room.id] = index;
    this.pickedAngle[room.id] = true;
    const url = this.angleThumbs[room.id]?.[index];
    if (url) this.planThumbs = { ...this.planThumbs, [room.id]: url };
    this.renderPlanRooms();
    if (!url) void this.captureAngle(room.id, index);
  },

  /** 用户选中的非推荐候选作为建单机位；推荐视角不传，由服务端自动取景（结果相同）。 */
  chosenCamera(roomId: string): PlanRenderCamera | undefined {
    const index = this.chosenAngle[roomId] ?? 0;
    return index > 0 ? this.planCandidates[roomId]?.[index] : undefined;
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
                // 已选风格且已登录时，缩略图家具换成该风格出图会用到的真实模型。
                const style = getSelectedStyleTemplate();
                const fetchModels = style && getSession()
                  ? (items: Parameters<typeof resolvePlanFurnitureModels>[0]["items"]) => resolvePlanFurnitureModels({ style_template_id: style.id, items })
                  : undefined;
                this.thumbRenderer = new Renderer(item.node, item.width, item.height, Math.min(2, wx.getWindowInfo().pixelRatio), fetchModels);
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
    const camera = this.chosenCamera(room.id);
    // 换了角度时不能走沿用原机位的免费重试。
    const sameAngle = this.sameTaskAngle(room.id);
    this.progressStart[room.id] = Date.now();
    this.setData({ generating: true });
    this.syncProgress();
    this.refreshAngleOptions();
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
          plan_id: document.source.kujialePlanId, document, room_id: room.id, style_template_id: style.id,
          ...(camera ? { camera } : {}),
        },
        createIdempotencyKey(`plan-render-${room.id}`),
      );
      // 新任务即以所选视角为准，之后已出图时直接显示效果图。
      this.pickedAngle[room.id] = false;
      this.attachPlanJob(job);
    } catch (error) {
      if (getApiErrorCode(error) === "room_render_in_progress") void this.restorePlanTasks();
      else delete this.progressStart[room.id];
      wx.showToast({ title: getErrorMessage(error, "生成失败，请稍后重试"), icon: "none" });
    } finally {
      this.setData({ generating: false });
      this.syncProgress();
      this.refreshAngleOptions();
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

    const changed = index !== this.data.currentIndex || !this.data.activeRoom;
    this.setData({ currentIndex: index, counterText });
    this.refreshHero(index, this.data.showFloorplan);
    const room = this.data.rooms[index];
    if (changed && room && this.data.mode === "plan") this.captureRoomAngles(room.id);
  },

  refreshHero(index: number, showFloorplan: boolean) {
    const activeRoom = this.data.rooms[index] ?? null;

    if (showFloorplan) {
      const job = this.data.job;
      const floorplanUrl = activeRoom ? this.floorplans[activeRoom.id] ?? "" : "";
      if (this.data.mode === "plan" && floorplanUrl) {
        this.setData({ activeRoom, heroMode: "floorplan", floorplanUrl, heroThumb: "", heroLoading: false });
        this.syncProgress();
    this.refreshAngleOptions();
        return;
      }
      if (this.data.mode === "plan" && activeRoom) void this.loadFloorplan(activeRoom.id);
      this.setData({
        activeRoom,
        heroMode: "placeholder",
        heroThumb: "",
        heroLoading: false,
        placeholderTitle: this.data.mode === "plan" ? "户型图绘制中" : "原始户型图",
        placeholderSub: (this.data.mode === "plan" ? this.data.planName : job?.floor_plan_snapshot?.name) || "户型结构图",
      });
      this.syncProgress();
    this.refreshAngleOptions();
      return;
    }

    // 已出图房间：未点选其他视角（或选中的正是出图视角）时显示效果图，否则预览所选视角以便重新渲染。
    const showImage = !!activeRoom?.isReady
      && (!this.pickedAngle[activeRoom.id] || this.taskAngle(activeRoom.id) === (this.chosenAngle[activeRoom.id] ?? 0));
    if (activeRoom && showImage) {
      this.setData({ activeRoom, heroMode: "image", heroThumb: "", heroLoading: false });
      this.syncProgress();
    this.refreshAngleOptions();
      return;
    }

    this.setData({
      activeRoom,
      heroMode: "placeholder",
      heroThumb: activeRoom?.thumbUrl ?? "",
      heroLoading: !activeRoom?.thumbUrl && !!activeRoom && this.viewPending(activeRoom.id),
      placeholderTitle: activeRoom?.placeholderTitle ?? (this.data.job ? getResultStatusCopy(this.data.job).title : "效果图准备中"),
      placeholderSub: this.cameraHint(activeRoom)
        ?? activeRoom?.statusText ?? (this.data.job ? getResultStatusCopy(this.data.job).note : "效果图生成后将在此展示"),
    });
    this.syncProgress();
    this.refreshAngleOptions();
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
