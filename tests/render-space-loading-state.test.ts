import { describe, expect, it } from "vitest";

import type { RenderJob, RenderJobListItem } from "../miniprogram/services/api";
import {
  canRecoverFailedRenderJob,
  canApplyRoomImageResult,
  isRenderJobRestoreCompatible,
  isRenderSpacePresentationCurrent,
  renderPollDelayMs,
  selectRenderRestoreCandidates,
} from "../miniprogram/pkg-design/lib/render-space";

function listJob(input: {
  createdAt: string;
  id: string;
  planId?: string;
  status?: RenderJobListItem["status"];
  styleId?: string;
  updatedAt?: string;
}): RenderJobListItem {
  return {
    id: input.id,
    status: input.status ?? "SUCCEEDED",
    completed_scene_count: 1,
    failed_scene_count: 0,
    created_at: input.createdAt,
    updated_at: input.updatedAt,
    floor_plan_snapshot: input.planId
      ? { source_plan_id: input.planId }
      : null,
    style_template: input.styleId
      ? { id: input.styleId }
      : null,
  } as unknown as RenderJobListItem;
}

function detailJob(snapshotId: string, styleId: string): RenderJob {
  return {
    id: "job-1",
    status: "SUCCEEDED",
    user_id: "user-1",
    structure_snapshot: { id: snapshotId },
    style_template: { id: styleId },
  } as unknown as RenderJob;
}

describe("设计效果页加载状态", () => {
  it("历史候选按户型和已知风格过滤，并按最近更新时间倒序", () => {
    const candidates = selectRenderRestoreCandidates([
      listJob({ createdAt: "2026-08-01T00:00:00Z", id: "older", planId: "plan-1", styleId: "style-1" }),
      listJob({ createdAt: "2026-08-03T00:00:00Z", id: "wrong-style", planId: "plan-1", styleId: "style-2" }),
      listJob({ createdAt: "2026-08-04T00:00:00Z", id: "wrong-plan", planId: "plan-2", styleId: "style-1" }),
      listJob({ createdAt: "2026-08-02T00:00:00Z", id: "newer", planId: "plan-1", styleId: "style-1" }),
      // 列表缺风格时交给详情严格校验，不能在列表阶段误删。
      listJob({ createdAt: "2026-08-05T00:00:00Z", id: "style-pending", planId: "plan-1" }),
    ], "plan-1", "style-1");

    expect(candidates.map((job) => job.id)).toEqual([
      "style-pending",
      "newer",
      "older",
    ]);
  });

  it("历史候选达到上限时仍优先保留正在重试的旧任务", () => {
    const completed = Array.from({ length: 30 }, (_, index) => listJob({
      createdAt: new Date(Date.UTC(2026, 7, 1, 0, 0, index)).toISOString(),
      id: `completed-${index}`,
      planId: "plan-1",
      styleId: "style-1",
      updatedAt: new Date(Date.UTC(2026, 7, 2, 0, 0, index)).toISOString(),
    }));
    const retrying = listJob({
      createdAt: "2025-01-01T00:00:00Z",
      id: "old-retrying-job",
      planId: "plan-1",
      status: "RENDERING",
      styleId: "style-1",
      updatedAt: "2026-08-03T00:00:00Z",
    });

    const candidates = selectRenderRestoreCandidates(
      [...completed, retrying],
      "plan-1",
      "style-1",
    );

    expect(candidates).toHaveLength(24);
    expect(candidates[0]?.id).toBe("old-retrying-job");
  });

  it("历史详情必须同时匹配结构快照和当前风格", () => {
    expect(isRenderJobRestoreCompatible(
      detailJob("snapshot-1", "style-1"),
      "snapshot-1",
      "style-1",
    )).toBe(true);
    expect(isRenderJobRestoreCompatible(
      detailJob("snapshot-1", "style-old"),
      "snapshot-1",
      "style-1",
    )).toBe(false);
    expect(isRenderJobRestoreCompatible(
      detailJob("snapshot-old", "style-1"),
      "snapshot-1",
      "style-1",
    )).toBe(false);
  });

  it("效果图异步结果只允许回写当前空间的同一 URL", () => {
    const base = {
      activeRoomId: "room-a",
      currentUrl: "https://cdn.example/a.jpg",
      expectedUrl: "https://cdn.example/a.jpg",
      pageAlive: true,
      roomId: "room-a",
    };
    expect(canApplyRoomImageResult(base)).toBe(true);
    expect(canApplyRoomImageResult({ ...base, activeRoomId: "room-b" })).toBe(false);
    expect(canApplyRoomImageResult({ ...base, currentUrl: "https://cdn.example/new.jpg" })).toBe(false);
    expect(canApplyRoomImageResult({ ...base, pageAlive: false })).toBe(false);
  });

  it("超过前台等待预算后把轮询降频到至少 15 秒", () => {
    expect(renderPollDelayMs(119_999, 120_000, 3_000)).toBe(3_000);
    expect(renderPollDelayMs(120_000, 120_000, 3_000)).toBe(15_000);
    expect(renderPollDelayMs(120_000, 120_000, 20_000)).toBe(20_000);
  });

  it("交接布局必须同时匹配结构哈希、布局版本和结构修订", () => {
    const layout = {
      layout_revision: 3,
      structure_hash: "hash-1",
      structure_snapshot_id: "snapshot-1",
    } as Parameters<typeof isRenderSpacePresentationCurrent>[0];
    const structure = {
      edit_revision: 2,
      id: "snapshot-1",
    } as Parameters<typeof isRenderSpacePresentationCurrent>[1];

    expect(isRenderSpacePresentationCurrent(
      layout,
      structure,
      { ...layout },
      { ...structure },
    )).toBe(true);
    expect(isRenderSpacePresentationCurrent(
      layout,
      structure,
      { ...layout, layout_revision: 4 },
      { ...structure },
    )).toBe(false);
    expect(isRenderSpacePresentationCurrent(
      layout,
      structure,
      { ...layout },
      { ...structure, edit_revision: 3 },
    )).toBe(false);
  });

  it("带 jobId 的失败任务可越过 0 额度预检进入冲正", () => {
    expect(canRecoverFailedRenderJob({ state: "failed", jobId: "job-1" })).toBe(true);
    expect(canRecoverFailedRenderJob({ state: "failed", jobId: "" })).toBe(false);
    expect(canRecoverFailedRenderJob({ state: "idle", jobId: "job-1" })).toBe(false);
  });
});
