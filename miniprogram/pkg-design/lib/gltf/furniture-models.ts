// 真实家具模型层:仅消费服务端签名 URL(preview-artifact);无 URL 时由调用方走体块。
import type { ThreeNamespace, ThreeObject } from "threejs-miniprogram";
import type { ThreeFurnitureItem, ThreeSceneData } from "../floorplan/three-scene";
import { getThreeWorldScale, toThreePoint } from "../floorplan/three-scene";

/** 实际下载用的模型描述：URL + 缓存键 + 朝向偏移 */
export type FurnitureLoadDef = {
  cacheKey: string;
  label: string;
  offsetDeg: number;
  url: string;
};

/** 仅当 item 带服务端 modelUrl 时可加载；否则 null → 体块。 */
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

// 摆位:把解析好的模型(新克隆)按布局项放置,返回可直接加进场景的组。
// 与体块 buildFurnitureModelGroup 同坐标系(toThreePoint + rotate.y=orientationDeg)。
export function placeFurnitureModel(
  THREE: ThreeNamespace,
  modelGroup: ThreeObject,
  item: ThreeFurnitureItem,
  sceneData: ThreeSceneData,
  offsetDeg: number,
): ThreeObject {
  const scale = getThreeWorldScale(sceneData.bounds);

  const inner = new THREE.Group();
  inner.add(modelGroup);
  inner.rotation.set(0, (offsetDeg * Math.PI) / 180, 0);
  inner.updateMatrixWorld(true);

  const size = new THREE.Box3().setFromObject(inner).getSize(new THREE.Vector3());
  const targetWorld = Math.max(item.widthMm, item.depthMm) * scale;
  const ratio = targetWorld / Math.max(size.x, size.z, 1e-4);
  inner.scale.set(ratio, ratio, ratio);
  inner.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(inner);
  const center = box.getCenter(new THREE.Vector3());
  inner.position.set(-center.x, -box.min.y, -center.z);

  const outer = new THREE.Group();
  outer.add(inner);
  outer.rotation.set(0, (item.orientationDeg * Math.PI) / 180, 0);
  const point = toThreePoint({ x: item.worldX, y: item.worldY }, sceneData.bounds, scale);
  outer.position.set(point.x, 0, point.z);

  outer.traverse((node) => {
    node.castShadow = true;
    node.receiveShadow = true;
  });
  return outer;
}
