import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../miniprogram/services/api";
import { createRenderJobWithPreparedBindings } from "../miniprogram/pkg-design/lib/render-space/prepare-create";
import type {
  CreateRenderJobRequest,
  PrepareRenderResponse,
  RenderJob,
} from "../miniprogram/services/api";

function prepared(token = "bnd2.prep.hmac"): PrepareRenderResponse {
  return {
    binding_preparation_token: token,
    expires_at: "2026-08-25T12:00:00+00:00",
    structure_snapshot_id: "snap-1",
    layout_revision: 1,
    style_template_id: "style-1",
    slot_bindings: [],
  };
}

function job(id = "job-1"): RenderJob {
  return {
    id,
    user_id: "u1",
    status: "QUEUED",
    completed_scene_count: 0,
    failed_scene_count: 0,
  } as unknown as RenderJob;
}

describe("createRenderJobWithPreparedBindings", () => {
  const createBody = {
    plan_id: "plan-1",
    style_template_id: "style-1",
    structure_snapshot_id: "snap-1",
    structure_room_ids: ["room-1"],
  } satisfies Omit<CreateRenderJobRequest, "binding_preparation_token">;

  it("prepare 后带 token 建单", async () => {
    const prepare = vi.fn().mockResolvedValue(prepared("tok-a"));
    const create = vi.fn().mockResolvedValue(job());
    const keys: string[] = [];

    const result = await createRenderJobWithPreparedBindings(
      {
        snapshotId: "snap-1",
        styleTemplateId: "style-1",
        structureRoomIds: ["room-1"],
        createBody,
      },
      {
        prepare,
        create,
        getErrorCode: () => null,
        nextIdempotencyKey: () => {
          const key = `key-${keys.length + 1}`;
          keys.push(key);
          return key;
        },
      },
    );

    expect(result.id).toBe("job-1");
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ binding_preparation_token: "tok-a" }),
      { idempotencyKey: "key-1" },
    );
  });

  it("prepare 409 context_changed 时自动重试一次", async () => {
    const prepare = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError("布局已变化", 409, { code: "binding_prepare_context_changed" }),
      )
      .mockResolvedValueOnce(prepared("tok-retry"));
    const create = vi.fn().mockResolvedValue(job());
    const onRetry = vi.fn();

    await createRenderJobWithPreparedBindings(
      {
        snapshotId: "snap-1",
        styleTemplateId: "style-1",
        structureRoomIds: ["room-1"],
        createBody,
      },
      {
        prepare,
        create,
        getErrorCode: (error) =>
          error instanceof ApiError
            ? ((error.detail as { code?: string }).code ?? null)
            : null,
        onRetry,
        nextIdempotencyKey: () => "key-1",
      },
    );

    expect(prepare).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledWith("prepare_context_changed");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ binding_preparation_token: "tok-retry" }),
      expect.anything(),
    );
  });

  it("create 绑定失效 422 时重新 prepare 再建单", async () => {
    const prepare = vi
      .fn()
      .mockResolvedValueOnce(prepared("tok-old"))
      .mockResolvedValueOnce(prepared("tok-new"));
    const create = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError("prepare 快照已过期", 422, { code: "binding_preparation_expired" }),
      )
      .mockResolvedValueOnce(job("job-2"));
    const onRetry = vi.fn();
    const keys: string[] = [];

    const result = await createRenderJobWithPreparedBindings(
      {
        snapshotId: "snap-1",
        styleTemplateId: "style-1",
        structureRoomIds: ["room-1"],
        createBody,
      },
      {
        prepare,
        create,
        getErrorCode: (error) =>
          error instanceof ApiError
            ? ((error.detail as { code?: string }).code ?? null)
            : null,
        onRetry,
        nextIdempotencyKey: () => {
          const key = `key-${keys.length + 1}`;
          keys.push(key);
          return key;
        },
      },
    );

    expect(result.id).toBe("job-2");
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledWith("create_stale");
    expect(create.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ binding_preparation_token: "tok-new" }),
    );
    expect(create.mock.calls[1]?.[1]).toEqual({ idempotencyKey: "key-2" });
  });

  it("普通 422（相机等语义校验）不重试", async () => {
    const prepare = vi.fn().mockResolvedValue(prepared("tok-a"));
    const create = vi.fn().mockRejectedValue(
      new ApiError("相机参数无效", 422, { code: "input_camera_invalid" }),
    );
    const onRetry = vi.fn();

    await expect(
      createRenderJobWithPreparedBindings(
        {
          snapshotId: "snap-1",
          styleTemplateId: "style-1",
          structureRoomIds: ["room-1"],
          createBody,
        },
        {
          prepare,
          create,
          getErrorCode: (error) =>
            error instanceof ApiError
              ? ((error.detail as { code?: string }).code ?? null)
              : null,
          onRetry,
          nextIdempotencyKey: () => "key-1",
        },
      ),
    ).rejects.toMatchObject({ statusCode: 422, message: "相机参数无效" });

    expect(prepare).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });
});
