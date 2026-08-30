// 将 preview-artifact 的 furniture_bindings 落到布局家具体：按 slot_id 注入签名 URL。
// 铺场优先 preview_lod2，否则 preview_lod1 / preview_lod；不持久化 URL，仅用 content_hash 缓存。
import type { CompiledPreviewArtifactResponse } from "../../../services/api";
import type { ThreeFurnitureItem } from "../floorplan/three-scene";

export type PreviewLodSource = {
  contentHash: string;
  offsetDeg: number;
  semanticCategory?: string;
  url: string;
};

export const PREVIEW_ARTIFACT_MAX_CONCURRENCY = 2;

type FurnitureBinding =
  CompiledPreviewArtifactResponse["manifest"]["furniture_bindings"][number];

/**
 * 有界并发执行整屋房间请求，避免多个 CP-SAT 冷启同时抢占 CPU。
 */
export async function forEachPreviewArtifactRoom<T>(
  values: readonly T[],
  worker: (value: T, index: number) => Promise<void>,
  maximumConcurrency = PREVIEW_ARTIFACT_MAX_CONCURRENCY,
): Promise<void> {
  if (values.length === 0) {
    return;
  }
  const workerCount = Math.min(
    values.length,
    Math.max(1, Math.floor(maximumConcurrency)),
  );
  let nextIndex = 0;
  const runWorker = async () => {
    while (nextIndex < values.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      await worker(values[currentIndex], currentIndex);
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
}

// 名称 → 允许的 design-asset 类别。防止「床」子串命中「床头柜」后把床 GLB 缩到床头柜尺寸。
const FURNITURE_ALLOWED_CATEGORIES: Record<string, readonly string[]> = {
  "沙发": ["sofa"],
  "茶几": ["coffee_table", "table"],
  "电视柜": ["tv_stand"],
  "床": ["bed"],
  "床头柜": ["nightstand"],
  "衣柜": ["wardrobe", "closet"],
  "儿童床": ["bed"],
  "书桌": ["desk", "table"],
  "座椅": ["chair"],
  "餐桌": ["dining", "table"],
  "餐边柜": ["sideboard"],
};

export function furnitureAllowsLodCategory(
  name: string,
  semanticCategory?: string | null,
): boolean {
  if (!semanticCategory) {
    return true;
  }
  const allowed = FURNITURE_ALLOWED_CATEGORIES[name];
  if (!allowed) {
    return true;
  }
  return allowed.includes(semanticCategory);
}

function pickPreviewLod(binding: FurnitureBinding): {
  content_hash: string;
  uri: string;
} | null {
  const candidates = [
    binding.preview_lod2,
    binding.preview_lod1,
    binding.preview_lod,
  ];
  for (const lod of candidates) {
    if (lod?.uri && lod.content_hash) {
      return { content_hash: lod.content_hash, uri: lod.uri };
    }
  }
  return null;
}

/** resolved + 有可用 preview LOD → slot_id 索引；unresolved / 缺 URI 跳过。 */
export function previewLodSourcesBySlot(
  artifact: CompiledPreviewArtifactResponse,
): Map<string, PreviewLodSource> {
  const map = new Map<string, PreviewLodSource>();
  for (const binding of artifact.manifest?.furniture_bindings ?? []) {
    if (binding.status !== "resolved") {
      continue;
    }
    const lod = pickPreviewLod(binding);
    if (!binding.slot_id || !lod) {
      continue;
    }
    const source: PreviewLodSource = {
      contentHash: lod.content_hash,
      offsetDeg: binding.default_orientation_deg ?? 0,
      url: lod.uri,
    };
    if (binding.semantic_category) {
      source.semanticCategory = binding.semantic_category;
    }
    map.set(binding.slot_id, source);
  }
  return map;
}

/** 布局家具项叠加 artifact LOD；无匹配 slot 时不带 modelUrl（3D 不渲染该件）。 */
export function applyPreviewLodToFurniture(
  items: ThreeFurnitureItem[],
  sources: Map<string, PreviewLodSource>,
): ThreeFurnitureItem[] {
  if (sources.size === 0) {
    return items;
  }
  return items.map((item) => {
    if (!item.slotId) {
      return item;
    }
    const source = sources.get(item.slotId);
    if (!source || !furnitureAllowsLodCategory(item.name, source.semanticCategory)) {
      return item;
    }
    return {
      ...item,
      modelContentHash: source.contentHash,
      modelOffsetDeg: source.offsetDeg,
      modelUrl: source.url,
    };
  });
}
