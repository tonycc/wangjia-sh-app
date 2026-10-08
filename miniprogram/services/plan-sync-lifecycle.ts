// 同步在主包可用；冷启动退出也能恢复缓存，不加载几何或渲染分包。
import { planCache, syncPorts } from "./plan-document/cloud";
import { PlanSync } from "./plan-document/sync";
interface PendingPlan {
  pending(): boolean;
  flush(): Promise<void>;
}
const plans = new Map<string, {
  owner: string;
  plan: PendingPlan;
}>();
export function registerPlanSync(owner: string, planId: string, plan: PendingPlan) { plans.set(`${owner}:${planId}`, { owner, plan }); }
export async function flushPlansBeforeLogout(owner: string): Promise<boolean> {
  const own = [...plans.values()].filter(entry => entry.owner === owner);
  for (const entry of own)
    if (entry.plan.pending()) {
      try {
        await entry.plan.flush();
      }
      catch { /* 保留缓存并由调用方提示。 */ }
    }
  // 冷启动后未打开的方案不在内存注册表中，也须恢复并尝试同步。
  const fs = wx.getFileSystemManager();
  const dir = `${wx.env.USER_DATA_PATH}/plan-cache/system_default/${encodeURIComponent(owner)}`;
  let allSynced = own.every(entry => !entry.plan.pending());
  try { fs.accessSync(dir); }
  catch { return allSynced; }
  try {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".json")) continue;
      const planId = decodeURIComponent(file.slice(0, -5));
      if (plans.has(`${owner}:${planId}`)) continue;
      const cache = planCache(owner, planId).read();
      if (!cache || cache.status === "deleted") continue;
      const sync = new PlanSync(cache, syncPorts(owner, planId));
      const pending = () => sync.cache.status !== "deleted" && (sync.cache.deleting
        || !!sync.cache.inFlight || sync.cache.localSeq > sync.cache.syncedSeq);
      if (pending()) {
        const plan = { pending, flush: async () => { await sync.resume(); await sync.flush(); } };
        registerPlanSync(owner, planId, plan);
        try { await plan.flush(); } catch { /* 保留文件并提示。 */ }
        if (pending()) allSynced = false;
      }
    }
    return allSynced;
  }
  catch { return false; } // 无法确认缓存状态时保留文件并提示，不能误报全部同步。
}
