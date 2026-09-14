// 用户选视角的最小几何工具。
//
// 每空间只保留一个相机；默认取景优先避开前景墙，用户可安全移动、环视与缩放。
import type { Point2D } from "./geometry";
import { pointInPolygon } from "./geometry";
import { sofaFootprint, type SofaGeometry } from "./sofa-geometry";

export type UserCamera = {
  eyeXMm: number;
  eyeYMm: number;
  eyeHeightMm?: number;
  fovHorizontalDeg: number;
  targetXMm: number;
  targetYMm: number;
  targetHeightMm?: number;
};

export type FurniturePoint = {
  sofaGeometry?: SofaGeometry | null;
  requiredCategory?: string | null;
  baseElevationMm?: number;
  areaMm2: number;
  depthMm?: number;
  heightMm?: number;
  xMm: number;
  yMm: number;
  frontDeg?: number;
  name?: string;
  widthMm?: number;
};

export type CameraObstacle = {
  bottomMm: number;
  points: Point2D[];
  topMm: number;
};

function furnitureBottom(item: FurniturePoint): number {
  return item.baseElevationMm ?? 0;
}

function furnitureTop(item: FurniturePoint): number {
  if (item.requiredCategory === "rug" && (item.heightMm ?? 0) <= 30
    && furnitureBottom(item) === 0) return 0;
  return furnitureBottom(item) + (item.heightMm ?? 900);
}

function furnitureVolume(item: FurniturePoint): CameraObstacle {
  return { points: furnitureFootprint(item), bottomMm: furnitureBottom(item), topMm: furnitureTop(item) };
}

export type CameraMoveDirection = "forward" | "backward" | "left" | "right";
export type CameraMoveVector = { forward: number; right: number };

/** 线段与有高度的实体求交；按边界交点分段，避免薄墙落在采样间隙内。 */
function segmentHitsVolume(
  eye: Point2D, target: Point2D, eyeHeight: number, targetHeight: number,
  obstacle: CameraObstacle,
): boolean {
  const dx = target.x - eye.x;
  const dy = target.y - eye.y;
  const dz = targetHeight - eyeHeight;
  const cuts = [0, 1];
  for (let i = 0; i < obstacle.points.length; i += 1) {
    const a = obstacle.points[i];
    const b = obstacle.points[(i + 1) % obstacle.points.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const cross = dx * ey - dy * ex;
    if (Math.abs(cross) < 1e-8) continue;
    const t = ((a.x - eye.x) * ey - (a.y - eye.y) * ex) / cross;
    const u = ((a.x - eye.x) * dy - (a.y - eye.y) * dx) / cross;
    if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
  }
  if (Math.abs(dz) > 1e-8) {
    for (const h of [obstacle.bottomMm, obstacle.topMm]) {
      const t = (h - eyeHeight) / dz;
      if (t > 0 && t < 1) cuts.push(t);
    }
  }
  cuts.sort((a, b) => a - b);
  return cuts.slice(1).some((end, i) => {
    const t = (cuts[i] + end) / 2;
    const height = eyeHeight + dz * t;
    return height > obstacle.bottomMm && height < obstacle.topMm
      && pointInPolygon({ x: eye.x + dx * t, y: eye.y + dy * t }, obstacle.points);
  });
}

/** 评价整幅画面中的近处结构遮挡；远处背景墙不会被当成前景墙。 */
export function foregroundWallCoverage(camera: UserCamera, obstacles: CameraObstacle[]): number {
  const yaw = Math.atan2(camera.targetYMm - camera.eyeYMm, camera.targetXMm - camera.eyeXMm);
  const pitch = userCameraPitchDeg(camera) * Math.PI / 180;
  const tanH = Math.tan(camera.fovHorizontalDeg * Math.PI / 360);
  const eye = { x: camera.eyeXMm, y: camera.eyeYMm };
  const height = userCameraEyeHeightMm(camera);
  let blocked = 0;
  // 遮挡距离相对注视主体计算。固定 1.2 米会漏掉大空间里仍挡在主体前面的侧墙。
  const foregroundDepthMm = Math.max(300, Math.hypot(
    camera.targetXMm - camera.eyeXMm, camera.targetYMm - camera.eyeYMm,
  ) * 0.85);
  // 7×5 个取景格中心；每条射线走到相同的相机深度，边缘不能提前截断。
  for (let row = 0; row < 5; row += 1) {
    for (let col = 0; col < 7; col += 1) {
      const x = ((col + 0.5) / 7 * 2 - 1) * tanH;
      const y = ((row + 0.5) / 5 * 2 - 1) * tanH / CAMERA_VIEWPORT_ASPECT_RATIO;
      const forward = Math.cos(pitch) - y * Math.sin(pitch);
      const dx = Math.cos(yaw) * forward + Math.sin(yaw) * x;
      const dy = Math.sin(yaw) * forward - Math.cos(yaw) * x;
      const dz = Math.sin(pitch) + y * Math.cos(pitch);
      const scale = foregroundDepthMm;
      const target = { x: eye.x + dx * scale, y: eye.y + dy * scale };
      if (obstacles.some((o) => segmentHitsVolume(eye, target, height, height + dz * scale, o))) {
        blocked += 1;
      }
    }
  }
  return blocked / 35;
}

/** 前景遮挡包含墙和非拍摄主体的实体家具，不能把衣柜侧板当成可接受的空白背景。 */
export function foregroundOcclusionCoverage(
  camera: UserCamera, furniture: FurniturePoint[], obstacles: CameraObstacle[],
): number {
  const subjects = framingFurniture(furniture);
  const secondaryVolumes = furniture
    .filter((item) => !subjects.includes(item) && !furnitureAllowsSightline(item))
    .map(furnitureVolume);
  return foregroundWallCoverage(camera, [...obstacles, ...secondaryVolumes]);
}

/** 沿当前朝向移动唯一相机。逐段检测站位，遇到边界/实体平稳停止。 */
export function moveUserCamera(
  camera: UserCamera, direction: CameraMoveDirection | CameraMoveVector, distanceMm: number,
  polygon: Point2D[], furniture: FurniturePoint[] = [], obstacles: CameraObstacle[] = [],
): { camera: UserCamera; movedMm: number; blocked: boolean } {
  const distance = Number.isFinite(distanceMm) ? clampNumber(distanceMm, 0, 1000) : 0;
  const length = Math.hypot(camera.targetXMm - camera.eyeXMm, camera.targetYMm - camera.eyeYMm);
  if (length < 1 || distance === 0 || polygon.length < 3) {
    return { camera, movedMm: 0, blocked: true };
  }
  const fx = (camera.targetXMm - camera.eyeXMm) / length;
  const fy = (camera.targetYMm - camera.eyeYMm) / length;
  const input = typeof direction === "string"
    ? { forward: direction === "forward" ? 1 : direction === "backward" ? -1 : 0,
      right: direction === "right" ? 1 : direction === "left" ? -1 : 0 }
    : direction;
  const inputLength = Math.hypot(input.forward, input.right);
  if (!Number.isFinite(inputLength) || inputLength < 1e-6) {
    return { camera, movedMm: 0, blocked: false };
  }
  // 摇杆是相机局部坐标；方向归一化，斜向与直向经过相同距离和碰撞检测。
  const dx = (fx * input.forward + fy * input.right) / inputLength;
  const dy = (fy * input.forward - fx * input.right) / inputLength;
  const occupied = [
    ...furniture.filter((item) => furnitureBottom(item) < userCameraEyeHeightMm(camera)
      && furnitureTop(item) > 0).map(furnitureFootprint),
    ...obstacles.filter((o) => o.bottomMm < userCameraEyeHeightMm(camera) && o.topMm > 0)
      .map((o) => o.points),
  ];
  let result = camera;
  let movedMm = 0;
  let boundaryClearance = pointToPolygonBoundaryDistance(
    { x: camera.eyeXMm, y: camera.eyeYMm }, polygon,
  );
  const steps = Math.ceil(distance / 25);
  for (let step = 1; step <= steps; step += 1) {
    const traveled = step / steps * distance;
    const eye = { x: camera.eyeXMm + dx * traveled, y: camera.eyeYMm + dy * traveled };
    const nextBoundaryClearance = pointToPolygonBoundaryDistance(eye, polygon);
    // 默认构图可能比移动净距更靠近房界；只允许逐步远离边界，避免小步移动永远无法起步。
    // 已在安全区的机位仍保留完整净距，家具和墙体的实体碰撞也不放宽。
    const escapingBoundary = boundaryClearance < MIN_FURNITURE_CLEARANCE_MM
      && nextBoundaryClearance > boundaryClearance + 1e-6;
    if (!pointInPolygon(eye, polygon)
      || (nextBoundaryClearance < MIN_FURNITURE_CLEARANCE_MM && !escapingBoundary)
      || occupied.some((p) => pointPolygonClearance(eye, p) < MIN_FURNITURE_CLEARANCE_MM)) break;
    // 平移后目标可能越出房间；沿原视线缩短注视距离，保持朝向、俯角和 FOV。
    let candidate: UserCamera | null = null;
    for (let sight = length; sight >= 300; sight = sight > 300 ? Math.max(300, sight - 100) : 0) {
      const next = {
        ...camera, eyeXMm: eye.x, eyeYMm: eye.y,
        targetXMm: eye.x + fx * sight, targetYMm: eye.y + fy * sight,
        targetHeightMm: userCameraEyeHeightMm(camera)
          + (userCameraTargetHeightMm(camera) - userCameraEyeHeightMm(camera)) * sight / length,
      };
      if (isUserCameraSafe(next, polygon, furniture, obstacles)) { candidate = next; break; }
    }
    if (!candidate) break;
    result = candidate;
    movedMm = traveled;
    boundaryClearance = nextBoundaryClearance;
  }
  return { camera: result, movedMm, blocked: movedMm + 0.01 < distance };
}

export type BathroomFixtureKind = "basin" | "shower" | "toilet";

export type OverviewCamera = {
  eyeXMm: number;
  eyeYMm: number;
  eyeHeightMm: number;
  targetXMm: number;
  targetYMm: number;
  targetHeightMm: number;
  fovDeg: number;
};

export const CAMERA_VIEWPORT_ASPECT_RATIO = 3 / 4;
export const DEFAULT_USER_CAMERA_EYE_HEIGHT_MM = 1600;
export const DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM = 1000;
export const MIN_USER_CAMERA_EYE_HEIGHT_MM = 1200;
export const MAX_USER_CAMERA_EYE_HEIGHT_MM = 2300;
export const MIN_USER_CAMERA_TARGET_HEIGHT_MM = 300;
export const MAX_USER_CAMERA_TARGET_HEIGHT_MM = 1800;
export const DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG = 60;
export const MIN_USER_CAMERA_FOV_HORIZONTAL_DEG = 50;
export const MAX_USER_CAMERA_FOV_HORIZONTAL_DEG = 74;
const DEFAULT_RENDER_WIDE_FOV_HORIZONTAL_DEG = 68;
const DEFAULT_RENDER_MAX_DOWNWARD_PITCH_DEG = 12;
const DEFAULT_RENDER_MIN_GROUP_COVERAGE_RATIO = 0.16;
const DEFAULT_RENDER_IDEAL_GROUP_COVERAGE_RATIO = 0.3;
const DEFAULT_RENDER_CLUSTER_RADIUS_MM = 2200;
const MAX_USER_CAMERA_ABS_PITCH_DEG = 28;
const MIN_FURNITURE_CLEARANCE_MM = 180;
const ROOM_OVERVIEW_FIT_MARGIN = 1.18;
const ROOM_OVERVIEW_FOV_DEG = 60;
const ROOM_OVERVIEW_GRID_DIVISIONS = 16;
const ROOM_OVERVIEW_MAX_EYE_HEIGHT_MM = 12000;
const ROOM_OVERVIEW_MIN_EYE_HEIGHT_MM = 3200;
const SIGHTLINE_SAMPLE_STEP_MM = 50;
const SIGHTLINE_OBSTACLE_CLEARANCE_MM = 120;

export type CameraViewportRect = {
  height: number;
  width: number;
  x: number;
  y: number;
};

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 在任意响应式舞台内居中放置不变形的 3:4 逻辑取景框。 */
export function cameraViewportRect(width: number, height: number): CameraViewportRect {
  const safeWidth = Number.isFinite(width) ? Math.max(1, width) : 1;
  const safeHeight = Number.isFinite(height) ? Math.max(1, height) : 1;
  if (safeWidth / safeHeight > CAMERA_VIEWPORT_ASPECT_RATIO) {
    const viewportWidth = safeHeight * CAMERA_VIEWPORT_ASPECT_RATIO;
    return {
      height: safeHeight,
      width: viewportWidth,
      x: (safeWidth - viewportWidth) / 2,
      y: 0,
    };
  }
  const viewportHeight = safeWidth / CAMERA_VIEWPORT_ASPECT_RATIO;
  return {
    height: viewportHeight,
    width: safeWidth,
    x: 0,
    y: (safeHeight - viewportHeight) / 2,
  };
}

/** 铺满舞台并扩展框外视野；中心 3:4 范围仍使用同一用户相机投影。 */
export function cameraStageProjection(horizontalFovDeg: number, width: number, height: number) {
  const safeWidth = Number.isFinite(width) ? Math.max(1, width) : 1;
  const safeHeight = Number.isFinite(height) ? Math.max(1, height) : 1;
  const frame = cameraViewportRect(safeWidth, safeHeight);
  const canonicalTanHalfVertical = Math.tan(clampUserCameraFov(horizontalFovDeg) * Math.PI / 360)
    / CAMERA_VIEWPORT_ASPECT_RATIO;
  return {
    aspect: safeWidth / safeHeight,
    frame,
    verticalFovDeg: 2 * Math.atan(canonicalTanHalfVertical * safeHeight / frame.height)
      * 180 / Math.PI,
  };
}

/** WebGL 读回以左下角为原点，2D 图片以左上角为原点；逐行翻转且不改变像素列。 */
export function flipRenderPixelsVertically(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 4;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
    || pixels.length !== stride * height) throw new Error("导出像素尺寸不匹配");
  const result = new Uint8Array(pixels.length);
  for (let row = 0; row < height; row += 1) {
    result.set(pixels.subarray(row * stride, (row + 1) * stride), (height - row - 1) * stride);
  }
  return result;
}

