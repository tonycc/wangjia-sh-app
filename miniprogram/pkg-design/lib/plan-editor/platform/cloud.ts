import { planCache, syncPorts, uuid } from "../../../../services/plan-document/cloud";
import { registerPlanSync } from "../../../../services/plan-sync-lifecycle";
import type { components } from "@tonycc/api-client";
import { getSession, ApiError, createFloorplanSnapshot } from "../../../../services/api";
import { PlanSync, type CachedPlan } from "../core/sync";
import { importStructure } from "../core/import";
import { defaultLayout } from "../core/layout";
export async function openPlan(planId: string, name: string, onChange: (cache: CachedPlan) => void) {
  const owner = getSession()?.user_id;
  if (!owner)
    throw new Error("请先登录");
  const storage = planCache(owner, planId);
  const ports = syncPorts(owner, planId, onChange);
  let cached = storage.read();
  const issues: string[] = [];
  if (!cached) {
    try {
      const remote = await ports.get();
      cached = { id: remote.id, document: remote.document, localSeq: 0, syncedSeq: 0, revision: remote.revision, deleting: false, status: "synced" };
    }
    catch (e) {
      if (!(e instanceof ApiError) || e.statusCode !== 404)
        throw e;
      if (getSession()?.user_id !== owner) throw new Error("账号已切换");
      const snapshot = await createFloorplanSnapshot(planId);
      if (getSession()?.user_id !== owner) throw new Error("账号已切换");
      const imported = importStructure(snapshot.structure_snapshot, planId, name);
      const initial = defaultLayout(imported.document);
      issues.push(...imported.issues.map(i => i.message));
      cached = { ...PlanSync.fresh(initial.document, uuid()), importIssues: issues };
    }
    storage.save(cached);
  }
  const sync = new PlanSync(cached, ports);
  registerPlanSync(owner, planId, { pending: () => sync.cache.status !== "deleted" && (sync.cache.deleting || sync.cache.localSeq > sync.cache.syncedSeq || !!sync.cache.inFlight), flush: () => sync.flush() });
  return { sync, issues: cached.importIssues ?? issues };
}
export type CloudPlan = components["schemas"]["PlanDocumentResult"];
