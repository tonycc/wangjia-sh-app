import type { ConfirmRoom } from "./plan-view";

export type LayoutDecorStyle = "light-luxury" | "modern-minimal" | "warm-wood";

export type LayoutFailedRoomSummary = {
  room_id: string;
  room_label: string;
};

/** 服务端仅在显式部分成功模式下返回失败空间。 */
export function hasPartialLayoutFailures(
  failedRooms: readonly LayoutFailedRoomSummary[] | undefined,
): boolean {
  return Boolean(failedRooms && failedRooms.length > 0);
}

/**
 * 布局页鸟瞰 3D 家具进度：房间 preview-artifact 准备占前 20%，真实模型逐件加载占后 80%。
 * 模型全部回调后仍停在 99%，由 settled 事件把遮罩安全收起并写成 100%。
 */
export function layoutFurnitureLoadProgressPercent(input: {
  artifactDone: boolean;
  artifactEndPercent?: number;
  artifactStartPercent?: number;
  artifactsLoaded: number;
  artifactsTotal: number;
  modelsLoaded: number;
  modelsTotal: number;
}): number {
  if (!input.artifactDone) {
    const start = Math.max(
      0,
      Math.min(19, Math.round(input.artifactStartPercent ?? 8)),
    );
    const end = Math.max(
      start,
      Math.min(19, Math.round(input.artifactEndPercent ?? 19)),
    );
    if (input.artifactsTotal <= 0) {
      return start;
    }
    const loaded = Math.max(0, Math.min(input.artifactsLoaded, input.artifactsTotal));
    return Math.min(end, start + Math.round((loaded / input.artifactsTotal) * (end - start)));
  }
  if (input.modelsTotal <= 0) {
    return 100;
  }
  const loaded = Math.max(0, Math.min(input.modelsLoaded, input.modelsTotal));
  return Math.min(99, 20 + Math.round((loaded / input.modelsTotal) * 80));
}

/**
 * 把离散任务进度逐步追到目标值；目标倒退时保持当前值，避免并发回调或内部重建
 * 让用户看到百分比反向跳动。
 */
export function nextLayoutFurnitureDisplayProgress(
  currentProgress: number,
  targetProgress: number,
): number {
  const current = Math.max(0, Math.min(100, Math.round(currentProgress) || 0));
  const target = Math.max(0, Math.min(100, Math.round(targetProgress) || 0));
  if (target <= current) {
    return current;
  }
  return Math.min(target, current + 3);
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

/** 所有候选模型完成尝试即可关闭遮罩；失败项跳过，成功项继续显示。 */
export function didSettleAllLayoutFurnitureModels(input: {
  failed: number;
  loaded: number;
  total: number;
}): boolean {
  return input.loaded + input.failed === input.total;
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
