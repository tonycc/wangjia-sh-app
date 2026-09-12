import { describe, expect, it } from "vitest";
import { CameraControlTapGesture, cameraControlLocalPoint, cameraJoystickInput, cameraLensPresentation, cameraLensPresetAtPoint, CAMERA_LENS_PRESETS, type CameraControlTouch } from "../miniprogram/pkg-design/lib/floorplan/camera-controls";
import { clampUserCameraFov } from "../miniprogram/pkg-design/lib/floorplan/camera-navigation";

describe("相机摇杆输入", () => {
  it("轻触中心不会漂移，推动幅度连续改变速度", () => {
    expect(cameraJoystickInput(2, -3, 30).forward).toBe(0);
    const half = cameraJoystickInput(0, -17.1, 30);
    expect(half.forward).toBeCloseTo(0.5);
    expect(half.right).toBe(0);
    expect(cameraJoystickInput(0, -30, 30).forward).toBe(1);
    expect(cameraJoystickInput(0, 30, 30).forward).toBe(-1);
  });

  it("远离底座后仍锁定圆形边界，斜向速度不超过直向", () => {
    const input = cameraJoystickInput(300, -300, 30);
    expect(input.forward).toBeCloseTo(Math.SQRT1_2);
    expect(input.right).toBeCloseTo(Math.SQRT1_2);
    expect(Math.hypot(input.forward, input.right)).toBeCloseTo(1);
    expect(Math.hypot(input.leftPercent - 30, input.topPercent - 30)).toBeCloseTo(30);
  });

  it.each([[NaN, 0, 30], [0, Infinity, 30], [10, 10, 0]])("异常触点或未测得尺寸时归零：%s/%s/%s", (x, y, radius) => {
    expect(cameraJoystickInput(x, y, radius)).toEqual({ forward: 0, right: 0, leftPercent: 30, topPercent: 30 });
  });
});

describe("唯一相机的取景档位", () => {
  it("全部档位可直接写入现有渲染相机，不会被提交时截断", () => {
    for (const item of CAMERA_LENS_PRESETS) {
      expect(clampUserCameraFov(item.fov)).toBe(item.fov);
      expect(cameraLensPresentation(item.fov)).toEqual({ id: item.id, label: item.label, angle: item.fov });
    }
    expect(new Set(CAMERA_LENS_PRESETS.map(item => item.fov)).size).toBe(4);
  });

  it("双指缩放后的非档位角度按实际值显示", () => {
    expect(cameraLensPresentation(67.2)).toEqual({ id: "", label: "自定义", angle: 67 });
  });
});

describe("视角面板触点命中", () => {
  it.each([
    { left: 0, top: 0, width: 224, height: 346 },
    { left: 170, top: 320, width: 112, height: 173 },
    { left: 86, top: 210, width: 150, height: 410 },
  ])("按实际宽高与位置命中四行：%j", rect => {
    for (let row = 0; row < 4; row += 1) {
      const y = rect.top + (58 + row * 72 + 36) / 346 * rect.height;
      expect(cameraLensPresetAtPoint(rect.left + rect.width / 2, y, rect)).toBe(CAMERA_LENS_PRESETS[row]);
    }
    expect(cameraLensPresetAtPoint(rect.left + rect.width / 2, rect.top + 29 / 346 * rect.height, rect)).toBeNull();
  });

  it("标题和外围不触发选择，行分界归入下一行", () => {
    const rect = { left: 10, top: 20, width: 224, height: 346 };
    expect(cameraLensPresetAtPoint(10, 20, rect)).toBeNull();
    expect(cameraLensPresetAtPoint(100, 77.999, rect)).toBeNull();
    expect(cameraLensPresetAtPoint(10, 78, rect)).toBe(CAMERA_LENS_PRESETS[0]);
    expect(cameraLensPresetAtPoint(100, 150, rect)).toBe(CAMERA_LENS_PRESETS[1]);
    expect(cameraLensPresetAtPoint(100, 222, rect)).toBe(CAMERA_LENS_PRESETS[2]);
    expect(cameraLensPresetAtPoint(233.999, 365.999, rect)).toBe(CAMERA_LENS_PRESETS[3]);
    for (const [x, y] of [[9.999, 100], [234, 100], [100, 19.999], [100, 366]]) {
      expect(cameraLensPresetAtPoint(x, y, rect)).toBeNull();
    }
  });

  it("无效触点、未完成测量或异常矩形都不选择档位", () => {
    const rect = { left: 10, top: 20, width: 224, height: 346 };
    expect(cameraLensPresetAtPoint(NaN, 100, rect)).toBeNull();
    expect(cameraLensPresetAtPoint(100, Infinity, rect)).toBeNull();
    expect(cameraLensPresetAtPoint(100, 100, null)).toBeNull();
    expect(cameraLensPresetAtPoint(100, 100, undefined)).toBeNull();
    for (const invalid of [
      { ...rect, left: NaN }, { ...rect, top: Infinity },
      { ...rect, width: 0 }, { ...rect, width: -1 },
      { ...rect, height: 0 }, { ...rect, height: -1 },
      { ...rect, width: Infinity }, { ...rect, height: NaN },
    ]) expect(cameraLensPresetAtPoint(100, 100, invalid)).toBeNull();
  });
});


