import { LocalPlan, planStorage, uuid, type LocalPlanRecord } from "../../../../services/plan-document/local";
import { getSession, createFloorplanSnapshot, readPlanLayoutSeed } from "../../../../services/api";
import { clone, readOnly, type Document, type PlanLayoutSeed } from "../core/model";
import { importStructure } from "../core/import";
import { composePlanLayout } from "../core/compose-layout";
import { applyRoomConfirmation, type RoomConfirmation } from "../core/room-confirmation";

async function layoutWithSeed(document: Document) {
  let seed: PlanLayoutSeed | null = null;
  try {
    seed = await readPlanLayoutSeed(document.source.structureSnapshotId);
  } catch {
    // 首次写入不能因种子接口失败而打不开户型。
  }
  return composePlanLayout(document, seed);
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
  const owner = ownerId(), loaded = await loadPlan(owner, planId, name);
  checkOwner(owner);
  if (readOnly(loaded.document)) throw new Error("请更新小程序后确认此户型");
  return { owner, instanceId: loaded.cached?.id, original: loaded.document, edited: clone(loaded.document), issues: loaded.issues };
}
export async function openPlan(planId: string, name: string, confirmation?: RoomConfirmation) {
  const owner = ownerId();
  if (confirmation && (confirmation.owner !== owner || confirmation.original.source.kujialePlanId !== planId))
    throw new Error("账号或户型已切换，请重新确认");
  const loaded = await loadPlan(owner, planId, name, confirmation);
  checkOwner(owner);
  // await 返回后重新读取，以保留其他页面刚完成的本地编辑。
  const latest = planStorage(owner, planId).read(), cached = latest ?? loaded.cached;
  if (loaded.cached && !latest) throw new Error("原方案已删除，请返回后重新选择户型");
  if (confirmation?.instanceId && confirmation.instanceId !== cached?.id) throw new Error("方案已更换，请返回后重新确认空间");
  const current = cached?.document ?? loaded.document;
  if (confirmation && readOnly(current)) throw new Error("请更新小程序后确认此户型");
  const document = confirmation ? applyRoomConfirmation(current, confirmation) : current;
  const generated = cached ? undefined : await layoutWithSeed(document);
  const record: LocalPlanRecord = {
    id: cached?.id ?? uuid(), document: generated?.document ?? document, importIssues: loaded.issues,
    ...(cached?.generation ? { generation: cached.generation } : {}),
  };
  if (generated) record.generation = {
    version: 1,
    rooms: generated.results.map(({ roomId, grade, reasons, checks, combinations }) => ({ roomId, grade, reasons, checks, combinations })),
    housePassed: generated.house.passed,
  };
  planStorage(owner, planId).save(record);
  return { plan: new LocalPlan(owner, planId, record), issues: loaded.issues };
}
