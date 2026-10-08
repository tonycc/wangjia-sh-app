import { request, getSession, ApiError } from "../api";
import type { CachedPlan, SyncPorts } from "./sync";
export function uuid() { return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => { const r = Math.floor(Math.random() * 16); return (c === "x" ? r : (r & 3) | 8).toString(16); }); }
export function planCache(userId: string, planId: string) {
  const fs = wx.getFileSystemManager();
  const dir = `${wx.env.USER_DATA_PATH}/plan-cache/system_default/${encodeURIComponent(userId)}`;
  const path = `${dir}/${encodeURIComponent(planId)}.json`;
  return {
    read(): CachedPlan | null {
      try {
        fs.accessSync(path);
      }
      catch {
        return null;
      }
      const data = JSON.parse(fs.readFileSync(path, "utf8") as string) as CachedPlan;
      if (!data.id || data.document?.source?.kujialePlanId !== planId || !Number.isInteger(data.localSeq) || !Number.isInteger(data.revision))
        throw new Error("本地方案缓存损坏，已保留文件，请勿覆盖");
      return data;
    },
    save(data: CachedPlan) {
      // 微信即使 recursive=true，也会对已存在的目录抛错；仅在缺失时创建。
      try { fs.accessSync(dir); }
      catch { fs.mkdirSync(dir, true); }
      fs.writeFileSync(`${path}.tmp`, JSON.stringify(data), "utf8");
      fs.renameSync(`${path}.tmp`, path);
    },
    remove() { try {
      fs.accessSync(path);
    }
    catch {
      return;
    } fs.unlinkSync(path); },
  };
}
export function syncPorts(owner: string, planId: string, onChange?: (cache: CachedPlan) => void): SyncPorts {
  const storage = planCache(owner, planId);
  const guarded = async <T>(run: () => Promise<T>) => {
    if (getSession()?.user_id !== owner)
      throw new ApiError("账号已切换", 401);
    const result = await run();
    if (getSession()?.user_id !== owner)
      throw new ApiError("账号已切换", 401);
    return result;
  };
  const ports: SyncPorts = { uuid, save: data => storage.save(data), remove: () => storage.remove(), changed: onChange,
    get: () => guarded(() => request({ method: "GET", path: `/api/v1/floorplans/${encodeURIComponent(planId)}/plan-document`, auth: true })),
    put: (id, body) => guarded(() => request({ method: "PUT", path: `/api/v1/plan-documents/${id}`, body, auth: true })),
    delete: id => guarded(() => request({ method: "DELETE", path: `/api/v1/plan-documents/${id}`, auth: true })),
  };
  return ports;
}