describe("画布触点坐标", () => {
  const rect = { left: 24, top: 580, width: 96, height: 96 };
  it("原生 Canvas x/y 直接使用，普通视图坐标减去控件偏移", () => {
    expect(cameraControlLocalPoint({ identifier: 0, x: 48, y: 20 }, rect)).toEqual({ x: 48, y: 20 });
    expect(cameraControlLocalPoint({ identifier: 0, clientX: 72, clientY: 600 }, rect)).toEqual({ x: 48, y: 20 });
    expect(cameraControlLocalPoint({ identifier: 0, x: 0, y: -20, clientX: 99, clientY: 99 }, rect)).toEqual({ x: 0, y: -20 });
  });
  it("缺失、无效坐标和未就绪尺寸不产生移动，移出底座保留真实触点", () => {
    expect(cameraControlLocalPoint({ identifier: 0 }, rect)).toBeNull();
    expect(cameraControlLocalPoint({ identifier: 0, x: NaN, y: Infinity }, rect)).toBeNull();
    expect(cameraControlLocalPoint({ identifier: 0, x: 0, y: 0 }, { ...rect, width: 0 })).toBeNull();
    expect(cameraControlLocalPoint({ identifier: 0, x: -50, y: 200 }, rect)).toEqual({ x: -50, y: 200 });
  });
});

