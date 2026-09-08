// 真实家具模型层:仅消费服务端签名 URL(preview-artifact)；无 URL 不加载。
import type { ThreeBox3, ThreeNamespace, ThreeObject } from "threejs-miniprogram";
import type { ThreeFurnitureItem, ThreeSceneData } from "../floorplan/three-scene";
import { getThreeWorldScale, toThreePoint } from "../floorplan/three-scene";
import type { FurniturePoint } from "../floorplan/camera-navigation";

/** 实际可见模型的尺寸与来源；不包含签名 URL，供默认构图和本地诊断使用。 */
export type FurnitureModelMeasurement = FurniturePoint & {
  slotId: string;
  modelLabel: string;
  sourceWidthMm: number;
  sourceDepthMm: number;
  sourceHeightMm: number;
  layoutFitRatio: number;
};

/** 实际下载用的模型描述：URL + 缓存键 + 朝向偏移 */
export type FurnitureLoadDef = {
  cacheKey: string;
  label: string;
  offsetDeg: number;
  url: string;
};

/**
 * 布局 orientation_deg（0°=平面 +X，逆时针）→ Three.js 中摆放 canonical +Z 正面 GLB 的绕 +Y yaw。
 *
 * 真实资产 front=+Z，且 `toThreePoint` 将平面 +Y 取反为 Three -Z，故：
 * `yaw = 90 + orientation_deg`。
 *
 * 注意：后端 `glb_rasterizer` 世界系 plan +Y → world +Z（不取反），用的是 `90 - orientation`；
 * 不可把服务端公式原样搬进小程序 Three 场景。
 */
export function furnitureModelYawDeg(
  orientationDeg: number,
  defaultOrientationDeg = 0,
): number {
  return 90 + orientationDeg + defaultOrientationDeg;
}

/**
 * 将 canonical 局部尺寸（+X=面宽、+Y=高、+Z=进深）等比内接到布局包围盒。
 * 服务端已把绑定 GLB 的真实三轴比例纳入尺寸和碰撞求解，因此三轴使用同一个最小
 * 倍率即可同时保留模型比例并守住求解边界。
 */
export function furnitureFitScale(
  modelSize: { x: number; y: number; z: number },
  item: Pick<ThreeFurnitureItem, "widthMm" | "depthMm" | "heightMm">,
  worldScale: number,
): { x: number; y: number; z: number } {
  const eps = 1e-4;
  const uniformScale = Math.min(
    item.widthMm * worldScale / Math.max(modelSize.x, eps),
    item.heightMm * worldScale / Math.max(modelSize.y, eps),
    item.depthMm * worldScale / Math.max(modelSize.z, eps),
  );
  return { x: uniformScale, y: uniformScale, z: uniformScale };
}

/** 仅当 item 带服务端 modelUrl 时可加载；否则 null（不渲染）。 */
export function resolveFurnitureLoad(item: ThreeFurnitureItem): FurnitureLoadDef | null {
  if (!item.modelUrl) {
    return null;
  }
  return {
    cacheKey: item.modelContentHash || item.modelUrl,
    label: item.slotId || item.name,
    offsetDeg: item.modelOffsetDeg ?? 0,
    url: item.modelUrl,
  };
}

export function splitFurnitureByModel(items: ThreeFurnitureItem[]): {
  mapped: { def: FurnitureLoadDef; item: ThreeFurnitureItem }[];
  unmapped: ThreeFurnitureItem[];
} {
  const mapped: { def: FurnitureLoadDef; item: ThreeFurnitureItem }[] = [];
  const unmapped: ThreeFurnitureItem[] = [];
  for (const item of items) {
    const def = resolveFurnitureLoad(item);
    if (def) {
      mapped.push({ def, item });
    } else {
      unmapped.push(item);
    }
  }
  return { mapped, unmapped };
}

function objectTreeVisible(object: ThreeObject): boolean {
  let current: ThreeObject | null | undefined = object;
  while (current) {
    if (current.visible === false) {
      return false;
    }
    current = current.parent;
  }
  return true;
}

function hasVisibleMaterial(object: ThreeObject): boolean {
  const material = object.material;
  if (!material) {
    return true;
  }
  const materials = Array.isArray(material) ? material : [material];
  return materials.some((item) => item.visible !== false && item.opacity !== 0);
}

function meshOnlyBounds(THREE: ThreeNamespace, node: ThreeObject): ThreeBox3 {
  // Three r108 的 Box3.setFromObject 会递归所有子节点，且不判断 visible。测量单个
  // 已筛选网格时临时隔离 descendants，避免隐藏碰撞体再次从父网格路径混入 bbox。
  const children = node.children;
  if (!children || children.length === 0) {
    return new THREE.Box3().setFromObject(node);
  }
  node.children = [];
  try {
    return new THREE.Box3().setFromObject(node);
  } finally {
    node.children = children;
  }
}

/**
 * 仅测量最终会被用户看到的网格。
 *
 * 部分供应商 GLB 会附带隐藏碰撞体、定位板或透明辅助网格；若直接对根节点
 * `setFromObject`，这些节点会扩大原始 bbox，导致真正家具被错误缩小。
 */
