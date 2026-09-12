import { paintCameraControlSurface } from "../../lib/floorplan/camera-control-surface";
import { CameraControlTapGesture, type CameraControlTouch, type CameraControlTouchDetail } from "../../lib/floorplan/camera-controls";

type SurfaceTouchEvent = {
  touches?: CameraControlTouch[];
  changedTouches?: CameraControlTouch[];
  detail?: { x?: number; y?: number };
};

function controlTouchDetail(event: SurfaceTouchEvent): CameraControlTouchDetail {
  return {
    touches: event.touches ?? [],
    changedTouches: event.changedTouches ?? [],
  };
}

type SurfaceState = {
  attached: boolean;
  generation: number;
  measurement: number;
  scheduled: boolean;
  needsMeasure: boolean;
  retries: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  canvas: WechatMiniprogram.Canvas | null;
  tapGesture: CameraControlTapGesture;
  tapKind: string;
  width: number;
  height: number;
};

const states = new WeakMap<object, SurfaceState>();

function getState(component: object): SurfaceState {
  let state = states.get(component);
  if (!state) {
    state = {
      attached: false, generation: 0, measurement: 0, scheduled: false,
      needsMeasure: true, retries: 0, retryTimer: null, canvas: null, width: 0, height: 0, tapGesture: new CameraControlTapGesture(), tapKind: "",
    };
    states.set(component, state);
  }
  return state;
}

Component({
  properties: {
    kind: { type: String, value: "joystick" },
    disabled: { type: Boolean, value: false },
    engaged: { type: Boolean, value: false },
    knobLeft: { type: Number, value: 30 },
    knobTop: { type: Number, value: 30 },
    selectedFov: { type: Number, value: 60 },
  },
  observers: {
    "kind, disabled"(kind: string, disabled: boolean) {
      const state = getState(this);
      if (disabled || (state.tapKind && state.tapKind !== kind)) state.tapGesture.cancel();
      state.tapKind = kind;
    },
    "kind, disabled, engaged, knobLeft, knobTop, selectedFov"() {
      this.schedulePaint();
    },
  },
  lifetimes: {
    attached() {
      const state = getState(this);
      state.tapGesture.cancel();
      state.attached = true;
      state.generation += 1;
      this.schedulePaint(true);
    },
    ready() {
      this.schedulePaint(true);
    },
    detached() {
      const state = getState(this);
      state.tapGesture.cancel();
      state.attached = false;
      state.generation += 1;
      state.scheduled = false;
      state.canvas = null;
      if (state.retryTimer !== null) clearTimeout(state.retryTimer);
      state.retryTimer = null;
    },
  },
  pageLifetimes: {
    resize() {
      getState(this).tapGesture.cancel();
      this.schedulePaint(true);
    },
    show() {
      getState(this).tapGesture.cancel();
      this.schedulePaint(true);
    },
    hide() {
      getState(this).tapGesture.cancel();
    },
  },
  methods: {
    // Canvas 原生触摸不冒泡；按钮轻点也从 touchend 识别，不依赖平台补发 tap。
    handleControlTouchStart(event: SurfaceTouchEvent) {
      if (this.properties.disabled) return;
      if (this.properties.kind === "joystick") {
        this.triggerEvent("controltouchstart", controlTouchDetail(event));
      } else if (getState(this).attached && ["person", "lens"].includes(this.properties.kind)) {
        getState(this).tapGesture.start(event.touches ?? []);
      }
    },
    handleControlTouchMove(event: SurfaceTouchEvent) {
      if (this.properties.disabled) return;
      if (this.properties.kind === "joystick") this.triggerEvent("controltouchmove", controlTouchDetail(event));
      else getState(this).tapGesture.move(event.touches ?? []);
    },
    handleControlTouchEnd(event: SurfaceTouchEvent) {
      if (this.properties.kind === "joystick") {
        // 手势中途禁用仍须通知页面停止移动。
        this.triggerEvent("controltouchend", controlTouchDetail(event));
        return;
      }
      const state = getState(this);
      if (!state.attached || this.properties.disabled) { state.tapGesture.cancel(); return; }
      const touch = state.tapGesture.end(event.touches ?? [], event.changedTouches ?? [], state.width, state.height);
      if (touch) this.triggerEvent("controltap", { touches: [], changedTouches: [touch] } satisfies CameraControlTouchDetail);
    },
    handleControlTouchCancel(event: SurfaceTouchEvent) {
      getState(this).tapGesture.cancel();
      if (this.properties.kind === "joystick") this.triggerEvent("controltouchcancel", controlTouchDetail(event));
    },
    schedulePaint(remeasure = false) {
      const state = getState(this);
      if (!state.attached) return;
      if (remeasure) {
        state.needsMeasure = true;
        state.retries = 0;
      }
      if (state.scheduled) return;
      state.scheduled = true;
      const generation = state.generation;
      wx.nextTick(() => {
        if (!state.attached || state.generation !== generation) return;
        state.scheduled = false;
        if (state.needsMeasure || !state.canvas) this.measureSurface();
        else this.paintSurface();
      });
    },
    measureSurface() {
      const state = getState(this);
      if (!state.attached) return;
      const generation = state.generation;
      const measurement = ++state.measurement;
      state.needsMeasure = false;
      if (state.retryTimer !== null) clearTimeout(state.retryTimer);
      state.retryTimer = null;
      this.createSelectorQuery().select("#camera-control-canvas").fields({ node: true, size: true }).exec(results => {
        if (!state.attached || state.generation !== generation || state.measurement !== measurement) return;
        const result = results[0] as { node?: WechatMiniprogram.Canvas; width?: number; height?: number } | undefined;
        if (!result?.node || !Number.isFinite(result.width) || !Number.isFinite(result.height) || !(result.width! > 0 && result.height! > 0)) {
          // 首屏布局未完成时有限重测；隐藏后再次显示由页面生命周期重新启动。
          state.needsMeasure = true;
          if (state.retries < 4) {
            state.retries += 1;
            state.retryTimer = setTimeout(() => {
              state.retryTimer = null;
              if (state.attached && state.generation === generation) this.schedulePaint();
            }, 50);
          }
          return;
        }
        state.canvas = result.node;
        state.width = result.width!;
        state.height = result.height!;
        state.retries = 0;
        this.paintSurface();
      });
    },
    paintSurface() {
      const state = getState(this);
      const canvas = state.canvas;
      if (!state.attached || !canvas) return;
      const ratio = wx.getWindowInfo().pixelRatio;
      const dpr = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
      const pixelWidth = Math.max(1, Math.round(state.width * dpr));
      const pixelHeight = Math.max(1, Math.round(state.height * dpr));
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      const context = canvas.getContext("2d") as WechatMiniprogram.CanvasRenderingContext.CanvasRenderingContext2D;
      // 每次重设矩阵，防止属性高频更新让 DPR 缩放累乘。
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, pixelWidth, pixelHeight);
      context.setTransform(pixelWidth / state.width, 0, 0, pixelHeight / state.height, 0, 0);
      paintCameraControlSurface(context, state.width, state.height, this.properties);
    },
  },
});