export function userCameraEyeHeightMm(camera: UserCamera): number {
  const value = Number.isFinite(camera.eyeHeightMm)
    ? Number(camera.eyeHeightMm)
    : DEFAULT_USER_CAMERA_EYE_HEIGHT_MM;
  return Math.round(clampNumber(
    value,
    MIN_USER_CAMERA_EYE_HEIGHT_MM,
    MAX_USER_CAMERA_EYE_HEIGHT_MM,
  ));
}

export function userCameraTargetHeightMm(camera: UserCamera): number {
  const value = Number.isFinite(camera.targetHeightMm)
    ? Number(camera.targetHeightMm)
    : DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM;
  return Math.round(clampNumber(
    value,
    MIN_USER_CAMERA_TARGET_HEIGHT_MM,
    MAX_USER_CAMERA_TARGET_HEIGHT_MM,
  ));
}

export function userCameraPitchDeg(camera: UserCamera): number {
  const horizontalDistance = Math.hypot(
    camera.targetXMm - camera.eyeXMm,
    camera.targetYMm - camera.eyeYMm,
  );
  if (horizontalDistance < 1) {
    return 0;
  }
  return (
    Math.atan2(
      userCameraTargetHeightMm(camera) - userCameraEyeHeightMm(camera),
      horizontalDistance,
    )
    * 180
  ) / Math.PI;
}

export function clampUserCameraFov(horizontalDeg: number): number {
  const finiteValue = Number.isFinite(horizontalDeg)
    ? horizontalDeg
    : DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG;
  const clamped = Math.max(
    MIN_USER_CAMERA_FOV_HORIZONTAL_DEG,
    Math.min(MAX_USER_CAMERA_FOV_HORIZONTAL_DEG, finiteValue),
  );
  return Math.round(clamped * 10) / 10;
}

// 捏合比例按光学视场换算，不缩放 Canvas、也不推拉相机位置。
export function opticalScaleForHorizontalFov(horizontalDeg: number): number {
  const fov = clampUserCameraFov(horizontalDeg);
  const defaultHalfFovRad =
    (DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG * Math.PI) / 360;
  const halfFovRad = (fov * Math.PI) / 360;
  return Math.tan(defaultHalfFovRad) / Math.tan(halfFovRad);
}

export function horizontalFovForOpticalScale(scale: number): number {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const defaultHalfFovRad =
    (DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG * Math.PI) / 360;
  const horizontalDeg =
    (2 * Math.atan(Math.tan(defaultHalfFovRad) / safeScale) * 180) / Math.PI;
  return clampUserCameraFov(horizontalDeg);
}

/**
 * 保持眼位、视线长度不变，把视线绕眼位水平旋转。浏览器可连续转满 360°；
 * 旋转后的方向是否允许提交渲染，仍由 isUserCameraSafe 独立判断。
 */
export function cameraAtRelativeYaw(
  camera: UserCamera,
  yawDeg: number,
): UserCamera {
  const deltaX = camera.targetXMm - camera.eyeXMm;
  const deltaY = camera.targetYMm - camera.eyeYMm;
  const baseDistance = Math.hypot(deltaX, deltaY);
  if (baseDistance < 1) {
    return { ...camera };
  }

  const angleRad = Math.atan2(deltaY, deltaX) + (yawDeg * Math.PI) / 180;

  return {
    ...camera,
    eyeXMm: camera.eyeXMm,
    eyeYMm: camera.eyeYMm,
    fovHorizontalDeg: clampUserCameraFov(camera.fovHorizontalDeg),
    targetXMm: camera.eyeXMm + Math.cos(angleRad) * baseDistance,
    targetYMm: camera.eyeYMm + Math.sin(angleRad) * baseDistance,
  };
}

/**
 * 保持平面眼位、朝向与水平视线长度不变，仅调整俯仰角。正值抬头，负值低头。
 */
export function cameraAtRelativePitch(
  camera: UserCamera,
  pitchDeltaDeg: number,
): UserCamera {
  const horizontalDistance = Math.hypot(
    camera.targetXMm - camera.eyeXMm,
    camera.targetYMm - camera.eyeYMm,
  );
  if (horizontalDistance < 1) {
    return { ...camera };
  }
  const pitchDeg = clampNumber(
    userCameraPitchDeg(camera) + pitchDeltaDeg,
    -MAX_USER_CAMERA_ABS_PITCH_DEG,
    MAX_USER_CAMERA_ABS_PITCH_DEG,
  );
  const eyeHeightMm = userCameraEyeHeightMm(camera);
  const targetHeightMm = clampNumber(
    eyeHeightMm + Math.tan((pitchDeg * Math.PI) / 180) * horizontalDistance,
    MIN_USER_CAMERA_TARGET_HEIGHT_MM,
    MAX_USER_CAMERA_TARGET_HEIGHT_MM,
  );
  return {
    ...camera,
    eyeHeightMm,
    targetHeightMm: Math.round(targetHeightMm),
  };
}

function pointSegmentDistance(point: Point2D, a: Point2D, b: Point2D): number {
  const deltaX = b.x - a.x;
  const deltaY = b.y - a.y;
  const lengthSq = deltaX * deltaX + deltaY * deltaY;
  if (lengthSq < 1e-9) {
    return Math.hypot(point.x - a.x, point.y - a.y);
  }
  const ratio = Math.max(
    0,
    Math.min(
      1,
      ((point.x - a.x) * deltaX + (point.y - a.y) * deltaY) / lengthSq,
    ),
  );
  return Math.hypot(
    point.x - (a.x + ratio * deltaX),
    point.y - (a.y + ratio * deltaY),
  );
}

