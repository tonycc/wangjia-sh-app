import { getSession } from "../api";
import { canonicalJson, clone, readOnly, type Document, type PlanLayoutSeed, type StructureSync } from "./model";

// 仅记录首次自动生成的诊断；用户编辑后的状态仍从当前文档重新校验。
export interface GenerationDiagnostics {
  version: 1;
  rooms: { roomId: string; grade: string; reasons: string[]; checks: number; combinations: number }[];
  housePassed: boolean;
}
export interface LocalPlanRecord {
  id: string;
  document: Document;
  importIssues: string[];
  generation?: GenerationDiagnostics;
  userEdited?: boolean;
  seedSynced?: boolean;
  seedSignature?: string | null;
  dismissedSeedSignature?: string;
  structureSync?: StructureSync;
}
export interface SavePlanOptions {
  userEdited?: boolean;
  seedSynced?: boolean;
  seedSignature?: string | null;
  dismissedSeedSignature?: string | null;
  structureSync?: StructureSync;
}

function fnv1a32(input: string, seed: number, prime: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, prime) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

// 管理端重新保存时会把改名并入墙体中的空间，两种写法内容相同，摘要也应相同。
function finalStructure({ rooms, structure }: PlanLayoutSeed) {
  if (!structure) return { rooms };
  const named = Object.entries(structure.rooms).map(([id, room]) => [id, { ...room, ...rooms?.[id] }]);
  return { structure: { ...structure, rooms: Object.fromEntries(named) } };
}

/** 计算运营布局种子的确定性摘要，忽略家具键顺序，不依赖 Node crypto。 */
export function planLayoutSeedSignature(seed: PlanLayoutSeed | null): string | null {
  if (!seed) return null;
  const furniture = Object.keys(seed.furniture).sort().map(id => {
    const f = seed.furniture[id];
    const fields = [id, f.categoryId, f.presetId, f.x, f.y, f.rotation, f.width, f.depth, f.height, f.locked, f.origin];
    // 仅在有离地高度时追加，落地家具的摘要与旧版一致，升级后不会误报布局更新。
    return f.elevation == null ? fields : [...fields, f.elevation];
  });
  // 同理，仅在运营改过墙体或空间名时追加。
  const structure = seed.rooms || seed.structure ? [canonicalJson(finalStructure(seed))] : [];
  const canonical = JSON.stringify([seed.schemaVersion, seed.catalogVersion, seed.generatorVersion, furniture, ...structure]);
  return `v1:${fnv1a32(canonical, 0x811c9dc5, 0x01000193)}${fnv1a32(canonical, 0x9e3779b9, 0x85ebca6b)}`;
}

/** 用户拒绝“恢复原始户型”时记录的摘要；此时平台已没有种子。 */
export const NO_SEED_SIGNATURE = "none";

/** 判断方案是否经过用户手动编辑；老缓存缺省 userEdited 时按是否存在 origin="user" 家具兜底。 */
export function isPlanUserEdited(record: Pick<LocalPlanRecord, "userEdited" | "document">): boolean {
  if (typeof record.userEdited === "boolean") return record.userEdited;
  return Object.values(record.document.furniture).some(item => item.origin === "user");
}

export function uuid() { return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => { const r = Math.floor(Math.random() * 16); return (c === "x" ? r : (r & 3) | 8).toString(16); }); }
export function planStorage(owner: string, planId: string) {
  const fs = wx.getFileSystemManager();
  // 沿用本机文件位置，旧方案迁移只保留文档，不保留上传状态。
  const dir = `${wx.env.USER_DATA_PATH}/plan-cache/system_default/${encodeURIComponent(owner)}`;
  const path = `${dir}/${encodeURIComponent(planId)}.json`;
  return {
    read(): LocalPlanRecord | null {
      try { fs.accessSync(path); } catch { return null; }
      const data = JSON.parse(fs.readFileSync(path, "utf8") as string) as LocalPlanRecord & { deleting?: boolean; status?: string };
      // 已删方案不复活；重新选择该户型可以直接建立新本地方案。
      if (data.deleting || data.status === "deleted") return null;
      if (!data.id || data.document?.source?.kujialePlanId !== planId || !data.document.rooms || !data.document.furniture)
        throw new Error("本地方案文件损坏，已保留原文件");
      return {
        id: data.id,
        document: data.document,
        importIssues: data.importIssues ?? [],
        ...(data.generation?.version === 1 ? { generation: data.generation } : {}),
        ...(typeof data.userEdited === "boolean" ? { userEdited: data.userEdited } : {}),
        ...(typeof data.seedSynced === "boolean" ? { seedSynced: data.seedSynced } : {}),
        ...(data.seedSignature === null || typeof data.seedSignature === "string" ? { seedSignature: data.seedSignature } : {}),
        ...(typeof data.dismissedSeedSignature === "string" ? { dismissedSeedSignature: data.dismissedSeedSignature } : {}),
        ...(data.structureSync?.base && data.structureSync.rooms && data.structureSync.userRooms ? { structureSync: data.structureSync } : {}),
      };
    },
    save(data: LocalPlanRecord) {
      try { fs.accessSync(dir); } catch { fs.mkdirSync(dir, true); }
      fs.writeFileSync(`${path}.tmp`, JSON.stringify(data), "utf8");
      fs.renameSync(`${path}.tmp`, path);
    },
    remove() {
      try { fs.accessSync(path); } catch { return; }
      fs.unlinkSync(path);
    },
  };
}
export class LocalPlan {
  constructor(readonly owner: string, readonly planId: string, private record: LocalPlanRecord) {}
  get document() { return this.record.document; }
  get structureSync() { return this.record.structureSync; }
  get userEdited() { return isPlanUserEdited(this.record); }
  private check() {
    if (getSession()?.user_id !== this.owner) throw new Error("账号已切换，请重新打开户型");
    const storage = planStorage(this.owner, this.planId), latest = storage.read();
    if (!latest || latest.id !== this.record.id) throw new Error("本地方案已更换，请重新打开户型");
    return storage;
  }
  save(document: Document, options?: SavePlanOptions) {
    const storage = this.check();
    if (readOnly(document)) throw new Error("请更新小程序后编辑此方案");
    if (document.source.kujialePlanId !== this.planId || document.source.structureSnapshotId !== this.record.document.source.structureSnapshotId)
      throw new Error("户型已更换，请重新打开");
    const changed = JSON.stringify(document) !== JSON.stringify(this.record.document);
    const nextUserEdited = options?.userEdited !== undefined
      ? options.userEdited
      : changed ? true : this.record.userEdited;
    const next: LocalPlanRecord = {
      ...this.record,
      document: clone(document),
      ...(typeof nextUserEdited === "boolean" ? { userEdited: nextUserEdited } : {}),
      ...(options?.seedSynced !== undefined ? { seedSynced: options.seedSynced } : {}),
      ...(options?.seedSignature !== undefined ? { seedSignature: options.seedSignature } : {}),
      ...(options?.structureSync ? { structureSync: options.structureSync } : {}),
    };
    if (options?.dismissedSeedSignature === null) {
      delete next.dismissedSeedSignature;
    } else if (typeof options?.dismissedSeedSignature === "string") {
      next.dismissedSeedSignature = options.dismissedSeedSignature;
    }
    storage.save(next); this.record = next;
  }
  dismissSeedUpdate(signature: string) {
    const storage = this.check();
    const next: LocalPlanRecord = { ...this.record, dismissedSeedSignature: signature };
    storage.save(next); this.record = next;
  }
  remove() { this.check().remove(); }
}
