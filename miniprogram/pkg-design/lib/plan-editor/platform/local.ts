import {
  isPlanUserEdited,
  LocalPlan,
  NO_SEED_SIGNATURE,
  planLayoutSeedSignature,
  planStorage,
  uuid,
  type GenerationDiagnostics,
  type LocalPlanRecord,
} from "../../../../services/plan-document/local";
import { getSession, createFloorplanSnapshot, readPlanLayoutSeed } from "../../../../services/api";
import { clone, readOnly, type Document, type PlanLayoutSeed } from "../core/model";
import { importStructure } from "../core/import";
import { composePlanLayout } from "../core/compose-layout";
import { applyRoomConfirmation, type RoomConfirmation } from "../core/room-confirmation";
import { applySeedStructure, inferStructureSync, matchesSeedStructure, needsStructureBase, newStructureSync } from "../core/seed-structure";
import { fetchStructureBase } from "./structure-base";

const CACHED_SEED_CHECK_TIMEOUT_MS = 3000;

export interface PendingSeedUpdate {
  /** null 表示平台已删除布局，方案可恢复为原始户型。 */
  seed: PlanLayoutSeed | null;
  signature: string | null;
}

type SeedFetchResult =
  | { ok: true; seed: PlanLayoutSeed | null; signature: string | null }
  | { ok: false };

async function fetchSeed(structureSnapshotId: string, timeoutMs?: number): Promise<SeedFetchResult> {
  try {
    const seed = timeoutMs === undefined
      ? await readPlanLayoutSeed(structureSnapshotId)
      : await readPlanLayoutSeed(structureSnapshotId, { timeoutMs });
    return { ok: true, seed, signature: planLayoutSeedSignature(seed) };
  } catch {
    // 种子接口不可用或超时时静默降级，保证首次导入与离线打开不受阻塞。
    return { ok: false };
  }
}

function toGenerationDiagnostics(generated: ReturnType<typeof composePlanLayout>): GenerationDiagnostics {
  return {
    version: 1,
    rooms: generated.results.map(({ roomId, grade, reasons, checks, combinations }) => ({ roomId, grade, reasons, checks, combinations })),
    housePassed: generated.house.passed,
  };
}

