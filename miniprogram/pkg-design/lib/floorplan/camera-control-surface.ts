import { CAMERA_LENS_PANEL_LAYOUT, CAMERA_LENS_PRESETS } from "./camera-controls";

type SurfaceContext = WechatMiniprogram.CanvasRenderingContext.CanvasRenderingContext2D;

export type CameraControlSurfaceOptions = {
  kind: string;
  disabled: boolean;
  engaged: boolean;
  knobLeft: number;
  knobTop: number;
  selectedFov: number;
};

function roundedRect(context: SurfaceContext, x: number, y: number, width: number, height: number, radius: number) {
  context.beginPath();
  context.moveTo(x + radius, y);
  context.lineTo(x + width - radius, y);
  context.quadraticCurveTo(x + width, y, x + width, y + radius);
  context.lineTo(x + width, y + height - radius);
  context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  context.lineTo(x + radius, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - radius);
  context.lineTo(x, y + radius);
  context.quadraticCurveTo(x, y, x + radius, y);
  context.closePath();
}

function circle(context: SurfaceContext, x: number, y: number, radius: number) {
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
}

function drawJoystick(context: SurfaceContext, options: CameraControlSurfaceOptions) {
  circle(context, 96, 96, 95);
  context.fillStyle = options.engaged ? "rgba(45,40,35,0.48)" : "rgba(45,40,35,0.32)";
  context.fill();
  context.strokeStyle = "rgba(255,253,249,0.35)";
  context.lineWidth = 2;
  context.stroke();
  context.strokeStyle = "rgba(255,253,249,0.8)";
  context.lineWidth = 4;
  context.lineCap = "round";
  context.lineJoin = "round";
  for (let direction = 0; direction < 4; direction += 1) {
    context.save();
    context.translate(96, 96);
    context.rotate(direction * Math.PI / 2);
    context.beginPath();
    context.moveTo(-10, -64);
    context.lineTo(0, -75);
    context.lineTo(10, -64);
    context.stroke();
    context.restore();
  }
  // 使用与页面触点计算一致的百分比，拇指中心最大移动到底座半径的 60%。
  const left = Number.isFinite(options.knobLeft) ? options.knobLeft : 30;
  const top = Number.isFinite(options.knobTop) ? options.knobTop : 30;
  const dx = left - 30;
  const dy = top - 30;
  const limit = Math.max(1, Math.hypot(dx, dy) / 30);
  circle(context, 96 + dx / limit * 1.92, 96 + dy / limit * 1.92, 38.4);
  context.fillStyle = "rgba(255,253,249,0.92)";
  context.fill();
  context.strokeStyle = "rgba(255,255,255,0.6)";
  context.lineWidth = 2;
  context.stroke();
}

function drawPerson(context: SurfaceContext, engaged: boolean) {
  circle(context, 44, 44, 43);
  context.fillStyle = engaged ? "rgba(50,45,39,0.78)" : "rgba(50,45,39,0.62)";
  context.fill();
  context.strokeStyle = "rgba(255,253,249,0.35)";
  context.lineWidth = 2;
  context.stroke();
  context.save();
  context.translate(12, 12);
  context.scale(64 / 48, 64 / 48);
  context.strokeStyle = "#fffdf9";
  context.lineWidth = 2.4;
  context.lineCap = "round";
  context.lineJoin = "round";
  // 与 camera-person.svg 共用人像轮廓，避免异步图片加载造成入口空白。
  circle(context, 24, 8.5, 4.5);
  context.stroke();
  context.beginPath();
  context.moveTo(19, 29.5);
  context.lineTo(17.6, 20.4);
  context.bezierCurveTo(17.2, 17.5, 20.1, 15, 24, 15);
  context.bezierCurveTo(27.9, 15, 30.8, 17.5, 30.4, 20.4);
  context.lineTo(29, 29.5);
  context.lineTo(26, 29.5);
  context.lineTo(25, 36.5);
  context.lineTo(23, 36.5);
  context.lineTo(22, 29.5);
  context.closePath();
  context.stroke();
  context.beginPath();
  context.moveTo(16, 27.4);
  context.bezierCurveTo(10.6, 28.7, 7, 31.1, 7, 34);
  context.bezierCurveTo(7, 38.4, 14.6, 42, 24, 42);
  context.bezierCurveTo(33.4, 42, 41, 38.4, 41, 34);
  context.bezierCurveTo(41, 31.1, 37.4, 28.7, 32, 27.4);
  context.stroke();
  context.restore();
}

function drawLens(context: SurfaceContext, selectedFov: number) {
  const layout = CAMERA_LENS_PANEL_LAYOUT;
  roundedRect(context, 0, 0, layout.width, layout.height, 24);
  context.fillStyle = "rgba(50,45,39,0.86)";
  context.fill();
  context.textBaseline = "middle";
  context.textAlign = "left";
  context.fillStyle = "rgba(255,253,249,0.75)";
  context.font = "22px sans-serif";
  context.fillText("视角角度", 24, 34);
  CAMERA_LENS_PRESETS.forEach((preset, index) => {
    const top = layout.headingHeight + index * layout.optionHeight;
    const selected = Math.abs(selectedFov - preset.fov) < 0.5;
    if (selected) {
      roundedRect(context, 12, top + 4, 200, 64, 12);
      context.fillStyle = "rgba(255,253,249,0.14)";
      context.fill();
    }
    context.fillStyle = "#fffdf9";
    context.font = `${selected ? "600 " : ""}26px sans-serif`;
    context.fillText(preset.label, 24, top + 36);
    context.font = "22px sans-serif";
    context.fillStyle = "rgba(255,253,249,0.75)";
    context.fillText(`${preset.fov}°`, 100, top + 36);
    circle(context, 182, top + 36, 9);
    context.strokeStyle = selected ? "#f27545" : "rgba(255,253,249,0.68)";
    context.lineWidth = 3;
    context.stroke();
    if (selected) {
      circle(context, 182, top + 36, 4);
      context.fillStyle = "#f27545";
      context.fill();
    }
  });
}

/** 绘制交互控件的可视层；输入命中与相机状态仍由页面统一处理。 */
export function paintCameraControlSurface(
  context: SurfaceContext,
  width: number,
  height: number,
  options: CameraControlSurfaceOptions,
) {
  if (!(width > 0 && height > 0)) return;
  context.save();
  context.globalAlpha = options.disabled ? 0.4 : 1;
  if (options.kind === "lens") {
    context.scale(width / CAMERA_LENS_PANEL_LAYOUT.width, height / CAMERA_LENS_PANEL_LAYOUT.height);
    drawLens(context, options.selectedFov);
  } else {
    const size = Math.min(width, height);
    const base = options.kind === "person" ? 88 : 192;
    context.translate((width - size) / 2, (height - size) / 2);
    context.scale(size / base, size / base);
    if (options.kind === "person") drawPerson(context, options.engaged);
    else if (options.kind === "joystick") drawJoystick(context, options);
  }
  context.restore();
}
