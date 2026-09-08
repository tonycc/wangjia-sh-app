import { describe, expect, it } from "vitest";

import {
  cameraAtRelativePitch,
  foregroundWallCoverage,
  moveUserCamera,
  subjectVisibilityRatio,
  furnitureRenderWeight,
  cameraAtRelativeYaw,
  cameraViewportRect,
  DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG,
  footprintFitsHorizontalFov,
  furnitureViewportProjection,
  horizontalFovForOpticalScale,
  isFurnitureVisibleFromCamera,
  isUserCameraSafe,
  opticalScaleForHorizontalFov,
  roomDefaultRenderCamera,
  roomNavigationStartCamera,
  roomOverviewCamera,
  sightlineStaysInsidePolygon,
  userCameraPitchDeg,
  visibleBathroomFixtureKinds,
} from "../miniprogram/pkg-design/lib/floorplan/camera-navigation";
import { pointInPolygon } from "../miniprogram/pkg-design/lib/floorplan/geometry";

const room = [
  { x: 0, y: 0 },
  { x: 5000, y: 0 },
  { x: 5000, y: 4000 },
  { x: 0, y: 4000 },
];

describe("用户相机安全校验", () => {
  it("粗网格无站位时沿边界补充合法默认相机，且结果确定", () => {
    const polygon = [{ x: 0, y: 0 }, { x: 3000, y: 0 },
      { x: 3000, y: 3500 }, { x: 0, y: 3500 }];
    const furniture = [
      { name: "床", widthMm: 2100, depthMm: 2000, heightMm: 500,
        areaMm2: 4200000, frontDeg: 90, xMm: 1500, yMm: 1400 },
      { name: "衣柜", widthMm: 2600, depthMm: 600, heightMm: 2200,
        areaMm2: 1560000, frontDeg: 270, xMm: 1500, yMm: 3050 },
    ];
    const camera = roomDefaultRenderCamera(polygon, furniture);
    expect(camera).not.toBeNull();
    expect(isUserCameraSafe(camera!, polygon, furniture)).toBe(true);
    expect(roomDefaultRenderCamera(polygon, furniture)).toEqual(camera);
    expect(roomNavigationStartCamera(polygon, furniture)).not.toBeNull();
  });

  it("全部站位被占用时兜底不会绕过家具安全限制", () => {
    const furniture = [{ name: "储物柜", widthMm: 5000, depthMm: 4000, heightMm: 2200,
      areaMm2: 20000000, frontDeg: 90, xMm: 2500, yMm: 2000 }];
    expect(roomDefaultRenderCamera(room, furniture)).toBeNull();
    expect(roomNavigationStartCamera(room, furniture)).toBeNull();
  });

  it("只生成一个安全的导航起点", () => {
    const camera = roomNavigationStartCamera(room);
    expect(camera).not.toBeNull();
    expect(isUserCameraSafe(camera!, room)).toBe(true);
  });

  it("狭长卫生间默认视角同时纳入马桶、洗手台和淋浴区", () => {
    const bathroom = [
      { x: 0, y: 0 },
      { x: 2000, y: 0 },
      { x: 2000, y: 4800 },
      { x: 0, y: 4800 },
    ];
    const fixtures = [
      {
        areaMm2: 400 * 700,
        widthMm: 400,
        depthMm: 700,
        heightMm: 750,
        name: "马桶",
        frontDeg: 180,
        xMm: 1600,
        yMm: 300,
      },
      {
        areaMm2: 800 * 500,
        widthMm: 800,
        depthMm: 500,
        heightMm: 800,
        name: "洗手台",
        frontDeg: 180,
        xMm: 1700,
        yMm: 1000,
      },
      {
        areaMm2: 900 * 900,
        widthMm: 900,
        depthMm: 900,
        heightMm: 2000,
        name: "淋浴",
        frontDeg: 180,
        xMm: 1500,
        yMm: 1850,
      },
    ];

    const camera = roomNavigationStartCamera(bathroom, fixtures);

    expect(camera).not.toBeNull();
    expect(camera!.eyeYMm).toBeGreaterThan(3000);
    expect(isUserCameraSafe(camera!, bathroom, fixtures)).toBe(true);
    expect(
      visibleBathroomFixtureKinds(camera!, bathroom, fixtures),
    ).toEqual(["toilet", "basin", "shower"]);
  });

  it("狭长卫生间优先避开高柜遮挡并保留三类卫浴设施", () => {
    const bathroom = [
      { x: 0, y: 0 },
      { x: 2200, y: 0 },
      { x: 2200, y: 5000 },
      { x: 0, y: 5000 },
    ];
    const fixtures = [
      {
        areaMm2: 400 * 700,
        widthMm: 400,
        depthMm: 700,
        heightMm: 750,
        name: "马桶",
        frontDeg: 180,
        xMm: 1700,
        yMm: 450,
      },
      {
        areaMm2: 800 * 500,
        widthMm: 800,
        depthMm: 500,
        heightMm: 800,
        name: "洗手台",
        frontDeg: 180,
        xMm: 1750,
        yMm: 1250,
      },
      {
        areaMm2: 900 * 900,
        widthMm: 900,
        depthMm: 900,
        heightMm: 2000,
        name: "淋浴区",
        frontDeg: 180,
        xMm: 1650,
        yMm: 2150,
      },
    ];
    const cabinet = {
      areaMm2: 500 * 700,
      widthMm: 500,
      depthMm: 700,
      heightMm: 2200,
      name: "高柜",
      frontDeg: 90,
      xMm: 650,
      yMm: 2900,
    };
    const blockedCamera = {
      eyeXMm: 440,
      eyeYMm: 4000,
      fovHorizontalDeg: 65,
      targetXMm: 1700,
      targetYMm: 1283,
    };

    expect(
      visibleBathroomFixtureKinds(
        blockedCamera,
        bathroom,
        [...fixtures, cabinet],
      ).length,
    ).toBeLessThan(3);

    const camera = roomNavigationStartCamera(
      bathroom,
      [...fixtures, cabinet],
    );
    expect(camera).not.toBeNull();
    expect(isUserCameraSafe(
      camera!,
      bathroom,
      [...fixtures, cabinet],
    )).toBe(true);
    expect(
      visibleBathroomFixtureKinds(
        camera!,
        bathroom,
        [...fixtures, cabinet],
      ),
    ).toEqual(["toilet", "basin", "shower"]);
  });

  it("允许视线穿过透明淋浴房，但仍阻止穿过高柜", () => {
    const camera = {
      eyeXMm: 500,
      eyeYMm: 2000,
      fovHorizontalDeg: 65,
      targetXMm: 4500,
      targetYMm: 2000,
    };
    const tallItem = {
      areaMm2: 1_000_000,
      widthMm: 1000,
      depthMm: 1000,
      heightMm: 2000,
      xMm: 2500,
      yMm: 2000,
    };

    expect(
      isUserCameraSafe(camera, room, [{ ...tallItem, name: "淋浴" }]),
    ).toBe(true);
    expect(
      isUserCameraSafe(camera, room, [{ ...tallItem, name: "衣柜" }]),
    ).toBe(false);
  });

  it("平面占地虽在视场内，竖向被裁的高柜仍判定为不可完整看见", () => {
    const camera = {
      eyeXMm: 500,
      eyeYMm: 2000,
      eyeHeightMm: 1400,
      fovHorizontalDeg: 60,
      targetXMm: 2000,
      targetYMm: 2000,
      targetHeightMm: 1400,
    };
    const cabinet = {
      areaMm2: 500 * 500,
      widthMm: 500,
      depthMm: 500,
      heightMm: 2800,
      name: "高柜",
      xMm: 2000,
      yMm: 2000,
    };
    expect(footprintFitsHorizontalFov(camera, cabinet)).toBe(true);
    expect(
      furnitureViewportProjection(camera, cabinet)?.fullyVisible,
    ).toBe(false);
    expect(
      isFurnitureVisibleFromCamera(camera, cabinet, room, [cabinet]),
    ).toBe(false);
  });

  it("拒绝越墙和钻入家具的相机", () => {
    expect(
      isUserCameraSafe(
        {
          eyeXMm: -100,
          eyeYMm: 1000,
          fovHorizontalDeg: 65,
          targetXMm: 2500,
          targetYMm: 2000,
        },
        room,
      ),
    ).toBe(false);
    expect(
      isUserCameraSafe(
        {
          eyeXMm: 1000,
          eyeYMm: 1000,
          fovHorizontalDeg: 65,
          targetXMm: 3000,
          targetYMm: 2000,
        },
        room,
        [{
          areaMm2: 1_000_000,
          widthMm: 1000,
          depthMm: 1000,
          heightMm: 900,
          xMm: 1000,
          yMm: 1000,
        }],
      ),
    ).toBe(false);
  });

  it("凹形房间中拒绝穿出房间的视线", () => {
    const concave = [
      { x: 0, y: 0 },
      { x: 4000, y: 0 },
      { x: 4000, y: 1500 },
      { x: 1500, y: 1500 },
      { x: 1500, y: 4000 },
      { x: 0, y: 4000 },
    ];
    expect(
      sightlineStaysInsidePolygon(
        { x: 500, y: 3500 },
        { x: 3500, y: 500 },
        concave,
      ),
    ).toBe(false);
  });

  it("保持眼位不变并可连续旋转一整圈", () => {
    const initial = {
      eyeXMm: 2500,
      eyeYMm: 2000,
      eyeHeightMm: 1400,
      fovHorizontalDeg: 65,
      targetXMm: 4500,
      targetYMm: 2000,
      targetHeightMm: 950,
    };
    const quarterTurn = cameraAtRelativeYaw(initial, 90);
    const halfTurn = cameraAtRelativeYaw(initial, 180);
    const fullTurn = cameraAtRelativeYaw(initial, 360);

    expect(quarterTurn.eyeXMm).toBe(initial.eyeXMm);
    expect(quarterTurn.eyeYMm).toBe(initial.eyeYMm);
    expect(quarterTurn.targetXMm).toBeCloseTo(2500);
    expect(quarterTurn.targetYMm).toBeGreaterThan(initial.eyeYMm);
    expect(halfTurn.targetXMm).toBeLessThan(initial.eyeXMm);
    expect(fullTurn.targetXMm).toBeCloseTo(initial.targetXMm);
    expect(fullTurn.targetYMm).toBeCloseTo(initial.targetYMm);
    expect(fullTurn.fovHorizontalDeg).toBe(65);
    expect(fullTurn.eyeHeightMm).toBe(initial.eyeHeightMm);
    expect(fullTurn.targetHeightMm).toBe(initial.targetHeightMm);
  });

  it("竖向拖动只调整俯仰并保持平面朝向", () => {
    const initial = {
      eyeXMm: 2500,
      eyeYMm: 2000,
      eyeHeightMm: 1400,
      fovHorizontalDeg: 60,
      targetXMm: 4500,
      targetYMm: 2000,
      targetHeightMm: 1000,
    };
    const raised = cameraAtRelativePitch(initial, 8);
    expect(raised.eyeXMm).toBe(initial.eyeXMm);
    expect(raised.eyeYMm).toBe(initial.eyeYMm);
    expect(raised.targetXMm).toBe(initial.targetXMm);
    expect(raised.targetYMm).toBe(initial.targetYMm);
    expect(userCameraPitchDeg(raised)).toBeCloseTo(userCameraPitchDeg(initial) + 8, 1);
  });

  it("转向近墙时保留视线长度并由安全校验阻止提交", () => {
    const nearWall = cameraAtRelativeYaw(
      {
        eyeXMm: 400,
        eyeYMm: 2000,
        fovHorizontalDeg: 65,
        targetXMm: 2400,
        targetYMm: 2000,
      },
      180,
    );

    expect(nearWall.targetXMm).toBeCloseTo(-1600);
    expect(isUserCameraSafe(nearWall, room)).toBe(false);
  });

  it("maps pinch gestures to a bounded optical FOV", () => {
    const defaultScale = opticalScaleForHorizontalFov(
      DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG,
    );
    expect(defaultScale).toBeCloseTo(1);
    expect(horizontalFovForOpticalScale(defaultScale * 2)).toBe(50);
    expect(horizontalFovForOpticalScale(defaultScale * 0.5)).toBe(74);
    expect(
      horizontalFovForOpticalScale(opticalScaleForHorizontalFov(57)),
    ).toBeCloseTo(57, 1);
  });

  it("在任意舞台内生成不变形的 3:4 逻辑取景框", () => {
    expect(cameraViewportRect(390, 600)).toEqual({
      height: 520,
      width: 390,
      x: 0,
      y: 40,
    });
    expect(cameraViewportRect(600, 600)).toEqual({
      height: 600,
      width: 450,
      x: 75,
      y: 0,
    });
  });

  it("按空间尺度生成可框完整房间的浏览俯瞰机位", () => {
    const small = roomOverviewCamera(room);
    const large = roomOverviewCamera([
      { x: 0, y: 0 },
      { x: 9000, y: 0 },
      { x: 9000, y: 7000 },
      { x: 0, y: 7000 },
    ]);

    expect(small).not.toBeNull();
    expect(large).not.toBeNull();
    expect(small!.fovDeg).toBe(60);
    expect(small!.eyeHeightMm).toBeGreaterThan(small!.targetHeightMm);
    expect(large!.eyeHeightMm).toBeGreaterThan(small!.eyeHeightMm);
  });

  it("凹形空间的俯瞰眼位和注视点都落在有效房间内部", () => {
    const concave = [
      { x: 0, y: 0 },
      { x: 5000, y: 0 },
      { x: 5000, y: 1800 },
      { x: 1800, y: 1800 },
      { x: 1800, y: 5000 },
      { x: 0, y: 5000 },
    ];
    const camera = roomOverviewCamera(concave, [{
      areaMm2: 1800 * 900,
      heightMm: 900,
      xMm: 900,
      yMm: 4000,
    }]);

    expect(camera).not.toBeNull();
    expect(pointInPolygon(
      { x: camera!.eyeXMm, y: camera!.eyeYMm },
      concave,
    )).toBe(true);
    expect(pointInPolygon(
      { x: camera!.targetXMm, y: camera!.targetYMm },
      concave,
    )).toBe(true);
  });

  it("卧室默认相机限制俯角并把床完整放入竖向安全框", () => {
    const bedroom = [
      { x: 0, y: 0 },
      { x: 3600, y: 0 },
      { x: 3600, y: 4200 },
      { x: 0, y: 4200 },
    ];
    const bed = {
      areaMm2: 2000 * 900,
      widthMm: 2000,
      depthMm: 900,
      heightMm: 450,
      name: "床",
      frontDeg: 90,
      xMm: 1800,
      yMm: 900,
    };
    const camera = roomDefaultRenderCamera(bedroom, [bed]);
    expect(camera).not.toBeNull();
    expect(camera!.eyeHeightMm).toBeDefined();
    expect(camera!.targetHeightMm).toBeDefined();
    expect(userCameraPitchDeg(camera!)).toBeGreaterThanOrEqual(-12.1);
    const projection = furnitureViewportProjection(camera!, bed);
    expect(projection?.fullyVisible).toBe(true);
    expect(projection!.safeMargin).toBeGreaterThan(0.08);
    expect(projection!.centerY).toBeGreaterThan(-0.5);
  });
});