function ownerId() {
  const owner = getSession()?.user_id;
  if (!owner) throw new Error("请先登录");
  return owner;
}
function checkOwner(owner: string) {
  if (getSession()?.user_id !== owner) throw new Error("账号已切换");
}
async function loadPlan(owner: string, planId: string, name: string, draft?: RoomConfirmation) {
  const cached = planStorage(owner, planId).read();
  if (cached) return { cached, document: clone(cached.document), issues: cached.importIssues };
  if (draft?.instanceId) throw new Error("原方案已删除，请返回后重新选择户型");
  if (draft) return { cached: null, document: clone(draft.original), issues: draft.issues };
  // 只有首次导入需要访问酷家乐结构，已有本地方案可离线打开。
  const snapshot = await createFloorplanSnapshot(planId);
  checkOwner(owner);
  const latest = planStorage(owner, planId).read();
  if (latest) return { cached: latest, document: clone(latest.document), issues: latest.importIssues };
  const imported = importStructure(snapshot.structure_snapshot, planId, name);
  return { cached: null, document: imported.document, issues: imported.issues.map(i => i.message) };
}
export async function loadPlanConfirmation(planId: string, name: string): Promise<RoomConfirmation> {
  const owner = ownerId(), saved = planStorage(owner, planId).read();
  // 未编辑的方案先同步到最新，使确认时看到的与保存的一致。
  if (saved && !readOnly(saved.document) && !isPlanUserEdited(saved)) await openPlan(planId, name);
  const loaded = await loadPlan(owner, planId, name);
  checkOwner(owner);
  if (readOnly(loaded.document)) throw new Error("请更新小程序后确认此户型");
  if (!loaded.cached) {
    // 新户型直接确认运营改过的墙体和空间名；读取失败时先确认原始户型。
    const fetched = await fetchSeed(loaded.document.source.structureSnapshotId, CACHED_SEED_CHECK_TIMEOUT_MS);
    checkOwner(owner);
    const applied = applySeedStructure(loaded.document, newStructureSync(loaded.document), fetched.ok ? fetched.seed : null);
    return { owner, original: applied.document, edited: clone(applied.document), issues: loaded.issues, structureSync: applied.sync,
      ...(fetched.ok ? { seed: { value: fetched.seed, signature: fetched.signature } } : {}) };
  }
  return { owner, instanceId: loaded.cached.id, original: loaded.document, edited: clone(loaded.document), issues: loaded.issues };
}
export async function openPlan(planId: string, name: string, confirmation?: RoomConfirmation): Promise<{
  plan: LocalPlan;
  issues: string[];
  pendingSeedUpdate?: PendingSeedUpdate;
}> {
  const owner = ownerId();
  if (confirmation && (confirmation.owner !== owner || confirmation.original.source.kujialePlanId !== planId))
    throw new Error("账号或户型已切换，请重新确认");
  const loaded = await loadPlan(owner, planId, name, confirmation);
  checkOwner(owner);
  // await 返回后重新读取，以保留其他页面刚完成的本地编辑。
  const latest = planStorage(owner, planId).read(), cached = latest ?? loaded.cached;
  if (loaded.cached && !latest) throw new Error("原方案已删除，请返回后重新选择户型");
  if (confirmation?.instanceId && confirmation.instanceId !== cached?.id) throw new Error("方案已更换，请返回后重新确认空间");

  if (!cached) {
    const current = loaded.document;
    if (confirmation && readOnly(current)) throw new Error("请更新小程序后确认此户型");
    const document = confirmation ? applyRoomConfirmation(current, confirmation) : current;
    // 落盘内容须与用户确认时看到的一致：确认页没取到种子时这里不补取，下次打开再同步。
    const fetched: SeedFetchResult = !confirmation ? await fetchSeed(document.source.structureSnapshotId)
      : confirmation.seed ? { ok: true, seed: confirmation.seed.value, signature: confirmation.seed.signature } : { ok: false };
    checkOwner(owner);
    const seed = fetched.ok ? fetched.seed : null;
    const applied = applySeedStructure(document, confirmation?.structureSync ?? newStructureSync(document), seed);
    const generated = composePlanLayout(applied.document, seed);
    const record: LocalPlanRecord = {
      id: uuid(),
      document: generated.document,
      importIssues: loaded.issues,
      generation: toGenerationDiagnostics(generated),
      userEdited: false,
      seedSynced: fetched.ok,
      ...(fetched.ok ? { seedSignature: fetched.signature } : {}),
      structureSync: applied.sync,
    };
    planStorage(owner, planId).save(record);
    return { plan: new LocalPlan(owner, planId, record), issues: loaded.issues };
  }

  if (confirmation && readOnly(cached.document)) throw new Error("请更新小程序后确认此户型");
  // 提前校验空间确认冲突，避免无效网络请求。
  if (confirmation) applyRoomConfirmation(cached.document, confirmation);

  const fetched = readOnly(cached.document)
    ? ({ ok: false } as const)
    : await fetchSeed(cached.document.source.structureSnapshotId, CACHED_SEED_CHECK_TIMEOUT_MS);
  checkOwner(owner);
  let imported: Document | null = null;
  if (fetched.ok && fetched.signature !== cached.seedSignature && !isPlanUserEdited(cached) && needsStructureBase(cached.structureSync, fetched.seed)) {
    // 取不到原始户型时本次不更新，下次打开重试，避免覆盖用户改过的空间名。
    imported = await fetchStructureBase(cached.document, CACHED_SEED_CHECK_TIMEOUT_MS).catch(() => null);
    checkOwner(owner);
  }
  const afterFetch = planStorage(owner, planId).read();
  if (!afterFetch) throw new Error("原方案已删除，请返回后重新选择户型");
  if (afterFetch.id !== cached.id) throw new Error("方案已更换，请返回后重新确认空间");

  const baseDocument = confirmation ? applyRoomConfirmation(afterFetch.document, confirmation) : afterFetch.document;
  let record: LocalPlanRecord = { ...afterFetch, document: baseDocument, importIssues: loaded.issues };
  let dirty = Boolean(confirmation);
  let pendingSeedUpdate: PendingSeedUpdate | undefined;

  if (fetched.ok && !readOnly(baseDocument)) {
    const unchanged = afterFetch.seedSynced === true && afterFetch.seedSignature === fetched.signature;
    const syncedEmpty = afterFetch.seedSynced !== true && fetched.seed === null;
    if (!unchanged) {
      if (syncedEmpty) {
        record = { ...record, seedSynced: true, seedSignature: null };
        dirty = true;
      } else if (!isPlanUserEdited(afterFetch)) {
        const sync = afterFetch.structureSync ?? (imported ? inferStructureSync(baseDocument, imported) : undefined);
        if (sync || !needsStructureBase(sync, fetched.seed)) {
          const applied = sync ? applySeedStructure(baseDocument, sync, fetched.seed) : { document: baseDocument };
          const generated = composePlanLayout({ ...applied.document, furniture: {} }, fetched.seed);
          record = {
            ...record,
            document: generated.document,
            generation: toGenerationDiagnostics(generated),
            userEdited: false,
            seedSynced: true,
            seedSignature: fetched.signature,
            ...("sync" in applied ? { structureSync: applied.sync } : {}),
          };
          delete record.dismissedSeedSignature;
          dirty = true;
        }
      } else if (afterFetch.dismissedSeedSignature !== (fetched.signature ?? NO_SEED_SIGNATURE)
        && (fetched.seed !== null || !matchesSeedStructure(baseDocument, afterFetch.structureSync, null))) {
        pendingSeedUpdate = { seed: fetched.seed, signature: fetched.signature };
      }
    }
  }

  if (dirty) planStorage(owner, planId).save(record);
  return {
    plan: new LocalPlan(owner, planId, record),
    issues: loaded.issues,
    ...(pendingSeedUpdate ? { pendingSeedUpdate } : {}),
  };
}