function pointPolygonClearance(point: Point2D, polygon: Point2D[]): number {
  if (pointInPolygon(point, polygon)) {
    return 0;
  }
  let best = Infinity;
  for (let index = 0; index < polygon.length; index += 1) {
    best = Math.min(
      best,
      pointSegmentDistance(point, polygon[index], polygon[(index + 1) % polygon.length]),
    );
  }
  return best;
}

/** 点到多边形边界的最短距离（房内/房外均按边距计算，不用于碰撞语义）。 */
export function pointToPolygonBoundaryDistance(
  point: Point2D,
  polygon: Point2D[],
): number {
  if (polygon.length < 2) {
    return 0;
  }
  let best = Infinity;
  for (let index = 0; index < polygon.length; index += 1) {
    best = Math.min(
      best,
      pointSegmentDistance(point, polygon[index], polygon[(index + 1) % polygon.length]),
    );
  }
  return Number.isFinite(best) ? best : 0;
}

function furnitureFootprint(item: FurniturePoint): Point2D[] {
  if (item.sofaGeometry) return sofaFootprint(item.sofaGeometry, item.xMm, item.yMm, item.frontDeg ?? 0);
  const width = item.widthMm ?? Math.sqrt(Math.max(item.areaMm2, 0));
  const depth = item.depthMm ?? Math.sqrt(Math.max(item.areaMm2, 0));
  const theta = ((item.frontDeg ?? 0) * Math.PI) / 180;
  const normal = { x: Math.cos(theta), y: Math.sin(theta) };
  const tangent = { x: -normal.y, y: normal.x };
  const halfDepth = depth / 2;
  const halfWidth = width / 2;
  return [
    {
      x: item.xMm - normal.x * halfDepth - tangent.x * halfWidth,
      y: item.yMm - normal.y * halfDepth - tangent.y * halfWidth,
    },
    {
      x: item.xMm + normal.x * halfDepth - tangent.x * halfWidth,
      y: item.yMm + normal.y * halfDepth - tangent.y * halfWidth,
    },
    {
      x: item.xMm + normal.x * halfDepth + tangent.x * halfWidth,
      y: item.yMm + normal.y * halfDepth + tangent.y * halfWidth,
    },
    {
      x: item.xMm - normal.x * halfDepth + tangent.x * halfWidth,
      y: item.yMm - normal.y * halfDepth + tangent.y * halfWidth,
    },
  ];
}

export type FurnitureViewportProjection = {
  centerX: number;
  centerY: number;
  coverageRatio: number;
  fullyVisible: boolean;
  height: number;
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
  safeMargin: number;
  width: number;
};

/**
 * 把家具三维包围盒投影到供应商同口径的 3:4 逻辑画幅。
 * 返回值使用 NDC（画面左右/上下边缘分别为 -1/1），用于默认构图评分与回归测试。
 */
export function furnitureViewportProjection(
  camera: UserCamera,
  item: FurniturePoint,
): FurnitureViewportProjection | null {
  const deltaX = camera.targetXMm - camera.eyeXMm;
  const deltaY = camera.targetYMm - camera.eyeYMm;
  const horizontalDistance = Math.hypot(deltaX, deltaY);
  if (horizontalDistance < 1) {
    return null;
  }

  const horizontalX = deltaX / horizontalDistance;
  const horizontalY = deltaY / horizontalDistance;
  const pitchRad = (userCameraPitchDeg(camera) * Math.PI) / 180;
  const cosPitch = Math.cos(pitchRad);
  const sinPitch = Math.sin(pitchRad);
  const forward = {
    x: horizontalX * cosPitch,
    y: horizontalY * cosPitch,
    z: sinPitch,
  };
  // 世界平面 +Y 会映射为 Three -Z；必须与实际相机和左右移动使用同一个右向量。
  const right = { x: horizontalY, y: -horizontalX, z: 0 };
  // 平视时世界高度投影为画面向上。
  const up = {
    x: -sinPitch * horizontalX,
    y: -sinPitch * horizontalY,
    z: cosPitch,
  };
  const tanHalfHorizontal = Math.tan(
    (clampUserCameraFov(camera.fovHorizontalDeg) * Math.PI) / 360,
  );
  const tanHalfVertical = tanHalfHorizontal / CAMERA_VIEWPORT_ASPECT_RATIO;
  const eyeHeightMm = userCameraEyeHeightMm(camera);
  const bottomMm = furnitureBottom(item);
  const topMm = bottomMm + Math.max(100, item.heightMm ?? 0);
  const projected: Array<{ x: number; y: number }> = [];

  for (const corner of furnitureFootprint(item)) {
    for (const heightMm of [bottomMm, topMm]) {
      const dx = corner.x - camera.eyeXMm;
      const dy = corner.y - camera.eyeYMm;
      const dz = heightMm - eyeHeightMm;
      const depth = dx * forward.x + dy * forward.y + dz * forward.z;
      if (depth <= 1) {
        return null;
      }
      projected.push({
        x: (dx * right.x + dy * right.y) / (depth * tanHalfHorizontal),
        y: (dx * up.x + dy * up.y + dz * up.z) / (depth * tanHalfVertical),
      });
    }
  }

  const minX = Math.min(...projected.map((point) => point.x));
  const maxX = Math.max(...projected.map((point) => point.x));
  const minY = Math.min(...projected.map((point) => point.y));
  const maxY = Math.max(...projected.map((point) => point.y));
  const width = maxX - minX;
  const height = maxY - minY;
  return {
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
    coverageRatio: clampNumber(width, 0, 2) * clampNumber(height, 0, 2) / 4,
    fullyVisible: minX >= -1 && maxX <= 1 && minY >= -1 && maxY <= 1,
    height,
    maxX,
    maxY,
    minX,
    minY,
    safeMargin: Math.min(1 + minX, 1 - maxX, 1 + minY, 1 - maxY),
    width,
  };
}

/**
 * 合并一组家具的投影外框。与单件覆盖率不同，这个值描述“生活区”整体在画面中的
 * 占比，可避免大房间默认机位为了展示整间空房而把家具压缩成远处的小点。
 */
export function furnitureGroupViewportProjection(
  camera: UserCamera,
  furniture: FurniturePoint[],
): FurnitureViewportProjection | null {
  if (furniture.length === 0) {
    return null;
  }
  const projections = furniture.map((item) =>
    furnitureViewportProjection(camera, item),
  );
  if (projections.some((projection) => projection === null)) {
    return null;
  }
  const resolved = projections as FurnitureViewportProjection[];
  const minX = Math.min(...resolved.map((projection) => projection.minX));
  const maxX = Math.max(...resolved.map((projection) => projection.maxX));
  const minY = Math.min(...resolved.map((projection) => projection.minY));
  const maxY = Math.max(...resolved.map((projection) => projection.maxY));
  const width = maxX - minX;
  const height = maxY - minY;
  return {
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
    coverageRatio: clampNumber(width, 0, 2) * clampNumber(height, 0, 2) / 4,
    fullyVisible: minX >= -1 && maxX <= 1 && minY >= -1 && maxY <= 1,
    height,
    maxX,
    maxY,
    minX,
    minY,
    safeMargin: Math.min(1 + minX, 1 - maxX, 1 + minY, 1 - maxY),
    width,
  };
}

function pointAtRatio(eye: Point2D, target: Point2D, ratio: number): Point2D {
  return {
    x: eye.x + (target.x - eye.x) * ratio,
    y: eye.y + (target.y - eye.y) * ratio,
  };
}

function furnitureAllowsSightline(item: FurniturePoint): boolean {
  return /淋浴|玻璃隔断|玻璃门/.test(item.name ?? "");
}

function bathroomFixtureKind(
  item: FurniturePoint,
): BathroomFixtureKind | null {
  const name = item.name ?? "";
  if (/马桶|坐便/.test(name)) {
    return "toilet";
  }
  if (/洗手台|浴室柜|洗脸盆|洗面盆/.test(name)) {
    return "basin";
  }
  if (/淋浴|浴缸/.test(name)) {
    return "shower";
  }
  return null;
}

function normalizeAngleRad(angle: number): number {
  let normalized = angle;
  while (normalized > Math.PI) {
    normalized -= Math.PI * 2;
  }
  while (normalized < -Math.PI) {
    normalized += Math.PI * 2;
  }
  return normalized;
}

export function footprintFitsHorizontalFov(
  camera: UserCamera,
  item: FurniturePoint,
): boolean {
  const direction = Math.atan2(
    camera.targetYMm - camera.eyeYMm,
    camera.targetXMm - camera.eyeXMm,
  );
  const halfFovRad = (camera.fovHorizontalDeg * Math.PI) / 360;
  return furnitureFootprint(item).every((corner) => {
    const angle = Math.atan2(
      corner.y - camera.eyeYMm,
      corner.x - camera.eyeXMm,
    );
    return Math.abs(normalizeAngleRad(angle - direction)) <= halfFovRad;
  });
}

/**
 * 设施的完整占地轮廓必须落入水平视场，中心视线必须留在房内且不穿过高柜或
 * 结构障碍。透明淋浴玻璃不作为遮挡物，但仍会限制眼位不能落入其占地范围。
 */
