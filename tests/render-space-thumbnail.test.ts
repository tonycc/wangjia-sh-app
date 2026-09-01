import { describe, expect, it, vi } from "vitest";

import type { UserCamera } from "../miniprogram/pkg-design/lib/floorplan/camera-navigation";
import {
  frontFacingBonus,
  furnitureGroupViewportProjection,
  furnitureViewportProjection,
  furnitureRenderWeight,
  isFurnitureVisibleFromCamera,
  pointToPolygonBoundaryDistance,
  roomDefaultRenderCamera,
  roomNavigationStartCamera,
  userCameraPitchDeg,
} from "../miniprogram/pkg-design/lib/floorplan/camera-navigation";
import {
  spaceStripDisplayUrl,
  pickPreferredRoomId,
  resolveFurnitureReload,
  roomFurnitureResourceKey,
  RoomFurnitureResourceCache,
  canApplyPreviewFurniture,
  canMutateWarmupViewer,
  roomsNeedingStripThumbnail,
  selectedCameraForSpace,
  shouldContinueThumbnailWarmup,
  shouldShowBlockingFurnitureLoading,
  shouldScheduleThumbnailCapture,
  ThumbnailCaptureQueue,
  type SpaceCore,
} from "../miniprogram/pkg-design/lib/render-space";

const bedroom = [
  { x: 0, y: 0 },
  { x: 3600, y: 0 },
  { x: 3600, y: 4200 },
  { x: 0, y: 4200 },
];

const bedroomFurniture = [
  {
    areaMm2: 2000 * 900,
    widthMm: 2000,
    depthMm: 900,
    heightMm: 450,
    name: "床",
    // 靠南墙，正面朝房间内 +Y，前方有足够安全眼位
    frontDeg: 90,
    xMm: 1800,
    yMm: 900,
  },
];

const livingRoom = [
  { x: 0, y: 0 },
  { x: 6000, y: 0 },
  { x: 6000, y: 4500 },
  { x: 0, y: 4500 },
];

const livingFurniture = [
  {
    areaMm2: 2400 * 900,
    widthMm: 2400,
    depthMm: 900,
    heightMm: 850,
    name: "沙发",
    frontDeg: 0,
    xMm: 3000,
    yMm: 1200,
  },
  {
    areaMm2: 1800 * 80,
    widthMm: 1800,
    depthMm: 80,
    heightMm: 1100,
    name: "电视",
    frontDeg: 180,
    xMm: 3000,
    yMm: 3600,
  },
];

describe("pickPreferredRoomId", () => {
  const spaces: Array<Pick<SpaceCore, "initialCamera" | "roomId">> = [
    { roomId: "living", initialCamera: { eyeXMm: 1, eyeYMm: 2, fovHorizontalDeg: 65, targetXMm: 3, targetYMm: 4 } },
    { roomId: "bed", initialCamera: null },
    { roomId: "balcony", initialCamera: { eyeXMm: 5, eyeYMm: 6, fovHorizontalDeg: 65, targetXMm: 7, targetYMm: 8 } },
  ];

  it("入口房间有安全机位时优先选中", () => {
    expect(pickPreferredRoomId(spaces, "living")).toBe("living");
  });

  it("入口房间无机位时退回排序最高且可渲染的空间", () => {
    expect(pickPreferredRoomId(spaces, "bed")).toBe("living");
  });

  it("无入口时选择第一个可渲染空间", () => {
    expect(pickPreferredRoomId(spaces, "")).toBe("living");
  });
});

