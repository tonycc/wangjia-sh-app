import type { components } from "@tonycc/api-client";
import { clone, readOnly, type Document } from "./model";
type Write = components["schemas"]["SavePlanDocument"];
type Result = components["schemas"]["PlanDocumentResult"];
type Ack = components["schemas"]["PlanWriteResult"];
export type SyncStatus = "synced" | "pending" | "uploading" | "offline" | "conflict" | "competition" | "deleted" | "deleting" | "blocked";
export interface CachedPlan {
  id: string;
  document: Document;
  localSeq: number;
  syncedSeq: number;
  revision: number;
  remoteAhead?: boolean;
  importIssues?: string[];
  inFlight?: {
    seq: number;
    request: Write;
  };
  deleting: boolean;
  status: SyncStatus;
}
export interface SyncPorts {
  uuid(): string;
  save(cache: CachedPlan): void;
  remove(): void;
  get(): Promise<Result>;
  put(id: string, body: Write): Promise<Ack>;
  delete(id: string): Promise<void>;
  changed?(cache: CachedPlan): void;
}
export type SyncFailure = {
  statusCode?: number;
  detail?: {
    code?: string;
    current_revision?: number;
    instance_id?: string;
    source?: Document["source"];
  };
};
const sameSource = (a: Document, b: Document) => a.source.kujialePlanId === b.source.kujialePlanId && a.source.structureSnapshotId === b.source.structureSnapshotId;
export class PlanSync {
  cache: CachedPlan;
  private sending = false;
  private failures = 0;
  // 删除、另存和显式选择会使旧异步操作失效；响应只更新所属操作的实例。
  private epoch = 0;
  private current(epoch: number, id: string) { return this.epoch === epoch && this.cache.id === id; }
  constructor(cache: CachedPlan, private ports: SyncPorts) { this.cache = clone(cache); }
  static fresh(document: Document, id: string): CachedPlan { return { id, document: clone(document), localSeq: 1, syncedSeq: 0, revision: 0, deleting: false, status: "pending" }; }
  get retryDelay() { return Math.min(60000, 2000 * 2 ** Math.max(0, this.failures - 1)); }
  private persist() { this.ports.save(clone(this.cache)); this.ports.changed?.(this.cache); }
  edit(document: Document) {
    if (this.cache.deleting || this.cache.status === "deleted" || readOnly(document))
      throw new Error("当前方案不可编辑");
    this.cache.document = clone(document);
    this.cache.localSeq++;
    if (["synced", "pending"].includes(this.cache.status))
      this.cache.status = "pending";
    this.persist();
  }
  private failure(error: unknown) {
    const e = error as SyncFailure;
    if (e.statusCode === 404 || e.statusCode === 410)
      this.cache.status = "deleted";
    else if (e.statusCode === 409)
      this.cache.status = e.detail?.code === "instance_conflict" ? "competition" : "conflict";
    else if (e.statusCode && e.statusCode < 500)
      this.cache.status = "blocked";
    else {
      this.cache.status = "offline";
      this.failures++;
    }
    this.persist();
  }
  detach(){this.ports.changed=undefined;}
  private async pullAcknowledged(){
    const epoch = this.epoch, id = this.cache.id;
    const remote=await this.ports.get();
    if (!this.current(epoch, id)) return;
    if(remote.id!==this.cache.id){this.cache.status="deleted";this.persist();}
    else if(this.cache.localSeq>this.cache.syncedSeq){this.cache.status="conflict";this.persist();}
    else this.load(remote);
  }
  private load(remote: Result) {
    const importIssues = sameSource(this.cache.document, remote.document) ? this.cache.importIssues : undefined;
    this.cache = { id: remote.id, document: clone(remote.document), revision: remote.revision,
      localSeq: 0, syncedSeq: 0, deleting: false, status: "synced", importIssues };
    this.persist();
    this.epoch++;
  }
  async resume() {
    if (this.sending) return;
    const epoch = this.epoch, id = this.cache.id;
    if (this.cache.deleting)
      return this.flush();
    // 重启后必须先确认持久化的在途请求，再读取远端。
    if (this.cache.inFlight) {
      this.cache.status = "pending";
      await this.flush();
      if (!this.current(epoch, id)) return;
      if (this.cache.inFlight || ["conflict", "competition", "deleted", "blocked"].includes(this.cache.status))
        return;
    }
    try {
      const remote = await this.ports.get();
      if (!this.current(epoch, id)) return;
      if (remote.id !== this.cache.id) {
        this.cache.status = this.cache.revision > 0 ? "deleted" : "competition";
        this.persist();
        return;
      }
      if (this.cache.localSeq === this.cache.syncedSeq) {
        this.load(remote);
        return;
      }
      if (remote.revision !== this.cache.revision) {
        this.cache.status = "conflict";
        this.persist();
        return;
      }
      this.cache.status = "pending";
      this.persist();
      await this.flush();
    }
    catch (error) {
      if (!this.current(epoch, id)) return;
      const e = error as SyncFailure;
      if (e.statusCode === 404 && this.cache.revision === 0) {
        this.cache.status = "pending";
        await this.flush();
      }
      else
        this.failure(error);
    }
  }
  async flush(): Promise<void> {
    if (this.sending)
      return;
    if (!this.cache.deleting && ["conflict", "competition", "deleted", "blocked"].includes(this.cache.status))
      return;
    if (!this.cache.deleting && readOnly(this.cache.document)) {
      this.cache.status = "blocked";
      this.persist();
      return;
    }
    const sendingId=this.cache.id, epoch = this.epoch;
    const deletingAtStart = this.cache.deleting;
    this.sending = true;
    try {
      if (this.cache.deleting) {
        await this.ports.delete(sendingId);
        if (!this.current(epoch, sendingId)) return;
        this.cache.status = "deleted";
        this.ports.remove();
        this.ports.changed?.(this.cache);
        return;
      }
      if(this.cache.remoteAhead){await this.pullAcknowledged();return;}
      if (!this.cache.inFlight) {
        if (this.cache.localSeq === this.cache.syncedSeq)
          return;
        this.cache.inFlight = { seq: this.cache.localSeq, request: { plan_id: this.cache.document.source.kujialePlanId,
            document: clone(this.cache.document), base_revision: this.cache.revision, upload_id: this.ports.uuid(),
            ...(this.cache.revision === 0 ? { structure_snapshot_id: this.cache.document.source.structureSnapshotId } : {}) } };
      }
      this.cache.status = "uploading";
      this.persist();
      const id = this.cache.id, flight = this.cache.inFlight, ack = await this.ports.put(id, clone(flight.request));
      if (!this.current(epoch, sendingId) || this.cache.deleting || id !== this.cache.id)
        return;
      this.cache.syncedSeq = flight.seq;
      this.cache.revision = ack.acknowledged_revision;
      delete this.cache.inFlight;
      this.failures = 0;
      if (ack.current_revision > ack.acknowledged_revision) {
        if (this.cache.localSeq > flight.seq) {
          this.cache.status = "conflict";
          this.persist();
        }
        else {
          this.cache.remoteAhead=true;
          this.persist();
          await this.pullAcknowledged();
        }
      }
      else {
        this.cache.status = this.cache.localSeq > flight.seq ? "pending" : "synced";
        this.persist();
      }
    }
    catch (error) {
      if (!this.current(epoch, sendingId)) return;
      if (!this.cache.deleting)
        this.failure(error);
      else if (this.cache.status !== "deleted") {
        this.failures++;
        this.persist();
      }
    }
    finally {
      this.sending = false;
      this.ports.changed?.(this.cache);
    }
    // 删除标记可在 PUT 在途时写入；响应后立即处理，不再发 PUT。
    if (!deletingAtStart && this.cache.deleting && this.cache.status !== "deleted")
      return this.flush();
  }
  async delete() {
    const epoch = ++this.epoch, id = this.cache.id;
    this.cache.deleting = true;
    this.cache.status = "deleting";
    this.persist();
    // DELETE 无需等待 PUT，服务端归属锁与永久墓碑保证迟到 PUT 无效。
    try {
      await this.ports.delete(id);
      if (!this.current(epoch, id)) return;
      this.cache.status = "deleted";
      this.ports.remove();
      this.ports.changed?.(this.cache);
    }
    catch {
      if (!this.current(epoch, id)) return;
      this.failures++;
      this.persist();
    }
  }
  async useCloud() {
    const epoch = ++this.epoch, id = this.cache.id, seq = this.cache.localSeq;
    const remote = await this.ports.get();
    if (!this.current(epoch, id)) return;
    if (this.cache.localSeq !== seq) {
      this.cache.status = "conflict";
      this.persist();
      return;
    }
    this.load(remote);
  }
  async overwrite() {
    const epoch = ++this.epoch, id = this.cache.id;
    const remote = await this.ports.get();
    if (!this.current(epoch, id)) return;
    if (!sameSource(this.cache.document, remote.document))
      throw new Error("两端源快照不同，请使用云端方案，或确认删除云端后另存");
    delete this.cache.remoteAhead;
    this.cache.id = remote.id;
    this.cache.revision = remote.revision;
    delete this.cache.inFlight;
    this.cache.localSeq++;
    this.cache.status = "pending";
    this.persist();
    await this.flush();
  }
  async replaceDifferentSource() {
    const epoch = ++this.epoch, id = this.cache.id;
    const remote = await this.ports.get();
    if (!this.current(epoch, id)) return;
    await this.ports.delete(remote.id);
    if (!this.current(epoch, id)) return;
    await this.saveAsNew();
  }
  async saveAsNew() { this.epoch++; const importIssues = this.cache.importIssues; this.cache = { ...PlanSync.fresh(this.cache.document, this.ports.uuid()), importIssues }; this.persist(); await this.flush(); }
}
