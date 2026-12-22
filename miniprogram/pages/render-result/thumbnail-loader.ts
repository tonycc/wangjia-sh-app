// 按需加载设计分包内的视角缩略图与交互预览渲染器；单独成模块便于测试替换。
import type {
  RoomCameraPreviewer,
  RoomThumbnailRenderer,
  createRoomSafePointChecker,
  exportFloorplan,
} from "../../pkg-design/lib/plan-editor/view3d/thumbnails";

export type ThumbnailModule = {
  RoomThumbnailRenderer: typeof RoomThumbnailRenderer;
  RoomCameraPreviewer: typeof RoomCameraPreviewer;
  exportFloorplan: typeof exportFloorplan;
  createRoomSafePointChecker?: typeof createRoomSafePointChecker;
};

export function loadThumbnailModule(): Promise<ThumbnailModule> {
  return require.async("../../pkg-design/lib/plan-editor/view3d/thumbnails") as Promise<ThumbnailModule>;
}