describe("resolveFurnitureReload / thumbnail schedule", () => {
  it("A→B→A 仍需重建单 Viewer 场景，但 artifact 可由房间缓存复用", () => {
    const leaveA = resolveFurnitureReload({
      furnitureLoadedRoomId: "A",
      targetRoomId: "B",
    });
    expect(leaveA).toEqual({ shouldReload: true, nextLoadedRoomId: "" });

    const backToABeforeBSettles = resolveFurnitureReload({
      furnitureLoadedRoomId: leaveA.nextLoadedRoomId,
      targetRoomId: "A",
    });
    expect(backToABeforeBSettles.shouldReload).toBe(true);

    const stayOnA = resolveFurnitureReload({
      furnitureLoadedRoomId: "A",
      targetRoomId: "A",
    });
    expect(stayOnA).toEqual({ shouldReload: false, nextLoadedRoomId: "A" });
  });

  it("恢复中禁止立刻调度截图，家具应用后才允许", () => {
    expect(shouldScheduleThumbnailCapture({
      restoringRenderStates: true,
      furnitureAppliedForRoom: true,
    })).toBe(false);
    expect(shouldScheduleThumbnailCapture({
      restoringRenderStates: false,
      furnitureAppliedForRoom: false,
    })).toBe(false);
    expect(shouldScheduleThumbnailCapture({
      restoringRenderStates: false,
      furnitureAppliedForRoom: true,
    })).toBe(true);
  });

  it("空间条优先默认 3D 缩略图，否则回退效果图", () => {
    expect(spaceStripDisplayUrl({
      defaultThumbnailUrl: "",
      imageUrl: "https://cdn.example/result.jpg",
    })).toBe("https://cdn.example/result.jpg");
    expect(spaceStripDisplayUrl({
      defaultThumbnailUrl: "local-3d.jpg",
      imageUrl: "https://cdn.example/result-v2.jpg",
    })).toBe("local-3d.jpg");
    expect(spaceStripDisplayUrl({
      defaultThumbnailUrl: "",
      imageUrl: "",
    })).toBe("");
  });

  it("重渲染清空效果图后空间条不再残留旧结果占位", () => {
    // 模拟：未把效果图写入 defaultThumbnailUrl 时，清空 imageUrl 即清空条上展示
    expect(spaceStripDisplayUrl({
      defaultThumbnailUrl: "",
      imageUrl: "",
    })).toBe("");
    // 有真实 3D 默认图时，重渲染清空 imageUrl 仍显示默认机位
    expect(spaceStripDisplayUrl({
      defaultThumbnailUrl: "local-3d.jpg",
      imageUrl: "",
    })).toBe("local-3d.jpg");
  });

  it("后台补截只收集空间条仍空白且有默认机位的房间", () => {
    const cam = {
      eyeXMm: 1,
      eyeYMm: 2,
      fovHorizontalDeg: 65,
      targetXMm: 3,
      targetYMm: 4,
    };
    expect(roomsNeedingStripThumbnail([
      {
        roomId: "a",
        initialCamera: cam,
        defaultThumbnailUrl: "",
        imageUrl: "",
      },
      {
        roomId: "b",
        initialCamera: cam,
        defaultThumbnailUrl: "thumb.jpg",
        imageUrl: "",
      },
      {
        roomId: "c",
        initialCamera: cam,
        defaultThumbnailUrl: "",
        imageUrl: "done.jpg",
      },
      {
        roomId: "d",
        initialCamera: null,
        defaultThumbnailUrl: "",
        imageUrl: "",
      },
    ])).toEqual(["a"]);
  });

  it("选房抬升 generation 后后台补截必须停止", () => {
    expect(shouldContinueThumbnailWarmup({
      warmupGeneration: 3,
      currentGeneration: 3,
    })).toBe(true);
    expect(shouldContinueThumbnailWarmup({
      warmupGeneration: 3,
      currentGeneration: 4,
    })).toBe(false);
  });

  it("切房后离屏补截不得再改写 Viewer", () => {
    expect(canMutateWarmupViewer({
      thumbnailWarmupActive: true,
      warmupGeneration: 2,
      thumbnailGeneration: 2,
    })).toBe(true);
    expect(canMutateWarmupViewer({
      thumbnailWarmupActive: false,
      warmupGeneration: 2,
      thumbnailGeneration: 2,
    })).toBe(false);
    expect(canMutateWarmupViewer({
      thumbnailWarmupActive: true,
      warmupGeneration: 2,
      thumbnailGeneration: 3,
    })).toBe(false);
  });

  it("切房后离屏家具响应不得覆盖当前房间", () => {
    const base = {
      activeRoomId: "bed",
      requestPresentationGeneration: 5,
      currentPresentationGeneration: 5,
      thumbnailWarmupActive: true,
      warmupGeneration: 2,
      thumbnailGeneration: 2,
    };
    expect(canApplyPreviewFurniture({
      ...base,
      roomId: "kitchen",
    })).toBe(true);
    expect(canApplyPreviewFurniture({
      ...base,
      roomId: "kitchen",
      thumbnailWarmupActive: false,
    })).toBe(false);
    expect(canApplyPreviewFurniture({
      ...base,
      roomId: "kitchen",
      thumbnailGeneration: 3,
    })).toBe(false);
    expect(canApplyPreviewFurniture({
      ...base,
      roomId: "bed",
      thumbnailGeneration: 3,
    })).toBe(true);
    expect(canApplyPreviewFurniture({
      ...base,
      roomId: "bed",
      currentPresentationGeneration: 6,
    })).toBe(false);
  });
});

