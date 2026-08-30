import type { ConfirmRoom } from "./plan-view";

export type LayoutDecorStyle = "light-luxury" | "modern-minimal" | "warm-wood";

/**
 * 布局页鸟瞰 3D 家具进度：房间 preview-artifact 准备占前 20%，真实模型逐件加载占后 80%。
 * 模型全部回调后仍停在 99%，由 settled 事件把遮罩安全收起并写成 100%。
 */
export function layoutFurnitureLoadProgressPercent(input: {
  artifactDone: boolean;
  artifactsLoaded: number;
  artifactsTotal: number;
  modelsLoaded: number;
  modelsTotal: number;
}): number {
  if (!input.artifactDone) {
    if (input.artifactsTotal <= 0) {
      return 8;
    }
    const loaded = Math.max(0, Math.min(input.artifactsLoaded, input.artifactsTotal));
    return Math.min(19, 8 + Math.round((loaded / input.artifactsTotal) * 12));
  }
  if (input.modelsTotal <= 0) {
    return 100;
  }
  const loaded = Math.max(0, Math.min(input.modelsLoaded, input.modelsTotal));
  return Math.min(99, 20 + Math.round((loaded / input.modelsTotal) * 80));
}

/** 只允许当前最终批次收起 3D 家具加载遮罩，避免旧批次同件数事件提前完成。 */
export function isCurrentLayoutFurnitureLoad(input: {
  artifactsPending: boolean;
  expectedLoadKey: number;
  expectedTotal: number;
  loadKey: number;
  total: number;
}): boolean {
  return !input.artifactsPending
    && input.expectedLoadKey > 0
    && input.loadKey === input.expectedLoadKey
    && input.total === input.expectedTotal;
}

/** 只有所有预期模型都成功加入并绘制，才允许布局页关闭家具加载遮罩。 */
export function didDisplayAllLayoutFurnitureModels(input: {
  failed: number;
  loaded: number;
  total: number;
}): boolean {
  return input.failed === 0 && input.loaded === input.total;
}

/** preview-artifact 没有为现有家具准备出可加载模型时，必须保留可恢复的错误遮罩。 */
export function layoutFurniturePreparationError(input: {
  artifactFailures: number;
  furnitureTotal: number;
  modelTotal: number;
  roomTotal: number;
}): string {
  if (input.furnitureTotal <= 0) {
    return "";
  }
  if (input.artifactFailures > 0) {
    return input.artifactFailures >= input.roomTotal
      ? "家具模型资源获取失败，请重新加载"
      : "部分房间的家具模型资源获取失败，请重新加载";
  }
  return input.modelTotal <= 0
    ? "当前方案没有返回可用的家具模型，请重新加载"
    : "";
}

export function toLayoutDecorStyle(styleCode: string): LayoutDecorStyle {
  if (styleCode === "warm_wood") {
    return "warm-wood";
  }
  if (styleCode === "light_luxury") {
    return "light-luxury";
  }
  return "modern-minimal";
}

// 彩平图用地板 CSS 颗粒，不叠照片材质；风格只改 CSS 滤镜。
export function applyRoomMaterialProfile(
  rooms: readonly ConfirmRoom[],
  style: LayoutDecorStyle,
): ConfirmRoom[] {
  void style;
  return rooms.map((room) => ({
    ...room,
    materialSrc: "",
  }));
}
