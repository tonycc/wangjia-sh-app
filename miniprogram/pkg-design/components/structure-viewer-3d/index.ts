import { createScopedThreejs } from "../../vendor/threejs";
import type {
  ThreeCamera,
  ThreeGeometry,
  ThreeMaterial,
  ThreeNamespace,
  ThreeObject,
  ThreeRenderer,
  ThreeRenderTarget,
  ThreeTexture,
} from "threejs-miniprogram";
import {
  clampCanvasScale,
  normalizeCanvasRotation,
  THREE_TOUCH_PITCH_SENSITIVITY,
  TOUCH_ROTATION_SENSITIVITY,
  ViewportGestureController,
} from "../../lib/floorplan/gesture";
import type { UserCamera, OverviewCamera } from "../../lib/floorplan/camera-navigation";
import {
  cameraAtRelativePitch,
  cameraAtRelativeYaw,
  cameraViewportRect,
  cameraStageProjection,
  flipRenderPixelsVertically,
  DEFAULT_USER_CAMERA_EYE_HEIGHT_MM,
  DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG,
  DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM,
  horizontalFovForOpticalScale,
  opticalScaleForHorizontalFov,
  userCameraEyeHeightMm,
  userCameraTargetHeightMm,
} from "../../lib/floorplan/camera-navigation";
import type { ThreeFurnitureItem, ThreeSceneData } from "../../lib/floorplan/three-scene";
import {
  buildStructureModelGroup,
  getThreeWorldScale,
  overviewFitZoom,
  THREE_CAMERA_HEIGHT,
  THREE_CAMERA_WIDTH,
  toThreePoint,
} from "../../lib/floorplan/three-scene";
import {
  hasRenderableFurnitureMesh,
  placeFurnitureModel,
  splitFurnitureByModel,
} from "../../lib/gltf/furniture-models";
import type { FurnitureModelMeasurement } from "../../lib/gltf/furniture-models";
import { FurnitureModelCache, makeWxLoadTexture } from "../../lib/gltf/wx-model-loader";

const CANVAS_MIN_MEASURED_PX = 50;
// 无拼缝的表面纹理，铺装与毫米接缝由地板材质统一控制。
const FLOOR_TEXTURE_PATHS = ["pkg-design/assets/textures/floor-oak-natural.jpg", "pkg-design/assets/textures/floor-porcelain-natural.jpg"];

// 预览与供应商输出共享 3:4 逻辑画幅，主舞台同时绘制取景框之外的环境。
const THUMB_EXPORT_WIDTH = 720;
const THUMB_EXPORT_HEIGHT = 960;
const THUMB_BACKGROUND_COLOR = 0xf3efe7;
let thumbnailExportSequence = 0;
// 用户视角默认展示参数；提交渲染时页面会显式发送完整高度与 FOV。
const INTERIOR_YAW_SENSITIVITY = 0.3; // 单指水平拖 → 视线偏转(度/px)
const INTERIOR_PITCH_SENSITIVITY = 0.12; // 单指竖向拖 → 俯仰偏转(度/px)

// 俯视正交机位预设(overview 模式):default=户型确认页(略斜看结构);
// dollhouse=布局页鸟瞰：保持较陡俯角，同时沿平面 -Y 方向观察，使屏幕横纵轴
// 与 2D 户型一致；家具在 2D 的“下方”切到 3D 后仍落在画面下方。
// targetY 仅为初始瞄准高度,renderFrame 每帧按场景实际墙顶重算(半墙高)保证垂直居中
const OVERVIEW_CAMERA_PRESETS = {
  default: { eye: [4.0, 9.15, 4.7] as const, targetY: 0.55 },
  dollhouse: { eye: [0, 10.8, 4.0] as const, targetY: 0.46 },
};

type ThreeRuntime = {
  camera: ThreeCamera;
  canvas: unknown;
  canvasHeight: number;
  canvasWidth: number;
  ceilingGroup: ThreeObject | null;
  exportCanvas: WechatMiniprogram.Canvas | null;
  // 两类表面贴图随 runtime 复用、释放，不随房间切换重复加载。
  floorTexture: ThreeTexture | null;
  floorTileTexture: ThreeTexture | null;
  // 真实家具模型缓存(按 URL);模型异步加载,随 runtime 生命周期
  furnitureCache: FurnitureModelCache;
  geometries: ThreeGeometry[];
  // 室内透视相机懒建(fov 依画布宽高比换算),与俯视正交相机并存按模式选用
  interiorCamera: ThreeCamera | null;
  materials: ThreeMaterial[];
  modelGroup: ThreeObject | null;
  renderer: ThreeRenderer;
  scene: ThreeObject;
  three: ThreeNamespace;
};

type StructureViewerState = {
  attached: boolean;
  gesture: ViewportGestureController | null;
  // 首次建画布时布局未稳定的重试次数(量到 0 尺寸不建 1px 画布,延迟重试)
  canvasInitRetries: number;
  // 室内视角单指拖动的偏航/俯仰偏移(度),切换机位(interiorCamera prop)时归零
  // 双指缩放期间的临时水平 FOV；松手后随 camerachange 一次性提交页面持久化。
  interiorGestureFovDeg: number | null;
  interiorPitchBase: number;
  interiorPitchDeg: number;
  interiorYawBase: number;
  interiorYawDeg: number;
  // 家具模型异步加载的代际:每次重建 +1;旧代的加载回来时丢弃(房间已切),避免脏加。
  furnitureGen: number;
  // 全部家具已经加入场景后，允许先绘制完整模型，再通知页面收起加载遮罩。
  furnitureRevealForPaint: boolean;
  // 当代家具模型加载全部 settle 的 Promise;缩略图截图前等待,避免截到空场景
  furnitureSettled: Promise<void> | null;
  furnitureMeasurements: FurnitureModelMeasurement[];
  // sceneData/furniture 变化后置脏；下次激活或立即（激活中）重建模型组，renderer 与场景复用。
  modelDirty: boolean;
  /** 已完成模型加载并提交首帧的 roomId+furnitureLoadKey。 */
  sceneReadyIdentity: string;
  rotationBaseX: number;
  rotationBaseY: number;
  rotationX: number;
  rotationY: number;
  runtime: ThreeRuntime | null;
  /** 场景变化、下一次截图或卸载都会抬升，旧回调只能自行退出。 */
  snapshotGeneration: number;
  gestureSceneIdentity: string;
  gestureTouchIds: number[];
};

// 组件实例私有状态（WebGL runtime 等不可序列化对象不放入 data）。
const stateMap = new WeakMap<object, StructureViewerState>();

function getState(component: object): StructureViewerState {
  let state = stateMap.get(component);

  if (!state) {
    state = {
      attached: false,
      canvasInitRetries: 0,
      gesture: null,
      furnitureGen: 0,
      furnitureRevealForPaint: false,
      furnitureSettled: null,
      furnitureMeasurements: [],
      interiorGestureFovDeg: null,
      interiorPitchBase: 0,
      interiorPitchDeg: 0,
      interiorYawBase: 0,
      interiorYawDeg: 0,
      modelDirty: false,
      sceneReadyIdentity: "",
      rotationBaseX: 0,
      rotationBaseY: 0,
      rotationX: 0,
      rotationY: 0,
      runtime: null,
      snapshotGeneration: 0,
      gestureSceneIdentity: "",
      gestureTouchIds: [],
    };
    stateMap.set(component, state);
  }

  return state;
}

