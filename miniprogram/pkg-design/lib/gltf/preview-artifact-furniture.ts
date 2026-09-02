// 将 preview-artifact 的 furniture_bindings 落到布局家具体：按 slot_id 注入签名 URL。
// 铺场优先 preview_lod2，否则 preview_lod1 / preview_lod；不持久化 URL，仅用 content_hash 缓存。
import type { CompiledPreviewArtifactResponse } from "../../../services/api";
import type { LayoutAssetBinding } from "../floorplan/layout-asset-bindings";
import type { ThreeFurnitureItem } from "../floorplan/three-scene";

export type PreviewLodSource = {
  contentHash: string;
  offsetDeg: number;
  semanticCategory?: string;
  url: string;
};

export type PreviewArtifactRoomCandidate = {
  requiresExactRoom: boolean;
  reuseKeys: readonly string[];
  roomId: string;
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

/** resolved 资产 + 派生/内容身份 + 家具名共同决定可安全复用的 manifest 绑定。 */
export function previewLodReuseKey(
  binding: LayoutAssetBinding | null | undefined,
  furnitureName: string,
): string | null {
  if (binding?.status !== "resolved" || !binding.design_asset_id) {
    return null;
  }
  const contentVersion = binding.content_version ?? "";
  const previewLod2Hash = binding.preview_lod2?.content_hash ?? "";
  if (!contentVersion && !previewLod2Hash) {
    return null;
  }
  return JSON.stringify([
    binding.design_asset_id,
    binding.derivation_job_id ?? "",
    contentVersion,
    previewLod2Hash,
    furnitureName,
  ]);
}

/**
 * 对重复房型贪心选择能覆盖更多资产/家具组合的代表房间。缺少 layout
 * 绑定的房间不能跨 slot 复用，必须保留精确请求。
 */
export function selectPreviewArtifactRoomIds(
  candidates: readonly PreviewArtifactRoomCandidate[],
): string[] {
  const selected = new Set<string>();
  const coveredKeys = new Set<string>();
  const allKeys = new Set<string>();

  for (const candidate of candidates) {
    for (const key of candidate.reuseKeys) {
      allKeys.add(key);
    }
    if (candidate.requiresExactRoom && candidate.roomId) {
      selected.add(candidate.roomId);
      for (const key of candidate.reuseKeys) {
        coveredKeys.add(key);
      }
    }
  }

  while ([...allKeys].some((key) => !coveredKeys.has(key))) {
    let bestCandidate: PreviewArtifactRoomCandidate | null = null;
    let bestCoverage = 0;
    for (const candidate of candidates) {
      if (!candidate.roomId || selected.has(candidate.roomId)) {
        continue;
      }
      let coverage = 0;
      for (const key of new Set(candidate.reuseKeys)) {
        if (!coveredKeys.has(key)) {
          coverage += 1;
        }
      }
      if (coverage > bestCoverage) {
        bestCandidate = candidate;
        bestCoverage = coverage;
      }
    }
    if (!bestCandidate || bestCoverage === 0) {
      break;
    }
    selected.add(bestCandidate.roomId);
    for (const key of bestCandidate.reuseKeys) {
      coveredKeys.add(key);
    }
  }

  const emitted = new Set<string>();
  const roomIds: string[] = [];
  for (const candidate of candidates) {
    if (selected.has(candidate.roomId) && !emitted.has(candidate.roomId)) {
      emitted.add(candidate.roomId);
      roomIds.push(candidate.roomId);
    }
  }
  return roomIds;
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

/**
 * 仅当 layout 身份与 artifact manifest 一致时，才允许把完整 3D 绑定跨同类 slot 复用。
 * URL、朝向和品类始终取 artifact；layout 只提供预期的资产身份与内容版本。
 */
export function reusablePreviewLodSourcesByKey(
  artifact: CompiledPreviewArtifactResponse,
  expectedBindingsBySlot: ReadonlyMap<string, LayoutAssetBinding>,
  furnitureNameBySlot: ReadonlyMap<string, string>,
): Map<string, PreviewLodSource> {
  const reusable = new Map<string, PreviewLodSource>();
  const sourcesBySlot = previewLodSourcesBySlot(artifact);
  for (const artifactBinding of artifact.manifest?.furniture_bindings ?? []) {
    const slotId = artifactBinding.slot_id;
    const source = sourcesBySlot.get(slotId);
    const expectedBinding = expectedBindingsBySlot.get(slotId);
    const furnitureName = furnitureNameBySlot.get(slotId);
    if (
      !source
      || !expectedBinding
      || !furnitureName
      || !artifactBinding.design_asset_id
      || artifactBinding.design_asset_id !== expectedBinding.design_asset_id
      || (
        expectedBinding.derivation_job_id
        && expectedBinding.derivation_job_id !== artifactBinding.derivation_job_id
      )
      || (
        expectedBinding.content_version
        && expectedBinding.content_version !== artifactBinding.content_version
      )
      || (
        expectedBinding.preview_lod2?.content_hash
        && expectedBinding.preview_lod2.content_hash
          !== artifactBinding.preview_lod2?.content_hash
      )
      || !furnitureAllowsLodCategory(furnitureName, source.semanticCategory)
    ) {
      continue;
    }
    const reuseKey = previewLodReuseKey(expectedBinding, furnitureName);
    if (reuseKey) {
      reusable.set(reuseKey, source);
    }
  }
  return reusable;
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
