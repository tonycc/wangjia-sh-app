import type {
  StructureLayout,
  StructureSnapshot,
} from "../../../services/api";

const RENDER_SPACE_HANDOFF_TTL_MS = 30_000;

export interface RenderSpaceHandoff {
  layout: StructureLayout;
  sourcePlanId: string;
  snapshotId: string;
  structure: StructureSnapshot;
  styleId: string;
}

interface StoredRenderSpaceHandoff extends RenderSpaceHandoff {
  createdAt: number;
}

let pendingHandoff: StoredRenderSpaceHandoff | null = null;

/**
 * 布局确认页与效果页位于同一分包和 JS 运行时，使用一次性内存交接避免把大体积
 * 结构数据塞进 URL 或持久化 storage。目标页消费后立即清空，防止后续入口误用。
 */
export function stageRenderSpaceHandoff(
  handoff: RenderSpaceHandoff,
  now = Date.now(),
): void {
  pendingHandoff = { ...handoff, createdAt: now };
}

export function takeRenderSpaceHandoff(
  identity: Pick<RenderSpaceHandoff, "snapshotId" | "sourcePlanId" | "styleId">,
  now = Date.now(),
): RenderSpaceHandoff | null {
  const candidate = pendingHandoff;
  pendingHandoff = null;
  if (
    !candidate
    || now - candidate.createdAt > RENDER_SPACE_HANDOFF_TTL_MS
    || candidate.sourcePlanId !== identity.sourcePlanId
    || candidate.snapshotId !== identity.snapshotId
    || candidate.styleId !== identity.styleId
    || candidate.layout.structure_snapshot_id !== identity.snapshotId
    || candidate.structure.id !== identity.snapshotId
  ) {
    return null;
  }
  return {
    layout: candidate.layout,
    sourcePlanId: candidate.sourcePlanId,
    snapshotId: candidate.snapshotId,
    structure: candidate.structure,
    styleId: candidate.styleId,
  };
}

export function clearRenderSpaceHandoff(snapshotId?: string): void {
  if (!snapshotId || pendingHandoff?.snapshotId === snapshotId) {
    pendingHandoff = null;
  }
}
