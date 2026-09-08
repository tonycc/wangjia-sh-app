// @ts-expect-error Vitest 在 Node 中运行；小程序 tsconfig 不向生产源码注入 Node 类型。
import { readFileSync } from "node:fs";
// @ts-expect-error 同上，仅测试时在内存中执行组件定义。
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

type AnyRecord = Record<string, any>;

const camera = {
  eyeXMm: 500,
  eyeYMm: 500,
  targetXMm: 2000,
  targetYMm: 2000,
  fovHorizontalDeg: 65,
};

function captureViewer() {
  let definition!: AnyRecord;
  const source = readFileSync(
    "miniprogram/pkg-design/components/structure-viewer-3d/index.ts",
    "utf8",
  );
  const compiled = ts.transpileModule(`${source}\nexport { getState };`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const createScopedThreejs = vi.fn();
  const dependencies: AnyRecord = {
    CAMERA_VIEWPORT_ASPECT_RATIO: 0.75,
    DEFAULT_USER_CAMERA_EYE_HEIGHT_MM: 1500,
    DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM: 1200,
    cameraViewportRect: (width: number, height: number) => ({ x: 0, y: 0, width, height }),
    clampUserCameraFov: (value: number) => value,
    createScopedThreejs,
    getThreeWorldScale: () => 1,
    toThreePoint: ({ x, y }: { x: number; y: number }) => ({ x, z: y }),
  };
  const frames: Array<() => void> = [];
  const canvasToTempFilePath = vi.fn((options: AnyRecord) => {
    options.success({ tempFilePath: "thumbnail.jpg" });
  });
  const sandbox: AnyRecord = {
    Component: (value: AnyRecord) => { definition = value; },
    console,
    exports: {},
    require: () => dependencies,
    setTimeout,
    wx: {
      canvasToTempFilePath,
      getWindowInfo: () => ({ pixelRatio: 1 }),
      nextTick: (callback: () => void) => callback(),
    },
  };
  runInNewContext(compiled, sandbox);

  const noOp = () => {};
  const runtime: AnyRecord = {
    canvas: { requestAnimationFrame: (callback: () => void) => frames.push(callback) },
    canvasHeight: 400,
    canvasWidth: 300,
    modelGroup: { rotation: { set: noOp }, visible: true },
    renderer: { render: noOp, setClearColor: noOp },
    scene: {},
  };
  const viewer: AnyRecord = {
    ...definition.methods,
    configureRenderViewport: noOp,
    ensureInteriorCamera: () => ({
      lookAt: noOp,
      position: { set: noOp },
      updateProjectionMatrix: noOp,
    }),
    interiorWorldCamera: () => camera,
    properties: {
      active: true,
      cameraMode: "interior",
      furnitureLoadKey: 7,
      sceneData: { bounds: {}, contentBounds: {}, focusRoomId: "room-a", walls: [] },
      showFurnitureLoading: false,
    },
    setData: noOp,
    verticalFovDeg: () => 65,
  };
  const state = sandbox.exports.getState(viewer);
  state.attached = true;
  state.runtime = runtime;
  state.sceneReadyIdentity = "room-a:7";
  return {
    canvasToTempFilePath,
    createScopedThreejs,
    definition,
    frames,
    runtime,
    state,
    viewer,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("structure-viewer-3d 场景就绪与取消", () => {
  it("模型测量与房间及加载批次绑定，未完成和旧批次不返回数据", () => {
    const { viewer, state } = captureViewer();
    state.furnitureMeasurements = [{ slotId: "sofa", widthMm: 1850 }];
    expect(viewer.getFurnitureMeasurements("room-a", 7)).toEqual(state.furnitureMeasurements);
    expect(viewer.getFurnitureMeasurements("room-b", 7)).toBeNull();
    expect(viewer.getFurnitureMeasurements("room-a", 6)).toBeNull();
    state.modelDirty = true;
    expect(viewer.getFurnitureMeasurements("room-a", 7)).toBeNull();
    state.modelDirty = false;
    state.sceneReadyIdentity = "";
    expect(viewer.getFurnitureMeasurements("room-a", 7)).toBeNull();
  });

  it("加载遮罩尚未揭开时不允许把 Canvas 当成可截图首帧", async () => {
    const { viewer } = captureViewer();
    viewer.properties.showFurnitureLoading = true;

    const ready = viewer.waitSceneReady("room-a", 7, 0) as Promise<boolean>;

    await expect(ready).resolves.toBe(false);
    await expect(viewer.snapshotView(camera, "room-a", 7)).rejects.toThrow("场景未就绪");
  });

  it("截图期间换房后旧动画帧退出，不导出也不恢复新场景", async () => {
    const { canvasToTempFilePath, definition, frames, state, viewer } = captureViewer();
    const snapshot = viewer.snapshotView(camera, "room-a", 7) as Promise<string>;

    viewer.properties.sceneData = {
      bounds: {},
      contentBounds: {},
      focusRoomId: "room-b",
      walls: [],
    };
    viewer.renderThreeStructure = vi.fn();
    definition.observers.sceneData.call(viewer);
    frames.shift()!();

    await expect(snapshot).rejects.toThrow("取消旧缩略图截图");
    expect(canvasToTempFilePath).not.toHaveBeenCalled();
    expect(state.sceneReadyIdentity).toBe("");
  });

  it("组件卸载后晚到的 Canvas 查询回调不再创建 WebGL runtime", () => {
    const { createScopedThreejs, definition, state, viewer } = captureViewer();
    state.runtime = null;
    const callbacks: Array<(results: unknown[]) => void> = [];
    const query: AnyRecord = {
      boundingClientRect: () => query,
      exec: (callback: (results: unknown[]) => void) => callbacks.push(callback),
      fields: () => query,
      select: () => query,
    };
    viewer.createSelectorQuery = () => query;

    viewer.renderThreeStructure();
    definition.lifetimes.detached.call(viewer);
    callbacks[0]([{ node: {} }, { height: 400, width: 300 }]);

    expect(createScopedThreejs).not.toHaveBeenCalled();
  });
});

describe("模型贴图临时文件", () => {
  it("TextureLoader 已读取文件后立即回收本地临时文件", async () => {
    const unlink = vi.fn();
    vi.stubGlobal("wx", {
      arrayBufferToBase64: () => "AQID",
      env: { USER_DATA_PATH: "audit-local" },
      getDeviceInfo: () => ({ platform: "ios" }),
      getFileSystemManager: () => ({
        unlink,
        writeFile: (options: AnyRecord) => options.success(),
      }),
    });
    const { makeWxLoadTexture } = await import(
      "../miniprogram/pkg-design/lib/gltf/wx-model-loader"
    );
    class TextureLoader {
      load(_url: string, done: (texture: AnyRecord) => void) {
        done({ dispose: vi.fn() });
      }
    }

    await makeWxLoadTexture({ TextureLoader } as any)(
      new Uint8Array([1, 2, 3]),
      "image/jpeg",
    );

    expect(unlink).toHaveBeenCalledTimes(1);
    expect(unlink.mock.calls[0][0].filePath).toMatch(/\/fmodel_\d+_\d+\.jpg$/);
  });
});

describe("相机手势生命周期", () => {
  it("正常手势回传相机，切房间后的旧 touchend 不回传", () => {
    const { viewer, state } = captureViewer();
    viewer.properties.interactionEnabled = true;
    viewer.triggerEvent = vi.fn();
    state.gesture = { handleTouchStart: vi.fn(), handleTouchEnd: vi.fn() };
    viewer.handleViewportTouchStart({ touches: [] });
    viewer.handleViewportTouchEnd();
    expect(viewer.triggerEvent).toHaveBeenCalledWith("camerachange", camera);
    viewer.triggerEvent.mockClear();
    viewer.handleViewportTouchStart({ touches: [] });
    viewer.properties.sceneData.focusRoomId = "room-b";
    viewer.handleViewportTouchEnd();
    expect(viewer.triggerEvent).not.toHaveBeenCalledWith("camerachange", camera);
  });

  it("加载禁用中途手势时通知页面解除调整锁，禁用状态不响应触摸", () => {
    const { viewer, state, definition } = captureViewer();
    viewer.properties.interactionEnabled = true;
    viewer.triggerEvent = vi.fn();
    state.gesture = { handleTouchStart: vi.fn(), handleTouchEnd: vi.fn() };
    viewer.handleViewportTouchStart({ touches: [] });
    viewer.properties.interactionEnabled = false;
    definition.observers.interactionEnabled.call(viewer, false);
    expect(viewer.triggerEvent).toHaveBeenCalledWith("cameracancel");
    viewer.triggerEvent.mockClear();
    state.gesture.handleTouchStart.mockClear();
    viewer.handleViewportTouchStart({ touches: [] });
    viewer.handleViewportTouchEnd();
    expect(state.gesture.handleTouchStart).not.toHaveBeenCalled();
    expect(viewer.triggerEvent).not.toHaveBeenCalled();
  });
});
