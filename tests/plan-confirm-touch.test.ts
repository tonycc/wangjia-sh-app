import { expect, it } from "vitest";
import { canvasPoint } from "../miniprogram/pkg-design/lib/plan-editor/platform/canvas-touch";
it("原生画布局部坐标不重复扣减页面偏移", () => {
  expect(canvasPoint({ x: 50, y: 70, clientX: 80, clientY: 170 }, { left: 30, top: 100 })).toEqual({ x: 50, y: 70 });
});
it("微信工具通用触摸事件转换为画布局部坐标，包含顶部导航偏移", () => {
  expect(canvasPoint({ clientX: 80, clientY: 170 }, { left: 30, top: 100 })).toEqual({ x: 50, y: 70 });
});
