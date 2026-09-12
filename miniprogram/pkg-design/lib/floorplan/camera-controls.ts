import { clampUserCameraFov, type CameraMoveVector } from "./camera-navigation";

// 应用内取景档位，共用现有前后端允许的水平 FOV；不生成额外相机位。
export const CAMERA_LENS_PRESETS = [
  { id: "wide", label: "广角", fov: 74 },
  { id: "standard", label: "标准", fov: 60 },
  { id: "eye", label: "人眼", fov: 55 },
  { id: "tele", label: "长焦", fov: 50 },
];

// 面板绘制和触点命中共用同一套设计尺寸，实际像素尺寸由布局缩放决定。
export const CAMERA_LENS_PANEL_LAYOUT = {
  width: 224,
  height: 346,
  headingHeight: 58,
  optionHeight: 72,
};

export type CameraControlsRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

// Canvas 原生触点使用局部 x/y，同层实现也可能携带 clientX/clientY。
export type CameraControlTouch = {
  identifier: number;
  x?: number;
  y?: number;
  clientX?: number;
  clientY?: number;
};

export type CameraControlTouchDetail = {
  touches: CameraControlTouch[];
  changedTouches: CameraControlTouch[];
  x?: number;
  y?: number;
};

type ControlTapPosition = { x: number; y: number; space: "canvas" | "viewport" };

function controlTapPosition(touch: CameraControlTouch): ControlTapPosition | null {
  if (typeof touch.x === "number" && typeof touch.y === "number" && Number.isFinite(touch.x) && Number.isFinite(touch.y)) {
    return { x: touch.x, y: touch.y, space: "canvas" };
  }
  if (typeof touch.clientX === "number" && typeof touch.clientY === "number" && Number.isFinite(touch.clientX) && Number.isFinite(touch.clientY)) {
    return { x: touch.clientX, y: touch.clientY, space: "viewport" };
  }
  return null;
}

/** 仅由触摸序列识别轻点，兼容原生 Canvas 不产生 tap 的路径。 */
export class CameraControlTapGesture {
  private active: { start: ControlTapPosition; touch: CameraControlTouch; startedAt: number } | null = null;

  start(touches: CameraControlTouch[], now = Date.now()): void {
    this.cancel();
    if (touches.length !== 1 || !Number.isFinite(touches[0].identifier)) return;
    const point = controlTapPosition(touches[0]);
    if (point) this.active = { start: point, touch: { ...touches[0] }, startedAt: now };
  }

  move(touches: CameraControlTouch[]): void {
    const active = this.active;
    if (!active) return;
    const touch = touches[0];
    const point = touch && controlTapPosition(touch);
    if (touches.length !== 1 || touch.identifier !== active.touch.identifier || !point
      || point.space !== active.start.space || Math.hypot(point.x - active.start.x, point.y - active.start.y) > 10) {
      this.cancel();
      return;
    }
    active.touch = { ...touch };
  }

  end(touches: CameraControlTouch[], changedTouches: CameraControlTouch[], width: number, height: number, now = Date.now()): CameraControlTouch | null {
    const active = this.active;
    if (!active) return null;
    const released = changedTouches.find(touch => touch.identifier === active.touch.identifier);
    // 旧手指的迟到结束不能替新手指触发点击，也不能结束新序列。
    if (changedTouches.length && !released) return null;
    this.cancel();
    if (touches.length || now - active.startedAt > 500 || now < active.startedAt) return null;
    const touch = released ?? active.touch;
    const point = controlTapPosition(touch);
    if (!point || point.space !== active.start.space
      || Math.hypot(point.x - active.start.x, point.y - active.start.y) > 10) return null;
    if (point.space === "canvas" && width > 0 && height > 0
      && (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height)) return null;
    return { ...touch };
  }

  cancel(): void {
    this.active = null;
  }
}

/** 统一为控件内的逻辑像素；不使用画布缓冲尺寸，也不重复乘除 DPR。 */
export function cameraControlLocalPoint(touch: CameraControlTouch, rect: CameraControlsRect) {
  if (![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite)
    || rect.width <= 0 || rect.height <= 0) return null;
  if (typeof touch.x === "number" && typeof touch.y === "number"
    && Number.isFinite(touch.x) && Number.isFinite(touch.y)) return { x: touch.x, y: touch.y };
  if (typeof touch.clientX === "number" && typeof touch.clientY === "number"
    && Number.isFinite(touch.clientX) && Number.isFinite(touch.clientY)) {
    return { x: touch.clientX - rect.left, y: touch.clientY - rect.top };
  }
  return null;
}

/** 将屏幕触点换算到视角面板，标题和面板外不触发选择。 */
export function cameraLensPresetAtPoint(
  clientX: number,
  clientY: number,
  rect: CameraControlsRect | null | undefined,
) {
  if (!rect || ![clientX, clientY, rect.left, rect.top, rect.width, rect.height].every(Number.isFinite)
    || rect.width <= 0 || rect.height <= 0) return null;
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  if (x < 0 || x >= rect.width || y < 0 || y >= rect.height) return null;
  const layoutY = y * CAMERA_LENS_PANEL_LAYOUT.height / rect.height;
  const row = Math.floor((layoutY - CAMERA_LENS_PANEL_LAYOUT.headingHeight) / CAMERA_LENS_PANEL_LAYOUT.optionHeight);
  return CAMERA_LENS_PRESETS[row] ?? null;
}

export function cameraLensPresentation(fov: number) {
  const angle = clampUserCameraFov(fov);
  const preset = CAMERA_LENS_PRESETS.find(item => Math.abs(item.fov - angle) < 0.5);
  return { id: preset?.id ?? "", label: preset?.label ?? "自定义", angle: Math.round(angle) };
}

export type CameraJoystickEvent = CameraMoveVector & {
  phase: "start" | "move" | "end";
  sessionId: number;
  roomId: string;
  loadKey: number;
};

/** 触点相对底座中心的位置映射到圆形摇杆；中心留死区，斜推不加速。 */
export function cameraJoystickInput(dx: number, dy: number, radiusPx: number) {
  if (![dx, dy, radiusPx].every(Number.isFinite) || radiusPx <= 0) {
    return { forward: 0, right: 0, leftPercent: 30, topPercent: 30 };
  }
  const length = Math.hypot(dx, dy);
  const travel = Math.min(1, length / radiusPx);
  const nx = length > 0 ? dx / length : 0;
  const ny = length > 0 ? dy / length : 0;
  const speed = Math.max(0, (travel - 0.14) / 0.86);
  return {
    forward: -ny * speed,
    right: nx * speed,
    leftPercent: 30 + nx * travel * 30,
    topPercent: 30 + ny * travel * 30,
  };
}
