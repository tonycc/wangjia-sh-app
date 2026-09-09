// prepare → create：上下文/令牌失效必须重新校验并确认，不自动重绑建单。
import type {
  CreateRenderJobRequest, PrepareRenderRequest, PrepareRenderResponse, RenderJob,
} from "../../../services/api";
import { ApiError } from "../../../services/api";

export interface PrepareCreateRenderDeps {
  prepare: (snapshotId: string, body: PrepareRenderRequest) => Promise<PrepareRenderResponse>;
  create: (body: CreateRenderJobRequest, options?: { idempotencyKey?: string }) => Promise<RenderJob>;
  getErrorCode: (error: unknown) => string | null;
  nextIdempotencyKey: () => string;
}

export type CreateRenderJobWithoutToken = Omit<CreateRenderJobRequest, "binding_preparation_token">;

const RECONFIRM_CODES = new Set([
  "binding_prepare_context_changed",
  "binding_preparation_token_invalid",
  "binding_preparation_snapshot_corrupt",
  "binding_preparation_scope_mismatch",
  "binding_preparation_structure_mismatch",
  "binding_preparation_stale",
  "binding_preparation_expired",
  "binding_preparation_consumed",
  "asset_binding_stale",
]);

export class RenderLayoutReconfirmationRequired extends ApiError {
  constructor() {
    super("布局或绑定已变化，请重新校验并确认后再渲染", 409);
  }
}

/** 每次用户确认只 prepare/build 一次；无法证明输入未变时不签发替代确认。 */
export async function createRenderJobWithPreparedBindings(
  input: {
    snapshotId: string;
    styleTemplateId: string;
    structureRoomIds: string[];
    createBody: CreateRenderJobWithoutToken;
  },
  deps: PrepareCreateRenderDeps,
): Promise<RenderJob> {
  try {
    const prepared = await deps.prepare(input.snapshotId, {
      style_template_id: input.styleTemplateId,
      structure_room_ids: input.structureRoomIds,
    });
    return await deps.create({
      ...input.createBody,
      binding_preparation_token: prepared.binding_preparation_token,
    }, { idempotencyKey: deps.nextIdempotencyKey() });
  } catch (error) {
    if (error instanceof ApiError
      && (error.statusCode === 409 || error.statusCode === 422)
      && RECONFIRM_CODES.has(deps.getErrorCode(error) ?? "")) {
      throw new RenderLayoutReconfirmationRequired();
    }
    throw error;
  }
}