describe("人像与视角面板的原生画布轻点", () => {
  const localTouch = (x = 24, y = 24, identifier = 3): CameraControlTouch => ({ identifier, x, y });

  it("原生触摸开始和结束直接产生一次点击，不需要额外 tap", () => {
    const gesture = new CameraControlTapGesture();
    const touch = localTouch();
    gesture.start([touch], 1000);
    expect(gesture.end([], [touch], 48, 48, 1120)).toEqual(touch);
    expect(gesture.end([], [touch], 48, 48, 1121)).toBeNull();
  });

  it("保留视口坐标，交给页面测量后命中选项，不当成画布局部坐标裁剪", () => {
    const gesture = new CameraControlTapGesture();
    const touch = { identifier: 2, clientX: 330, clientY: 540 };
    gesture.start([touch], 1000);
    expect(gesture.end([], [touch], 48, 48, 1100)).toEqual(touch);
  });

  it("允许手指的小幅抖动，并返回松手时的坐标", () => {
    const gesture = new CameraControlTapGesture();
    gesture.start([localTouch()], 1000);
    gesture.move([localTouch(27, 28)]);
    expect(gesture.end([], [localTouch(30, 32)], 48, 48, 1100)).toEqual(localTouch(30, 32));
  });

  it("拖出轻点容差后即使回到起点也不触发", () => {
    const gesture = new CameraControlTapGesture();
    gesture.start([localTouch()], 1000);
    gesture.move([localTouch(35, 24)]);
    gesture.move([localTouch()]);
    expect(gesture.end([], [localTouch()], 48, 48, 1100)).toBeNull();
  });

  it("未收到移动事件时，远处松手仍判为拖动", () => {
    const gesture = new CameraControlTapGesture();
    gesture.start([localTouch()], 1000);
    expect(gesture.end([], [localTouch(24, 35)], 48, 48, 1100)).toBeNull();
  });

  it.each([1501, 2000, 999])("长按或倒序结束时间不触发：%s", now => {
    const gesture = new CameraControlTapGesture();
    gesture.start([localTouch()], 1000);
    expect(gesture.end([], [localTouch()], 48, 48, now)).toBeNull();
  });

  it.each(["start", "move", "end"] as const)("多指在 %s 阶段出现时取消点击", phase => {
    const gesture = new CameraControlTapGesture();
    const second = localTouch(25, 24, 4);
    gesture.start([localTouch()], 1000);
    if (phase === "start") gesture.start([localTouch(), second], 1020);
    if (phase === "move") gesture.move([localTouch(), second]);
    const released = gesture.end(phase === "end" ? [second] : [], [localTouch()], 48, 48, 1100);
    expect(released).toBeNull();
    expect(gesture.end([], [second], 48, 48, 1120)).toBeNull();
  });

  it("取消后迟到的松手不能产生点击，新手势仍可正常开始", () => {
    const gesture = new CameraControlTapGesture();
    gesture.start([localTouch()], 1000);
    gesture.cancel();
    expect(gesture.end([], [localTouch()], 48, 48, 1100)).toBeNull();
    gesture.start([localTouch()], 1200);
    expect(gesture.end([], [localTouch()], 48, 48, 1300)).toEqual(localTouch());
  });

  it("旧手指迟到的结束不会触发或清除新手指的轻点", () => {
    const gesture = new CameraControlTapGesture();
    const oldTouch = localTouch(24, 24, 1);
    const current = localTouch(24, 24, 2);
    gesture.start([oldTouch], 1000);
    gesture.start([current], 1100);
    expect(gesture.end([current], [oldTouch], 48, 48, 1150)).toBeNull();
    expect(gesture.end([], [current], 48, 48, 1200)).toEqual(current);
  });

  it("移动事件中的手指标识不匹配时取消点击", () => {
    const gesture = new CameraControlTapGesture();
    gesture.start([localTouch()], 1000);
    gesture.move([localTouch(24, 24, 9)]);
    expect(gesture.end([], [localTouch()], 48, 48, 1100)).toBeNull();
  });

  it.each([
    { start: [1, 24], end: [-1, 24] },
    { start: [24, 1], end: [24, -1] },
    { start: [47, 24], end: [48, 24] },
    { start: [24, 47], end: [24, 48] },
  ])("轻微移出画布边界后松手不触发：%j", ({ start, end }) => {
    const gesture = new CameraControlTapGesture();
    gesture.start([localTouch(start[0], start[1])], 1000);
    expect(gesture.end([], [localTouch(end[0], end[1])], 48, 48, 1100)).toBeNull();
  });

  it("缺失 changedTouches 的原生结束事件沿用最后一个有效触点", () => {
    const gesture = new CameraControlTapGesture();
    gesture.start([localTouch()], 1000);
    gesture.move([localTouch(25, 26)]);
    expect(gesture.end([], [], 48, 48, 1100)).toEqual(localTouch(25, 26));
  });

  it("同一手势内切换坐标体系不能把偏移错误解释为轻点", () => {
    const gesture = new CameraControlTapGesture();
    gesture.start([localTouch()], 1000);
    expect(gesture.end([], [{ identifier: 3, clientX: 24, clientY: 24 }], 48, 48, 1100)).toBeNull();
  });
});
