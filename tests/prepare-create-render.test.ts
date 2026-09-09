import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../miniprogram/services/api";
import { createRenderJobWithPreparedBindings, RenderLayoutReconfirmationRequired } from "../miniprogram/pkg-design/lib/render-space/prepare-create";
import type { PrepareRenderResponse, RenderJob } from "../miniprogram/services/api";

const prepared: PrepareRenderResponse = {
  binding_preparation_token: "token-original",
  expires_at: "2026-09-08T12:00:00Z", structure_snapshot_id: "snapshot",
  layout_revision: 1, style_template_id: "style", slot_bindings: [],
};
const input = {
  snapshotId: "snapshot", styleTemplateId: "style", structureRoomIds: ["room"],
  createBody: {
    plan_id: "plan", style_template_id: "style", structure_snapshot_id: "snapshot",
    structure_room_ids: ["room"],
  },
};
function dependencies() {
  return {
    prepare: vi.fn().mockResolvedValue(prepared),
    create: vi.fn().mockResolvedValue({ id: "job" } as RenderJob),
    nextIdempotencyKey: vi.fn(() => "key-original"),
    getErrorCode: (error: unknown) => error instanceof ApiError
      ? (error.detail as { code?: string } | undefined)?.code ?? null : null,
  };
}
describe("已确认布局只建单一次", () => {
  it("成功路径只 prepare/create 一次并保留原始请求", async () => {
    const deps = dependencies();
    expect(await createRenderJobWithPreparedBindings(input, deps)).toEqual({ id: "job" });
    expect(deps.prepare).toHaveBeenCalledExactlyOnceWith("snapshot", {
      style_template_id: "style", structure_room_ids: ["room"],
    });
    expect(deps.create).toHaveBeenCalledExactlyOnceWith({
      ...input.createBody, binding_preparation_token: "token-original",
    }, { idempotencyKey: "key-original" });
  });
  it("prepare 上下文变化后不重试或建单", async () => {
    const deps = dependencies();
    deps.prepare.mockRejectedValueOnce(new ApiError("changed", 409, { code: "binding_prepare_context_changed" }));
    await expect(createRenderJobWithPreparedBindings(input, deps)).rejects.toBeInstanceOf(RenderLayoutReconfirmationRequired);
    expect(deps.prepare).toHaveBeenCalledTimes(1);
    expect(deps.create).not.toHaveBeenCalled();
    expect(deps.nextIdempotencyKey).not.toHaveBeenCalled();
  });
  it.each([
    "binding_preparation_token_invalid", "binding_preparation_snapshot_corrupt",
    "binding_preparation_scope_mismatch", "binding_preparation_structure_mismatch",
    "binding_preparation_stale", "binding_preparation_expired",
    "binding_preparation_consumed", "asset_binding_stale",
  ])("%s 不静默获取替代 token 建单", async (code) => {
    const deps = dependencies();
    deps.create.mockRejectedValueOnce(new ApiError("changed", 422, { code }));
    await expect(createRenderJobWithPreparedBindings(input, deps)).rejects.toBeInstanceOf(RenderLayoutReconfirmationRequired);
    expect(deps.prepare).toHaveBeenCalledTimes(1);
    expect(deps.create).toHaveBeenCalledTimes(1);
    expect(deps.nextIdempotencyKey).toHaveBeenCalledTimes(1);
  });
  it.each([
    new ApiError("相机不合法", 422, { code: "input_camera_invalid" }),
    new Error("网络中断"),
    new ApiError("服务暂不可用", 503),
  ])("其他错误原样传递，不自动产生第二次建单", async (error) => {
    const deps = dependencies();
    deps.create.mockRejectedValueOnce(error);
    await expect(createRenderJobWithPreparedBindings(input, deps)).rejects.toBe(error);
    expect(deps.create).toHaveBeenCalledTimes(1);
    expect(deps.prepare).toHaveBeenCalledTimes(1);
  });
});
