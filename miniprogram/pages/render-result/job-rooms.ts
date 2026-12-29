// 历史任务查看模式（mode === "job"）的房间列表转换与面积格式化（纯函数）。
import type { RenderJob, RenderScene } from "../../models/render";
import {
  getJobBaseImageUrl,
  getJobResultImageUrl,
  getRenderFailureCopy,
  getResultSourceLabel,
  getSceneFailureCopy,
  getSceneResultKind,
  getSceneStatusText,
  getSelectedSceneAsset,
  isRenderJobFailed,
} from "../../models/render";
import type { FocalZone, RoomView } from "./plan-rooms";

const ROOM_TYPE_TEXT: Record<string, string> = {
  balcony: "阳台",
  bathroom: "卫生间",
  bedroom: "主卧",
  dining: "餐厅",
  dining_room: "餐厅",
  kitchen: "厨房",
  living: "客厅",
  living_dining: "客餐厅",
  living_room: "客厅",
  restaurant: "餐厅",
  second_bedroom: "次卧",
  study: "书房",
};

const ROOM_SHORT_TEXT: Record<string, string> = {
  balcony: "阳",
  bathroom: "卫",
  bedroom: "卧",
  dining: "餐",
  dining_room: "餐",
  kitchen: "厨",
  living: "厅",
  living_dining: "厅",
  living_room: "厅",
  restaurant: "餐",
  second_bedroom: "卧",
  study: "书",
};

function getRoomName(roomType?: string | null, roomLabel?: string | null, index = 0): string {
  if (roomLabel && roomLabel.trim()) return roomLabel.trim();
  if (roomType && ROOM_TYPE_TEXT[roomType]) return ROOM_TYPE_TEXT[roomType];
  return roomType || `空间 ${index + 1}`;
}

function getShortName(roomType: string | null | undefined, roomName: string): string {
  return (roomType && ROOM_SHORT_TEXT[roomType]) || roomName.charAt(0) || "图";
}

function isDisplayableImageUrl(imageUrl?: string | null): boolean {
  return Boolean(imageUrl && (imageUrl.startsWith("http://") || imageUrl.startsWith("https://")));
}

export function formatArea(area: number): string {
  if (area <= 0) {
    return "--";
  }
  return `${Math.round(area)}㎡`;
}

export function toJobRooms(job: RenderJob): RoomView[] {
  const directUrl = getJobResultImageUrl(job);
  const baseUrl = getJobBaseImageUrl(job);
  const scenes = job.scenes ?? [];

  // 0.65.0+ 单图直通任务：直接读取顶层 result_image_url / room_label / version / failure_code。
  if (scenes.length === 0 || isDisplayableImageUrl(job.result_image_url) || job.room_id) {
    const roomName = getRoomName(job.room_type, job.room_label, 0);
    const isReady = isDisplayableImageUrl(directUrl);
    const failed = !isReady && (isRenderJobFailed(job.status) || job.status === "SUCCEEDED");
    const failureCopy = failed ? getRenderFailureCopy(job) : null;
    const resultKind = isReady ? "ai_result" : failed ? "failed" : "pending";

    return [{
      id: job.room_id || job.id,
      roomId: job.room_id || undefined,
      roomType: job.room_type || undefined,
      focalZone: (job.focal_zone as FocalZone | null) ?? undefined,
      roomName,
      shortName: getShortName(job.room_type, roomName),
      imageUrl: isReady ? directUrl : "",
      baseImageUrl: baseUrl,
      previewUrl: isReady ? directUrl : "",
      isReady,
      placeholderTitle: failureCopy?.title ?? `我的${roomName}效果图`,
      qualityText: "",
      resultKind,
      sourceLabel: getResultSourceLabel(resultKind),
      statusText: failureCopy?.note ?? (isReady ? "完成" : "生成中"),
      sizeText: isReady ? "1536 × 1152" : "",
      jobId: job.id,
      version: job.version ?? 1,
      userPrompt: job.user_prompt ?? "",
    }];
  }

  return scenes.map((scene: RenderScene, index) => {
    const selectedAsset = getSelectedSceneAsset(scene);
    const resultKind = getSceneResultKind(scene);
    const asset = selectedAsset && isDisplayableImageUrl(selectedAsset.image_url)
      ? selectedAsset
      : undefined;
    const isReady = Boolean(asset);
    const roomName = getRoomName(scene.room_type, null, index);
    const failureCopy = !asset && (
      scene.status === "FAILED" || scene.status === "SUCCEEDED"
    )
      ? getSceneFailureCopy(scene)
      : null;

    return {
      id: scene.id,
      roomName,
      shortName: getShortName(scene.room_type, roomName),
      imageUrl: asset?.image_url ?? "",
      baseImageUrl: baseUrl,
      previewUrl: asset?.image_url ?? "",
      isReady,
      placeholderTitle: (
        resultKind === "camera_preview"
          ? "当前机位预览已保留"
          : failureCopy?.title ?? `我的${roomName}效果图`
      ),
      qualityText: "",
      resultKind,
      sourceLabel: getResultSourceLabel(resultKind),
      statusText: failureCopy?.note ?? getSceneStatusText(scene),
      sizeText: asset ? `${asset.width} × ${asset.height}` : "",
      jobId: job.id,
      version: job.version ?? 1,
    };
  });
}