describe("RoomFurnitureResourceCache", () => {
  it("相同空间的并发读取共用一笔请求并复用结果", async () => {
    const cache = new RoomFurnitureResourceCache<string>();
    const loader = vi.fn(async () => "furniture-a");

    const first = cache.load("room-a", loader);
    const second = cache.load("room-a", loader);

    await expect(Promise.all([first, second])).resolves.toEqual([
      "furniture-a",
      "furniture-a",
    ]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(cache.status("room-a")).toBe("ready");
    await expect(cache.load("room-a", loader)).resolves.toBe("furniture-a");
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("失败项允许下一次读取重新请求", async () => {
    const cache = new RoomFurnitureResourceCache<string>();
    const loader = vi.fn()
      .mockRejectedValueOnce(new Error("expired"))
      .mockResolvedValueOnce("fresh");

    await expect(cache.load("room-a", loader)).rejects.toThrow("expired");
    expect(cache.status("room-a")).toBe("failed");
    await expect(cache.load("room-a", loader)).resolves.toBe("fresh");
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("清空缓存后旧在途响应不能回填新布局", async () => {
    const cache = new RoomFurnitureResourceCache<string>();
    let resolveOld!: (value: string) => void;
    const oldRequest = cache.load("room-a", () => new Promise<string>((resolve) => {
      resolveOld = resolve;
    }));
    await Promise.resolve();

    cache.clear();
    await expect(cache.load("room-a", async () => "new-layout")).resolves.toBe("new-layout");
    resolveOld("old-layout");
    await expect(oldRequest).resolves.toBe("old-layout");

    expect(cache.getReady("room-a")).toBe("new-layout");
  });

  it("结构、布局版本或场景来源变化时生成不同缓存 key", () => {
    const base = {
      snapshotId: "snapshot-1",
      structureHash: "hash-1",
      layoutRevision: 3,
      roomId: "room-a",
      styleId: "style-1",
    };
    const first = roomFurnitureResourceKey(base);

    expect(roomFurnitureResourceKey(base)).toBe(first);
    expect(roomFurnitureResourceKey({ ...base, layoutRevision: 4 })).not.toBe(first);
    expect(roomFurnitureResourceKey({
      ...base,
      jobId: "job-1",
      sceneId: "scene-1",
    })).not.toBe(first);
  });

  it("首屏完成后普通房间加载不再触发阻断遮罩", () => {
    expect(shouldShowBlockingFurnitureLoading({
      stageBootstrapping: true,
      firstSpaceReady: true,
    })).toBe(true);
    expect(shouldShowBlockingFurnitureLoading({
      stageBootstrapping: false,
      firstSpaceReady: false,
    })).toBe(true);
    expect(shouldShowBlockingFurnitureLoading({
      stageBootstrapping: false,
      firstSpaceReady: true,
    })).toBe(false);
  });
});

describe("furnitureRenderWeight", () => {
  it("不把床头柜/电视柜/餐椅识别为主家具", () => {
    expect(furnitureRenderWeight({ areaMm2: 1, name: "床头柜", xMm: 0, yMm: 0 })).toBeLessThan(70);
    expect(furnitureRenderWeight({ areaMm2: 1, name: "bedside table", xMm: 0, yMm: 0 })).toBeLessThan(70);
    expect(furnitureRenderWeight({ areaMm2: 1, name: "电视柜", xMm: 0, yMm: 0 })).toBeLessThan(70);
    expect(furnitureRenderWeight({ areaMm2: 1, name: "dining chair", xMm: 0, yMm: 0 })).toBeLessThan(70);
  });

  it("床/沙发/餐桌/电视仍是主家具", () => {
    expect(furnitureRenderWeight({ areaMm2: 1, name: "床", xMm: 0, yMm: 0 })).toBe(100);
    expect(furnitureRenderWeight({ areaMm2: 1, name: "沙发", xMm: 0, yMm: 0 })).toBe(100);
    expect(furnitureRenderWeight({ areaMm2: 1, name: "餐桌", xMm: 0, yMm: 0 })).toBe(90);
    expect(furnitureRenderWeight({ areaMm2: 1, name: "电视", xMm: 0, yMm: 0 })).toBe(70);
  });
});

describe("frontFacingBonus", () => {
  const bed = bedroomFurniture[0];

  it("家具中心→相机 与正面法向对齐时得正分", () => {
    const frontCamera: UserCamera = {
      eyeXMm: bed.xMm,
      eyeYMm: bed.yMm + 1500,
      fovHorizontalDeg: 65,
      targetXMm: bed.xMm,
      targetYMm: bed.yMm,
    };
    expect(frontFacingBonus(frontCamera, bed)).toBeGreaterThan(0.5);
  });

  it("从背面观察时得负分", () => {
    const backCamera: UserCamera = {
      eyeXMm: bed.xMm,
      eyeYMm: bed.yMm - 1500,
      fovHorizontalDeg: 65,
      targetXMm: bed.xMm,
      targetYMm: bed.yMm,
    };
    expect(frontFacingBonus(backCamera, bed)).toBeLessThan(0);
  });
});

describe("pointToPolygonBoundaryDistance", () => {
  it("房间内部点返回到边界的正距离", () => {
    const distance = pointToPolygonBoundaryDistance({ x: 1800, y: 2100 }, bedroom);
    expect(distance).toBeGreaterThan(800);
  });
});

describe("roomDefaultRenderCamera", () => {
  it("卧室默认机位能看到床正面及完整轮廓", () => {
    const camera = roomDefaultRenderCamera(bedroom, bedroomFurniture);
    expect(camera).not.toBeNull();
    const bed = bedroomFurniture[0];
    expect(isFurnitureVisibleFromCamera(camera!, bed, bedroom, bedroomFurniture)).toBe(true);
    // 家具中心 → 相机 与正面法向点乘应为正
    const viewX = camera!.eyeXMm - bed.xMm;
    const viewY = camera!.eyeYMm - bed.yMm;
    const len = Math.hypot(viewX, viewY);
    const frontX = Math.cos((bed.frontDeg * Math.PI) / 180);
    const frontY = Math.sin((bed.frontDeg * Math.PI) / 180);
    expect((viewX / len) * frontX + (viewY / len) * frontY).toBeGreaterThan(0.2);
  });

  it("正面候选优于背面候选", () => {
    const camera = roomDefaultRenderCamera(bedroom, bedroomFurniture);
    expect(camera).not.toBeNull();
    expect(frontFacingBonus(camera!, bedroomFurniture[0])).toBeGreaterThan(0);
  });

  it("卧室默认构图同时保留床和两侧床头柜", () => {
    const suite = [
      {
        areaMm2: 1800 * 2000,
        widthMm: 1800,
        depthMm: 2000,
        heightMm: 500,
        name: "床",
        frontDeg: 90,
        xMm: 1800,
        yMm: 1100,
      },
      {
        areaMm2: 500 * 450,
        widthMm: 500,
        depthMm: 450,
        heightMm: 500,
        name: "床头柜",
        frontDeg: 90,
        xMm: 550,
        yMm: 450,
      },
      {
        areaMm2: 500 * 450,
        widthMm: 500,
        depthMm: 450,
        heightMm: 500,
        name: "床头柜",
        frontDeg: 90,
        xMm: 3050,
        yMm: 450,
      },
    ];
    const camera = roomDefaultRenderCamera(bedroom, suite);
    expect(camera).not.toBeNull();
    expect(camera!.fovHorizontalDeg).toBeLessThanOrEqual(68);
    for (const item of suite) {
      const projection = furnitureViewportProjection(camera!, item);
      expect(projection?.fullyVisible).toBe(true);
      expect(projection!.safeMargin).toBeGreaterThan(0.08);
    }
  });

  it("客厅默认机位优先覆盖沙发主区域", () => {
    const camera = roomDefaultRenderCamera(livingRoom, livingFurniture);
    expect(camera).not.toBeNull();
    expect(
      isFurnitureVisibleFromCamera(camera!, livingFurniture[0], livingRoom, livingFurniture),
    ).toBe(true);
    expect(camera!.fovHorizontalDeg).toBeLessThanOrEqual(68);
    expect(Math.abs(userCameraPitchDeg(camera!))).toBeLessThanOrEqual(12.1);
    expect(
      furnitureViewportProjection(camera!, livingFurniture[0])!.safeMargin,
    ).toBeGreaterThan(0.08);
  });

  it("大客厅默认镜头聚焦家具生活区而不是整间空房", () => {
    const largeLivingRoom = [
      { x: 0, y: 0 },
      { x: 10000, y: 0 },
      { x: 10000, y: 8000 },
      { x: 0, y: 8000 },
    ];
    const livingGroup = [
      {
        areaMm2: 1800 * 900,
        widthMm: 1800,
        depthMm: 900,
        heightMm: 850,
        name: "沙发",
        frontDeg: 90,
        xMm: 5000,
        yMm: 1200,
      },
      {
        areaMm2: 800 * 800,
        widthMm: 800,
        depthMm: 800,
        heightMm: 800,
        name: "单椅",
        frontDeg: 90,
        xMm: 3200,
        yMm: 1300,
      },
      {
        areaMm2: 1200 * 500,
        widthMm: 1200,
        depthMm: 500,
        heightMm: 450,
        name: "茶几",
        frontDeg: 90,
        xMm: 5000,
        yMm: 2300,
      },
    ];
    const camera = roomDefaultRenderCamera(largeLivingRoom, livingGroup);
    expect(camera).not.toBeNull();
    const groupProjection = furnitureGroupViewportProjection(camera!, livingGroup);
    expect(groupProjection?.fullyVisible).toBe(true);
    expect(groupProjection!.safeMargin).toBeGreaterThan(0.08);
    expect(groupProjection!.coverageRatio).toBeGreaterThanOrEqual(0.2);
    expect(groupProjection!.coverageRatio).toBeLessThanOrEqual(0.45);
    expect(
      furnitureViewportProjection(camera!, livingGroup[0])!.coverageRatio,
    ).toBeGreaterThan(0.1);
  });

  it("默认渲染机位与导航起点可不同，且结果稳定", () => {
    const first = roomDefaultRenderCamera(bedroom, bedroomFurniture);
    const second = roomDefaultRenderCamera(bedroom, bedroomFurniture);
    const nav = roomNavigationStartCamera(bedroom, bedroomFurniture);
    expect(first).toEqual(second);
    expect(first).not.toBeNull();
    expect(nav).not.toBeNull();
  });

  it("凹形房间仍返回安全机位", () => {
    const concave = [
      { x: 0, y: 0 },
      { x: 5000, y: 0 },
      { x: 5000, y: 1800 },
      { x: 2200, y: 1800 },
      { x: 2200, y: 4200 },
      { x: 0, y: 4200 },
    ];
    const camera = roomDefaultRenderCamera(concave, bedroomFurniture);
    expect(camera).not.toBeNull();
  });
});

describe("ThumbnailCaptureQueue", () => {
  it("相同 roomId+generation 去重为同一 Promise", async () => {
    const queue = new ThumbnailCaptureQueue();
    let runs = 0;
    const run = async () => {
      runs += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return `thumb-${runs}`;
    };
    const first = queue.enqueue("room-a", 1, run);
    const second = queue.enqueue("room-a", 1, run);
    expect(first).toBe(second);
    await expect(first).resolves.toBe("thumb-1");
    expect(runs).toBe(1);
  });

  it("不同 generation 串行执行且互不合并", async () => {
    const queue = new ThumbnailCaptureQueue();
    const order: number[] = [];
    const a = queue.enqueue("room-a", 1, async () => {
      order.push(1);
      await new Promise((resolve) => setTimeout(resolve, 30));
      return "a";
    });
    const b = queue.enqueue("room-a", 2, async () => {
      order.push(2);
      return "b";
    });
    await expect(Promise.all([a, b])).resolves.toEqual(["a", "b"]);
    expect(order).toEqual([1, 2]);
  });

  it("任务拒绝后无 unhandledRejection，且后续队列仍能继续", async () => {
    const queue = new ThumbnailCaptureQueue();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    const nodeProcess = (globalThis as {
      process?: {
        on: (event: string, listener: (reason: unknown) => void) => void;
        off: (event: string, listener: (reason: unknown) => void) => void;
      };
    }).process;
    expect(nodeProcess).toBeDefined();
    nodeProcess!.on("unhandledRejection", onUnhandled);
    try {
      const failed = queue.enqueue("room-a", 1, async () => {
        throw new Error("snapshot failed");
      });
      await expect(failed).rejects.toThrow("snapshot failed");
      await expect(
        queue.enqueue("room-a", 2, async () => "ok"),
      ).resolves.toBe("ok");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      nodeProcess!.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("默认缩略图机位与缓存相机分离", () => {
  it("有缓存相机时，空间条仍应使用 initialCamera 而非用户缓存", () => {
    const initialCamera: UserCamera = {
      eyeXMm: 800,
      eyeYMm: 3200,
      fovHorizontalDeg: 65,
      targetXMm: 1800,
      targetYMm: 900,
    };
    const cachedCamera: UserCamera = {
      eyeXMm: 3000,
      eyeYMm: 3800,
      fovHorizontalDeg: 74,
      targetXMm: 1800,
      targetYMm: 900,
    };
    const space: SpaceCore = {
      areaText: "15.1㎡",
      cameraObstacles: [],
      furniturePoints: bedroomFurniture,
      initialCamera,
      label: "主卧",
      overviewCamera: null,
      roomId: "bed",
      worldPolygon: bedroom,
    };
    expect(selectedCameraForSpace(space, { bed: cachedCamera })).toEqual(cachedCamera);
    expect(space.initialCamera).toEqual(initialCamera);
    expect(space.initialCamera).not.toEqual(cachedCamera);
  });
});
