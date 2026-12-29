// 成片列表构建与按空间聚合工具（供「成片」页签单图与宫格视图共用）。
import type { RenderJobListItem } from "../../services/api";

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
  styleName: string;
  userPrompt: string;
  updatedAt: number;
}

const isHttpUrl = (url?: string | null): boolean =>
  Boolean(url && (url.startsWith("http://") || url.startsWith("https://")));

/** 从服务端历史任务列表提取当前户型的全部已成功成片（按新到旧排序）。 */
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
      styleName: job.style_template?.name || "",
      userPrompt: job.user_prompt || "",
      updatedAt: ts,
    });
  }
  result.sort((a, b) => b.updatedAt - a.updatedAt || b.version - a.version);
  return result;
}
