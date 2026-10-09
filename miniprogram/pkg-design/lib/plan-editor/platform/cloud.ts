import { restoreDoorSources, refreshImportedStructure } from "../core/door-source";
import { planCache, syncPorts, uuid } from "../../../../services/plan-document/cloud";
import { registerPlanSync } from "../../../../services/plan-sync-lifecycle";
import type { components } from "@tonycc/api-client";
import { getSession, ApiError, createFloorplanSnapshot, getStructureSnapshot } from "../../../../services/api";
import { PlanSync, type CachedPlan } from "../core/sync";
import { clone, readOnly } from "../core/model";
import { importStructure } from "../core/import";
import { defaultLayout } from "../core/layout";
import { applyRoomConfirmation, type RoomConfirmation } from "../core/room-confirmation";

function ownerId() {
  const owner = getSession()?.user_id;
  if (!owner) throw new Error("请先登录");
  return owner;
}
function checkOwner(owner: string) {
  if (getSession()?.user_id !== owner) throw new Error("账号已切换");
}
async function loadPlan(owner: string, planId: string, name: string, draft?: RoomConfirmation) {
  const storage = planCache(owner, planId);
  let cached = storage.read();
  const hadLocal = !!cached;
  if (!cached) {
    try {
      const remote = await syncPorts(owner, planId).get();
      cached = { id: remote.id, document: remote.document, localSeq: 0, syncedSeq: 0,
        revision: remote.revision, deleting: false, status: "synced" };
    } catch (e) {
      if (!(e instanceof ApiError) || e.statusCode !== 404) throw e;
      checkOwner(owner);
      // 确认前不生成家具、不写方案缓存、不上传空布局。
      if (draft?.instanceId) throw new Error("原方案已删除，请返回后重新选择户型");
      if (draft) return { cached: null, document: clone(draft.original), issues: draft.issues };
      const snapshot = await createFloorplanSnapshot(planId);
      checkOwner(owner);
      const imported = importStructure(snapshot.structure_snapshot, planId, name);
      return { cached: null, document: imported.document, issues: imported.issues.map(i => i.message) };
    }
  }
  checkOwner(owner);
  let document = clone(cached.document);
  const issues = [...(cached.importIssues ?? [])];
  if (!cached.deleting && cached.status !== "deleted" && !readOnly(document)) {
    try {
      const snapshot = await getStructureSnapshot(document.source.structureSnapshotId);
      checkOwner(owner);
      // 等待快照期间可能发生编辑、删除或实例切换；始终以最新本地方案核对。
      const latest = storage.read();
      if (hadLocal && !latest) throw new Error("原方案已删除，请返回后重新选择户型");
      if (latest) { cached = latest; document = clone(latest.document); }
      if (!cached.deleting && cached.status !== "deleted" && !readOnly(document)) document = refreshImportedStructure(restoreDoorSources(document, snapshot), snapshot);
    } catch (error) {
      checkOwner(owner);
      if (hadLocal && !storage.read()) throw error;
      // 核对失败也不能恢复请求前的旧家具或旧实例。
      const latest = storage.read();
      if (latest) { cached = latest; document = clone(latest.document); }
      issues.push("旧方案门窗结构暂未核对，联网后重新进入可重试");
    }
  }
  return { cached, document, issues };
}

export async function loadPlanConfirmation(planId: string, name: string): Promise<RoomConfirmation> {
  const owner = ownerId();
  const loaded = await loadPlan(owner, planId, name);
  if (loaded.cached?.deleting || loaded.cached?.status === "deleted") throw new Error("该方案正在删除或已删除，请重新选择户型");
  if (readOnly(loaded.document)) throw new Error("请更新小程序后确认此户型");
  return { owner, instanceId: loaded.cached?.id, original: loaded.document, edited: clone(loaded.document), issues: loaded.issues };
}

export async function openPlan(planId: string, name: string, onChange: (cache: CachedPlan) => void, confirmation?: RoomConfirmation) {
  const owner = ownerId();
  if (confirmation && (confirmation.owner !== owner || confirmation.original.source.kujialePlanId !== planId)) {
    throw new Error("账号或户型已切换，请重新确认");
  }
  const loaded = await loadPlan(owner, planId, name, confirmation);
  checkOwner(owner);
  let cached = loaded.cached;
  if (confirmation?.instanceId && confirmation.instanceId !== cached?.id) {
    throw new Error("方案已更换，请返回后重新确认空间");
  }
  if (confirmation && (cached?.deleting || cached?.status === "deleted" || readOnly(loaded.document))) {
    throw new Error("当前方案不可编辑，请返回后重新确认");
  }
  if (cached?.deleting || cached?.status === "deleted") throw new Error("该方案已删除，请重新选择户型");
  const document = confirmation ? applyRoomConfirmation(loaded.document, confirmation) : loaded.document;
  if (!cached) {
    cached = { ...PlanSync.fresh(defaultLayout(document).document, uuid()), importIssues: loaded.issues };
  }
  const sync = new PlanSync(cached, syncPorts(owner, planId, onChange));
  if (JSON.stringify(document.rooms) !== JSON.stringify(cached.document.rooms)
    || JSON.stringify(document.openings) !== JSON.stringify(cached.document.openings)) {
    sync.edit({ ...sync.cache.document, nodes: document.nodes, walls: document.walls, structuralElements: document.structuralElements, rooms: document.rooms, openings: document.openings });
  }
  planCache(owner, planId).save(sync.cache);
  registerPlanSync(owner, planId, { pending: () => sync.cache.status !== "deleted" && (sync.cache.deleting || sync.cache.localSeq > sync.cache.syncedSeq || !!sync.cache.inFlight), flush: () => sync.flush() });
  return { sync, issues: loaded.issues };
}
export type CloudPlan = components["schemas"]["PlanDocumentResult"];