export function isFurnitureVisibleFromCamera(
  camera: UserCamera,
  item: FurniturePoint,
  roomPolygon: Point2D[],
  furniture: FurniturePoint[] = [],
  obstacles: CameraObstacle[] = [],
): boolean {
  const eye = { x: camera.eyeXMm, y: camera.eyeYMm };
  const target = { x: item.xMm, y: item.yMm };
  const projection = furnitureViewportProjection(camera, item);
  const eyeHeightMm = userCameraEyeHeightMm(camera);
  const targetHeightMm = userCameraTargetHeightMm(camera);
  if (
    !projection?.fullyVisible
    || !pointInPolygon(target, roomPolygon)
    || !sightlineStaysInsidePolygon(eye, target, roomPolygon)
  ) {
    return false;
  }

  for (const blocker of furniture) {
    if (
      blocker === item
      || furnitureAllowsSightline(blocker)
      || furnitureTop(blocker) < Math.min(eyeHeightMm, targetHeightMm)
      || furnitureBottom(blocker) > Math.max(eyeHeightMm, targetHeightMm)
    ) {
      continue;
    }
    if (!sightlineAvoidsPolygon(
      eye,
      target,
      furnitureFootprint(blocker),
      false,
      { eyeHeightMm, targetHeightMm, bottomMm: furnitureBottom(blocker), topMm: furnitureTop(blocker) },
    )) {
      return false;
    }
  }

  return obstacles.every(
    (obstacle) => obstacle.points.length < 3
      || obstacle.bottomMm >= eyeHeightMm
      || obstacle.topMm <= targetHeightMm
      || sightlineAvoidsPolygon(eye, target, obstacle.points, false,
        { eyeHeightMm, targetHeightMm, bottomMm: obstacle.bottomMm, topMm: obstacle.topMm }),
  );
}

export function visibleBathroomFixtureKinds(
  camera: UserCamera,
  roomPolygon: Point2D[],
  furniture: FurniturePoint[],
  obstacles: CameraObstacle[] = [],
): BathroomFixtureKind[] {
  const visible = new Set<BathroomFixtureKind>();
  for (const item of furniture) {
    const kind = bathroomFixtureKind(item);
    if (
      kind
      && isFurnitureVisibleFromCamera(
        camera,
        item,
        roomPolygon,
        furniture,
        obstacles,
      )
    ) {
      visible.add(kind);
    }
  }
  return (["toilet", "basin", "shower"] as BathroomFixtureKind[])
    .filter((kind) => visible.has(kind));
}

export function sightlineStaysInsidePolygon(
  eye: Point2D,
  target: Point2D,
  polygon: Point2D[],
): boolean {
  const distance = Math.hypot(target.x - eye.x, target.y - eye.y);
  const sampleCount = Math.max(1, Math.ceil(distance / SIGHTLINE_SAMPLE_STEP_MM));
  for (let index = 0; index <= sampleCount; index += 1) {
    if (!pointInPolygon(pointAtRatio(eye, target, index / sampleCount), polygon)) {
      return false;
    }
  }
  return true;
}

function sightlineAvoidsPolygon(
  eye: Point2D,
  target: Point2D,
  polygon: Point2D[],
  allowTargetInside: boolean,
  heightBand?: { eyeHeightMm: number; targetHeightMm: number; bottomMm: number; topMm: number },
): boolean {
  const targetInside = allowTargetInside && pointPolygonClearance(target, polygon) <= 1;
  const distance = Math.hypot(target.x - eye.x, target.y - eye.y);
  const sampleCount = Math.max(1, Math.ceil(distance / SIGHTLINE_SAMPLE_STEP_MM));
  const lastSample = Math.max(0, Math.floor(sampleCount * 0.95));
  for (let index = 1; index <= lastSample; index += 1) {
    const ratio = index / sampleCount;
    if (heightBand) {
      const height = heightBand.eyeHeightMm
        + (heightBand.targetHeightMm - heightBand.eyeHeightMm) * ratio;
      if (height <= heightBand.bottomMm || height >= heightBand.topMm) {
        continue;
      }
    }
    if (
      pointPolygonClearance(pointAtRatio(eye, target, ratio), polygon)
        < SIGHTLINE_OBSTACLE_CLEARANCE_MM
      && !(targetInside && ratio >= 0.7)
    ) {
      return false;
    }
  }
  return true;
}

export function isUserCameraSafe(
  camera: UserCamera,
  roomPolygon: Point2D[],
  furniture: FurniturePoint[] = [],
  obstacles: CameraObstacle[] = [],
  minSeparationMm = 300,
): boolean {
  const eyeHeightMm = camera.eyeHeightMm ?? DEFAULT_USER_CAMERA_EYE_HEIGHT_MM;
  const targetHeightMm = camera.targetHeightMm ?? DEFAULT_USER_CAMERA_TARGET_HEIGHT_MM;
  const coordinates = [
    camera.eyeXMm,
    camera.eyeYMm,
    eyeHeightMm,
    camera.fovHorizontalDeg,
    camera.targetXMm,
    camera.targetYMm,
    targetHeightMm,
  ];
  if (
    !coordinates.every(Number.isFinite)
    || camera.fovHorizontalDeg < MIN_USER_CAMERA_FOV_HORIZONTAL_DEG
    || camera.fovHorizontalDeg > MAX_USER_CAMERA_FOV_HORIZONTAL_DEG
    || eyeHeightMm < MIN_USER_CAMERA_EYE_HEIGHT_MM
    || eyeHeightMm > MAX_USER_CAMERA_EYE_HEIGHT_MM
    || targetHeightMm < MIN_USER_CAMERA_TARGET_HEIGHT_MM
    || targetHeightMm > MAX_USER_CAMERA_TARGET_HEIGHT_MM
    || Math.abs(userCameraPitchDeg(camera)) > MAX_USER_CAMERA_ABS_PITCH_DEG
    || roomPolygon.length < 3
  ) {
    return false;
  }
  const eye = { x: camera.eyeXMm, y: camera.eyeYMm };
  const target = { x: camera.targetXMm, y: camera.targetYMm };
  if (
    !pointInPolygon(eye, roomPolygon)
    || !pointInPolygon(target, roomPolygon)
    || Math.hypot(eye.x - target.x, eye.y - target.y) < minSeparationMm
    || !sightlineStaysInsidePolygon(eye, target, roomPolygon)
  ) {
    return false;
  }
  const occupied = [
    ...furniture.filter((item) => furnitureBottom(item) < eyeHeightMm
      && furnitureTop(item) > 0).map(furnitureFootprint),
    ...obstacles
      .filter(
        (item) => item.points.length >= 3
          && item.bottomMm < eyeHeightMm
          && item.topMm > 0,
      )
      .map((item) => item.points),
  ];
  if (
    occupied.some(
      (polygon) => pointPolygonClearance(eye, polygon) < MIN_FURNITURE_CLEARANCE_MM,
    )
  ) {
    return false;
  }
  for (const item of furniture) {
    if (
      furnitureTop(item) >= Math.min(eyeHeightMm, targetHeightMm)
      && furnitureBottom(item) <= Math.max(eyeHeightMm, targetHeightMm)
      && !furnitureAllowsSightline(item)
      && !sightlineAvoidsPolygon(eye, target, furnitureFootprint(item), true,
        { eyeHeightMm, targetHeightMm, bottomMm: furnitureBottom(item), topMm: furnitureTop(item) })
    ) {
      return false;
    }
  }
  return obstacles.every(
    (item) => item.points.length < 3
      || item.bottomMm >= eyeHeightMm
      || item.topMm <= targetHeightMm
      || sightlineAvoidsPolygon(eye, target, item.points, false,
        { eyeHeightMm, targetHeightMm, bottomMm: item.bottomMm, topMm: item.topMm }),
  );
}

function navigationGrid(polygon: Point2D[]): Point2D[] {
  const xs = polygon.map((point) => point.x);
  const ys = polygon.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  // 中心点用于狭小空间兜底；靠墙点更接近真实站位并能容纳完整主体。
  const ratios = [0.5, 0.25, 0.75, 0.12, 0.88];
  const points: Point2D[] = [];
  for (const yRatio of ratios) {
    for (const xRatio of ratios) {
      const point = {
        x: minX + (maxX - minX) * xRatio,
        y: minY + (maxY - minY) * yRatio,
      };
      if (pointInPolygon(point, polygon)) {
        points.push(point);
      }
    }
  }
  return points;
}

/** 普通网格无解时沿房间/障碍边界补站位；限制数量，避免移动端展开全量密网格。 */
function fallbackNavigationPoints(
  polygon: Point2D[],
  furniture: FurniturePoint[],
  obstacles: CameraObstacle[],
): Point2D[] {
  const occupied = [
    ...furniture.filter((item) => furnitureBottom(item) < MIN_USER_CAMERA_EYE_HEIGHT_MM
      && furnitureTop(item) > 0).map(furnitureFootprint),
    ...obstacles.filter((item) =>
      item.bottomMm < MIN_USER_CAMERA_EYE_HEIGHT_MM && item.topMm > 0,
    ).map((item) => item.points),
  ];
  const points: Point2D[] = [];
  const seen = new Set<string>();
  let attempts = 0;
  const append = (point: Point2D): void => {
    if (points.length >= 128 || attempts >= 2048) {
      return;
    }
    attempts += 1;
    if (!pointInPolygon(point, polygon)) {
      return;
    }
    const key = `${point.x.toFixed(1)}:${point.y.toFixed(1)}`;
    if (seen.has(key) || occupied.some((shape) =>
      pointPolygonClearance(point, shape) < MIN_FURNITURE_CLEARANCE_MM,
    )) {
      return;
    }
    seen.add(key);
    points.push(point);
  };
  for (const shape of [polygon, ...occupied]) {
    for (let index = 0;
      index < shape.length && points.length < 128 && attempts < 2048;
      index += 1) {
      const start = shape[index];
      const end = shape[(index + 1) % shape.length];
      const length = Math.hypot(end.x - start.x, end.y - start.y);
      if (length < 1) {
        continue;
      }
      const normal = { x: -(end.y - start.y) / length, y: (end.x - start.x) / length };
      for (const ratio of [0.5, 0.25, 0.75]) {
        const anchor = pointAtRatio(start, end, ratio);
        for (const offset of [200, 300]) {
          for (const sign of [-1, 1]) {
            append({ x: anchor.x + normal.x * offset * sign,
              y: anchor.y + normal.y * offset * sign });
          }
        }
      }
    }
  }
  return points;
}