function sceneIdentity(component: { properties: Record<string, unknown> }): string {
  const sceneData = component.properties.sceneData as ThreeSceneData | null | undefined;
  const roomId = sceneData?.focusRoomId ?? "";
  const loadKey = Number(component.properties.furnitureLoadKey) || 0;
  return `${roomId}:${loadKey}`;
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

Component({
  properties: {
    active: {
      type: Boolean,
      value: false,
    },
    // overview=正交俯视旋转模型(户型页);interior=室内平视机位(出图预览);
    // roomOverview=抬高透视俯瞰整房(逐空间浏览,配合 overviewCamera prop)
    cameraMode: {
      type: String,
      value: "overview",
    },
    // 仅主预览展示出图角标与浮动工具栏；后台缩略图组件保持无控件。
    showCameraFrame: { type: Boolean, value: false },
    toolbarLabel: { type: String, value: "" },
    showModeSwitch: { type: Boolean, value: false },
    showResultToggle: { type: Boolean, value: false },
    interactionEnabled: {
      type: Boolean,
      value: true,
    },
    // 俯视机位预设(仅 overview 模式生效):default=户型确认页;dollhouse=布局页鸟瞰(更陡)
    overviewPreset: {
      type: String,
      value: "default",
    },
    // 正值把模型在屏幕中向左偏移，用于避让布局页右侧悬浮工具栏。
    overviewLeftBiasRatio: {
      type: Number,
      value: 0,
    },
    // 室内机位(世界毫米,UserCamera 形状);null 时 interior 模式退回俯视
    interiorCamera: {
      type: null,
      value: null as UserCamera | null,
    },
    interiorEyeHeightMm: {
      type: Number,
      value: DEFAULT_USER_CAMERA_EYE_HEIGHT_MM,
    },
    interiorTargetHeightMm: {
      type: Number,
      value: DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM,
    },
    interiorNearMm: {
      type: Number,
      value: 50,
    },
    interiorFarMm: {
      type: Number,
      value: 50000,
    },
    // 俯视全景机位(浏览用,含抬高/注视高度/fov);cameraMode="roomOverview" 时生效
    overviewCamera: {
      type: null,
      value: null as OverviewCamera | null,
    },
    // 家具列表(toThreeFurnitureItems + preview LOD);仅渲染带 modelUrl 的真实 glTF
    furniture: {
      type: null,
      value: null as ThreeFurnitureItem[] | null,
    },
    // 页面传入的加载批次标识；随 progress/settled 原样回传，用于丢弃旧批次事件。
    furnitureLoadKey: {
      type: Number,
      value: 0,
    },
    // 部分微信运行时仍会把 WebGL 像素合成到 cover-view 之上；加载时还会在渲染层隐藏场景组。
    showFurnitureLoading: {
      type: Boolean,
      value: false,
    },
    furnitureLoadingError: {
      type: String,
      value: "",
    },
    furnitureLoadingProgress: {
      type: Number,
      value: 0,
    },
    furnitureLoadingTitle: {
      type: String,
      value: "正在加载家具模型",
    },
    furnitureLoadingLoaded: {
      type: Number,
      value: 0,
    },
    furnitureLoadingTotal: {
      type: Number,
      value: 0,
    },
    // 资源接口失败后仍显示结构预览；错误操作使用 cover-view，保证真机上位于 WebGL 之上。
    resourceError: {
      type: String,
      value: "",
    },
    // type: null 表示不限类型；sceneData 可能为 null（结构未加载/加载失败）。
    sceneData: {
      type: null,
      value: null as ThreeSceneData | null,
    },
    scale: {
      type: Number,
      value: 1,
    },
    // 批量截其它空间缩略图时盖住 WebGL，避免主画面跟着切房
    coverSrc: {
      type: String,
      value: "",
    },
    coverActive: {
      type: Boolean,
      value: false,
    },
  },

  data: {
    coverHeightPx: 400,
    coverWidthPx: 375,
    cameraFrame: cameraViewportRect(375, 400),
  },

  observers: {
    interactionEnabled(next: boolean) {
      const state = getState(this);
      if (!next && state.gestureSceneIdentity) {
        this.finishCameraInteraction();
        this.triggerEvent("cameracancel");
      }
    },
    active(next: boolean) {
      if (!next) {
        const state = getState(this);
        state.snapshotGeneration += 1;
        const wasInteracting = Boolean(state.gestureSceneIdentity);
        this.finishCameraInteraction();
        if (wasInteracting) this.triggerEvent("cameracancel");
        return;
      }
      if (next) {
        if (this.properties.showFurnitureLoading) {
          getState(this).furnitureRevealForPaint = false;
          wx.nextTick(() => this.measureCoverSize());
        }
        this.renderThreeStructure();
      }
    },

    cameraMode() {
      this.renderFrame();
      wx.nextTick(() => this.relayoutCanvas());
    },

    "furniture, furnitureLoadKey"() {
      const state = getState(this);
      state.modelDirty = true;
      state.sceneReadyIdentity = "";
      state.snapshotGeneration += 1;

      if (this.properties.active) {
        this.renderThreeStructure();
      }
    },

    interiorCamera() {
      const state = getState(this);
      state.interiorGestureFovDeg = null;
      state.interiorPitchBase = 0;
      state.interiorPitchDeg = 0;
      state.interiorYawBase = 0;
      state.interiorYawDeg = 0;
      this.renderFrame();
    },

    "interiorEyeHeightMm, interiorTargetHeightMm, interiorNearMm, interiorFarMm"() {
      this.renderFrame();
    },

    overviewCamera() {
      this.renderFrame();
    },

    sceneData() {
      const state = getState(this);
      state.modelDirty = true;
      state.sceneReadyIdentity = "";
      state.snapshotGeneration += 1;

      if (this.properties.active) {
        this.renderThreeStructure();
      }
    },

    scale() {
      this.renderFrame();
    },

    coverActive(next: boolean) {
      if (next) {
        this.measureCoverSize();
      }
    },

    "showFurnitureLoading, furnitureLoadingError"(
      showFurnitureLoading: boolean,
    ) {
      // 每轮加载都先重新封住场景。全部候选模型完成尝试后，在隐藏 Canvas 中提交
      // 成功加载的模型与房屋结构，再由 settled 事件原子揭开；失败项只跳过。
      getState(this).furnitureRevealForPaint = false;
      if (showFurnitureLoading) {
        wx.nextTick(() => this.measureCoverSize());
      }
      this.renderFrame();
    },
  },

  lifetimes: {
    attached() {
      const state = getState(this);
      state.attached = true;
      state.gesture = new ViewportGestureController({
        getScale: () => {
          if (this.properties.cameraMode === "interior") {
            const camera = this.interiorWorldCamera();
            return camera
              ? opticalScaleForHorizontalFov(camera.fovHorizontalDeg)
              : 1;
          }
          return this.properties.scale;
        },
        onPinchScale: (scale) => {
          if (this.properties.cameraMode === "interior") {
            const worldCamera = this.interiorWorldCamera();
            if (!worldCamera) {
              return;
            }
            // 室内模式只改变水平 FOV：不缩放 Canvas、不推拉眼位与注视点。
            state.interiorGestureFovDeg = horizontalFovForOpticalScale(scale);
            this.renderFrame();
            return;
          }
          this.triggerEvent("scalechange", { scale: clampCanvasScale(scale) });
        },
        onRotateBegin: () => {
          state.rotationBaseX = state.rotationX;
          state.rotationBaseY = state.rotationY;
          state.interiorPitchBase = state.interiorPitchDeg;
          state.interiorYawBase = state.interiorYawDeg;
        },
        onRotateMove: (deltaX, deltaY) => {
          if (this.properties.cameraMode === "interior") {
            // 单指拖动同时调整偏航与俯仰；偏航可转满 360°，俯仰由相机函数安全钳制。
            const candidate = state.interiorYawBase + deltaX * INTERIOR_YAW_SENSITIVITY;
            state.interiorYawDeg = normalizeCanvasRotation(candidate);
            state.interiorPitchDeg =
              state.interiorPitchBase - deltaY * INTERIOR_PITCH_SENSITIVITY;
            this.renderFrame();
            return;
          }
          this.updateThreeRotation(
            state.rotationBaseX + deltaY * THREE_TOUCH_PITCH_SENSITIVITY,
            state.rotationBaseY + deltaX * TOUCH_ROTATION_SENSITIVITY,
          );
        },
      });

      if (this.properties.active) {
        this.renderThreeStructure();
      }
    },

    detached() {
      const state = getState(this);
      state.attached = false;
      state.snapshotGeneration += 1;
      state.sceneReadyIdentity = "";
      state.gesture?.dispose();
      this.disposeRuntime();
      stateMap.delete(this);
    },
  },

  pageLifetimes: {
    resize() {
      this.relayoutCanvas();
    },
  },

  methods: {
    handleModeSelect(e: WechatMiniprogram.TouchEvent) {
      const mode = String(e.currentTarget.dataset.mode ?? "");
      if (mode === "interior" || mode === "roomOverview") this.triggerEvent("modechange", { mode });
    },

    handleResultToggle() {
      this.triggerEvent("resulttoggle");
    },

    syncStageDimensions(width: number, height: number) {
      if (this.data.coverWidthPx === width && this.data.coverHeightPx === height) return;
      this.setData({
        coverWidthPx: width,
        coverHeightPx: height,
        cameraFrame: cameraViewportRect(width, height),
      });
    },

    measureCoverSize() {
      this.createSelectorQuery()
        .select(".structure-stage")
        .boundingClientRect((rect) => {
          const width = Math.round(rect?.width ?? 0);
          const height = Math.round(rect?.height ?? 0);
          if (width > 0 && height > 0) {
            this.syncStageDimensions(width, height);
          }
        })
        .exec();
    },

    handleViewportTouchStart(event: WechatMiniprogram.TouchEvent) {
      if (this.properties.coverActive || !this.properties.interactionEnabled
        || this.properties.showFurnitureLoading || this.properties.resourceError) {
        return;
      }
      if (this.properties.cameraMode === "interior") this.triggerEvent("camerastart");
      const state = getState(this);
      state.gestureSceneIdentity = sceneIdentity(this);
      state.gestureTouchIds = event.touches.map(touch => touch.identifier);
      state.gesture?.handleTouchStart(event.touches);
    },

    handleViewportTouchMove(event: WechatMiniprogram.TouchEvent) {
      if (this.properties.coverActive || !this.properties.interactionEnabled
        || this.properties.showFurnitureLoading || this.properties.resourceError) {
        return;
      }
      const state = getState(this);
      // 人像接管后到达的旧 move 不能重新启动捏合，也不能改写新选的视角。
      if (!state.gestureSceneIdentity || state.gestureSceneIdentity !== sceneIdentity(this)) return;
      if (state.gestureTouchIds.length && !event.touches.some(touch => state.gestureTouchIds.includes(touch.identifier))) return;
      state.gesture?.handleTouchMove(event.touches);
    },

    finishCameraInteraction(): UserCamera | null {
      const state = getState(this);
      state.gesture?.handleTouchEnd();
      const gestureIdentity = state.gestureSceneIdentity;
      state.gestureSceneIdentity = "";
      state.gestureTouchIds = [];
      if (this.properties.coverActive || !this.properties.interactionEnabled
        || this.properties.showFurnitureLoading || this.properties.resourceError
        || (gestureIdentity && gestureIdentity !== sceneIdentity(this))
        || this.properties.cameraMode !== "interior") return null;
      return this.interiorWorldCamera();
    },

    handleViewportTouchEnd(event?: WechatMiniprogram.TouchEvent) {
      const state = getState(this);
      if (!state.gestureSceneIdentity) return;
      if (state.gestureTouchIds.length && event?.changedTouches?.length
        && !event.changedTouches.some(touch => state.gestureTouchIds.includes(touch.identifier))) return;
      const camera = this.finishCameraInteraction();
      // 每次已开始的手势都必须收尾；切房、加载或机位暂不可用也要解除页面的交互锁。
      if (camera) this.triggerEvent("camerachange", camera);
      else this.triggerEvent("cameracancel");
    },

    handleFurnitureLoadingTouch(): void {
      // cover-view 捕获触摸，加载期间不把旋转/缩放手势透传给 WebGL Canvas。
    },

    handleFurnitureRetry(): void {
      this.triggerEvent("furnitureretry");
    },

    handleResourceRetry(): void {
      this.triggerEvent("resourceretry");
    },

    updateThreeRotation(rotationX: number, rotationY: number) {
      const state = getState(this);
      state.rotationX = normalizeCanvasRotation(rotationX);
      state.rotationY = normalizeCanvasRotation(rotationY);
      this.renderFrame();
    },

    /** 恢复与 2D 户型轴线一致的鸟瞰方向；缩放仍由页面状态单独控制。 */
    resetOverviewViewport() {
      if (this.properties.cameraMode !== "overview") return;
      const state = getState(this);
      state.gesture?.handleTouchEnd();
      state.gestureSceneIdentity = "";
      state.gestureTouchIds = [];
      state.rotationBaseX = 0;
      state.rotationBaseY = 0;
      state.rotationX = 0;
      state.rotationY = 0;
      this.renderFrame();
    },

    // 当前生效的室内机位(prop 机位 + 手势视线偏转),世界毫米
    interiorWorldCamera(): UserCamera | null {
      const preset = this.properties.interiorCamera as UserCamera | null;

      if (!preset) {
        return null;
      }

      const state = getState(this);
      const rotated = cameraAtRelativePitch(
        cameraAtRelativeYaw(preset, state.interiorYawDeg),
        state.interiorPitchDeg,
      );
      return {
        ...rotated,
        fovHorizontalDeg:
          state.interiorGestureFovDeg ?? rotated.fovHorizontalDeg,
      };
    },

    ensureInteriorCamera(): ThreeCamera | null {
      const runtime = getState(this).runtime;

      if (!runtime) {
        return null;
      }

      if (!runtime.interiorCamera) {
        const aspect = runtime.canvasWidth / Math.max(runtime.canvasHeight, 1);
        // 垂直 FOV 每帧按机位自适应更新(见 renderFrame);此处给初始占位值
        const fovVertical = this.verticalFovDeg(
          DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG,
          aspect,
        );
        runtime.interiorCamera = new runtime.three.PerspectiveCamera(fovVertical, aspect, 0.05, 50);
      }

      return runtime.interiorCamera;
    },

    // 水平 FOV(度)→ three 垂直 FOV(度),按画布宽高比换算(与后端水平 FOV 同口径)
    verticalFovDeg(horizontalDeg: number, aspect: number): number {
      return (
        (2 * Math.atan(Math.tan(toRadians(horizontalDeg / 2)) / aspect) * 180) / Math.PI
      );
    },

    // 内置 JPEG 经临时文件加载；两种材质完成后只重建一次，失败项保留底材。
    loadFloorTexture(): void {
      const runtime = getState(this).runtime;
      if (!runtime) {
        return;
      }
      const three = runtime.three;
      const load = (filePath: string): Promise<ThreeTexture | null> => new Promise((resolve) => {
        wx.getFileSystemManager().readFile({
          filePath,
          success: (res) => {
            makeWxLoadTexture(three)(new Uint8Array(res.data as ArrayBuffer), "image/jpeg")
              .then(resolve, () => resolve(null));
          },
          fail: () => resolve(null),
        });
      });
      void Promise.all(FLOOR_TEXTURE_PATHS.map(load)).then(([wood, tile]) => {
        const state = getState(this);
        if (!state.attached || state.runtime !== runtime) {
          wood?.dispose();
          tile?.dispose();
          return;
        }
        for (const texture of [wood, tile]) {
          if (!texture) continue;
          texture.wrapS = three.RepeatWrapping;
          texture.wrapT = three.RepeatWrapping;
          texture.encoding = three.sRGBEncoding;
          texture.anisotropy = Math.min(4, runtime.renderer.capabilities.getMaxAnisotropy());
        }
        runtime.floorTexture = wood;
        runtime.floorTileTexture = tile;
        if (wood || tile) {
          state.modelDirty = true;
          this.rebuildStructureModel();
          this.renderFrame();
        }
      });
    },

    // 画布尺寸适配:按元素当前布局尺寸重建画布缓冲与正交相机。
    // 加载期间 Canvas 使用 hidden 隔离原生层，尺寸必须从始终可见的舞台读取；
    // 否则 hidden Canvas 会量到 0，最终模型批次永远无法完成离屏绘制。
    fitCanvasSize(runtime: ThreeRuntime): void {
      this.createSelectorQuery()
        .select(".structure-stage")
        .boundingClientRect()
        .exec((results) => {
          const result = results[0] as { height?: number; width?: number } | undefined;
          const state = getState(this);
          const rt = state.runtime;

          if (!rt || rt !== runtime || !result?.width || !result?.height) {
            return;
          }

          const width = Math.max(1, Math.round(result.width));
          const height = Math.max(1, Math.round(result.height));
          this.syncStageDimensions(width, height);

          if (width === rt.canvasWidth && height === rt.canvasHeight) {
            return;
          }

          // 截图取景框绑定启动时的 Canvas 尺寸；调整缓冲前先作废旧导出。
          state.snapshotGeneration += 1;
          const pixelRatio = wx.getWindowInfo().pixelRatio;
          const canvas = rt.canvas as { width: number; height: number };
          canvas.width = Math.round(width * pixelRatio);
          canvas.height = Math.round(height * pixelRatio);
          rt.canvasWidth = width;
          rt.canvasHeight = height;
          rt.renderer.setSize(width, height, false);

          // 正交相机按新宽高比重建(机位沿用当前预设;lookAt/缩放由 renderFrame 每帧校准)
          const aspect = width / height;
          const baseAspect = THREE_CAMERA_WIDTH / THREE_CAMERA_HEIGHT;
          const halfWidth =
            (aspect < baseAspect ? THREE_CAMERA_WIDTH : THREE_CAMERA_HEIGHT * aspect) / 2;
          const halfHeight = halfWidth / aspect;
          const camera = new rt.three.OrthographicCamera(
            -halfWidth,
            halfWidth,
            halfHeight,
            -halfHeight,
            0.1,
            100,
          );
          const overview =
            OVERVIEW_CAMERA_PRESETS[
              this.properties.overviewPreset === "dollhouse" ? "dollhouse" : "default"
            ];
          camera.position.set(overview.eye[0], overview.eye[1], overview.eye[2]);
          rt.camera = camera;
          rt.interiorCamera = null; // 室内相机按新宽高比懒重建
          this.renderFrame();
        });
    },

    // 画布从屏幕外回到舞台后按新布局重测尺寸（加载遮罩揭开时调用）。
    relayoutCanvas() {
      const runtime = getState(this).runtime;
      if (runtime) {
        this.fitCanvasSize(runtime);
      }
    },

    renderThreeStructure() {
      const state = getState(this);

      if (!this.properties.active) {
        return;
      }

      if (!state.runtime && !this.properties.sceneData) {
        return;
      }

      wx.nextTick(() => {
        if (!state.attached || !this.properties.active) {
          return;
        }
        if (state.runtime) {
          // 已激活过:先按当前布局重新适配画布尺寸,再重绘
          this.fitCanvasSize(state.runtime);
          this.rebuildStructureModel();
          this.renderFrame();
          return;
        }

        this.createSelectorQuery()
          .select("#structure-webgl")
          .fields({ node: true })
          .select(".structure-stage")
          .boundingClientRect()
          .exec((results) => {
            const canvasResult = results[0] as
              | { node?: { height: number; width: number } }
              | undefined;
            const stageRect = results[1] as
              | { height?: number; width?: number }
              | undefined;
            const canvas = canvasResult?.node;

            if (!state.attached || !this.properties.active || !canvas || state.runtime) {
              return;
            }

            // 布局未稳定时可能量到 0/极小尺寸(flex 高度链未解算完):
            // 不建 1px 画布,延迟重试;setSize 的 updateStyle 会把内联样式锁成小尺寸,
            // 一旦写上元素就永远量不回来,所以这里必须先拿到可信尺寸
            const measuredWidth = Math.round(stageRect?.width ?? 0);
            const measuredHeight = Math.round(stageRect?.height ?? 0);

            if (measuredWidth < CANVAS_MIN_MEASURED_PX || measuredHeight < CANVAS_MIN_MEASURED_PX) {
              if (state.canvasInitRetries < 10) {
                state.canvasInitRetries += 1;
                setTimeout(() => {
                  if (state.attached) {
                    this.renderThreeStructure();
                  }
                }, 80);
              }
              return;
            }
            state.canvasInitRetries = 0;

            const pixelRatio = wx.getWindowInfo().pixelRatio;
            const canvasWidth = measuredWidth;
            const canvasHeight = measuredHeight;
            this.syncStageDimensions(canvasWidth, canvasHeight);
            canvas.width = Math.round(canvasWidth * pixelRatio);
            canvas.height = Math.round(canvasHeight * pixelRatio);

            const three = createScopedThreejs(canvas);
            const scene = new three.Scene();
            // 视锥按画布实际宽高比适配(contain):模型完整居中且不变形,
            // 任意画布尺寸下都自动利用可用区域
            const aspect = canvasWidth / canvasHeight;
            const baseAspect = THREE_CAMERA_WIDTH / THREE_CAMERA_HEIGHT;
            const halfWidth =
              (aspect < baseAspect ? THREE_CAMERA_WIDTH : THREE_CAMERA_HEIGHT * aspect) / 2;
            const halfHeight = halfWidth / aspect;
            const camera = new three.OrthographicCamera(
              -halfWidth,
              halfWidth,
              halfHeight,
              -halfHeight,
              0.1,
              100,
            );
            // 较陡俯角:能看进室内地板,与主流 3D 户型视角一致;视点抬至模型体量中心
            // (约半墙高)使模型垂直居中。布局页鸟瞰(dollhouse)用更陡机位减少近墙遮挡。
            const overview =
              OVERVIEW_CAMERA_PRESETS[
                this.properties.overviewPreset === "dollhouse" ? "dollhouse" : "default"
              ];
            camera.position.set(overview.eye[0], overview.eye[1], overview.eye[2]);
            camera.lookAt(0, overview.targetY, 0);

            // preserveDrawingBuffer:snapshotView 截图依赖渲染缓冲在 render 后保留
            const renderer = new three.WebGLRenderer({
              alpha: true,
              antialias: true,
              canvas,
              preserveDrawingBuffer: true,
            });
            renderer.setPixelRatio(pixelRatio);
            // updateStyle=false:只设缓冲尺寸,不写内联样式(元素尺寸始终由 CSS 100% 决定,
            // 否则首次量到的小尺寸会被内联样式永久锁死)
            renderer.setSize(canvasWidth, canvasHeight, false);
            renderer.setClearColor(0xf7f8fa, 0);
            renderer.outputEncoding = three.sRGBEncoding; // 木纹贴图色彩正确、白墙不发灰
            renderer.shadowMap.enabled = true;
            renderer.shadowMap.type = three.PCFSoftShadowMap; // 软阴影

            // 暖天光与木地板反射形成参考图的居住氛围，保留微冷补光避免暗部糊成一片。
            scene.add(new three.HemisphereLight(0xfff6e8, 0x8a735e, 0.74));
            scene.add(new three.AmbientLight(0xfffbf2, 0.3));
            // 主光投软阴影:家具落影到地板,是真实感的主要来源
            const keyLight = new three.DirectionalLight(0xffefd2, 0.68);
            keyLight.position.set(3.4, 9.2, 4.6);
            keyLight.castShadow = true;
            keyLight.shadow.mapSize.width = 1024;
            keyLight.shadow.mapSize.height = 1024;
            keyLight.shadow.bias = -0.0006; // 抑制自阴影摩尔纹(shadow acne)
            keyLight.shadow.radius = 3;
            const shadowCam = keyLight.shadow.camera;
            shadowCam.left = -4;
            shadowCam.right = 4;
            shadowCam.top = 4;
            shadowCam.bottom = -4;
            shadowCam.near = 0.5;
            shadowCam.far = 22;
            shadowCam.updateProjectionMatrix();
            scene.add(keyLight);
            // 补光:无阴影,压暗面死灰
            const fillLight = new three.DirectionalLight(0xdce8ff, 0.14);
            fillLight.position.set(-4, 6, -4.5);
            scene.add(fillLight);

            state.runtime = {
              camera,
              canvas,
              canvasHeight,
              canvasWidth,
              ceilingGroup: null,
              exportCanvas: null,
              floorTexture: null,
              floorTileTexture: null,
              furnitureCache: new FurnitureModelCache(three),
              geometries: [],
              interiorCamera: null,
              materials: [],
              modelGroup: null,
              renderer,
              scene,
              three,
            };
            state.modelDirty = true;
            this.rebuildStructureModel();
            this.renderFrame();
            this.loadFloorTexture(); // 地板真图异步加载,到位后自动重建
            // 首量化取时布局可能未稳定,延迟复核一次画布尺寸
            setTimeout(() => {
              const current = getState(this).runtime;
              if (state.attached && current) {
                this.fitCanvasSize(current);
              }
            }, 80);
          });
      });
    },

    rebuildStructureModel() {
      if (!this.properties.active) return;
      const state = getState(this);
      const runtime = state.runtime;

      if (!runtime || !state.modelDirty) {
        return;
      }

      if (runtime.modelGroup) {
        runtime.scene.remove(runtime.modelGroup);
        runtime.modelGroup = null;
      }
      runtime.ceilingGroup = null;
      this.disposeModelResources();
      state.furnitureGen += 1; // 作废上一次未回来的家具模型异步加载
      state.furnitureMeasurements = [];
      state.sceneReadyIdentity = "";
      if (this.properties.showFurnitureLoading) {
        // 同一个加载遮罩可跨 preview-artifact 与 GLB 两个批次保持显示；重建场景时
        // 必须主动撤销上一批最后一帧的放行，避免新场景尚未装完就被画出来。
        state.furnitureRevealForPaint = false;
      }
      state.furnitureSettled = null; // 重建期间截图不等待上一代家具

      const sceneData = this.properties.sceneData as ThreeSceneData | null;

      if (sceneData) {
        const root = new runtime.three.Group();
        const structure = buildStructureModelGroup(runtime.three, sceneData, {
          floorTexture: runtime.floorTexture,
          floorTileTexture: runtime.floorTileTexture,
        });
        root.add(structure.modelGroup);
        runtime.ceilingGroup = structure.ceilingGroup;
        runtime.geometries = [...structure.geometries];
        runtime.materials = [...structure.materials];
        runtime.modelGroup = root;
        runtime.scene.add(root);

        const furniture = this.properties.furniture as ThreeFurnitureItem[] | null;
        const identity = sceneIdentity(this);

        if (furniture && furniture.length > 0) {
          // 仅加载带签名 URL 的真实 glTF；无 modelUrl / 加载失败的家具不渲染。
          const { mapped } = splitFurnitureByModel(furniture);
          if (mapped.length > 0) {
            state.furnitureSettled = this.loadFurnitureModels(
              mapped,
              sceneData,
              root,
              state.furnitureGen,
              Number(this.properties.furnitureLoadKey) || 0,
              identity,
            );
          } else {
            state.furnitureSettled = null;
            this.markSceneReady(runtime, state.furnitureGen, identity);
          }
        } else {
          state.furnitureSettled = null;
          this.markSceneReady(runtime, state.furnitureGen, identity);
        }
      }

      state.modelDirty = false;
    },

    // 逐件异步加载真实家具模型:到位后 fit-to-footprint 摆位、加进当前模型组、补一帧。
    // 单件失败回报失败数并跳过；房间已切(gen 变化)则丢弃。
    // 返回全部加载 settle 的 Promise(缩略图截图前等待用)。
    loadFurnitureModels(
      mapped: ReturnType<typeof splitFurnitureByModel>["mapped"],
      sceneData: ThreeSceneData,
      root: ThreeObject,
      gen: number,
      loadKey: number,
      identity: string,
    ): Promise<void> {
      const runtime = getState(this).runtime;
      if (!runtime) {
        this.emitFurnitureSettled(0, mapped.length, mapped.length, loadKey);
        return Promise.resolve();
      }
      const total = mapped.length;
      let failed = 0;
      let loaded = 0;
      this.emitFurnitureProgress(loaded, failed, total, loadKey);
      const finish = (): Promise<void> => {
        const state = getState(this);
        if (!state.runtime || state.furnitureGen !== gen) {
          return Promise.resolve();
        }
        const allSettled = loaded + failed === total;
        if (!this.commitFurniturePaintedFrame(runtime, gen, allSettled)) {
          return Promise.resolve();
        }
        if (state.attached && sceneIdentity(this) === identity) {
          state.sceneReadyIdentity = identity;
        }
        this.emitFurnitureSettled(loaded, failed, total, loadKey);
        return Promise.resolve();
      };
      if (total === 0) {
        return finish();
      }
      const pending = mapped.map(({ def, item }) =>
        runtime.furnitureCache
          .loadClone(def.url, def.cacheKey, () => Boolean(this.properties.active)
            && getState(this).furnitureGen === gen)
          .then((model) => {
            const state = getState(this);
            if (!state.runtime || state.furnitureGen !== gen) {
              return; // 房间已切,丢弃这次加载
            }
            if (!this.properties.active) {
              state.modelDirty = true;
              return;
            }
            if (!hasRenderableFurnitureMesh(state.runtime.three, model)) {
              throw new Error("模型没有可渲染网格");
            }
            const placed = placeFurnitureModel(state.runtime.three, model, item, sceneData, def.offsetDeg);
            root.add(placed);
            state.furnitureMeasurements.push(
              placed.userData.furnitureMeasurement as FurnitureModelMeasurement,
            );
            this.renderFrame();
            loaded += 1;
            this.emitFurnitureProgress(loaded, failed, total, loadKey);
          })
          .catch((error: unknown) => {
            if (getState(this).furnitureGen !== gen) {
              return;
            }
            if (!this.properties.active) {
              getState(this).modelDirty = true;
              return;
            }
            failed += 1;
            this.emitFurnitureProgress(loaded, failed, total, loadKey);
            console.warn(`[structure-viewer-3d] 家具模型加载失败,跳过: ${def.label}`, error);
          }),
      );
      return Promise.all(pending).then(() => finish());
    },

    /** 无真实模型的场景也提交结构首帧后，才允许页面截图。 */
    markSceneReady(runtime: ThreeRuntime, gen: number, identity: string): void {
      const state = getState(this);
      if (
        !state.attached
        || state.runtime !== runtime
        || state.furnitureGen !== gen
        || sceneIdentity(this) !== identity
      ) {
        return;
      }
      if (this.commitFurniturePaintedFrame(runtime, gen, true)) {
        state.sceneReadyIdentity = identity;
      }
    },

    // Canvas 在加载期通过 hidden 与原生合成层隔离。最后一件模型加入后先把完整场景
    // 绘入其保留缓冲，并用 WebGL finish 等待 GPU 提交；随后 settled 让页面在同一批次
    // 揭开 Canvas。这里不能再依赖嵌套 requestAnimationFrame，开发者工具可能暂停第二帧。
    commitFurniturePaintedFrame(
      runtime: ThreeRuntime,
      gen: number,
      revealScene: boolean,
    ): boolean {
      const state = getState(this);
      if (state.runtime !== runtime || state.furnitureGen !== gen) {
        return false;
      }
      state.furnitureRevealForPaint = revealScene;
      this.renderFrame();
      if (!revealScene) {
        return true;
      }
      const renderer = runtime.renderer as ThreeRenderer & {
        getContext?: () => {
          finish?: () => void;
          flush?: () => void;
        };
      };
      try {
        const context = renderer.getContext?.();
        if (typeof context?.finish === "function") {
          context.finish();
        } else {
          context?.flush?.();
        }
      } catch (error) {
        // 极少数运行时不暴露 finish；完整场景已同步提交，仍允许按正常事件链揭开。
        console.warn("[structure-viewer-3d] 无法等待 GPU 完成家具首帧", error);
      }
      return true;
    },

    emitFurnitureProgress(
      loaded: number,
      failed: number,
      total: number,
      loadKey: number,
    ): void {
      const completed = loaded + failed;
      const percent = total <= 0 ? 100 : Math.round((completed / total) * 100);
      this.triggerEvent("furnitureprogress", {
        completed,
        failed,
        loaded,
        loadKey,
        percent,
        total,
      });
    },

    emitFurnitureSettled(
      loaded: number,
      failed: number,
      total: number,
      loadKey: number,
    ): void {
      this.triggerEvent("furnituresettled", { failed, loaded, loadKey, total });
    },

    /** 只提供当前批次完整场景的测量，旧房间或未完成加载不能参与相机校准。 */
    getFurnitureMeasurements(roomId: string, loadKey: number): FurnitureModelMeasurement[] | null {
      const state = getState(this);
      if (!state.attached || state.modelDirty
        || sceneIdentity(this) !== `${roomId}:${loadKey}`
        || state.sceneReadyIdentity !== `${roomId}:${loadKey}`) return null;
      return state.furnitureMeasurements.map((item) => ({ ...item }))
        .sort((a, b) => a.slotId.localeCompare(b.slotId));
    },

    /**
     * 等待指定空间和家具批次完成首帧提交。返回 false 表示场景已变化、组件卸载或超时，
     * 调用方必须保留待重试状态，不能把当前 Canvas 当成有效缩略图。
     */
    async waitSceneReady(
      roomId: string,
      furnitureLoadKey: number,
      timeoutMs = 15000,
    ): Promise<boolean> {
      const expectedIdentity = `${roomId}:${furnitureLoadKey}`;
      const deadline = Date.now() + Math.max(0, timeoutMs);
      while (Date.now() <= deadline) {
        const state = getState(this);
        if (!state.attached) {
          return false;
        }
        if (
          sceneIdentity(this) === expectedIdentity
          && state.sceneReadyIdentity === expectedIdentity
          && !state.modelDirty
          && !this.properties.showFurnitureLoading
        ) {
          return true;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 40));
      }
      return false;
    },

    /** 主画布全幅绘制；缩略图单独写入固定 3:4 的 GPU 缓冲，不能改变可见画面。 */
    configureRenderViewport(target: ThreeRenderTarget | null = null) {
      const runtime = getState(this).runtime;
      if (!runtime) {
        return null;
      }
      const full = {
        height: target?.height ?? runtime.canvasHeight,
        width: target?.width ?? runtime.canvasWidth,
        x: 0,
        y: 0,
      };
      runtime.renderer.setRenderTarget(target);
      runtime.renderer.setScissorTest(false);
      // RenderTarget 的 viewport 已按真实像素设好；setViewport 会再次乘屏幕 DPR，不能重设。
      if (!target) runtime.renderer.setViewport(0, 0, full.width, full.height);
      runtime.renderer.clear(true, true, true);
      return full;
    },

    renderFrame(overrideCamera?: UserCamera, exportTarget: ThreeRenderTarget | null = null) {
      if (!this.properties.active) return;
      const state = getState(this);
      const runtime = state.runtime;

      if (!runtime) {
        return;
      }

      if (runtime.modelGroup) {
        // 不能依赖 z-index、cover-view 或 Canvas opacity：部分微信 WebGL 合成路径会
        // 无视这些层级，把房屋像素压在加载卡片上。加载期间让根场景不参与绘制，
        // renderer 的透明清屏才能保证卡片完整可见。
        const concealModel = Boolean(this.properties.showFurnitureLoading)
          && !state.furnitureRevealForPaint;
        runtime.modelGroup.visible = !concealModel;
      }

      const sceneData = this.properties.sceneData as ThreeSceneData | null;
      if (runtime.ceilingGroup) runtime.ceilingGroup.visible = Boolean(
        overrideCamera || (this.properties.cameraMode === "interior" && this.interiorWorldCamera()),
      );

      // 俯视全景(浏览):抬高透视相机框整房。overrideCamera(缩略图)始终走平视,不入此路。
      if (!overrideCamera && this.properties.cameraMode === "roomOverview" && sceneData) {
        const over = this.properties.overviewCamera as OverviewCamera | null;
        const camera = over ? this.ensureInteriorCamera() : null;

        if (over && camera) {
          if (runtime.modelGroup) {
            runtime.modelGroup.rotation.set(0, 0, 0); // 固定取景,不随手势旋转
          }
          const scale = getThreeWorldScale(sceneData.contentBounds);
          const eye = toThreePoint({ x: over.eyeXMm, y: over.eyeYMm }, sceneData.bounds, scale);
          const target = toThreePoint(
            { x: over.targetXMm, y: over.targetYMm },
            sceneData.bounds,
            scale,
          );
          const aspect = runtime.canvasWidth / Math.max(runtime.canvasHeight, 1);
          camera.aspect = aspect;
          camera.fov = this.verticalFovDeg(over.fovDeg, aspect);
          camera.updateProjectionMatrix();
          // 捏合缩放:沿视线方向推拉机位(dolly),注视点不动、构图中心不变
          const zoom = clampCanvasScale(this.properties.scale);
          camera.position.set(
            target.x + (eye.x - target.x) / zoom,
            (over.targetHeightMm + (over.eyeHeightMm - over.targetHeightMm) / zoom) * scale,
            target.z + (eye.z - target.z) / zoom,
          );
          camera.lookAt(target.x, over.targetHeightMm * scale, target.z);
          this.configureRenderViewport();
          runtime.renderer.render(runtime.scene, camera);
          return;
        }
      }

      const worldCamera =
        overrideCamera
        ?? (this.properties.cameraMode === "interior" ? this.interiorWorldCamera() : null);

      if (worldCamera && sceneData) {
        const camera = this.ensureInteriorCamera();

        if (camera) {
          // 室内视角:模型组不旋转(相机与世界坐标对齐),缩放冻结
          if (runtime.modelGroup) {
            runtime.modelGroup.rotation.set(0, 0, 0);
          }
          const scale = getThreeWorldScale(sceneData.contentBounds);
          const eye = toThreePoint(
            { x: worldCamera.eyeXMm, y: worldCamera.eyeYMm },
            sceneData.bounds,
            scale,
          );
          const target = toThreePoint(
            { x: worldCamera.targetXMm, y: worldCamera.targetYMm },
            sceneData.bounds,
            scale,
          );
          // 用更大的舞台视野绘制框外环境，中心 3:4 框与独立导出的投影严格一致。
          const projection = cameraStageProjection(
            worldCamera.fovHorizontalDeg,
            exportTarget?.width ?? runtime.canvasWidth,
            exportTarget?.height ?? runtime.canvasHeight,
          );
          camera.aspect = projection.aspect;
          camera.fov = projection.verticalFovDeg;
          const perspectiveCamera = camera as ThreeCamera & {
            far: number;
            near: number;
          };
          perspectiveCamera.near = Math.max(
            Number(this.properties.interiorNearMm) * scale,
            0.0001,
          );
          perspectiveCamera.far = Math.max(
            Number(this.properties.interiorFarMm) * scale,
            perspectiveCamera.near + 0.0001,
          );
          camera.updateProjectionMatrix();
          const eyeHeightMm = worldCamera.eyeHeightMm === undefined
            ? Number(this.properties.interiorEyeHeightMm)
              || DEFAULT_USER_CAMERA_EYE_HEIGHT_MM
            : userCameraEyeHeightMm(worldCamera);
          const targetHeightMm = worldCamera.targetHeightMm === undefined
            ? Number(this.properties.interiorTargetHeightMm)
              || DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM
            : userCameraTargetHeightMm(worldCamera);
          camera.position.set(eye.x, eyeHeightMm * scale, eye.z);
          camera.lookAt(target.x, targetHeightMm * scale, target.z);
          this.configureRenderViewport(exportTarget);
          runtime.renderer.render(runtime.scene, camera);
          return;
        }
      }

      const gestureScale = clampCanvasScale(this.properties.scale);
      let fitZoom = 1;

      const rotX = toRadians(state.rotationX);
      const rotY = toRadians(state.rotationY);

      if (runtime.modelGroup) {
        runtime.modelGroup.rotation.set(rotX, rotY, 0);
      }

      // 画面居中自校准:把模型三维包围盒角点投影到当前相机平面,量出实际偏移,
      // 瞄准点平移同样的量——不依赖任何预设经验值,任意户型/画布比例/旋转角都居中
      if (sceneData && sceneData.walls.length > 0) {
        const bounds = sceneData.contentBounds;
        const worldScale = getThreeWorldScale(bounds);
        const top = Math.max(...sceneData.walls.map((wall) => wall.top)) * worldScale;

        // 直接取真实墙线、房间轮廓与结构件顶点，而不是整个轴对齐外包矩形。
        // L/U 形或带阳台户型的外包矩形存在大量空角，旧算法会把空白也塞进安全框，
        // 视觉上模型因此比设定占比小一圈。
        const sourcePoints: { x: number; y: number }[] = [];
        sceneData.floors.forEach((floor) => sourcePoints.push(...floor.points));
        sceneData.walls.forEach((wall) => sourcePoints.push(wall.p0, wall.p1));
        sceneData.elements.forEach((element) => sourcePoints.push(...element.points));
        const projectedFootprint = sourcePoints.length > 0
          ? sourcePoints.map((point) => toThreePoint(point, sceneData.bounds, worldScale))
          : [
              { x: ((bounds.minX - bounds.maxX) / 2) * worldScale, z: 0 },
              { x: ((bounds.maxX - bounds.minX) / 2) * worldScale, z: 0 },
            ];

        // 相机基向量(眼位置取自相机,初始瞄准点 = 模型中心)
        const eye = runtime.camera.position;
        const target0 = { x: 0, y: top / 2, z: 0 };
        let fx = target0.x - eye.x;
        let fy = target0.y - eye.y;
        let fz = target0.z - eye.z;
        const fLen = Math.hypot(fx, fy, fz) || 1;
        fx /= fLen;
        fy /= fLen;
        fz /= fLen;
        // right = normalize(cross(forward, +Y));up = cross(right, forward)
        let rx = -fz;
        let rz = fx;
        const rLen = Math.hypot(rx, rz) || 1;
        rx /= rLen;
        rz /= rLen;
        const ux = -rz * fy;
        const uy = rz * fx - rx * fz;
        const uz = rx * fy;

        const cosX = Math.cos(rotX);
        const sinX = Math.sin(rotX);
        const cosY = Math.cos(rotY);
        const sinY = Math.sin(rotY);
        let minSx = Infinity;
        let maxSx = -Infinity;
        let minSy = Infinity;
        let maxSy = -Infinity;
        for (const point of projectedFootprint) {
          for (const py of [0, top]) {
            // 与 modelGroup.rotation 同口径的 Euler XYZ(z=0) 旋转
            const qx = cosY * point.x + sinY * point.z;
            const qy = sinX * sinY * point.x + cosX * py - sinX * cosY * point.z;
            const qz = -cosX * sinY * point.x + sinX * py + cosX * cosY * point.z;
            const dx = qx - target0.x;
            const dy = qy - target0.y;
            const dz = qz - target0.z;
            const sx = dx * rx + dz * rz;
            const sy = dx * ux + dy * uy + dz * uz;
            minSx = Math.min(minSx, sx);
            maxSx = Math.max(maxSx, sx);
            minSy = Math.min(minSy, sy);
            maxSy = Math.max(maxSy, sy);
          }
        }
        const offsetX = (minSx + maxSx) / 2;
        const offsetY = (minSy + maxSy) / 2;
        fitZoom = overviewFitZoom(
          maxSx - minSx,
          maxSy - minSy,
          runtime.canvasWidth,
          runtime.canvasHeight,
          this.properties.overviewPreset === "dollhouse" ? "dollhouse" : "default",
        );
        const appliedZoom = fitZoom * gestureScale;
        const aspect = runtime.canvasWidth / Math.max(runtime.canvasHeight, 1);
        const baseAspect = THREE_CAMERA_WIDTH / THREE_CAMERA_HEIGHT;
        const viewportWidth = aspect < baseAspect
          ? THREE_CAMERA_WIDTH
          : THREE_CAMERA_HEIGHT * aspect;
        const leftBiasRatio = Math.max(
          0,
          Math.min(0.08, Number(this.properties.overviewLeftBiasRatio) || 0),
        );
        // lookAt 向相机右轴平移时，模型在屏幕中向左移动；按可见视口宽度换算，
        // 保证不同屏幕与自动缩放倍率下仍维持相同的像素占比。
        const targetShiftX = (viewportWidth * leftBiasRatio) / appliedZoom;
        runtime.camera.lookAt(
          target0.x + rx * (offsetX + targetShiftX) + ux * offsetY,
          target0.y + uy * offsetY,
          target0.z + rz * (offsetX + targetShiftX) + uz * offsetY,
        );
      }

      // scale 是用户相对自动适配框的捏合倍率；旋转后每帧重算 fitZoom，避免纵向
      // 户型缩成小块，也避免斜向户型越过左右工具栏安全区。
      runtime.camera.zoom = fitZoom * gestureScale;
      runtime.camera.updateProjectionMatrix();

      this.configureRenderViewport();
      runtime.renderer.render(runtime.scene, runtime.camera);
    },

    getExportCanvas(): Promise<WechatMiniprogram.Canvas> {
      const state = getState(this);
      const runtime = state.runtime;
      if (!runtime) return Promise.reject(new Error("3D 场景未就绪"));
      if (runtime.exportCanvas) return Promise.resolve(runtime.exportCanvas);
      return new Promise((resolve, reject) => {
        this.createSelectorQuery().select("#structure-export").fields({ node: true }).exec((results) => {
          const canvas = (results[0] as { node?: WechatMiniprogram.Canvas } | undefined)?.node;
          if (!canvas || !state.attached || state.runtime !== runtime) {
            reject(new Error("缩略图导出画布不可用"));
            return;
          }
          canvas.width = THUMB_EXPORT_WIDTH;
          canvas.height = THUMB_EXPORT_HEIGHT;
          runtime.exportCanvas = canvas;
          resolve(canvas);
        });
      });
    },

    // 每次用独立 3:4 GPU 缓冲绘制机位，再交给 2D 画布导出；不切换可见画布的机位。
    snapshotView(
      camera?: UserCamera,
      expectedRoomId?: string,
      expectedFurnitureLoadKey?: number,
    ): Promise<string> {
      const state = getState(this);
      const runtime = state.runtime;
      const snapshotCamera = camera ?? this.interiorWorldCamera();

      const expectedIdentity = expectedRoomId === undefined
        ? sceneIdentity(this)
        : `${expectedRoomId}:${Number(expectedFurnitureLoadKey) || 0}`;
      if (
        !state.attached
        || !runtime
        || !snapshotCamera
        || state.sceneReadyIdentity !== expectedIdentity
        || sceneIdentity(this) !== expectedIdentity
        || this.properties.showFurnitureLoading
      ) {
        return Promise.reject(new Error("3D 场景未就绪"));
      }
      state.snapshotGeneration += 1;
      const snapshotGeneration = state.snapshotGeneration;
      const stillCurrent = (): boolean => {
        const current = getState(this);
        return current.attached
          && current.runtime === runtime
          && current.snapshotGeneration === snapshotGeneration
          && current.sceneReadyIdentity === expectedIdentity
          && sceneIdentity(this) === expectedIdentity;
      };

      return new Promise((resolve, reject) => {
        let settled = false;
        const cancel = () => {
          if (!settled) {
            settled = true;
            reject(new Error("3D 场景已切换，取消旧缩略图截图"));
          }
        };
        const succeed = (filePath: string) => {
          if (!settled) {
            settled = true;
            resolve(filePath);
          }
        };
        const exportSnapshot = async () => {
          if (!stillCurrent()) {
            cancel();
            return;
          }
          let canvas: WechatMiniprogram.Canvas;
          try {
            canvas = await this.getExportCanvas();
            if (!stillCurrent()) { cancel(); return; }
            const target = new runtime.three.WebGLRenderTarget(THUMB_EXPORT_WIDTH, THUMB_EXPORT_HEIGHT);
            const pixels = new Uint8Array(THUMB_EXPORT_WIDTH * THUMB_EXPORT_HEIGHT * 4);
            try {
              runtime.renderer.setClearColor(THUMB_BACKGROUND_COLOR, 1);
              this.renderFrame(snapshotCamera, target);
              runtime.renderer.readRenderTargetPixels(
                target, 0, 0, THUMB_EXPORT_WIDTH, THUMB_EXPORT_HEIGHT, pixels,
              );
              if (pixels[3] === 0) throw new Error("GPU 未返回完整缩略图像素");
            } finally {
              runtime.renderer.setRenderTarget(null);
              runtime.renderer.setClearColor(0xf7f8fa, 0);
              target.dispose();
              // 同一同步任务内恢复相机对象、顶面显隐和屏幕 viewport，不展示导出机位。
              this.renderFrame();
            }
            const context = canvas.getContext("2d") as WechatMiniprogram.CanvasRenderingContext.CanvasRenderingContext2D;
            const image = context.createImageData(THUMB_EXPORT_WIDTH, THUMB_EXPORT_HEIGHT);
            image.data.set(flipRenderPixelsVertically(pixels, THUMB_EXPORT_WIDTH, THUMB_EXPORT_HEIGHT));
            context.putImageData(image, 0, 0);
          } catch (error) {
            if (!settled) { settled = true; reject(error); }
            return;
          }
          const resolveFromCanvasDataUrl = (primaryError: unknown) => {
            if (!stillCurrent()) {
              cancel();
              return;
            }
            try {
              // 部分基础库文件导出可能失败；读取同一张已裁好 3:4 的 2D Canvas，
              // 兜底不能返回包含框外环境的整幅主画布。
              const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
              const marker = ";base64,";
              const markerIndex = dataUrl.indexOf(marker);
              if (markerIndex < 0) {
                throw new Error("Canvas 未返回 base64 图片数据");
              }
              thumbnailExportSequence += 1;
              // 循环覆盖有限数量的兜底文件，避免用户反复进入页面后占满本地存储。
              const fileSlot = thumbnailExportSequence % 64;
              const filePath = `${wx.env.USER_DATA_PATH}/render-space-thumb-${fileSlot}.jpg`;
              wx.getFileSystemManager().writeFileSync(
                filePath,
                dataUrl.slice(markerIndex + marker.length),
                "base64",
              );
              succeed(filePath);
            } catch (fallbackError) {
              const primaryMessage = primaryError instanceof Error
                ? primaryError.message
                : String(primaryError);
              const fallbackMessage = fallbackError instanceof Error
                ? fallbackError.message
                : String(fallbackError);
              if (!settled) {
                settled = true;
                reject(new Error(
                  `Canvas 导出失败: ${primaryMessage}; dataURL 降级失败: ${fallbackMessage}`,
                ));
              }
            }
          };
          try {
            wx.canvasToTempFilePath({
              canvas,
              x: 0,
              y: 0,
              width: THUMB_EXPORT_WIDTH,
              height: THUMB_EXPORT_HEIGHT,
              destWidth: THUMB_EXPORT_WIDTH,
              destHeight: THUMB_EXPORT_HEIGHT,
              fileType: "jpg",
              quality: 0.9,
              success: (result) => {
                if (!stillCurrent()) {
                  cancel();
                  return;
                }
                succeed(result.tempFilePath);
              },
              fail: (error) => {
                resolveFromCanvasDataUrl(new Error(error.errMsg));
              },
            }, this);
          } catch (error) {
            resolveFromCanvasDataUrl(error);
          }
        };
        const canvas = runtime.canvas as WechatMiniprogram.Canvas & {
          requestAnimationFrame?: (callback: () => void) => number;
        };
        const renderSettledFrame = () => {
          if (!stillCurrent()) {
            cancel();
            return;
          }
          void exportSnapshot();
        };
        // 真机 WebGL 提交给 GPU 是异步的。至少跨两个 Canvas 帧后再导出，避免
        // 开发者工具可见、体验版却截到空缓冲或 canvasToTempFilePath 失败。
        if (typeof canvas.requestAnimationFrame === "function") {
          canvas.requestAnimationFrame(() => {
            if (!stillCurrent()) {
              cancel();
              return;
            }
            canvas.requestAnimationFrame(renderSettledFrame);
          });
        } else {
          setTimeout(renderSettledFrame, 34);
        }
      });
    },

    /** 页面超时或换场景时显式终止底层截图回调，并恢复当前场景的透明背景。 */
    cancelSnapshot(): void {
      const state = getState(this);
      state.snapshotGeneration += 1;
      const runtime = state.runtime;
      if (state.attached && runtime) {
        runtime.renderer.setClearColor(0xf7f8fa, 0);
        this.renderFrame();
      }
    },

    disposeModelResources() {
      const runtime = getState(this).runtime;

      if (!runtime) {
        return;
      }

      for (const geometry of runtime.geometries) {
        geometry.dispose();
      }
      for (const material of runtime.materials) {
        material.dispose();
      }
      runtime.geometries = [];
      runtime.materials = [];
    },

    disposeRuntime() {
      const state = getState(this);
      const runtime = state.runtime;
      state.snapshotGeneration += 1;
      state.sceneReadyIdentity = "";

      if (!runtime) {
        return;
      }

      if (runtime.modelGroup) {
        runtime.scene.remove(runtime.modelGroup);
        runtime.modelGroup = null;
      }
      this.disposeModelResources();
      runtime.furnitureCache.clear();
      runtime.ceilingGroup = null;
      if (runtime.exportCanvas) {
        runtime.exportCanvas.width = 1;
        runtime.exportCanvas.height = 1;
        runtime.exportCanvas = null;
      }
      if (runtime.floorTexture) {
        runtime.floorTexture.dispose();
      }
      runtime.floorTileTexture?.dispose();
      runtime.renderer.dispose();
      state.runtime = null;
      state.modelDirty = true;
    },
  },
});
