// 逐空间渲染效果页：用户在3D空间中水平旋转，当前安全相机经 room_cameras
// 直达后端并冻结。系统不生成、评分或替换“最佳视角”。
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
import type { UserCamera } from "../lib/floorplan/camera-navigation";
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
const USER_CAMERA_EYE_HEIGHT_MM = 1600;
const USER_CAMERA_TARGET_HEIGHT_MM = 1000;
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
    viewerCamera: null as UserCamera | null,
    viewerEyeHeightMm: USER_CAMERA_EYE_HEIGHT_MM,
    viewerTargetHeightMm: USER_CAMERA_TARGET_HEIGHT_MM,
    viewerNearMm: 50,
    viewerFarMm: 50000,
    thumbnailBatchActive: false,
    thumbnailCoverActive: false,
    thumbnailFreezeUrl: "",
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
  // 每空间最后一个安全机位；360°浏览中的不安全方向不写入，禁止误提交旧方向。
  freezeImageReady: null as ((value: void) => void) | null,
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
  },

  async loadSpaces(): Promise<void> {
    const plan = this.plan;
    if (!plan) {
      return;
    }
    this.setData({ loading: true, errorText: "" });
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
      if (spaces.length === 0) {
        this.setData({ loading: false, errorText: "没有可渲染的空间" });
        return;
      }
      // 恢复上次微调/选择的机位(按 plan 持久化,结构同源;非法值已按后端口径过滤)
      this.cameraByRoom = readStoredCameras(this.cameraCacheScope, spaces);
      this.setData({
        loading: false,
        spaces,
        quota,
        // 首屏家具与缩略图批处理完成前锁定选房，避免用户切房使旧请求失效后截到空画面
        thumbnailBatchActive: true,
      });
      const preferredRoomId = spaces.some((space) => space.roomId === this.entryRoomId)
        ? this.entryRoomId
        : spaces[0].roomId;
      try {
        await this.selectSpace(preferredRoomId);
        await this.generateDefaultThumbnails(spaces);
        await this.restoreRenderStates(plan.plan_id);
      } finally {
        if (this.data.thumbnailBatchActive) {
          this.setData({ thumbnailBatchActive: false });
          this.syncStage();
        }
      }
    } catch (error) {
      this.setData({ loading: false, errorText: getErrorMessage(error, "空间列表加载失败") });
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
      // 恢复后重选当前空间:若被恢复为 done,大图落到出图机位平视展示效果图
      if (this.data.activeRoomId) {
        void this.selectSpace(this.data.activeRoomId);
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
    const camera = cameraFromSceneParams(scene.camera_params);
    if (camera) {
      patch.cameraKey = cameraKeyOf(camera);
    }
    this.updateSpace(space.roomId, patch);
  },

  onTapSpace(e: WechatMiniprogram.TouchEvent): void {
    if (this.data.thumbnailBatchActive) {
      return;
    }
    const roomId = String((e.currentTarget.dataset as { roomId: string }).roomId);
    void this.selectSpace(roomId);
  },

  async selectSpace(roomId: string): Promise<void> {
    const found = this.data.spaces.find((item) => item.roomId === roomId);
    if (!found) {
      return;
    }
    if (roomId !== this.data.activeRoomId) {
      this.thumbnailGeneration += 1;
    }
    const reloadFurniture = roomId !== this.data.activeRoomId;
    const captureGeneration = this.thumbnailGeneration;
    const space = found;
    const camera = selectedCameraForSpace(space, this.cameraByRoom);
    const currentViewCameraSafe = isSpaceCameraSafe(space, camera);
    if (camera) {
      this.cameraByRoom[roomId] = camera;
    }
    this.setData({
      active: space,
      activeRoomId: roomId,
      sceneData: this.structure ? toThreeSceneData(this.structure, roomId) : null,
      furniture: reloadFurniture ? [] : this.data.furniture,
      furnitureLoading: reloadFurniture ? true : this.data.furnitureLoading,
      furnitureProgress: reloadFurniture
        ? furnitureLoadProgressPercent({ artifactDone: false, loaded: 0, total: 0 })
        : this.data.furnitureProgress,
      viewerCamera: camera,
      viewingThreeD: !(space.state === "done" && Boolean(space.imageUrl)),
      currentViewCameraSafe,
    });
    this.syncStage();
    if (reloadFurniture) {
      this.armFurnitureLoadTimeout();
      this.previewModelsPending = false;
      await this.loadPreviewFurniture(roomId);
      await this.ensureDefaultThumbnail(roomId, captureGeneration);
      return;
    }
    await this.ensureDefaultThumbnail(roomId, captureGeneration);
  },

  /**
   * 拉取 preview-artifact，按 slot 注入 preview_lod；无 URL 时仅体块。
   * 有 job/scene 优先场景 artifact，失败再回退免费快照预览。
   * 在拿到签名 URL 之前不把体块家具交给 3D，避免先闪方块再出模型。
   */
  async loadPreviewFurniture(roomId: string): Promise<void> {
    const snapshotId = this.data.snapshotId;
    const layout = this.layout;
    if (!snapshotId || !layout || !roomId) {
      this.completeFurnitureLoad();
      return;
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
      if (
        this.previewArtifactGeneration !== generation
        || this.data.activeRoomId !== roomId
      ) {
        return;
      }
      this.applyFurnitureAfterArtifact(
        applyPreviewLodToFurniture(
          localFurniture,
          previewLodSourcesBySlot(artifact),
        ),
      );
    } catch (error) {
      if (
        this.previewArtifactGeneration !== generation
        || this.data.activeRoomId !== roomId
      ) {
        return;
      }
      // 404 / 网络失败：回退体块，等组件 settle 后再揭开遮罩
      console.warn(`[render-space] preview-artifact 不可用，体块回退: ${roomId}`, error);
      this.applyFurnitureAfterArtifact(localFurniture);
    }
  },

  applyFurnitureAfterArtifact(furniture: ThreeFurnitureItem[]): void {
    const modelCount = furniture.filter((item) => Boolean(item.modelUrl)).length;
    if (furniture.length === 0 || modelCount === 0) {
      this.setData({ furniture });
      this.completeFurnitureLoad();
      return;
    }
    this.previewModelsPending = true;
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

  handleFurnitureProgress(
    e: WechatMiniprogram.CustomEvent<{ loaded: number; total: number; percent: number }>,
  ): void {
    if (!this.previewModelsPending) {
      return;
    }
    this.setData({
      furnitureProgress: furnitureLoadProgressPercent({
        artifactDone: true,
        loaded: e.detail.loaded,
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

  handleFreezeImageLoad(): void {
    this.freezeImageReady?.();
  },

  handleCameraChange(e: WechatMiniprogram.CustomEvent<UserCamera>): void {
    if (this.data.thumbnailBatchActive || this.data.thumbnailCoverActive) {
      return;
    }
    const roomId = this.data.activeRoomId;
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!roomId || !space) {
      return;
    }
    // 浏览允许转满 360°；不安全方向只保留在组件的当前观察状态，
    // 不覆盖最后安全相机，避免渲染误提交为另一个方向。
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

  // 复用主预览 Canvas 给每个空间拍默认视角缩略图。
  // 原生 WebGL 盖不住，必须先卸掉主舞台画布、只留冻帧，再在屏幕外切房截图。
  async generateDefaultThumbnails(spaces: SpaceItem[]): Promise<void> {
    const structure = this.structure;
    const layout = this.layout;
    if (!structure || !layout) {
      return;
    }
    const generation = this.thumbnailGeneration;
    const restoreRoomId = this.data.activeRoomId || spaces[0]?.roomId || "";
    const restoreViewingThreeD = this.data.viewingThreeD;
    const candidates = spaces.filter((space) => Boolean(space.initialCamera));
    if (candidates.length === 0) {
      return;
    }
    this.previewArtifactGeneration += 1;
    this.setData({ thumbnailBatchActive: true, viewingThreeD: true });
    this.syncStage();

    const waitForCover = async (freezeUrl: string): Promise<boolean> => {
      if (!freezeUrl) {
        return false;
      }
      const loaded = new Promise<void>((resolve) => {
        this.freezeImageReady = resolve;
      });
      await new Promise<void>((resolve) => {
        this.setData({ thumbnailFreezeUrl: freezeUrl }, resolve);
      });
      await Promise.race([
        loaded,
        new Promise<void>((resolve) => setTimeout(resolve, 400)),
      ]);
      this.freezeImageReady = null;
      await new Promise<void>((resolve) => {
        this.setData({ thumbnailCoverActive: true }, resolve);
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
      return true;
    };

    const patchThumb = (roomId: string, thumbnailUrl: string): void => {
      this.setData({
        spaces: this.data.spaces.map((item) =>
          item.roomId === roomId && !item.defaultThumbnailUrl
            ? { ...item, defaultThumbnailUrl: thumbnailUrl }
            : item,
        ),
      });
    };

    const captureSpace = async (space: SpaceItem): Promise<string> => {
      if (this.thumbnailGeneration !== generation || !space.initialCamera) {
        return "";
      }
      await new Promise<void>((resolve) => {
        this.setData({
          sceneData: toThreeSceneData(structure, space.roomId),
          furniture: [],
          viewerCamera: space.initialCamera,
        }, resolve);
      });
      try {
        const artifact = await postRoomPreviewArtifact(this.data.snapshotId, space.roomId);
        if (this.thumbnailGeneration !== generation) {
          return "";
        }
        await new Promise<void>((resolve) => {
          this.setData({
            furniture: applyPreviewLodToFurniture(
              toThreeFurnitureItems(layout, space.roomId),
              previewLodSourcesBySlot(artifact),
            ),
          }, resolve);
        });
      } catch {
        if (this.thumbnailGeneration !== generation) {
          return "";
        }
        await new Promise<void>((resolve) => {
          this.setData({
            furniture: toThreeFurnitureItems(layout, space.roomId),
          }, resolve);
        });
      }
      await new Promise<void>((resolve) => wx.nextTick(resolve));
      await new Promise<void>((resolve) => setTimeout(resolve, 80));
      return this.snapshotDefaultView(generation);
    };

    try {
      const current = this.data.spaces.find((item) => item.roomId === restoreRoomId);
      let freezeUrl = current?.defaultThumbnailUrl || "";
      if (current?.initialCamera && !freezeUrl) {
        try {
          freezeUrl = await this.snapshotDefaultView(generation);
          if (freezeUrl && this.thumbnailGeneration === generation) {
            patchThumb(current.roomId, freezeUrl);
          }
        } catch (error) {
          console.warn(
            `[render-space] 默认视角缩略图生成失败: ${current.roomId}`,
            error,
          );
          return;
        }
      }
      if (freezeUrl && this.thumbnailGeneration === generation) {
        const covered = await waitForCover(freezeUrl);
        if (!covered) {
          return;
        }
      } else {
        // 没有冻帧就不要切房，否则主视图会跟着跳
        return;
      }
      for (const space of candidates) {
        if (this.thumbnailGeneration !== generation) {
          return;
        }
        const already = this.data.spaces.find((item) => item.roomId === space.roomId);
        if (already?.defaultThumbnailUrl) {
          continue;
        }
        try {
          const thumbnailUrl = await captureSpace(space);
          if (thumbnailUrl && this.thumbnailGeneration === generation) {
            patchThumb(space.roomId, thumbnailUrl);
          }
        } catch (error) {
          console.warn(`[render-space] 默认视角缩略图生成失败: ${space.roomId}`, error);
        }
      }
    } finally {
      if (this.thumbnailGeneration === generation) {
        const restoreSpace = this.data.spaces.find((item) => item.roomId === restoreRoomId);
        let furniture: ThreeFurnitureItem[] = [];
        if (restoreSpace) {
          furniture = toThreeFurnitureItems(layout, restoreSpace.roomId);
          try {
            const artifact = await postRoomPreviewArtifact(
              this.data.snapshotId,
              restoreSpace.roomId,
            );
            if (this.thumbnailGeneration === generation) {
              furniture = applyPreviewLodToFurniture(
                furniture,
                previewLodSourcesBySlot(artifact),
              );
            }
          } catch (error) {
            console.warn(
              `[render-space] 恢复预览时 preview-artifact 不可用: ${restoreSpace.roomId}`,
              error,
            );
          }
        }
        if (this.thumbnailGeneration === generation) {
          await new Promise<void>((resolve) => {
            this.setData({
              viewingThreeD: restoreViewingThreeD,
              sceneData: restoreSpace
                ? toThreeSceneData(structure, restoreSpace.roomId)
                : null,
              viewerCamera: restoreSpace
                ? selectedCameraForSpace(restoreSpace, this.cameraByRoom)
                : null,
            }, resolve);
          });
          this.applyFurnitureAfterArtifact(furniture);
          await new Promise<void>((resolve) => setTimeout(resolve, 120));
          this.setData({
            thumbnailBatchActive: false,
            thumbnailCoverActive: false,
          });
          this.syncStage();
          await new Promise<void>((resolve) => setTimeout(resolve, 240));
          if (this.thumbnailGeneration === generation) {
            this.setData({ thumbnailFreezeUrl: "" });
          }
        }
      }
    }
  },

  async ensureDefaultThumbnail(roomId: string, generation: number): Promise<void> {
    if (
      !roomId
      || this.data.thumbnailBatchActive
      || this.thumbnailGeneration !== generation
      || this.data.activeRoomId !== roomId
    ) {
      return;
    }
    const space = this.data.spaces.find((item) => item.roomId === roomId);
    if (!space?.initialCamera || space.defaultThumbnailUrl) {
      return;
    }
    if (!this.data.showViewer) {
      return;
    }
    try {
      const thumbnailUrl = await this.snapshotDefaultView(generation);
      if (!thumbnailUrl || this.thumbnailGeneration !== generation) {
        return;
      }
      const current = this.data.spaces.find((item) => item.roomId === roomId);
      if (!current || current.defaultThumbnailUrl || this.data.activeRoomId !== roomId) {
        return;
      }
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

  async snapshotDefaultView(generation: number): Promise<string> {
    // 只对画布尚未挂上做有限重试；导出超时等失败立即放弃，避免锁交互数十秒。
    const notReadyError = new Error("3D 缩略图组件未就绪");
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (this.thumbnailGeneration !== generation) {
        return "";
      }
      const viewer = (
        this.selectComponent("#space-viewer")
        || this.selectComponent("#space-viewer-offscreen")
      ) as unknown as SnapshotViewerInstance | null;
      if (!viewer) {
        await new Promise<void>((resolve) => setTimeout(resolve, 80));
        continue;
      }
      await viewer.waitFurnitureSettled(8000);
      if (this.thumbnailGeneration !== generation) {
        return "";
      }
      return withTimeout(
        viewer.snapshotView(),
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
    });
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
  },

  handleTapRender(): void {
    if (this.data.thumbnailBatchActive) {
      return;
    }
    const space = this.data.active;
    if (!space || space.state === "rendering") {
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
              eye_height_mm: USER_CAMERA_EYE_HEIGHT_MM,
              target_height_mm: USER_CAMERA_TARGET_HEIGHT_MM,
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
    const showImage = canShowResult
      && !this.data.viewingThreeD
      && !this.data.thumbnailBatchActive;
    // 渲染中走冻结帧块,live canvas 隐藏(否则原生 canvas 盖住冻结帧+进度条)
    const hasSafeCamera = Boolean(
      active
      && this.data.currentViewCameraSafe
      && isSpaceCameraSafe(active, selectedCamera),
    );
    const showViewer = Boolean(
      this.data.thumbnailBatchActive
      || (
        active
        && selectedCamera
        && this.data.sceneData
        && !showImage
        && !isRendering
      ),
    );
    const showEmptyStage = Boolean(
      active
      && !selectedCamera
      && this.data.sceneData
      && !showImage
      && !isRendering,
    );
    this.setData({
      showViewer,
      showImage,
      showEmptyStage,
      canShowResult,
      viewerEyeHeightMm: USER_CAMERA_EYE_HEIGHT_MM,
      viewerTargetHeightMm: USER_CAMERA_TARGET_HEIGHT_MM,
      renderDisabled:
        this.data.thumbnailBatchActive
        || !active
        || !hasSafeCamera
        || active.state === "rendering"
        || quotaBlocksNewJob,
      renderButtonText:
        !selectedCamera
          ? "暂无安全视角"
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