/**
 * 单空间俯瞰专用内点网格。它只负责浏览构图，不参与用户出图机位的安全校验；
 * 使用比导航起点更密的采样，保证 L/U 形等凹空间也能找到稳定的房内视觉中心。
 */
function roomOverviewInteriorPoints(polygon: Point2D[]): Point2D[] {
  const xs = polygon.map((point) => point.x);
  const ys = polygon.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const points: Point2D[] = [];

  for (let yIndex = 1; yIndex < ROOM_OVERVIEW_GRID_DIVISIONS; yIndex += 1) {
    for (let xIndex = 1; xIndex < ROOM_OVERVIEW_GRID_DIVISIONS; xIndex += 1) {
      const point = {
        x: minX + ((maxX - minX) * xIndex) / ROOM_OVERVIEW_GRID_DIVISIONS,
        y: minY + ((maxY - minY) * yIndex) / ROOM_OVERVIEW_GRID_DIVISIONS,
      };
      if (pointInPolygon(point, polygon)) {
        points.push(point);
      }
    }
  }
  return points;
}

/**
 * 生成只用于浏览的单空间透视俯瞰机位。
 *
 * 相机高度按空间包围半径与 FOV 动态计算，避免固定高度在大客厅里框不全、在小卫生间
 * 里又显得过远。平面眼位放在远离主家具的一侧，近墙位于镜头后方，减少遮挡。
 * 此机位不是 UserCamera，不能写入缓存或提交到后端 room_cameras。
 */
export function roomOverviewCamera(
  polygon: Point2D[],
  furniture: FurniturePoint[] = [],
): OverviewCamera | null {
  if (polygon.length < 3) {
    return null;
  }
  const interior = roomOverviewInteriorPoints(polygon);
  if (interior.length === 0) {
    return null;
  }

  const xs = polygon.map((point) => point.x);
  const ys = polygon.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const boundsCenter = {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
  };
  const target = interior.reduce((best, point) =>
    Math.hypot(point.x - boundsCenter.x, point.y - boundsCenter.y)
      < Math.hypot(best.x - boundsCenter.x, best.y - boundsCenter.y)
      ? point
      : best,
  );

  const dominantFurniture = furniture
    .filter((item) =>
      Number.isFinite(item.xMm)
      && Number.isFinite(item.yMm)
      && Number.isFinite(item.areaMm2),
    )
    .reduce<FurniturePoint | null>(
      (best, item) => !best || item.areaMm2 > best.areaMm2 ? item : best,
      null,
    );
  const reference = dominantFurniture
    ? { x: dominantFurniture.xMm, y: dominantFurniture.yMm }
    : target;
  const minimumDimension = Math.min(maxX - minX, maxY - minY);
  const preferredInset = clampNumber(minimumDimension * 0.08, 180, 450);
  const insetCandidates = interior.filter((point) =>
    pointToPolygonBoundaryDistance(point, polygon) >= preferredInset,
  );
  const eyeCandidates = insetCandidates.length > 0 ? insetCandidates : interior;
  const eye = eyeCandidates.reduce((best, point) => {
    const score = Math.hypot(point.x - reference.x, point.y - reference.y)
      + Math.hypot(point.x - target.x, point.y - target.y) * 0.25;
    const bestScore = Math.hypot(best.x - reference.x, best.y - reference.y)
      + Math.hypot(best.x - target.x, best.y - target.y) * 0.25;
    return score > bestScore ? point : best;
  });

  const roomRadiusMm = Math.max(
    500,
    ...polygon.map((point) => Math.hypot(point.x - target.x, point.y - target.y)),
  );
  const halfFovRad = (ROOM_OVERVIEW_FOV_DEG * Math.PI) / 360;
  const requiredSlantDistanceMm =
    (roomRadiusMm / Math.sin(halfFovRad)) * ROOM_OVERVIEW_FIT_MARGIN;
  const horizontalDistanceMm = Math.hypot(eye.x - target.x, eye.y - target.y);
  const minimumVerticalDistanceMm = roomRadiusMm * 1.15;
  const verticalDistanceMm = Math.sqrt(Math.max(
    requiredSlantDistanceMm ** 2 - horizontalDistanceMm ** 2,
    minimumVerticalDistanceMm ** 2,
  ));
  const tallestFurnitureMm = furniture.reduce(
    (height, item) => Math.max(height, furnitureTop(item)),
    0,
  );
  const targetHeightMm = Math.round(
    clampNumber(550 + tallestFurnitureMm * 0.1, 600, 900) / 10,
  ) * 10;
  const eyeHeightMm = Math.round(clampNumber(
    targetHeightMm + verticalDistanceMm,
    ROOM_OVERVIEW_MIN_EYE_HEIGHT_MM,
    ROOM_OVERVIEW_MAX_EYE_HEIGHT_MM,
  ) / 10) * 10;

  return {
    eyeXMm: Math.round(eye.x),
    eyeYMm: Math.round(eye.y),
    eyeHeightMm,
    targetXMm: Math.round(target.x),
    targetYMm: Math.round(target.y),
    targetHeightMm,
    fovDeg: ROOM_OVERVIEW_FOV_DEG,
  };
}

function furnitureFocusPoint(
  furniture: FurniturePoint[],
  polygon: Point2D[],
): Point2D | null {
  const centers = furniture.filter((item) =>
    Number.isFinite(item.xMm) && Number.isFinite(item.yMm),
  );
  if (centers.length === 0) {
    return null;
  }
  const focus = {
    x: centers.reduce((sum, item) => sum + item.xMm, 0) / centers.length,
    y: centers.reduce((sum, item) => sum + item.yMm, 0) / centers.length,
  };
  return pointInPolygon(focus, polygon) ? focus : null;
}

function visibleFurnitureCount(
  camera: UserCamera,
  polygon: Point2D[],
  targets: FurniturePoint[],
  blockers: FurniturePoint[],
  obstacles: CameraObstacle[],
): number {
  return targets.filter((item) =>
    isFurnitureVisibleFromCamera(
      camera,
      item,
      polygon,
      blockers,
      obstacles,
    ),
  ).length;
}

/** 默认渲染构图：主要家具权重（床/沙发/餐桌/电视优先于小件）。 */
export function furnitureRenderWeight(item: FurniturePoint): number {
  // 厨房的拍摄主体是操作区域，避免冰箱/高柜仅凭体积主导构图。
  if (/橱柜|地柜|操作台|料理台|灶台|水槽|洗菜盆|kitchen.*cabinet|worktop|sink/i.test(item.name ?? "")) {
    return 100;
  }
  const raw = (item.name ?? "").trim();
  const lower = raw.toLowerCase().replace(/\s+/g, " ");
  // 先排除易被子串误伤的小件，再做精确/词边界匹配。
  if (
    /床头柜|床头桌|床边柜|床尾凳|床垫/.test(raw)
    || /\bbedside\b|\bheadboard\b|\bnightstand\b/.test(lower)
  ) {
    return Math.min(40, Math.sqrt(Math.max(item.areaMm2, 0)) / 80);
  }
  if (/电视柜|电视墙|电视架|电视桌/.test(raw) || /\btv\s*(cabinet|stand|console)\b/.test(lower)) {
    return Math.min(40, Math.sqrt(Math.max(item.areaMm2, 0)) / 80);
  }
  if (/餐椅|dining\s*chair/.test(lower) || /餐椅/.test(raw)) {
    return Math.min(40, Math.sqrt(Math.max(item.areaMm2, 0)) / 80);
  }

  const exactWeight: Record<string, number> = {
    床: 100,
    双人床: 100,
    单人床: 100,
    榻榻米床: 100,
    bed: 100,
    沙发: 100,
    三人沙发: 100,
    双人沙发: 100,
    转角沙发: 100,
    sofa: 100,
    餐桌: 90,
    "dining table": 90,
    电视: 70,
    电视机: 70,
    tv: 70,
    television: 70,
  };
  if (exactWeight[raw] !== undefined) {
    return exactWeight[raw];
  }
  if (exactWeight[lower] !== undefined) {
    return exactWeight[lower];
  }
  if (/\bbeds?\b/.test(lower)) {
    return 100;
  }
  if (/\bsofas?\b/.test(lower)) {
    return 100;
  }
  if (/\bdining\s+tables?\b/.test(lower)) {
    return 90;
  }
  if (/\btvs?\b|\btelevisions?\b/.test(lower)) {
    return 70;
  }
  // 中文：整词结尾匹配，避免「床头柜」一类
  if (/(^|[^柜桌垫凳])床$/.test(raw) || raw === "床") {
    return 100;
  }
  if (/沙发$/.test(raw)) {
    return 100;
  }
  if (/餐桌$/.test(raw)) {
    return 90;
  }
  if (/^电视$|电视机$/.test(raw)) {
    return 70;
  }
  return Math.min(40, Math.sqrt(Math.max(item.areaMm2, 0)) / 80);
}

function furnitureFrontDirection(item: FurniturePoint): Point2D {
  const theta = ((item.frontDeg ?? 0) * Math.PI) / 180;
  return { x: Math.cos(theta), y: Math.sin(theta) };
}

/**
 * 相机是否从家具正面方向观察。
 * orientation/frontDeg 为家具向外正面法向，故用「家具中心 → 相机」与法向点乘。
 */
