// @ts-expect-error Vitest 在 Node 中运行；生产源码不注入 Node 类型。
import { readFileSync } from "node:fs";
// @ts-expect-error 同上，仅测试时执行组件定义。
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CameraControlTapGesture } from "../miniprogram/pkg-design/lib/floorplan/camera-controls";

type AnyRecord = Record<string, any>;

function captureSurface() {
  let definition!: AnyRecord;
  const ticks: Array<() => void> = [];
  const queries: Array<(results: unknown[]) => void> = [];
  let pixelRatio = 2;
  let transform: number[] = [1, 0, 0, 1, 0, 0];
  const paintedTransforms: number[][] = [];
  const context = {
    setTransform: vi.fn((...next: number[]) => { transform = next; }),
    clearRect: vi.fn(),
  };
  const canvas = { width: 0, height: 0, getContext: vi.fn(() => context) };
  const paintCameraControlSurface = vi.fn(() => {
    paintedTransforms.push([...transform]);
  });
  const source = readFileSync("miniprogram/pkg-design/components/camera-control-surface/index.ts", "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  runInNewContext(compiled, {
    Component: (value: AnyRecord) => { definition = value; },
    exports: {},
    require: () => ({ paintCameraControlSurface, CameraControlTapGesture }),
    setTimeout,
    clearTimeout,
    wx: {
      nextTick: (callback: () => void) => ticks.push(callback),
      getWindowInfo: () => ({ pixelRatio }),
    },
  });
  const query: AnyRecord = {
    select: () => query,
    fields: () => query,
    exec: (callback: (results: unknown[]) => void) => queries.push(callback),
  };
  const component: AnyRecord = {
    ...definition.methods,
    properties: {
      kind: "joystick", disabled: false, engaged: false,
      knobLeft: 30, knobTop: 30, selectedFov: 60,
    },
    createSelectorQuery: vi.fn(() => query),
    triggerEvent: vi.fn(),
  };
  const flushTicks = () => {
    while (ticks.length) ticks.shift()!();
  };
  const attach = () => {
    definition.lifetimes.attached.call(component);
    definition.lifetimes.ready.call(component);
    flushTicks();
  };
  const resolve = (index: number, width = 100, height = 100) => {
    queries[index]([{ node: canvas, width, height }]);
  };
  const update = (properties: AnyRecord) => {
    Object.assign(component.properties, properties);
    if ("kind" in properties || "disabled" in properties) definition.observers["kind, disabled"].call(component, component.properties.kind, component.properties.disabled);
    definition.observers["kind, disabled, engaged, knobLeft, knobTop, selectedFov"].call(component);
  };
  return {
    definition, component, queries, context, canvas, paintCameraControlSurface,
    paintedTransforms, attach, resolve, flushTicks, update,
    setPixelRatio: (value: number) => { pixelRatio = value; },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("相机控件原生 Canvas 事件桥接", () => {
  it("直接在画布接收不冒泡的触摸，通过自定义事件保留局部坐标和手指标识", () => {
    const { component } = captureSurface();
    const first = { identifier: 7, x: 45, y: 18 };
    const moved = { identifier: 7, x: 52, y: 6 };
    component.handleControlTouchStart({ touches: [first], changedTouches: [first] });
    component.handleControlTouchMove({ touches: [moved], changedTouches: [moved] });
    component.handleControlTouchEnd({ touches: [], changedTouches: [moved] });
    expect(component.triggerEvent.mock.calls).toEqual([
      ["controltouchstart", { touches: [first], changedTouches: [first] }],
      ["controltouchmove", { touches: [moved], changedTouches: [moved] }],
      ["controltouchend", { touches: [], changedTouches: [moved] }],
    ]);

    const markup = readFileSync("miniprogram/pkg-design/components/camera-control-surface/index.wxml", "utf8");
    for (const [event, method] of [
      ["touchstart", "handleControlTouchStart"], ["touchmove", "handleControlTouchMove"],
      ["touchend", "handleControlTouchEnd"], ["touchcancel", "handleControlTouchCancel"],
    ]) {
      expect(markup).toMatch(new RegExp(`<canvas\\b[^>]*catch${event}="${method}"`));
    }
  });

  it("手势中途禁用后拒绝新输入，松手和取消仍通知页面停止", () => {
    const { component } = captureSurface();
    const touch = { identifier: 3, x: 10, y: 50 };
    component.handleControlTouchStart({ touches: [touch] });
    component.properties.disabled = true;
    component.handleControlTouchStart({ touches: [touch] });
    component.handleControlTouchMove({ touches: [touch] });
    component.handleControlTouchEnd({ touches: [], changedTouches: [touch] });
    component.handleControlTouchCancel({});
    expect(component.triggerEvent.mock.calls).toEqual([
      ["controltouchstart", { touches: [touch], changedTouches: [] }],
      ["controltouchend", { touches: [], changedTouches: [touch] }],
      ["controltouchcancel", { touches: [], changedTouches: [] }],
    ]);
  });

  it.each(["person", "lens"])("%s 在不产生原生 tap 时也由轻点发出一次 controltap", kind => {
    const surface = captureSurface();
    const { component } = surface;
    surface.update({ kind });
    surface.attach();
    surface.resolve(0, 100, 100);
    const first = { identifier: 0, x: 30, y: 31 };
    const released = { identifier: 0, x: 33, y: 34 };
    component.handleControlTouchStart({ touches: [first], changedTouches: [first] });
    component.handleControlTouchMove({ touches: [released], changedTouches: [released] });
    expect(component.triggerEvent).not.toHaveBeenCalled();
    component.handleControlTouchEnd({ touches: [], changedTouches: [released] });
    component.handleControlTouchEnd({ touches: [], changedTouches: [released] });
    expect(component.triggerEvent).toHaveBeenCalledExactlyOnceWith("controltap", {
      touches: [], changedTouches: [released],
    });
    const markup = readFileSync("miniprogram/pkg-design/components/camera-control-surface/index.wxml", "utf8");
    // 同层 Canvas 即使又补发原生 tap，也不会第二次开关面板。
    expect(markup).not.toMatch(/\b(?:catch|bind)tap=/);
  });

  it("相同可用状态的重复同步不会取消正在进行的轻点", () => {
    const surface = captureSurface();
    const { component } = surface;
    surface.update({ kind: "person" });
    surface.attach();
    const touch = { identifier: 1, x: 20, y: 20 };
    component.handleControlTouchStart({ touches: [touch] });
    surface.update({ kind: "person", disabled: false, engaged: false });
    component.handleControlTouchEnd({ touches: [], changedTouches: [touch] });
    expect(component.triggerEvent).toHaveBeenCalledExactlyOnceWith("controltap", { touches: [], changedTouches: [touch] });
  });

  it.each(["drag", "cancel", "multitouch", "disabled", "kind", "hide", "resize", "detach"])("按钮触摸被 %s 中断后，松手不触发点击", reason => {
    const surface = captureSurface();
    const { component } = surface;
    surface.update({ kind: "person" });
    surface.attach();
    surface.resolve(0, 44, 44);
    const touch = { identifier: 0, x: 20, y: 20 };
    component.handleControlTouchStart({ touches: [touch] });
    if (reason === "drag") component.handleControlTouchMove({ touches: [{ ...touch, x: 40 }] });
    if (reason === "cancel") component.handleControlTouchCancel({});
    if (reason === "multitouch") component.handleControlTouchStart({ touches: [touch, { ...touch, identifier: 1 }] });
    if (reason === "disabled") { surface.update({ disabled: true }); surface.update({ disabled: false }); }
    if (reason === "kind") surface.update({ kind: "lens" });
    if (reason === "hide") surface.definition.pageLifetimes.hide.call(component);
    if (reason === "resize") surface.definition.pageLifetimes.resize.call(component);
    if (reason === "detach") surface.definition.lifetimes.detached.call(component);
    component.handleControlTouchEnd({ touches: [], changedTouches: [touch] });
    expect(component.triggerEvent).not.toHaveBeenCalled();
  });

  it("摇杆不生成 controltap，同层触点视口坐标仍原样转发", () => {
    const { component } = captureSurface();
    const touch = { identifier: 5, clientX: 120, clientY: 340 };
    component.handleControlTouchStart({ touches: [touch], changedTouches: [touch] });
    component.handleControlTouchEnd({ touches: [], changedTouches: [touch] });
    expect(component.triggerEvent.mock.calls.map((call: unknown[]) => call[0])).toEqual(["controltouchstart", "controltouchend"]);
  });

});

describe("相机控件画布生命周期", () => {
  it("挂载前的属性观察不查询画布，首帧绘制使用最新属性", () => {
    const surface = captureSurface();
    surface.update({ kind: "person", engaged: true });
    surface.flushTicks();
    expect(surface.queries).toHaveLength(0);
    surface.attach();
    expect(surface.queries).toHaveLength(1);
    surface.resolve(0, 44, 44);
    expect(surface.paintCameraControlSurface).toHaveBeenCalledWith(
      surface.context, 44, 44, expect.objectContaining({ kind: "person", engaged: true }),
    );
  });

  it("卸载后迟到的测量不能绘制，也不能污染再次挂载的控件", () => {
    const surface = captureSurface();
    surface.attach();
    surface.definition.lifetimes.detached.call(surface.component);
    surface.resolve(0);
    expect(surface.canvas.getContext).not.toHaveBeenCalled();
    surface.attach();
    surface.resolve(0, 999, 999);
    expect(surface.canvas.getContext).not.toHaveBeenCalled();
    surface.resolve(1, 88, 88);
    expect(surface.paintCameraControlSurface).toHaveBeenCalledOnce();
    expect(surface.canvas.width).toBe(176);
  });

  it("旋转屏幕后乱序到达的旧尺寸不能覆盖新画布尺寸", () => {
    const surface = captureSurface();
    surface.attach();
    surface.definition.pageLifetimes.resize.call(surface.component);
    surface.flushTicks();
    surface.resolve(1, 120, 90);
    surface.resolve(0, 40, 40);
    expect(surface.canvas).toMatchObject({ width: 240, height: 180 });
    expect(surface.paintCameraControlSurface).toHaveBeenCalledOnce();
    expect(surface.paintCameraControlSurface).toHaveBeenLastCalledWith(
      surface.context, 120, 90, surface.component.properties,
    );
  });

  it("摇杆高频位置更新复用画布，不重复测量，DPR 不累乘", () => {
    const surface = captureSurface();
    surface.attach();
    surface.resolve(0, 96, 96);
    for (const position of [40, 50, 60]) {
      surface.update({ knobLeft: position, engaged: true });
      surface.flushTicks();
    }
    expect(surface.component.createSelectorQuery).toHaveBeenCalledOnce();
    expect(surface.paintCameraControlSurface).toHaveBeenCalledTimes(4);
    expect(surface.paintedTransforms).toEqual(Array.from({ length: 4 }, () => [2, 0, 0, 2, 0, 0]));
    expect(surface.context.clearRect).toHaveBeenLastCalledWith(0, 0, 192, 192);
    surface.setPixelRatio(3);
    surface.update({ knobLeft: 30, engaged: false });
    surface.flushTicks();
    expect(surface.canvas).toMatchObject({ width: 288, height: 288 });
    expect(surface.paintedTransforms[4]).toEqual([3, 0, 0, 3, 0, 0]);
  });

  it("零尺寸只有限重试，重新显示后可恢复且卸载取消待执行重试", () => {
    vi.useFakeTimers();
    const surface = captureSurface();
    surface.attach();
    for (let index = 0; index < 5; index += 1) {
      surface.resolve(index, 0, 0);
      vi.advanceTimersByTime(50);
      surface.flushTicks();
    }
    expect(surface.queries).toHaveLength(5);
    expect(surface.paintCameraControlSurface).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    surface.definition.pageLifetimes.show.call(surface.component);
    surface.flushTicks();
    surface.resolve(5);
    expect(surface.paintCameraControlSurface).toHaveBeenCalledOnce();

    surface.definition.pageLifetimes.resize.call(surface.component);
    surface.flushTicks();
    surface.resolve(6, 0, 0);
    surface.definition.lifetimes.detached.call(surface.component);
    vi.advanceTimersByTime(500);
    surface.flushTicks();
    expect(surface.queries).toHaveLength(7);
    expect(vi.getTimerCount()).toBe(0);
  });
});