export function visibleFurnitureBounds(
  THREE: ThreeNamespace,
  modelGroup: ThreeObject,
): ThreeBox3 {
  modelGroup.updateMatrixWorld(true);
  const visibleBounds = new THREE.Box3();
  let visibleMeshCount = 0;
  modelGroup.traverse((node) => {
    if (
      node.isMesh !== true
      || !node.geometry
      || !objectTreeVisible(node)
      || !hasVisibleMaterial(node)
    ) {
      return;
    }
    const nodeBounds = meshOnlyBounds(THREE, node);
    const nodeSize = nodeBounds.getSize(new THREE.Vector3());
    if (
      !Number.isFinite(nodeSize.x)
      || !Number.isFinite(nodeSize.y)
      || !Number.isFinite(nodeSize.z)
      || nodeSize.x <= 0
      || nodeSize.y <= 0
      || nodeSize.z <= 0
    ) {
      return;
    }
    visibleBounds.union(nodeBounds);
    visibleMeshCount += 1;
  });
  return visibleMeshCount > 0
    ? visibleBounds
    : new THREE.Box3().setFromObject(modelGroup);
}

/** 模型至少包含一个有面积、可见且材质不透明为 0 的网格，才允许计为已显示。 */
export function hasRenderableFurnitureMesh(
  THREE: ThreeNamespace,
  modelGroup: ThreeObject,
): boolean {
  modelGroup.updateMatrixWorld(true);
  let renderable = false;
  modelGroup.traverse((node) => {
    if (
      renderable
      || node.isMesh !== true
      || !node.geometry
      || !objectTreeVisible(node)
      || !hasVisibleMaterial(node)
    ) {
      return;
    }
    const size = meshOnlyBounds(THREE, node).getSize(new THREE.Vector3());
    const positiveDimensions = [size.x, size.y, size.z]
      .filter((value) => Number.isFinite(value) && value > 0)
      .length;
    // 平面网格也能正常显示，因此两轴有尺寸即可；空组/点/线不能冒充家具模型。
    renderable = positiveDimensions >= 2;
  });
  return renderable;
}

// 摆位:贴合布局 footprint 后按 orientation 放置。
// 顺序：default_orientation → canonical 等比缩放 → 贴地居中 → 布局 yaw。
export function placeFurnitureModel(
  THREE: ThreeNamespace,
  modelGroup: ThreeObject,
  item: ThreeFurnitureItem,
  sceneData: ThreeSceneData,
  offsetDeg: number,
): ThreeObject {
  const worldScale = getThreeWorldScale(sceneData.contentBounds);

  const inner = new THREE.Group();
  inner.add(modelGroup);
  // 先应用资产朝向校正再量宽深；否则 90° 资产会把长边当进深，等比内接后异常缩小。
  if (offsetDeg) {
    inner.rotation.set(0, (offsetDeg * Math.PI) / 180, 0);
  }
  inner.updateMatrixWorld(true);

  // 在校正后的 canonical 朝向下量尺寸，再等比内接服务端求解的三维包围盒。
  const rawSize = visibleFurnitureBounds(THREE, inner).getSize(new THREE.Vector3());
  const fit = furnitureFitScale(rawSize, item, worldScale);
  const actualScale = fit.x / worldScale;
  inner.scale.set(fit.x, fit.y, fit.z);
  inner.updateMatrixWorld(true);

  const fittedBox = visibleFurnitureBounds(THREE, inner);
  const center = fittedBox.getCenter(new THREE.Vector3());
  inner.position.set(-center.x, -fittedBox.min.y, -center.z);

  const outer = new THREE.Group();
  const measurement: FurnitureModelMeasurement = {
    name: item.name,
    slotId: item.slotId ?? "",
    modelLabel: String(modelGroup.userData.sourceLabel ?? ""),
    xMm: item.worldX,
    yMm: item.worldY,
    frontDeg: item.orientationDeg,
    widthMm: rawSize.x * actualScale,
    depthMm: rawSize.z * actualScale,
    heightMm: rawSize.y * actualScale,
    baseElevationMm: item.baseElevationMm ?? 0,
    areaMm2: rawSize.x * rawSize.z * actualScale * actualScale,
    // glTF 长度单位为米。该倍率只用于排查资产与布局差异，不据此擅自放大家具。
    sourceWidthMm: rawSize.x * 1000,
    sourceDepthMm: rawSize.z * 1000,
    sourceHeightMm: rawSize.y * 1000,
    layoutFitRatio: actualScale / 1000,
  };
  outer.userData.furnitureMeasurement = measurement;
  outer.add(inner);
  outer.rotation.set(0, (furnitureModelYawDeg(item.orientationDeg) * Math.PI) / 180, 0);
  const point = toThreePoint({ x: item.worldX, y: item.worldY }, sceneData.bounds, worldScale);
  outer.position.set(point.x, (item.baseElevationMm ?? 0) * worldScale, point.z);

  outer.traverse((node) => {
    node.castShadow = true;
    node.receiveShadow = true;
  });
  return outer;
}