export function frontFacingBonus(camera: UserCamera, item: FurniturePoint): number {
  const viewX = camera.eyeXMm - item.xMm;
  const viewY = camera.eyeYMm - item.yMm;
  const viewLen = Math.hypot(viewX, viewY);
  if (viewLen < 1) {
    return 0;
  }
  const front = furnitureFrontDirection(item);
  const alignment = (viewX / viewLen) * front.x + (viewY / viewLen) * front.y;
  if (alignment > 0.35) {
    return 1 + alignment * 0.5;
  }
  if (alignment > -0.15) {
    return 0.2;
  }
  return -1.5;
}

function cameraTieBreak(camera: UserCamera): number {
  return (
    camera.eyeXMm * 1e-6
    + camera.eyeYMm * 1e-9
    + userCameraEyeHeightMm(camera) * 1e-10
    + camera.targetXMm * 1e-12
    + camera.targetYMm * 1e-15
    + userCameraTargetHeightMm(camera) * 1e-16
    + camera.fovHorizontalDeg * 1e-18
  );
}

function compositionFurniture(furniture: FurniturePoint[]): FurniturePoint[] {
  const primary = furniture.filter((item) => furnitureRenderWeight(item) >= 70);
  if (primary.length === 0) return furniture;
  const dominant = Math.max(...primary.map(furnitureRenderWeight));
  return primary.filter((item) => furnitureRenderWeight(item) === dominant);
}

/** 主家具及其附近配套件共同组成默认镜头需要强调的生活区。 */
function framingFurniture(furniture: FurniturePoint[]): FurniturePoint[] {
  const primary = furniture.filter((item) => furnitureRenderWeight(item) >= 70);
  if (primary.length === 0) {
    return furniture;
  }
  const dominantWeight = Math.max(...primary.map(furnitureRenderWeight));
  const anchors = primary.filter((item) =>
    furnitureRenderWeight(item) === dominantWeight,
  );
  return furniture.filter((item) =>
    anchors.includes(item)
    // 高柜属于环境或遮挡物；距离床近，并不表示必须与床同时完整入镜。
    // 没有床/沙发等主家具的空间仍由上面的回退把柜体本身作为主体。
    || (furnitureTop(item) < MIN_USER_CAMERA_EYE_HEIGHT_MM && anchors.some((anchor) =>
      Math.hypot(item.xMm - anchor.xMm, item.yMm - anchor.yMm)
        <= DEFAULT_RENDER_CLUSTER_RADIUS_MM,
    )),
  );
}

function furnitureBoundsFocusPoint(
  furniture: FurniturePoint[],
  polygon: Point2D[],
): Point2D | null {
  const corners = furniture.flatMap(furnitureFootprint);
  if (corners.length === 0) {
    return null;
  }
  const focus = {
    x: (Math.min(...corners.map((point) => point.x))
      + Math.max(...corners.map((point) => point.x))) / 2,
    y: (Math.min(...corners.map((point) => point.y))
      + Math.max(...corners.map((point) => point.y))) / 2,
  };
  return pointInPolygon(focus, polygon)
    ? focus
    : furnitureFocusPoint(furniture, polygon);
}

function preferredFramingDistanceMm(furniture: FurniturePoint[]): number {
  const corners = furniture.flatMap(furnitureFootprint);
  if (corners.length === 0) {
    return 2800;
  }
  const width = Math.max(...corners.map((point) => point.x))
    - Math.min(...corners.map((point) => point.x));
  const depth = Math.max(...corners.map((point) => point.y))
    - Math.min(...corners.map((point) => point.y));
  // 生活区越大，机位相应后退；上下限保持家具突出且不过度裁切。
  return clampNumber(Math.max(width, depth) * 1.1, 2400, 4200);
}

function preferredCameraHeights(
  furniture: FurniturePoint[],
  horizontalDistanceMm: number,
): { eyeHeightMm: number; targetHeightMm: number } {
  const subjects = compositionFurniture(furniture);
  let weightTotal = 0;
  let weightedTopMm = 0;
  for (const item of subjects) {
    const weight = Math.max(1, furnitureRenderWeight(item));
    weightTotal += weight;
    weightedTopMm += Math.max(100, furnitureTop(item)) * weight;
  }
  const subjectTopMm = weightTotal > 0 ? weightedTopMm / weightTotal : 1000;
  const preferredTargetMm = clampNumber(450 + subjectTopMm * 0.55, 700, 1250);
  const eyeHeightMm = clampNumber(
    preferredTargetMm + 400,
    MIN_USER_CAMERA_EYE_HEIGHT_MM,
    1550,
  );
  const maximumDropMm = Math.tan(
    (DEFAULT_RENDER_MAX_DOWNWARD_PITCH_DEG * Math.PI) / 180,
  ) * horizontalDistanceMm;
  // 小房间抬高注视点，避免固定 600mm 高差造成 20°–30° 的强俯拍。
  const targetHeightMm = Math.max(preferredTargetMm, eyeHeightMm - maximumDropMm);
  return {
    eyeHeightMm: Math.round(eyeHeightMm / 10) * 10,
    targetHeightMm: Math.round(clampNumber(
      targetHeightMm,
      MIN_USER_CAMERA_TARGET_HEIGHT_MM,
      MAX_USER_CAMERA_TARGET_HEIGHT_MM,
    ) / 10) * 10,
  };
}

function enumerateSafeCameraCandidates(
  polygon: Point2D[],
  furniture: FurniturePoint[],
  obstacles: CameraObstacle[],
  minSeparationMm: number,
  extraTargets: Point2D[] = [],
  visibleFurniture: FurniturePoint[] = furniture,
): UserCamera[] {
  const points = navigationGrid(polygon);
  const bathroomFixtures = visibleFurniture.filter((item) =>
    bathroomFixtureKind(item) !== null,
  );
  const focusFurniture = bathroomFixtures.length > 0
    ? bathroomFixtures
    : visibleFurniture;
  const furnitureFocus = furnitureFocusPoint(focusFurniture, polygon);
  const targets = [
    ...(furnitureFocus ? [furnitureFocus] : []),
    ...extraTargets,
    ...points,
  ];
  const candidates: UserCamera[] = [];
  for (const target of targets) {
    const eyes = [...points].sort((left, right) =>
      Math.hypot(right.x - target.x, right.y - target.y)
      - Math.hypot(left.x - target.x, left.y - target.y),
    );
    for (const eye of eyes) {
      const distance = Math.hypot(eye.x - target.x, eye.y - target.y);
      const heights = preferredCameraHeights(visibleFurniture, distance);
      for (const fovHorizontalDeg of [
        DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG,
        DEFAULT_RENDER_WIDE_FOV_HORIZONTAL_DEG,
      ]) {
        const camera = {
          eyeXMm: eye.x,
          eyeYMm: eye.y,
          eyeHeightMm: heights.eyeHeightMm,
          fovHorizontalDeg,
          targetXMm: target.x,
          targetYMm: target.y,
          targetHeightMm: heights.targetHeightMm,
        };
        if (isUserCameraSafe(camera, polygon, furniture, obstacles, minSeparationMm)) {
          candidates.push(camera);
        }
      }
    }
  }
  if (candidates.length === 0) {
    const fallbackEyes = fallbackNavigationPoints(polygon, furniture, obstacles);
    const fallbackTargets = [...targets, ...fallbackEyes].slice(0, 32);
    for (const target of fallbackTargets) {
      for (const eye of fallbackEyes) {
        const distance = Math.hypot(eye.x - target.x, eye.y - target.y);
        const heights = preferredCameraHeights(visibleFurniture, distance);
        for (const fovHorizontalDeg of [
          DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG, DEFAULT_RENDER_WIDE_FOV_HORIZONTAL_DEG,
        ]) {
          const camera = { eyeXMm: eye.x, eyeYMm: eye.y, ...heights,
            targetXMm: target.x, targetYMm: target.y, fovHorizontalDeg };
          // 兜底遵循正式提交的 300mm 下限，仍执行完整家具、结构和视线校验。
          if (isUserCameraSafe(camera, polygon, furniture, obstacles, 300)) {
            candidates.push(camera);
            if (candidates.length >= 256) {
              return candidates;
            }
          }
        }
      }
    }
  }
  return candidates;
}

/**
 * 导航网格保证安全性，默认渲染再沿每条安全视线补充推近/拉远候选。
 * 这样 8–10 米的大空间不会因为网格点稀疏，只剩“从房间另一端看家具”的远景。
 */
