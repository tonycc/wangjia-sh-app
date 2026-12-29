// 按需加载设计分包内的视角缩略图、4:3 离屏底图与本地机位推荐模块；单独成模块便于测试替换。
import type {
  AiBaseFrameCaptureResult,
  RecommendedRoomCamera,
  RoomCameraPreviewer,
  RoomThumbnailRenderer,
  createRoomSafePointChecker,
  exportFloorplan,
  recommendRoomCameraViews,
} from "../../pkg-design/lib/plan-editor/view3d/thumbnails";

export type { AiBaseFrameCaptureResult, RecommendedRoomCamera };

export type ThumbnailModule = {
  RoomThumbnailRenderer: typeof RoomThumbnailRenderer;
  RoomCameraPreviewer: typeof RoomCameraPreviewer;
  exportFloorplan: typeof exportFloorplan;
  createRoomSafePointChecker?: typeof createRoomSafePointChecker;
  recommendRoomCameraViews?: typeof recommendRoomCameraViews;
};

export function loadThumbnailModule(): Promise<ThumbnailModule> {
  return require.async("../../pkg-design/lib/plan-editor/view3d/thumbnails") as Promise<ThumbnailModule>;
}
