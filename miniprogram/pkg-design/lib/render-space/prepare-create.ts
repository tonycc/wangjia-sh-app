// prepare → create 渲染建单：0.7.0 起 binding_preparation_token 必填。
// prepare 409（上下文并发变化）与 create 绑定失效类 422（token 过期/漂移等）各自动重试一次。
import type {
  CreateRenderJobRequest,
  PrepareRenderRequest,
  PrepareRenderResponse,
  RenderJob,
} from "../../../services/api";
import { ApiError } from "../../../services/api";

export type PrepareCreateRetryReason = "prepare_context_changed" | "create_stale";

export interface PrepareCreateRenderDeps {
  prepare: (
    snapshotId: string,
    body: PrepareRenderRequest,
  ) => Promise<PrepareRenderResponse>;
  create: (
    body: CreateRenderJobRequest,
    options?: { idempotencyKey?: string },
  ) => Promise<RenderJob>;
  getErrorCode: (error: unknown) => string | null;
  onRetry?: (reason: PrepareCreateRetryReason) => void;
  /** 生成幂等键；重试 create 时应换新键，避免命中上次失败缓存。 */
  nextIdempotencyKey: () => string;
}

export type CreateRenderJobWithoutToken = Omit<
  CreateRenderJobRequest,
  "binding_preparation_token"
>;

function isPrepareContextChanged(error: unknown, getErrorCode: (e: unknown) => string | null): boolean {
  return (
    error instanceof ApiError
    && error.statusCode === 409
    && getErrorCode(error) === "binding_prepare_context_changed"
  );
}

/** create 422 中可经重新 prepare 恢复的稳定 code（其余为相机/房间等语义校验，不盲重试）。 */
const CREATE_BINDING_RETRY_CODES = new Set([
  "binding_preparation_token_invalid",
  "binding_preparation_snapshot_corrupt",
  "binding_preparation_scope_mismatch",
  "binding_preparation_structure_mismatch",
  "binding_preparation_stale",
  "binding_preparation_expired",
  "binding_preparation_consumed",
  "asset_binding_stale",
]);

function isCreateBindingStale(
  error: unknown,
  getErrorCode: (e: unknown) => string | null,
): boolean {
  if (!(error instanceof ApiError) || error.statusCode !== 422) {
    return false;
  }
  const code = getErrorCode(error);
  return code !== null && CREATE_BINDING_RETRY_CODES.has(code);
}

async function prepareWithRetry(
  snapshotId: string,
  body: PrepareRenderRequest,
  deps: Pick<PrepareCreateRenderDeps, "prepare" | "getErrorCode" | "onRetry">,
): Promise<PrepareRenderResponse> {
  try {
    return await deps.prepare(snapshotId, body);
  } catch (error) {
    if (!isPrepareContextChanged(error, deps.getErrorCode)) {
      throw error;
    }
    deps.onRetry?.("prepare_context_changed");
    return deps.prepare(snapshotId, body);
  }
}

/**
 * 先 prepare 再 create；prepare/create 可恢复错误各自动重试一轮。
 */
export async function createRenderJobWithPreparedBindings(
  input: {
    snapshotId: string;
    styleTemplateId: string;
    structureRoomIds: string[];
    createBody: CreateRenderJobWithoutToken;
  },
  deps: PrepareCreateRenderDeps,
): Promise<RenderJob> {
  const prepareBody: PrepareRenderRequest = {
    style_template_id: input.styleTemplateId,
    structure_room_ids: input.structureRoomIds,
  };

  const prepared = await prepareWithRetry(input.snapshotId, prepareBody, deps);
  const firstKey = deps.nextIdempotencyKey();

  try {
    return await deps.create(
      {
        ...input.createBody,
        binding_preparation_token: prepared.binding_preparation_token,
      },
      { idempotencyKey: firstKey },
    );
  } catch (error) {
    if (!isCreateBindingStale(error, deps.getErrorCode)) {
      throw error;
    }
    deps.onRetry?.("create_stale");
    const refreshed = await prepareWithRetry(input.snapshotId, prepareBody, deps);
    return deps.create(
      {
        ...input.createBody,
        binding_preparation_token: refreshed.binding_preparation_token,
      },
      { idempotencyKey: deps.nextIdempotencyKey() },
    );
  }
}