function expandDefaultRenderCameraCandidates(
  candidates: UserCamera[],
  polygon: Point2D[],
  furniture: FurniturePoint[],
  obstacles: CameraObstacle[],
  minSeparationMm: number,
  visibleFurniture: FurniturePoint[] = furniture,
): UserCamera[] {
  const subjects = framingFurniture(visibleFurniture);
  if (subjects.length === 0) {
    return candidates;
  }
  const preferredDistanceMm = preferredFramingDistanceMm(subjects);
  const distances = [
    preferredDistanceMm * 0.82,
    preferredDistanceMm,
    preferredDistanceMm * 1.18,
  ].map((distance) => Math.round(clampNumber(distance, 1800, 4800) / 10) * 10);
  const expanded: UserCamera[] = [];
  const seen = new Set<string>();
  const append = (camera: UserCamera): void => {
    const key = [
      camera.eyeXMm,
      camera.eyeYMm,
      userCameraEyeHeightMm(camera),
      camera.targetXMm,
      camera.targetYMm,
      userCameraTargetHeightMm(camera),
      camera.fovHorizontalDeg,
    ].map((value) => Math.round(value * 10) / 10).join(":");
    if (!seen.has(key)) {
      seen.add(key);
      expanded.push(camera);
    }
  };

  // 凹形大房间的轴对齐网格可能完全错过家具正前方的通道。按主体朝向直接补站位，
  // 再做同一套完整碰撞校验，不能只沿“网格点到主体”的斜线推近。
  const focus = furnitureBoundsFocusPoint(subjects, polygon);
  if (focus) {
    for (const anchor of compositionFurniture(visibleFurniture)) {
      for (const offsetDeg of [-35, -20, 0, 20, 35]) {
        const angle = ((anchor.frontDeg ?? 0) + offsetDeg) * Math.PI / 180;
        for (const distance of distances) {
          for (const fovHorizontalDeg of [DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG,
            DEFAULT_RENDER_WIDE_FOV_HORIZONTAL_DEG]) {
            const candidate = {
              eyeXMm: focus.x + Math.cos(angle) * distance,
              eyeYMm: focus.y + Math.sin(angle) * distance,
              targetXMm: focus.x,
              targetYMm: focus.y,
              ...preferredCameraHeights(visibleFurniture, distance),
              fovHorizontalDeg,
            };
            if (isUserCameraSafe(candidate, polygon, furniture, obstacles, minSeparationMm)) {
              append(candidate);
            }
          }
        }
      }
    }
  }

  for (const camera of candidates) {
    append(camera);
    const deltaX = camera.eyeXMm - camera.targetXMm;
    const deltaY = camera.eyeYMm - camera.targetYMm;
    const baseDistance = Math.hypot(deltaX, deltaY);
    if (baseDistance < 1) {
      continue;
    }
    for (const distance of distances) {
      const heights = preferredCameraHeights(visibleFurniture, distance);
      const candidate = {
        ...camera,
        eyeXMm: camera.targetXMm + (deltaX / baseDistance) * distance,
        eyeYMm: camera.targetYMm + (deltaY / baseDistance) * distance,
        eyeHeightMm: heights.eyeHeightMm,
        targetHeightMm: heights.targetHeightMm,
      };
      if (isUserCameraSafe(
        candidate,
        polygon,
        furniture,
        obstacles,
        minSeparationMm,
      )) {
        append(candidate);
      }
    }
  }
  return expanded;
}

function scoreBathroomRenderCamera(
  camera: UserCamera,
  polygon: Point2D[],
  furniture: FurniturePoint[],
  obstacles: CameraObstacle[],
  bathroomFixtures: FurniturePoint[],
): number {
  const visibleKinds = visibleBathroomFixtureKinds(
    camera,
    polygon,
    furniture,
    obstacles,
  ).length;
  const visibleFixtures = visibleFurnitureCount(
    camera,
    polygon,
    bathroomFixtures,
    furniture,
    obstacles,
  );
  const distance = Math.hypot(
    camera.eyeXMm - camera.targetXMm,
    camera.eyeYMm - camera.targetYMm,
  );
  let compositionScore = 0;
  for (const item of bathroomFixtures) {
    const projection = furnitureViewportProjection(camera, item);
    if (!projection?.fullyVisible) {
      compositionScore -= 80_000;
      continue;
    }
    const centerDistance = Math.hypot(projection.centerX, projection.centerY);
    compositionScore += Math.max(0, 1 - centerDistance / 0.9) * 30_000;
    compositionScore += clampNumber((projection.safeMargin - 0.04) / 0.2, 0, 1) * 25_000;
  }
  return (
    visibleKinds * 1_000_000
    + visibleFixtures * 10_000
    + compositionScore
    + distance
    - (camera.fovHorizontalDeg - DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG) * 2_000
    - Math.abs(userCameraPitchDeg(camera)) * 1_000
    + cameraTieBreak(camera)
  );
}

function scoreDefaultRenderCamera(
  camera: UserCamera,
  polygon: Point2D[],
  furniture: FurniturePoint[],
  obstacles: CameraObstacle[],
): number {
  let score = camera.fovHorizontalDeg === DEFAULT_USER_CAMERA_FOV_HORIZONTAL_DEG
    ? 100_000
    : camera.fovHorizontalDeg === DEFAULT_RENDER_WIDE_FOV_HORIZONTAL_DEG
      ? 40_000
      : 0;
  const framingSubjects = framingFurniture(furniture);
  const groupProjection = furnitureGroupViewportProjection(camera, framingSubjects);
  if (groupProjection) {
    if (groupProjection.fullyVisible) {
      const centerDistance = Math.hypot(
        groupProjection.centerX,
        groupProjection.centerY,
      );
      score += Math.max(0, 1 - centerDistance / 0.75) * 700_000;
      score += clampNumber(
        (groupProjection.safeMargin - 0.04) / 0.12,
        0,
        1,
      ) * 450_000;
      score += Math.max(
        0,
        1 - Math.abs(
          groupProjection.coverageRatio - DEFAULT_RENDER_IDEAL_GROUP_COVERAGE_RATIO,
        ) / 0.22,
      ) * 2_200_000;
      if (groupProjection.coverageRatio < DEFAULT_RENDER_MIN_GROUP_COVERAGE_RATIO) {
        score -= (
          (DEFAULT_RENDER_MIN_GROUP_COVERAGE_RATIO - groupProjection.coverageRatio)
          / DEFAULT_RENDER_MIN_GROUP_COVERAGE_RATIO
        ) * 2_800_000;
      }
    } else {
      // 允许评分继续比较溢出程度，但默认镜头不能用裁切家具来换取虚假的“大占比”。
      score -= 2_000_000 + Math.max(0, -groupProjection.safeMargin) * 2_000_000;
    }
  } else if (framingSubjects.length > 0) {
    // 家具落到相机背后时投影为空；其优先级必须低于任何可比较的正向构图。
    score -= 4_000_000;
  }
  // 围绕主生活区构图；远处餐区、杂物不再迫使镜头后退以框住整间房。
  // 完整家具集合仍传给遮挡校验，不能因忽略远处构图而忽略实体遮挡。
  for (const item of framingSubjects) {
    const weight = furnitureRenderWeight(item);
    const projection = furnitureViewportProjection(camera, item);
    if (!projection) {
      score -= weight * 30_000;
      continue;
    }
    if (projection.fullyVisible) {
      score += weight * 12_000;
      const centerDistance = Math.hypot(projection.centerX, projection.centerY);
      score += Math.max(0, 1 - centerDistance / 0.9) * weight * 8_000;
      score += clampNumber(
        (projection.safeMargin - 0.05) / 0.2,
        0,
        1,
      ) * weight * 7_000;
      score += Math.max(
        0,
        1 - Math.abs(projection.coverageRatio - 0.22) / 0.22,
      ) * weight * 2_500;
    } else {
      score -= weight * 24_000;
    }
    if (isFurnitureVisibleFromCamera(
      camera,
      item,
      polygon,
      furniture,
      obstacles,
    )) {
      score += weight * 8_000;
      score += frontFacingBonus(camera, item) * weight * 12_000;
    }
  }
  const subjectFocus = furnitureBoundsFocusPoint(framingSubjects, polygon);
  if (subjectFocus) {
    const subjectDistance = Math.hypot(
      camera.eyeXMm - subjectFocus.x,
      camera.eyeYMm - subjectFocus.y,
    );
    const preferredDistance = preferredFramingDistanceMm(framingSubjects);
    score += Math.max(
      0,
      1 - Math.abs(subjectDistance - preferredDistance) / (preferredDistance * 0.7),
    ) * 650_000;
    if (subjectDistance > preferredDistance * 1.55) {
      score -= Math.min(
        (subjectDistance / preferredDistance - 1.55) * 1_500_000,
        1_500_000,
      );
    }
  } else {
    const distance = Math.hypot(
      camera.eyeXMm - camera.targetXMm,
      camera.eyeYMm - camera.targetYMm,
    );
    score += Math.max(0, 1 - Math.abs(distance - 2800) / 2000) * 90_000;
  }
  // 不再仅因靠近房间边界加分；由前景墙遮挡和主体构图决定站位。
  score -= Math.abs(userCameraPitchDeg(camera)) * 2_000;
  score += cameraTieBreak(camera);
  return score;
}

/** 主体表面可见比例。包围框进入画面不足以证明没有被墙或高柜遮挡。 */
export function subjectVisibilityRatio(
  camera: UserCamera, furniture: FurniturePoint[], obstacles: CameraObstacle[],
): number {
  const subjects = compositionFurniture(furniture);
  let total = 0;
  let visible = 0;
  const eye = { x: camera.eyeXMm, y: camera.eyeYMm };
  const yaw = Math.atan2(camera.targetYMm - eye.y, camera.targetXMm - eye.x);
  const pitch = userCameraPitchDeg(camera) * Math.PI / 180;
  const tanH = Math.tan(camera.fovHorizontalDeg * Math.PI / 360);
  for (const item of subjects) {
    const weight = Math.max(1, furnitureRenderWeight(item));
    const footprint = furnitureFootprint(item);
    const targets = [{ x: item.xMm, y: item.yMm }, ...footprint.map((p) => ({
      x: item.xMm + (p.x - item.xMm) * 0.8,
      y: item.yMm + (p.y - item.yMm) * 0.8,
    }))];
    const blockers = [...obstacles, ...furniture.filter((f) => f !== item && !furnitureAllowsSightline(f))
      .map(furnitureVolume)];
    for (const target of targets) {
      for (const ratio of [0.4, 0.85]) {
        total += weight;
        const height = furnitureBottom(item) + Math.max(100, item.heightMm ?? 900) * ratio;
        const along = (target.x - eye.x) * Math.cos(yaw) + (target.y - eye.y) * Math.sin(yaw);
        const side = -(target.x - eye.x) * Math.sin(yaw) + (target.y - eye.y) * Math.cos(yaw);
        const dz = height - userCameraEyeHeightMm(camera);
        const depth = along * Math.cos(pitch) + dz * Math.sin(pitch);
        const up = -along * Math.sin(pitch) + dz * Math.cos(pitch);
        const inFrame = depth > 1 && Math.abs(side) <= depth * tanH
          && Math.abs(up) <= depth * tanH / CAMERA_VIEWPORT_ASPECT_RATIO;
        if (inFrame && !blockers.some((o) =>
          segmentHitsVolume(eye, target, userCameraEyeHeightMm(camera), height, o))) visible += weight;
      }
    }
  }
  return total > 0 ? visible / total : 1;
}