describe("单视角取景与安全移动", () => {
  const camera = { eyeXMm: 2500, eyeYMm: 1000, targetXMm: 2500, targetYMm: 2500,
    eyeHeightMm: 1500, targetHeightMm: 1200, fovHorizontalDeg: 60 };
  const wall = (x: number, y: number, width: number, depth: number) => ({
    bottomMm: 0, topMm: 2800, points: [{ x, y }, { x: x + width, y },
      { x: x + width, y: y + depth }, { x, y: y + depth }],
  });

  it("左右移动相对于当前朝向，保留朝向、俯角和视野", () => {
    const moved = moveUserCamera(camera, "right", 200, room);
    expect(moved.camera.eyeXMm).toBe(2700);
    expect(moved.camera.eyeYMm).toBe(1000);
    expect(moved.camera.targetXMm).toBe(2700);
    expect(userCameraPitchDeg(moved.camera)).toBeCloseTo(userCameraPitchDeg(camera));
    expect(moved.camera.fovHorizontalDeg).toBe(60);
    expect(moved.blocked).toBe(false);
    expect(moveUserCamera(moved.camera, "left", 200, room).camera).toEqual(camera);
  });

  it("长距离移动不能跨过薄墙，接近墙时只移动到最后安全位置", () => {
    const obstacle = wall(2700, 0, 10, 4000);
    const moved = moveUserCamera(camera, "right", 900, room, [], [obstacle]);
    expect(moved.blocked).toBe(true);
    expect(moved.camera.eyeXMm).toBeLessThanOrEqual(2520);
    expect(isUserCameraSafe(moved.camera, room, [], [obstacle])).toBe(true);
  });

  it("无墙模型时仍保持房间边界净距，并防止走入低家具", () => {
    const edge = { ...camera, eyeXMm: 190, targetXMm: 190 };
    expect(moveUserCamera(edge, "left", 200, room).movedMm).toBe(0);
    const stool = { xMm: 2900, yMm: 1000, widthMm: 200, depthMm: 200,
      areaMm2: 40000, heightMm: 300 };
    expect(moveUserCamera(camera, "right", 800, room, [stool]).camera.eyeXMm).toBeLessThanOrEqual(2620);
  });

  it("前进接近远端时缩短注视距离，而不是把注视点推到房间外", () => {
    const near = { ...camera, targetYMm: 3900, targetHeightMm: 1500 };
    const moved = moveUserCamera(near, "forward", 800, room);
    expect(moved.movedMm).toBe(800);
    expect(moved.camera.targetYMm).toBeLessThan(4000);
    expect(isUserCameraSafe(moved.camera, room)).toBe(true);
  });

  it("中心通畅时仍能识别侧面近墙，背景墙不计入前景遮挡", () => {
    const nearWall = wall(2650, 1000, 100, 900);
    expect(foregroundWallCoverage(camera, [nearWall])).toBeGreaterThan(0.2);
    expect(foregroundWallCoverage(camera, [wall(0, 3500, 5000, 100)])).toBe(0);
    expect(foregroundWallCoverage(camera, [{ ...nearWall, bottomMm: 2600, topMm: 2800 }]))
      .toBeLessThan(foregroundWallCoverage(camera, [nearWall]));
  });

  it("家具包围框在画面内但被薄墙遮挡时，主体可见比例下降", () => {
    const subject = { name: "沙发", xMm: 2500, yMm: 2900, widthMm: 1200, depthMm: 400,
      heightMm: 900, areaMm2: 480000 };
    const clear = subjectVisibilityRatio(camera, [subject], []);
    expect(clear).toBeGreaterThan(0.75);
    expect(subjectVisibilityRatio(camera, [subject], [wall(2100, 2100, 800, 10)]))
      .toBeLessThan(clear / 2);
  });

  it("厨房操作区域优先于大体积高柜", () => {
    expect(furnitureRenderWeight({ name: "操作台", xMm: 0, yMm: 0, areaMm2: 1000000 }))
      .toBeGreaterThan(furnitureRenderWeight({ name: "冰箱", xMm: 0, yMm: 0, areaMm2: 2000000 }));
  });
});

