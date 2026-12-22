// 历史任务查看模式（mode === "job"）的房间列表转换与面积格式化（纯函数）。
import type { RenderJob, RenderScene } from "../../models/render";
import {
  getResultSourceLabel,
  getSceneFailureCopy,
  getSceneResultKind,
  getSceneStatusText,
  getSelectedRenderAssets,
  getSelectedSceneAsset,
  getShadowQualityText,
} from "../../models/render";
import type { RoomView } from "./plan-rooms";

const ROOM_TYPE_TEXT: Record<string, string> = {
  balcony: "阳台",
  bathroom: "卫生间",
  bedroom: "主卧",
  dining_room: "餐厅",
  kitchen: "厨房",
  living_room: "客厅",
  restaurant: "餐厅",
  second_bedroom: "次卧",
  study: "书房",
};

const ROOM_SHORT_TEXT: Record<string, string> = {
  balcony: "阳",
  bathroom: "卫",
  bedroom: "卧",
  dining_room: "餐",
  kitchen: "厨",
  living_room: "厅",
  restaurant: "餐",
  second_bedroom: "卧",
  study: "书",
};

function getRoomName(scene: RenderScene, index: number): string {
  return ROOM_TYPE_TEXT[scene.room_type] || scene.room_type || `空间 ${index + 1}`;
}

function getShortName(scene: RenderScene, roomName: string): string {
  return ROOM_SHORT_TEXT[scene.room_type] || roomName.charAt(0) || "图";
}

function isDisplayableImageUrl(imageUrl: string): boolean {
  return imageUrl.startsWith("http://") || imageUrl.startsWith("https://");
}

export function formatArea(area: number): string {
  if (area <= 0) {
    return "--";
  }
  return `${Math.round(area)}㎡`;
}

export function toJobRooms(job: RenderJob): RoomView[] {
  const scenes = job.scenes ?? [];

  if (scenes.length === 0) {
    return getSelectedRenderAssets(job)
      .filter((asset) => isDisplayableImageUrl(asset.image_url))
      .map((asset, index) => ({
        id: asset.id,
        roomName: `空间 ${index + 1}`,
        shortName: "图",
        imageUrl: asset.image_url,
        previewUrl: asset.image_url,
        isReady: true,
        placeholderTitle: "效果图已生成",
        qualityText: "尚无质量报告",
        resultKind: "ai_result",
        sourceLabel: "AI 效果图",
        statusText: "完成",
        sizeText: `${asset.width} × ${asset.height}`,
      }));
  }

  return scenes.map((scene, index) => {
    const selectedAsset = getSelectedSceneAsset(scene);
    const resultKind = getSceneResultKind(scene);
    const asset = selectedAsset && isDisplayableImageUrl(selectedAsset.image_url)
      ? selectedAsset
      : undefined;
    const isReady = Boolean(asset);
    const roomName = getRoomName(scene, index);
    const failureCopy = !asset && (
      scene.status === "FAILED" || scene.status === "SUCCEEDED"
    )
      ? getSceneFailureCopy(scene)
      : null;

    return {
      id: scene.id,
      roomName,
      shortName: getShortName(scene, roomName),
      imageUrl: asset?.image_url ?? "",
      previewUrl: asset?.image_url ?? "",
      isReady,
      placeholderTitle: (
        resultKind === "camera_preview"
          ? "当前机位预览已保留"
          : failureCopy?.title ?? `我的${roomName}效果图`
      ),
      qualityText: getShadowQualityText(scene),
      resultKind,
      sourceLabel: getResultSourceLabel(resultKind),
      statusText: failureCopy?.note ?? getSceneStatusText(scene),
      sizeText: asset ? `${asset.width} × ${asset.height}` : "",
    };
  });
}
