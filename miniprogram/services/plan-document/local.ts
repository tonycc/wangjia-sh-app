import { getSession } from "../api";
import { clone, readOnly, type Document } from "./model";

// 仅记录首次自动生成的诊断；用户编辑后的状态仍从当前文档重新校验。
export interface GenerationDiagnostics {
  version: 1;
  rooms: { roomId: string; grade: string; reasons: string[]; checks: number; combinations: number }[];
  housePassed: boolean;
}
export interface LocalPlanRecord { id: string; document: Document; importIssues: string[]; generation?: GenerationDiagnostics }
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
      return { id: data.id, document: data.document, importIssues: data.importIssues ?? [], ...(data.generation?.version === 1 ? { generation: data.generation } : {}) };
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
  private check() {
    if (getSession()?.user_id !== this.owner) throw new Error("账号已切换，请重新打开户型");
    const storage = planStorage(this.owner, this.planId), latest = storage.read();
    if (!latest || latest.id !== this.record.id) throw new Error("本地方案已更换，请重新打开户型");
    return storage;
  }
  save(document: Document) {
    const storage = this.check();
    if (readOnly(document)) throw new Error("请更新小程序后编辑此方案");
    if (document.source.kujialePlanId !== this.planId || document.source.structureSnapshotId !== this.record.document.source.structureSnapshotId)
      throw new Error("户型已更换，请重新打开");
    const next = { ...this.record, document: clone(document) };
    storage.save(next); this.record = next;
  }
  remove() { this.check().remove(); }
}
