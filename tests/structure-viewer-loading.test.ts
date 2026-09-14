// @ts-expect-error Vitest 在 Node 中运行；小程序 tsconfig 不向生产源码注入 Node 类型。
import { readFileSync } from "node:fs";
// @ts-expect-error 同上，仅测试时在内存中执行组件定义。
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cameraStageProjection, cameraViewportRect, flipRenderPixelsVertically } from "../miniprogram/pkg-design/lib/floorplan/camera-navigation";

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
  const compiled = ts.transpileModule(`${source}\nexport { getState, OVERVIEW_CAMERA_PRESETS };`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const createScopedThreejs = vi.fn();
  const dependencies: AnyRecord = {
    CAMERA_VIEWPORT_ASPECT_RATIO: 0.75,
    DEFAULT_USER_CAMERA_EYE_HEIGHT_MM: 1500,
    DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM: 1200,
    cameraViewportRect,
    cameraStageProjection,
    flipRenderPixelsVertically,
    clampUserCameraFov: (value: number) => value,
    clampCanvasScale: (value: number) => value,
    createScopedThreejs,
    getThreeWorldScale: () => 1,
    toThreePoint: ({ x, y }: { x: number; y: number }) => ({ x, z: y }),
  };
  const frames: Array<() => void> = [];
  const writeFileSync = vi.fn();
  const readFile = vi.fn();
  const makeWxLoadTexture = vi.fn();
  dependencies.makeWxLoadTexture = makeWxLoadTexture;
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
      env: { USER_DATA_PATH: "test-export" },
      getFileSystemManager: () => ({ writeFileSync, readFile }),
      getWindowInfo: () => ({ pixelRatio: 1 }),
      nextTick: (callback: () => void) => callback(),
    },
  };
  runInNewContext(compiled, sandbox);

  const noOp = () => {};
  const context = {
    createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: vi.fn(),
  };
  const exportCanvas = {
    width: 720, height: 960,
    getContext: () => context,
    toDataURL: vi.fn(() => "data:image/jpeg;base64,AQID"),
  };
  const renders: AnyRecord[] = [];
  let target: AnyRecord | null = null;
  const disposeTarget = vi.fn();
  const runtime: AnyRecord = {
    canvas: { requestAnimationFrame: (callback: () => void) => frames.push(callback) },
    canvasHeight: 400,
    canvasWidth: 300,
    modelGroup: { rotation: { set: noOp }, visible: true },
    ceilingGroup: { visible: false },
    renderer: {
      clear: noOp,
      render: (_scene: unknown, viewCamera: AnyRecord) => renders.push({
        aspect: viewCamera.aspect, fov: viewCamera.fov, target,
      }),
      setClearColor: noOp,
      setRenderTarget: (value: AnyRecord | null) => { target = value; },
      setViewport: vi.fn(),
      setScissorTest: noOp,
      readRenderTargetPixels: vi.fn((_target: unknown, _x: number, _y: number, _w: number, _h: number, pixels: Uint8Array) => { pixels[3] = 255; }),
    },
    scene: {},
    three: { WebGLRenderTarget: class {
      width: number;
      height: number;
      dispose = disposeTarget;
      constructor(width: number, height: number) { this.width = width; this.height = height; }
    } },
  };
  const viewer: AnyRecord = {
    ...definition.methods,
    getExportCanvas: () => Promise.resolve(exportCanvas),
    ensureInteriorCamera: () => ({
      lookAt: noOp,
      position: { set: noOp },
      updateProjectionMatrix: noOp,
    }),
    interiorWorldCamera: () => camera,
    properties: {
      active: true,
      cameraMode: "interior",
      scale: 1,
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
    context,
    disposeTarget,
    exportCanvas,
    renders,
    runtime,
    state,
    viewer,
    writeFileSync,
    readFile,
    makeWxLoadTexture,
    overviewCameraPresets: sandbox.exports.OVERVIEW_CAMERA_PRESETS,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("structure-viewer-3d 场景就绪与取消", () => {
  it("布局页鸟瞰相机与2D户型轴线保持一致", () => {
    const { overviewCameraPresets } = captureViewer();
    expect(overviewCameraPresets.dollhouse.eye).toEqual([0, 10.8, 4]);
    expect(overviewCameraPresets.default.eye[0]).not.toBe(0);
  });

  it("重新进入鸟瞰时清除用户旋转并结束残留手势", () => {
    const { state, viewer } = captureViewer();
    const finishGesture = vi.fn();
    state.gesture = { handleTouchEnd: finishGesture };
    state.gestureSceneIdentity = "room-a:7";
    state.gestureTouchIds = [3];
    state.rotationBaseX = 12;
    state.rotationBaseY = 34;
    state.rotationX = 12;
    state.rotationY = 34;
    viewer.properties.cameraMode = "overview";
    viewer.renderFrame = vi.fn();

    viewer.resetOverviewViewport();

    expect(finishGesture).toHaveBeenCalledOnce();
    expect(state).toMatchObject({
      gestureSceneIdentity: "",
      gestureTouchIds: [],
      rotationBaseX: 0,
      rotationBaseY: 0,
      rotationX: 0,
      rotationY: 0,
    });
    expect(viewer.renderFrame).toHaveBeenCalledOnce();
  });

  it("两类地板贴图合并为一次重建，斜视采样遵循设备上限", async () => {
    const { viewer, runtime, readFile, makeWxLoadTexture } = captureViewer();
    const textures = [{ dispose: vi.fn() }, { dispose: vi.fn() }];
    const loadTexture = vi.fn().mockResolvedValueOnce(textures[0]).mockResolvedValueOnce(textures[1]);
    makeWxLoadTexture.mockReturnValue(loadTexture);
    runtime.renderer.capabilities = { getMaxAnisotropy: () => 2 };
    runtime.three.RepeatWrapping = 1000;
    runtime.three.sRGBEncoding = 3001;
    viewer.rebuildStructureModel = vi.fn();
    viewer.renderFrame = vi.fn();
    viewer.loadFloorTexture();
    const [wood, tile] = readFile.mock.calls.map(([options]) => options);
    wood.success({ data: new ArrayBuffer(4) });
    await Promise.resolve();
    expect(viewer.rebuildStructureModel).not.toHaveBeenCalled();
    tile.success({ data: new ArrayBuffer(4) });
    await vi.waitFor(() => expect(viewer.rebuildStructureModel).toHaveBeenCalledOnce());
    expect(viewer.renderFrame).toHaveBeenCalledOnce();
    expect(runtime.floorTexture).toBe(textures[0]);
    expect(runtime.floorTileTexture).toBe(textures[1]);
    expect(textures).toEqual([
      expect.objectContaining({ anisotropy: 2, wrapS: 1000, wrapT: 1000, encoding: 3001 }),
      expect.objectContaining({ anisotropy: 2, wrapS: 1000, wrapT: 1000, encoding: 3001 }),
    ]);
  });

  it("离开页面后才完成的地板贴图全部释放，不重建已销毁的场景", async () => {
    const { viewer, state, readFile, makeWxLoadTexture } = captureViewer();
    const textures = [{ dispose: vi.fn() }, { dispose: vi.fn() }];
    makeWxLoadTexture.mockReturnValue(vi.fn().mockResolvedValueOnce(textures[0]).mockResolvedValueOnce(textures[1]));
    viewer.rebuildStructureModel = vi.fn();
    viewer.loadFloorTexture();
    state.attached = false;
    state.runtime = null;
    readFile.mock.calls.forEach(([options]) => options.success({ data: new ArrayBuffer(4) }));
    await vi.waitFor(() => textures.forEach(texture => expect(texture.dispose).toHaveBeenCalledOnce()));
    expect(viewer.rebuildStructureModel).not.toHaveBeenCalled();
  });

  it("一种地板贴图读取失败不阻塞另一种材质显示", async () => {
    const { viewer, runtime, readFile, makeWxLoadTexture } = captureViewer();
    const tileTexture = { dispose: vi.fn() };
    makeWxLoadTexture.mockReturnValue(vi.fn().mockResolvedValue(tileTexture));
    runtime.renderer.capabilities = { getMaxAnisotropy: () => 16 };
    viewer.rebuildStructureModel = vi.fn();
    viewer.renderFrame = vi.fn();
    viewer.loadFloorTexture();
    const [wood, tile] = readFile.mock.calls.map(([options]) => options);
    wood.fail();
    tile.success({ data: new ArrayBuffer(4) });
    await vi.waitFor(() => expect(viewer.rebuildStructureModel).toHaveBeenCalledOnce());
    expect(runtime.floorTexture).toBeNull();
    expect(runtime.floorTileTexture).toBe(tileTexture);
    expect(tileTexture).toEqual(expect.objectContaining({ anisotropy: 4 }));
  });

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

  it("导出使用独立 720×960 缓冲，主画布只绘制当前机位且不改变自身尺寸", async () => {
    const { canvasToTempFilePath, disposeTarget, exportCanvas, frames, renders, runtime, viewer } = captureViewer();
    runtime.canvasWidth = 658;
    runtime.canvasHeight = 765;
    const snapshot = viewer.snapshotView({ ...camera, fovHorizontalDeg: 50 }, "room-a", 7);
    expect(renders).toHaveLength(0);
    frames.shift()!();
    frames.shift()!();
    await expect(snapshot).resolves.toBe("thumbnail.jpg");
    expect(renders).toHaveLength(2);
    expect(renders[0].target).toMatchObject({ width: 720, height: 960 });
    expect(renders[0].aspect).toBe(0.75);
    expect(renders[1].target).toBeNull();
    expect(renders[1].fov).toBeCloseTo(cameraStageProjection(65, 658, 765).verticalFovDeg);
    expect(runtime.canvasWidth).toBe(658);
    expect(runtime.canvasHeight).toBe(765);
    expect(disposeTarget).toHaveBeenCalledOnce();
    expect(runtime.renderer.setViewport).toHaveBeenCalledExactlyOnceWith(0, 0, 658, 765);
    expect(canvasToTempFilePath.mock.calls[0][0]).toMatchObject({
      canvas: exportCanvas, x: 0, y: 0, width: 720, height: 960, destWidth: 720, destHeight: 960,
    });
  });

  it("文件导出失败时 dataURL 读取同一个固定比例导出画布", async () => {
    const { canvasToTempFilePath, exportCanvas, frames, runtime, viewer, writeFileSync } = captureViewer();
    canvasToTempFilePath.mockImplementationOnce((options: AnyRecord) => options.fail({ errMsg: "模拟导出失败" }));
    runtime.canvas.toDataURL = vi.fn(() => { throw new Error("不应读取主画布"); });
    const snapshot = viewer.snapshotView(camera, "room-a", 7);
    frames.shift()!();
    frames.shift()!();
    await expect(snapshot).resolves.toMatch(/^test-export\/render-space-thumb-\d+\.jpg$/);
    expect(exportCanvas.toDataURL).toHaveBeenCalledWith("image/jpeg", 0.9);
    expect(runtime.canvas.toDataURL).not.toHaveBeenCalled();
    expect(writeFileSync).toHaveBeenCalledWith(expect.any(String), "AQID", "base64");
  });

  it("基础库同步抛出导出异常时仍执行固定比例 dataURL 兜底", async () => {
    const { canvasToTempFilePath, exportCanvas, frames, viewer } = captureViewer();
    canvasToTempFilePath.mockImplementationOnce(() => { throw new Error("模拟基础库同步异常"); });
    const snapshot = viewer.snapshotView(camera, "room-a", 7);
    frames.shift()!();
    frames.shift()!();
    await expect(snapshot).resolves.toMatch(/^test-export\/render-space-thumb-\d+\.jpg$/);
    expect(exportCanvas.toDataURL).toHaveBeenCalledOnce();
  });

  it("GPU 读回失败时拒绝空白缩略图并恢复主画布", async () => {
    const { canvasToTempFilePath, disposeTarget, frames, renders, runtime, viewer } = captureViewer();
    runtime.renderer.readRenderTargetPixels.mockImplementationOnce(() => {});
    const snapshot = viewer.snapshotView(camera, "room-a", 7);
    frames.shift()!();
    frames.shift()!();
    await expect(snapshot).rejects.toThrow("GPU 未返回完整缩略图像素");
    expect(disposeTarget).toHaveBeenCalledOnce();
    expect(renders[renders.length - 1]?.target).toBeNull();
    expect(canvasToTempFilePath).not.toHaveBeenCalled();
  });

  it("原生工具栏只发送已知模式和效果图事件", () => {
    const { viewer } = captureViewer();
    viewer.triggerEvent = vi.fn();
    viewer.handleModeSelect({ currentTarget: { dataset: { mode: "roomOverview" } } });
    viewer.handleModeSelect({ currentTarget: { dataset: { mode: "unknown" } } });
    viewer.handleResultToggle();
    expect(viewer.triggerEvent.mock.calls).toEqual([
      ["modechange", { mode: "roomOverview" }], ["resulttoggle"],
    ]);
  });

  it("角标位置与舞台尺寸同步，未改变尺寸时不向视图层重复发送数据", () => {
    const { viewer } = captureViewer();
    viewer.data = { coverWidthPx: 375, coverHeightPx: 400 };
    viewer.setData = vi.fn((update: AnyRecord) => Object.assign(viewer.data, update));
    viewer.syncStageDimensions(658, 765);
    viewer.syncStageDimensions(658, 765);
    expect(viewer.data.cameraFrame).toEqual(cameraViewportRect(658, 765));
    expect(viewer.setData).toHaveBeenCalledOnce();
  });

  it("室内与俯瞰切换顶面可见性，重新测量只由布局生命周期触发", () => {
    const { definition, runtime, viewer } = captureViewer();
    viewer.renderFrame();
    expect(runtime.ceilingGroup.visible).toBe(true);
    viewer.properties.cameraMode = "roomOverview";
    viewer.properties.overviewCamera = {
      ...camera, fovDeg: 60, eyeHeightMm: 5000, targetHeightMm: 1000,
    };
    viewer.relayoutCanvas = vi.fn();
    definition.observers.cameraMode.call(viewer);
    expect(runtime.ceilingGroup.visible).toBe(false);
    expect(viewer.relayoutCanvas).toHaveBeenCalledOnce();
    definition.pageLifetimes.resize.call(viewer);
    expect(viewer.relayoutCanvas).toHaveBeenCalledTimes(2);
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
  it("正常手势回传相机，切房间后的旧 touchend 只解除交互锁", () => {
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
    expect(viewer.triggerEvent).toHaveBeenCalledWith("cameracancel");
  });

  it.each(["coverActive", "showFurnitureLoading", "resourceError", "missingCamera"])("%s 发生在手势途中时仍通知页面取消，并且只收尾一次", reason => {
    const { viewer, state } = captureViewer();
    viewer.properties.interactionEnabled = true;
    viewer.triggerEvent = vi.fn();
    state.gesture = { handleTouchStart: vi.fn(), handleTouchEnd: vi.fn() };
    viewer.handleViewportTouchStart({ touches: [] });
    viewer.triggerEvent.mockClear();
    if (reason === "missingCamera") viewer.interiorWorldCamera = () => null;
    else viewer.properties[reason] = reason === "resourceError" ? "加载失败" : true;
    viewer.handleViewportTouchEnd();
    viewer.handleViewportTouchEnd();
    expect(viewer.triggerEvent).toHaveBeenCalledExactlyOnceWith("cameracancel");
    expect(state.gestureSceneIdentity).toBe("");
    expect(state.gesture.handleTouchEnd).toHaveBeenCalledTimes(1);
  });

  it("人像接管画布手势时返回当前实际相机，迟到的 touchend 不再改写机位", () => {
    const { viewer, state } = captureViewer();
    viewer.properties.interactionEnabled = true;
    viewer.triggerEvent = vi.fn();
    state.gesture = { handleTouchStart: vi.fn(), handleTouchEnd: vi.fn() };
    viewer.handleViewportTouchStart({ touches: [] });
    viewer.triggerEvent.mockClear();
    const visible = { ...camera, targetXMm: 1800, targetYMm: 1900 };
    viewer.interiorWorldCamera = () => visible;
    expect(viewer.finishCameraInteraction()).toEqual(visible);
    viewer.handleViewportTouchEnd();
    expect(viewer.triggerEvent).not.toHaveBeenCalled();
    expect(state.gestureSceneIdentity).toBe("");
  });

  it("人像结束手势后忽略迟到的双指移动，不重启捏合", () => {
    const { viewer, state } = captureViewer();
    viewer.properties.interactionEnabled = true;
    viewer.triggerEvent = vi.fn();
    state.gesture = { handleTouchStart: vi.fn(), handleTouchMove: vi.fn(), handleTouchEnd: vi.fn() };
    const touches = [{ identifier: 1 }, { identifier: 2 }];
    viewer.handleViewportTouchStart({ touches });
    viewer.finishCameraInteraction();
    viewer.handleViewportTouchMove({ touches });
    expect(state.gesture.handleTouchMove).not.toHaveBeenCalled();
  });

  it("接管后新开始的手势不被旧触点的移动或松手打断", () => {
    const { viewer, state } = captureViewer();
    viewer.properties.interactionEnabled = true;
    viewer.triggerEvent = vi.fn();
    state.gesture = { handleTouchStart: vi.fn(), handleTouchMove: vi.fn(), handleTouchEnd: vi.fn() };
    const oldTouch = { identifier: 1 };
    const currentTouch = { identifier: 2 };
    viewer.handleViewportTouchStart({ touches: [oldTouch] });
    viewer.finishCameraInteraction();
    viewer.handleViewportTouchStart({ touches: [currentTouch] });
    viewer.triggerEvent.mockClear();
    state.gesture.handleTouchEnd.mockClear();
    viewer.handleViewportTouchMove({ touches: [oldTouch] });
    viewer.handleViewportTouchEnd({ changedTouches: [oldTouch] });
    expect(state.gesture.handleTouchMove).not.toHaveBeenCalled();
    expect(state.gesture.handleTouchEnd).not.toHaveBeenCalled();
    expect(viewer.triggerEvent).not.toHaveBeenCalled();
    viewer.handleViewportTouchEnd({ changedTouches: [currentTouch] });
    expect(viewer.triggerEvent).toHaveBeenCalledExactlyOnceWith("camerachange", camera);
  });

  it("预览停用时解除页面手势锁，恢复显示后不延续旧手势", () => {
    const { viewer, state, definition } = captureViewer();
    viewer.properties.interactionEnabled = true;
    viewer.triggerEvent = vi.fn();
    state.gesture = { handleTouchStart: vi.fn(), handleTouchEnd: vi.fn() };
    viewer.handleViewportTouchStart({ touches: [] });
    viewer.triggerEvent.mockClear();
    definition.observers.active.call(viewer, false);
    expect(viewer.triggerEvent).toHaveBeenCalledExactlyOnceWith("cameracancel");
    viewer.handleViewportTouchEnd();
    expect(viewer.triggerEvent).toHaveBeenCalledTimes(1);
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
