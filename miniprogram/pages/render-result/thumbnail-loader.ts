// 按需加载设计分包内的视角缩略图渲染器；单独成模块便于测试替换。
import type { RoomThumbnailRenderer, exportFloorplan } from "../../pkg-design/lib/plan-editor/view3d/thumbnails";

export type ThumbnailModule = {
  RoomThumbnailRenderer: typeof RoomThumbnailRenderer;
  exportFloorplan: typeof exportFloorplan;
};

export function loadThumbnailModule(): Promise<ThumbnailModule> {
  return require.async("../../pkg-design/lib/plan-editor/view3d/thumbnails") as Promise<ThumbnailModule>;
}
