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

/** 部分布局成功时生成简短、非阻断的空间提示。 */
export function layoutPartialWarning(
  failedRooms: readonly LayoutFailedRoomSummary[] | undefined,
): string {
  if (!hasPartialLayoutFailures(failedRooms)) {
    return "";
  }
  const failures = failedRooms ?? [];
  const labels = Array.from(new Set(
    failures
      .map((room) => room.room_label.trim())
      .filter((label) => label.length > 0),
  ));
  let subject = labels[0] || "该空间";
  if (failures.length > 1) {
    subject = labels.length > 0
      ? `${labels.slice(0, 2).join("、")}等${failures.length}个空间`
      : `${failures.length}个空间`;
  }
  return `${subject}暂未生成家具布局，已跳过；其他空间可继续预览和渲染`;
}

/** 布局确认页的 PUT 要求整户成功，部分布局只能查看，不能调整家具。 */
export function layoutPartialReadOnlyWarning(
  failedRooms: readonly LayoutFailedRoomSummary[] | undefined,
): string {
  const warning = layoutPartialWarning(failedRooms);
  return warning ? `${warning}；部分布局暂不支持调整家具` : "";
}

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
