// 同户型连续对话持久化（按用户 + 户型隔离存储）与服务端历史任务合并还原。
import type { RenderJobStatus } from "../../models/render";
import type { RenderJobListItem } from "../../services/api";

export interface StudioChatMessage {
  id: string;
  role: "ai" | "user";
  text: string;
  roomId?: string;
  roomLabel?: string;
  jobId?: string;
  version?: number;
  imageUrl?: string;
  baseImageUrl?: string;
  styleTemplateId?: string;
  status?: RenderJobStatus;
  isError?: boolean;
  createdAt?: number;
}

export interface StudioGalleryItem {
  jobId: string;
  roomId: string;
  roomLabel: string;
  roomType: string;
  focalZone: string;
  version: number;
  imageUrl: string;
  baseImageUrl: string;
  styleTemplateId: string;
  userPrompt: string;
  updatedAt: number;
}

const STORAGE_PREFIX = "ai-interior-render-chat:v1";
const MAX_MESSAGES = 60;

const isHttpUrl = (url?: string | null): boolean =>
  Boolean(url && (url.startsWith("http://") || url.startsWith("https://")));

function storageKey(userId: string, planKey: string): string {
  return `${STORAGE_PREFIX}:${userId}:${planKey}`;
}

export function loadStudioChat(userId: string, planKey: string): StudioChatMessage[] {
  if (!userId || !planKey) return [];
  try {
    const raw = wx.getStorageSync(storageKey(userId, planKey)) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (item): item is StudioChatMessage =>
        Boolean(item)
        && typeof item === "object"
        && typeof (item as StudioChatMessage).id === "string"
        && ((item as StudioChatMessage).role === "ai" || (item as StudioChatMessage).role === "user")
        && typeof (item as StudioChatMessage).text === "string",
    );
  } catch {
    return [];
  }
}

export function saveStudioChat(
  userId: string,
  planKey: string,
  messages: readonly StudioChatMessage[],
): void {
  if (!userId || !planKey) return;
  try {
    wx.setStorageSync(storageKey(userId, planKey), messages.slice(-MAX_MESSAGES));
  } catch {
    // 忽略存储配额不足等非阻断异常。
  }
}

/** 从服务端历史任务列表提取当前户型的所有已成功效果图（按新到旧排序）。 */
export function buildGalleryFromJobs(
  jobs: readonly RenderJobListItem[],
  snapshotId?: string,
  sourcePlanKey?: string,
): StudioGalleryItem[] {
  const result: StudioGalleryItem[] = [];
  const seen = new Set<string>();
  for (const job of jobs) {
    if (job.status !== "SUCCEEDED" || !isHttpUrl(job.result_image_url)) continue;
    if (seen.has(job.id)) continue;
    if (snapshotId || sourcePlanKey) {
      const snap = job.floor_plan_snapshot;
      const matchesSnap = Boolean(snapshotId && snap?.id === snapshotId);
      const matchesPlan = Boolean(sourcePlanKey && snap?.source_plan_id === sourcePlanKey);
      if (snap && !matchesSnap && !matchesPlan) continue;
    }
    seen.add(job.id);
    const ts = Date.parse(job.updated_at || job.created_at || "") || 0;
    result.push({
      jobId: job.id,
      roomId: job.room_id || "",
      roomLabel: job.room_label || "空间",
      roomType: "",
      focalZone: job.focal_zone || "default",
      version: job.version ?? 1,
      imageUrl: job.result_image_url!,
      baseImageUrl: job.preview_image_url || job.base_image_url || "",
      styleTemplateId: job.style_template?.id || "",
      userPrompt: job.user_prompt || "",
      updatedAt: ts,
    });
  }
  result.sort((a, b) => b.updatedAt - a.updatedAt || b.version - a.version);
  return result;
}

/**
 * 将服务端拉回的最新效果图合并到对话流中：
 * - 已存在的 jobId 刷新最新签名 imageUrl / baseImageUrl；
 * - 本机缺失的历史成功任务按时间升序自动补建为历史对话气泡，保证换设备/清缓存后仍可查看。
 */
export function mergeServerGalleryIntoChat(
  existing: readonly StudioChatMessage[],
  gallery: readonly StudioGalleryItem[],
): StudioChatMessage[] {
  const byJobId = new Map(gallery.map(item => [item.jobId, item]));
  const presentJobIds = new Set<string>();

  const refreshed = existing.map(msg => {
    if (!msg.jobId) return msg;
    presentJobIds.add(msg.jobId);
    const fresh = byJobId.get(msg.jobId);
    if (!fresh) return msg;
    return {
      ...msg,
      imageUrl: fresh.imageUrl,
      baseImageUrl: fresh.baseImageUrl || msg.baseImageUrl,
      status: "SUCCEEDED" as const,
      roomLabel: fresh.roomLabel || msg.roomLabel,
      version: fresh.version,
    };
  });

  const missing = [...gallery]
    .filter(item => !presentJobIds.has(item.jobId))
    .sort((a, b) => a.updatedAt - b.updatedAt || a.version - b.version);

  const appended: StudioChatMessage[] = [];
  for (const item of missing) {
    if (item.userPrompt) {
      appended.push({
        id: `hist-u-${item.jobId}`,
        role: "user",
        text: `${item.roomLabel} · ${item.userPrompt}`,
        roomId: item.roomId,
        roomLabel: item.roomLabel,
        createdAt: item.updatedAt,
      });
    }
    appended.push({
      id: `hist-a-${item.jobId}`,
      role: "ai",
      text: `${item.roomLabel} · v${item.version} 已生成`,
      roomId: item.roomId,
      roomLabel: item.roomLabel,
      jobId: item.jobId,
      version: item.version,
      imageUrl: item.imageUrl,
      baseImageUrl: item.baseImageUrl,
      styleTemplateId: item.styleTemplateId,
      status: "SUCCEEDED",
      createdAt: item.updatedAt,
    });
  }

  return [...appended, ...refreshed].slice(-MAX_MESSAGES);
}
