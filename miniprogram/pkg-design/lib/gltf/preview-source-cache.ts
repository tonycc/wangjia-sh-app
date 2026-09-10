import type { StructureLayout } from "../../../services/api";
import { getSession } from "../../../services/session";
import { layoutBindingsBySlot } from "../floorplan/layout-asset-bindings";
import type { PreviewLodSource } from "./preview-artifact-furniture";
import { furnitureAllowsLodCategory } from "./preview-artifact-furniture";

const SOURCE_TTL_MS = 10 * 60 * 1000;
const MAX_SCOPES = 2;
const MAX_SOURCES_PER_SCOPE = 256;
type SourceEntry = { expiresAt: number; source: PreviewLodSource };
const scopes = new Map<string, Map<string, SourceEntry>>();

/** 页面交接只复用同一用户、同一服务端布局版本对应的资源，不代表后端已再次校验。 */
export function layoutPreviewSourceScope(snapshotId: string, layout: StructureLayout): string {
  const bindings = (layout.asset_bindings ?? []).map((binding) => [
    binding.slot_id, binding.status, binding.design_asset_id ?? "",
    binding.derivation_job_id ?? "", binding.content_version ?? "",
    binding.preview_lod2?.content_hash ?? "",
  ]).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  const furniture = layout.rooms.flatMap((room) => room.items.map((item) => [
    room.room_id, item.slot_id, item.name,
  ])).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  return JSON.stringify([
    getSession()?.user_id ?? "guest", snapshotId, layout.structure_hash,
    layout.layout_revision, (layout as StructureLayout & { dependency_hash?: string }).dependency_hash ?? "",
    bindings, furniture,
  ]);
}

function prune(): void {
  const now = Date.now();
  for (const [scope, entries] of scopes) {
    for (const [slotId, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(slotId);
    }
    if (entries.size === 0) scopes.delete(scope);
  }
}

export function rememberLayoutPreviewSources(
  snapshotId: string,
  layout: StructureLayout,
  sourcesBySlot: ReadonlyMap<string, PreviewLodSource>,
): void {
  prune();
  const scope = layoutPreviewSourceScope(snapshotId, layout);
  const sources = scopes.get(scope) ?? new Map<string, SourceEntry>();
  const names = new Map(layout.rooms.flatMap((room) => room.items.map((item) => [item.slot_id, item.name] as const)));
  const bindings = layoutBindingsBySlot(layout.asset_bindings);
  for (const [slotId, source] of sourcesBySlot) {
    const name = names.get(slotId);
    const binding = bindings.get(slotId);
    if (!name || !source.url || !source.contentHash
      || !furnitureAllowsLodCategory(name, source.semanticCategory)
      || (binding && binding.status !== "resolved")
      || (binding?.preview_lod2?.content_hash && binding.preview_lod2.content_hash !== source.contentHash)) continue;
    const previous = sources.get(slotId);
    // 重复交接同一签名不能延长旧 URL 的存活时间；实际失效由调用方显式刷新。
    if (previous?.source.url === source.url && previous.source.contentHash === source.contentHash) continue;
    sources.set(slotId, { expiresAt: Date.now() + SOURCE_TTL_MS, source: { ...source } });
    while (sources.size > MAX_SOURCES_PER_SCOPE) sources.delete(sources.keys().next().value!);
  }
  if (sources.size === 0) return;
  scopes.delete(scope);
  scopes.set(scope, sources);
  while (scopes.size > MAX_SCOPES) scopes.delete(scopes.keys().next().value!);
}

export function getLayoutPreviewSources(
  snapshotId: string,
  layout: StructureLayout,
  roomId?: string,
): Map<string, PreviewLodSource> {
  prune();
  const scope = layoutPreviewSourceScope(snapshotId, layout);
  const entries = scopes.get(scope);
  if (!entries) return new Map();
  scopes.delete(scope);
  scopes.set(scope, entries);
  const slots = new Set(layout.rooms.filter((room) => !roomId || room.room_id === roomId)
    .flatMap((room) => room.items.map((item) => item.slot_id)));
  return new Map([...entries].filter(([slotId]) => slots.has(slotId))
    .map(([slotId, entry]) => [slotId, { ...entry.source }]));
}

/** 显式重试重新签发资源地址，不等 TTL，也不改变已缓存的内容 hash 对应模型字节。 */
export function forgetLayoutPreviewSources(snapshotId: string, layout: StructureLayout): void {
  scopes.delete(layoutPreviewSourceScope(snapshotId, layout));
}