describe("默认取景的结构遮挡回归", () => {
  it("客厅选择清楚展示沙发的唯一机位，并减少近侧墙占画面", () => {
    const furniture = [{ name: "沙发", xMm: 2500, yMm: 3400, widthMm: 2400,
      depthMm: 700, heightMm: 900, frontDeg: 270, areaMm2: 1680000 }];
    const walls = [
      { bottomMm: 0, topMm: 2800, points: [{ x: -100, y: 0 }, { x: 100, y: 0 },
        { x: 100, y: 4000 }, { x: -100, y: 4000 }] },
      { bottomMm: 0, topMm: 2800, points: [{ x: 4900, y: 0 }, { x: 5100, y: 0 },
        { x: 5100, y: 4000 }, { x: 4900, y: 4000 }] },
    ];
    const selected = roomDefaultRenderCamera(room, furniture, walls)!;
    expect(selected).not.toBeNull();
    expect(isUserCameraSafe(selected, room, furniture, walls)).toBe(true);
    expect(foregroundWallCoverage(selected, walls)).toBeLessThanOrEqual(0.2);
    expect(subjectVisibilityRatio(selected, furniture, walls)).toBeGreaterThanOrEqual(0.75);
    expect(furnitureViewportProjection(selected, furniture[0])?.fullyVisible).toBe(true);
  });
});
