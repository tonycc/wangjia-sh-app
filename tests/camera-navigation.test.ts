import { describe, expect, it } from "vitest";

import {
  cameraAtRelativePitch,
  foregroundWallCoverage,
  moveUserCamera,
  pointToPolygonBoundaryDistance,
  subjectVisibilityRatio,
  furnitureRenderWeight,
  cameraAtRelativeYaw,
  cameraViewportRect,
  cameraStageProjection,
  flipRenderPixelsVertically,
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

describe("铺满舞台的出图投影", () => {
  it.each([[375, 540], [658, 765], [1024, 420], [320, 260], [720, 960]])(
    "%s×%s 舞台的中心范围与独立 3:4 出图逐点对齐",
    (width, height) => {
      const canonical = cameraStageProjection(62, 720, 960);
      const stage = cameraStageProjection(62, width, height);
      expect(stage.aspect).toBe(width / height);
      expect(stage.frame.width / stage.frame.height).toBeCloseTo(0.75, 12);
      const tangent = Math.tan(stage.verticalFovDeg * Math.PI / 360);
      const canonicalTangent = Math.tan(canonical.verticalFovDeg * Math.PI / 360);
      for (const [x, y, depth] of [[-0.4, 0.8, 2], [1.5, -0.6, 3], [0, 0, 1]]) {
        const screenX = width / 2 * (1 + x / depth / (tangent * stage.aspect));
        const screenY = height / 2 * (1 - y / depth / tangent);
        const frameX = stage.frame.x + stage.frame.width / 2
          * (1 + x / depth / (canonicalTangent * canonical.aspect));
        const frameY = stage.frame.y + stage.frame.height / 2
          * (1 - y / depth / canonicalTangent);
        expect(screenX).toBeCloseTo(frameX, 10);
        expect(screenY).toBeCloseTo(frameY, 10);
      }
    },
  );

  it("尚未测得有效尺寸时仍产生有限投影", () => {
    const result = cameraStageProjection(Number.NaN, Number.NaN, 0);
    expect(Number.isFinite(result.verticalFovDeg)).toBe(true);
    expect(result.aspect).toBe(1);
  });

  it("导出读回仅翻转上下行，保持每行左右像素及源缓冲不变", () => {
    const pixels = new Uint8Array(Array.from({ length: 24 }, (_, index) => index));
    const flipped = flipRenderPixelsVertically(pixels, 2, 3);
    expect(Array.from(flipped)).toEqual([
      ...Array.from(pixels.slice(16, 24)), ...Array.from(pixels.slice(8, 16)), ...Array.from(pixels.slice(0, 8)),
    ]);
    expect(pixels[0]).toBe(0);
    expect(() => flipRenderPixelsVertically(pixels, 3, 3)).toThrow("尺寸不匹配");
  });
});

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

  it("摇杆斜向移动只改变位置，相机转向后局部方向随之旋转", () => {
    const diagonal = moveUserCamera(camera, { forward: 1, right: 1 }, 200, room);
    expect(Math.hypot(diagonal.camera.eyeXMm - camera.eyeXMm, diagonal.camera.eyeYMm - camera.eyeYMm)).toBeCloseTo(200);
    expect(diagonal.camera.eyeXMm).toBeCloseTo(2500 + 200 * Math.SQRT1_2);
    expect(diagonal.camera.eyeYMm).toBeCloseTo(1000 + 200 * Math.SQRT1_2);
    expect(userCameraPitchDeg(diagonal.camera)).toBeCloseTo(userCameraPitchDeg(camera));
    const turned = { ...camera, targetXMm: 4000, targetYMm: 1000 };
    const right = moveUserCamera(turned, { forward: 0, right: 1 }, 200, room);
    expect(right.camera.eyeXMm).toBe(2500);
    expect(right.camera.eyeYMm).toBe(800);
    expect(moveUserCamera(camera, { forward: 0, right: 0 }, 200, room).camera).toBe(camera);
  });

  it("斜推也逐段检测薄墙，不能越过碰撞限制", () => {
    const obstacle = wall(2900, 0, 10, 4000);
    const moved = moveUserCamera(camera, { forward: 1, right: 1 }, 900, room, [], [obstacle]);
    expect(moved.blocked).toBe(true);
    expect(moved.camera.eyeXMm).toBeLessThanOrEqual(2720);
    expect(isUserCameraSafe(moved.camera, room, [], [obstacle])).toBe(true);
  });

  it("无墙模型时仍保持房间边界净距，并防止走入低家具", () => {
    const edge = { ...camera, eyeXMm: 190, targetXMm: 190 };
    expect(moveUserCamera(edge, "left", 200, room).movedMm).toBe(0);
    const stool = { xMm: 2900, yMm: 1000, widthMm: 200, depthMm: 200,
      areaMm2: 40000, heightMm: 300 };
    expect(moveUserCamera(camera, "right", 800, room, [stool]).camera.eyeXMm).toBeLessThanOrEqual(2620);
  });

  it.each([roomNavigationStartCamera, roomDefaultRenderCamera])("窄房间的默认机位能按摇杆小步逐步离开边界（%s）", (createCamera) => {
    const narrowRoom = [{ x: 0, y: 0 }, { x: 1200, y: 0 },
      { x: 1200, y: 2400 }, { x: 0, y: 2400 }];
    let current = createCamera(narrowRoom, [], [])!;
    expect(current).not.toBeNull();
    expect(isUserCameraSafe(current, narrowRoom)).toBe(true);
    const clearance = () => pointToPolygonBoundaryDistance(
      { x: current.eyeXMm, y: current.eyeYMm }, narrowRoom,
    );
    expect(clearance()).toBeCloseTo(144);
    for (let tick = 0; tick < 8; tick += 1) {
      const previousClearance = clearance();
      const moved = moveUserCamera(current, "forward", 29.7, narrowRoom);
      expect(moved.movedMm).toBeCloseTo(29.7);
      expect(moved.blocked).toBe(false);
      current = moved.camera;
      expect(clearance()).toBeGreaterThan(previousClearance);
      expect(isUserCameraSafe(current, narrowRoom)).toBe(true);
    }
    expect(clearance()).toBeGreaterThan(180);
  });

  it("不足净距时只沿输入方向远离边界，不向墙推进或自行横移", () => {
    const edge = { ...camera, eyeXMm: 100, targetXMm: 100 };
    expect(isUserCameraSafe(edge, room)).toBe(true);
    for (const direction of ["left", "forward", "backward"] as const) {
      const moved = moveUserCamera(edge, direction, 29.7, room);
      expect(moved.movedMm).toBe(0);
      expect(moved.camera).toBe(edge);
    }
    const escaped = moveUserCamera(edge, "right", 29.7, room);
    expect(escaped.camera.eyeXMm).toBeCloseTo(129.7);
    expect(escaped.camera.eyeYMm).toBe(edge.eyeYMm);
    const safe = { ...edge, eyeXMm: 200, targetXMm: 200 };
    const towardWall = moveUserCamera(safe, "left", 30, room);
    expect(towardWall.blocked).toBe(true);
    expect(towardWall.camera.eyeXMm).toBeGreaterThanOrEqual(180);
  });

  it.each(["furniture", "wall"])("离开边界时仍保持 %s 的实体净距", (kind) => {
    const edge = { ...camera, eyeXMm: 100, targetXMm: 100 };
    const furniture = kind === "furniture" ? [{
      xMm: 500, yMm: 1000, widthMm: 200, depthMm: 300, areaMm2: 60000, heightMm: 300,
    }] : [];
    const obstacles = kind === "wall" ? [wall(400, 850, 200, 300)] : [];
    expect(isUserCameraSafe(edge, room, furniture, obstacles)).toBe(true);
    const moved = moveUserCamera(edge, "right", 500, room, furniture, obstacles);
    expect(moved.movedMm).toBeGreaterThan(0);
    expect(moved.blocked).toBe(true);
    expect(moved.camera.eyeXMm).toBeLessThanOrEqual(220);
    expect(isUserCameraSafe(moved.camera, room, furniture, obstacles)).toBe(true);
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