function chooseUnobstructedDefault(
  candidates: UserCamera[], score: (camera: UserCamera) => number,
  furniture: FurniturePoint[], obstacles: CameraObstacle[],
): UserCamera | null {
  const ranked = candidates.map((camera) => ({ camera, score: score(camera) }))
    .sort((a, b) => b.score - a.score);
  // 保留各站位的最好构图，避免前几十名全是同一墙角的微小变体；精评有界。
  const positions = new Set<string>();
  const shortlist = ranked.filter(({ camera }, index) => {
    const key = `${camera.eyeXMm}:${camera.eyeYMm}`;
    const first = !positions.has(key);
    positions.add(key);
    return index < 48 || first;
  }).slice(0, 128);
  const evaluated = shortlist.map((entry) => {
    const occlusion = foregroundOcclusionCoverage(entry.camera, furniture, obstacles);
    const visible = subjectVisibilityRatio(entry.camera, furniture, obstacles);
    const cropped = framingFurniture(furniture).some((f) =>
      !furnitureViewportProjection(entry.camera, f)?.fullyVisible);
    const framing = defaultCameraFraming(entry.camera, furniture);
    return { ...entry, occlusion, visible, cropped, framing,
      acceptable: occlusion <= 0.08 && visible >= 0.85 && !cropped && framing.acceptable };
  });
  evaluated.sort((a, b) => Number(b.acceptable) - Number(a.acceptable)
    || (a.acceptable && b.acceptable ? b.score - a.score
      : (a.occlusion * 3 + (1 - a.visible) + Number(a.cropped) * 0.3 + a.framing.penalty)
        - (b.occlusion * 3 + (1 - b.visible) + Number(b.cropped) * 0.3 + b.framing.penalty))
    || b.score - a.score);
  return evaluated[0]?.camera ?? null;
}

/** 判断主体是否足够突出；仅“未裁切”不能把远景和偏在边缘的家具算作好构图。 */
export function defaultCameraFraming(camera: UserCamera, furniture: FurniturePoint[]): {
  acceptable: boolean; penalty: number; subjectWidthRatio: number; centerOffset: number;
} {
  // 主体及其配套家具共同取景，不能为了放大沙发把一旁单椅挤到画面边缘。
  const subjects = framingFurniture(furniture);
  if (subjects.length === 0) return { acceptable: true, penalty: 0, subjectWidthRatio: 0, centerOffset: 0 };
  const projection = furnitureGroupViewportProjection(camera, subjects);
  if (!projection) return { acceptable: false, penalty: 3, subjectWidthRatio: 0, centerOffset: 1 };
  const subjectWidthRatio = projection.width / 2;
  const centerOffset = Math.abs(projection.centerX);
  const penalty = Math.max(0, 0.6 - subjectWidthRatio) * 2
    + Math.max(0, centerOffset - 0.2)
    + Math.max(0, Math.abs(projection.centerY) - 0.45)
    + Math.max(0, 0.08 - projection.safeMargin) * 3
    + (projection.fullyVisible ? 0 : 0.5);
  return { acceptable: subjectWidthRatio >= 0.6 && centerOffset <= 0.2
    && Math.abs(projection.centerY) <= 0.45 && projection.safeMargin >= 0.08 && projection.fullyVisible,
  penalty, subjectWidthRatio, centerOffset };
}

export type CameraCompositionReason =
  | "subject_too_small"
  | "subject_off_center"
  | "subject_cropped"
  | "excessive_ceiling"
  | "excessive_floor"
  | "secondary_furniture_cropped"
  | "foreground_occlusion";

export type CameraCompositionAssessment = {
  acceptable: boolean;
  reasons: CameraCompositionReason[];
  framing: ReturnType<typeof defaultCameraFraming>;
  topSpaceRatio: number;
  floorSpaceRatio: number;
  secondaryCropRatio: number;
  foregroundCoverage: number;
};

/**
 * 用户机位的非阻断构图评价。安全性继续由 isUserCameraSafe 单独判断；这里仅提供
 * 可忽略的取景建议，不能阻止提交，也不能把用户主动裁切解释成结构漂移。
 */
export function cameraCompositionAssessment(
  camera: UserCamera,
  furniture: FurniturePoint[],
  obstacles: CameraObstacle[] = [],
): CameraCompositionAssessment {
  const subjects = framingFurniture(furniture);
  const framing = defaultCameraFraming(camera, furniture);
  const group = furnitureGroupViewportProjection(camera, subjects);
  const topSpaceRatio = group ? clampNumber((1 - group.maxY) / 2, 0, 1) : 1;
  const floorSpaceRatio = group ? clampNumber((group.minY + 1) / 2, 0, 1) : 1;
  const secondary = furniture.filter((item) =>
    !subjects.includes(item) && furnitureRenderWeight(item) >= 40,
  );
  const croppedSecondary = secondary.filter((item) => {
    const projection = furnitureViewportProjection(camera, item);
    return Boolean(
      projection
      && projection.maxX > -1
      && projection.minX < 1
      && projection.maxY > -1
      && projection.minY < 1
      && !projection.fullyVisible,
    );
  });
  const secondaryCropRatio = secondary.length > 0
    ? croppedSecondary.length / secondary.length
    : 0;
  const foregroundCoverage = foregroundOcclusionCoverage(
    camera,
    furniture,
    obstacles,
  );
  const reasons: CameraCompositionReason[] = [];
  if (framing.subjectWidthRatio < 0.6) reasons.push("subject_too_small");
  if (framing.centerOffset > 0.2) reasons.push("subject_off_center");
  if (group && !group.fullyVisible) reasons.push("subject_cropped");
  if (topSpaceRatio > 0.48) reasons.push("excessive_ceiling");
  if (floorSpaceRatio > 0.48) reasons.push("excessive_floor");
  if (secondaryCropRatio > 0.5) reasons.push("secondary_furniture_cropped");
  if (foregroundCoverage > 0.12) reasons.push("foreground_occlusion");
  return {
    acceptable: framing.acceptable && reasons.length === 0,
    reasons,
    framing,
    topSpaceRatio,
    floorSpaceRatio,
    secondaryCropRatio,
    foregroundCoverage,
  };
}

function pickBestCamera(
  candidates: UserCamera[],
  score: (camera: UserCamera) => number,
): UserCamera | null {
  let best: UserCamera | null = null;
  let bestScore = -Infinity;
  for (const camera of candidates) {
    const value = score(camera);
    if (value > bestScore) {
      bestScore = value;
      best = camera;
    }
  }
  return best;
}

/**
 * 找到唯一的 3D 导航起点：卫生间仍按可见设施评分；其他房间取第一个安全候选。
 */
export function roomNavigationStartCamera(
  polygon: Point2D[],
  furniture: FurniturePoint[] = [],
  obstacles: CameraObstacle[] = [],
): UserCamera | null {
  if (polygon.length < 3) {
    return null;
  }
  const candidates = enumerateSafeCameraCandidates(
    polygon,
    furniture,
    obstacles,
    1000,
  );
  if (candidates.length === 0) {
    return null;
  }
  const bathroomFixtures = furniture.filter((item) =>
    bathroomFixtureKind(item) !== null,
  );
  if (bathroomFixtures.length > 0) {
    return pickBestCamera(
      candidates,
      (camera) => scoreBathroomRenderCamera(
        camera,
        polygon,
        furniture,
        obstacles,
        bathroomFixtures,
      ),
    );
  }
  return candidates[0] ?? null;
}

/**
 * 默认渲染机位：在安全候选中按家具构图评分，用于缩略图与首次提交。
 * 评分失败时退回导航起点。
 */
export function roomDefaultRenderCamera(
  polygon: Point2D[],
  furniture: FurniturePoint[] = [],
  obstacles: CameraObstacle[] = [],
  visibleFurniture: FurniturePoint[] = furniture,
): UserCamera | null {
  if (polygon.length < 3) {
    return null;
  }
  // 构图只使用最终加载成功的模型；站位与移动仍遵守完整布局的碰撞约束。
  const primaryTargets = visibleFurniture
    .filter((item) => furnitureRenderWeight(item) >= 70)
    .map((item) => ({ x: item.xMm, y: item.yMm }))
    .filter((point) => pointInPolygon(point, polygon));
  const groupFocus = furnitureBoundsFocusPoint(framingFurniture(visibleFurniture), polygon);
  const baseCandidates = enumerateSafeCameraCandidates(
    polygon,
    furniture,
    obstacles,
    1000,
    [...(groupFocus ? [groupFocus] : []), ...primaryTargets],
    visibleFurniture,
  );
  const candidates = expandDefaultRenderCameraCandidates(
    baseCandidates,
    polygon,
    furniture,
    obstacles,
    1000,
    visibleFurniture,
  );
  const bathroomFixtures = visibleFurniture.filter((item) =>
    bathroomFixtureKind(item) !== null,
  );
  const primary = compositionFurniture(visibleFurniture);
  const frontFacingCandidates = candidates.filter((camera) =>
    primary.every((item) => frontFacingBonus(camera, item) > 0),
  );
  const scoredPool = frontFacingCandidates.length > 0
    ? frontFacingCandidates
    : candidates;
  const best = bathroomFixtures.length > 0
    ? chooseUnobstructedDefault(
        scoredPool,
        (camera) => scoreBathroomRenderCamera(
          camera,
          polygon,
          visibleFurniture,
          obstacles,
          bathroomFixtures,
        ),
        visibleFurniture, obstacles,
      )
    : chooseUnobstructedDefault(
        scoredPool,
        (camera) => scoreDefaultRenderCamera(camera, polygon, visibleFurniture, obstacles),
        visibleFurniture, obstacles,
      );
  return best ?? roomNavigationStartCamera(polygon, furniture, obstacles);
}
