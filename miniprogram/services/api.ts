import type { components, paths } from "@tonycc/api-client";
import { env } from "../config/env";
import {
  clearSession,
  getSession,
  saveSession,
  type AuthSession,
} from "./session";

export const MINIAPP_STORAGE_KEYS = {
  latestRenderJob: "ai-interior-latest-render-job",
  selectedPlan: "ai-interior-selected-plan",
  // v2 只记录用户点击“下一步”确认过的户型，不混入搜索结果。
  selectedPlanHistory: "ai-interior-selected-plan-history:v2",
  selectedRoomNameOverrides: "ai-interior-selected-room-name-overrides",
  selectedStructureSnapshot: "ai-interior-selected-structure-snapshot:v1",
  selectedStyleTemplate: "ai-interior-selected-style-template",
} as const;

export { clearSession, getSession, saveSession };
export type { AuthSession };
export type CurrentUser = components["schemas"]["CurrentUser"];
export type QuotaSummary = components["schemas"]["QuotaSummary"];
export type FloorPlanSearchResult = components["schemas"]["FloorPlanSearchResult"];
export type FloorPlanSearchResponse = components["schemas"]["FloorPlanSearchResponse"];
export type CreateSnapshotResponse = components["schemas"]["CreateSnapshotResponse"];
export type StructureSnapshot = components["schemas"]["StructureSnapshot"];
export type WallEditCapability = components["schemas"]["WallEditCapability"];
export type WallEditBlockedReason = components["schemas"]["WallEditBlockedReason"];
export type MoveWallOperation = components["schemas"]["MoveWallOperation"];
export type DeleteWallOperation = components["schemas"]["DeleteWallOperation"];
export type WallEditOperation = MoveWallOperation | DeleteWallOperation;
export type WallEditCapabilitiesResponse = components["schemas"]["WallEditCapabilitiesResponse"];
export type ApplyWallEditsRequest = components["schemas"]["ApplyWallEditsRequest"];
export type ApplyWallEditsResponse = components["schemas"]["ApplyWallEditsResponse"];
export type LayoutSolverErrorDetail = components["schemas"]["LayoutSolverErrorDetail"];
/** C 端风格模板（公开契约，不含 prompt/enabled）。 */
export type StyleTemplate = components["schemas"]["PublicStyleTemplate"];
export type RenderJob = components["schemas"]["RenderJob"];
export type RenderJobListItem = components["schemas"]["RenderJobListItem"];
export type RenderJobStatusFilter = components["schemas"]["RenderJobStatus"];
export type RenderSpaceTaskSummary = components["schemas"]["RenderSpaceTaskSummary"];
export type StructureLayoutVersion = components["schemas"]["StructureLayoutVersion"];
export type CreateConsultLeadRequest = components["schemas"]["CreateConsultLeadRequest"];
export type PrepareRenderRequest = components["schemas"]["PrepareRenderRequest"];
export type PrepareRenderResponse = components["schemas"]["PrepareRenderResponse"];
export type CreateRenderJobRequest =
  paths["/api/v1/render-jobs"]["post"]["requestBody"]["content"]["application/json"];

export interface SelectedRoomNameOverride {
  name: string;
  room_id: string;
}

export interface SelectedStructureSnapshot {
  edit_revision: number;
  plan_id: string;
  source_structure_snapshot_id: string | null;
  structure_snapshot_id: string;
}

export type FloorPlanSearchQuery =
  paths["/api/v1/floorplans/search"]["get"]["parameters"]["query"];
export type FloorPlanAreaCatalog =
  paths["/api/v1/floorplans/areas"]["get"]["responses"][200]["content"]["application/json"];
export type FloorPlanCommunitySearchResult =
  paths["/api/v1/floorplans/communities/search"]["get"]["responses"][200]["content"]["application/json"][number];

type BindWechatPhoneResponse =
  paths["/api/v1/users/me/phone/wechat"]["post"]["responses"][200]["content"]["application/json"];
type WechatLoginResponse =
  paths["/api/v1/auth/wechat-login"]["post"]["responses"][200]["content"]["application/json"];
type StyleTemplatesResponse =
  paths["/api/v1/style-templates"]["get"]["responses"][200]["content"]["application/json"];
type CreateFloorplanSnapshotResponse =
  paths["/api/v1/floorplans/{plan_id}/snapshots"]["post"]["responses"][200]["content"]["application/json"];
type CreateRenderJobResponse =
  paths["/api/v1/render-jobs"]["post"]["responses"][201]["content"]["application/json"];
type PrepareRenderBindingsResponse =
  paths["/api/v1/structure-snapshots/{snapshot_id}/render-bindings/prepare"]["post"]["responses"][201]["content"]["application/json"];
type GetRenderJobResponse =
  paths["/api/v1/render-jobs/{job_id}"]["get"]["responses"][200]["content"]["application/json"];
type ListUserRenderJobsResponse =
  paths["/api/v1/users/me/render-jobs"]["get"]["responses"][200]["content"]["application/json"];
type RetryRenderSceneResponse =
  paths["/api/v1/render-jobs/{job_id}/scenes/{scene_id}/retry"]["post"]["responses"][200]["content"]["application/json"];
type ReverseRenderJobQuotaResponse =
  paths["/api/v1/render-jobs/{job_id}/quota-reversal"]["post"]["responses"][200]["content"]["application/json"];
type GetStructureSnapshotResponse =
  paths["/api/v1/structure-snapshots/{snapshot_id}"]["get"]["responses"][200]["content"]["application/json"];
type CreateConsultLeadResponse =
  paths["/api/v1/leads"]["post"]["responses"][201]["content"]["application/json"];
type RoomPreviewArtifactPost =
  paths["/api/v1/structure-snapshots/{structure_snapshot_id}/preview-artifact"]["post"];
type ScenePreviewArtifactPut =
  paths["/api/v1/render-jobs/{job_id}/scenes/{scene_id}/preview-artifact"]["put"];

type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

const FRIENDLY_STATUS_MESSAGES: Record<number, string> = {
  400: "提交内容有误，请检查后再试。",
  401: "登录状态已失效，请重新登录。",
  403: "当前账号暂无权限执行此操作。",
  404: "没有找到相关内容，请返回后重试。",
  409: "今日免费生成次数已用完，请明天再试。",
  500: "服务暂时不可用，请稍后再试。",
  502: "服务暂时不可用，请稍后再试。",
  503: "服务暂时不可用，请稍后再试。",
  504: "服务暂时不可用，请稍后再试。",
};

interface ApiRequestOptions {
  method: HttpMethod;
  path: string;
  auth?: boolean;
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean | null | undefined>;
  timeoutMs?: number;
}

// 服务端会在 105 秒主动终止整户型求解；客户端多留 10 秒接收结构化错误，
// 但必须早于生产代理之外的长时间悬挂。
const LAYOUT_SOLVER_REQUEST_TIMEOUT_MS = 115_000;
// 与页面资源准备预算一致；超时不自动重试。服务端以输入版本合并仍在执行的编译。
const PREVIEW_ARTIFACT_REQUEST_TIMEOUT_MS = 20_000;

interface CreateRenderJobOptions {
  idempotencyKey?: string;
}

function readStorage<TValue>(key: string): TValue | null {
  try {
    const value = wx.getStorageSync(key) as TValue | "";
    return value === "" ? null : value;
  } catch {
    return null;
  }
}

function writeStorage<TValue>(key: string, value: TValue): void {
  wx.setStorageSync(key, value);
}

const RECENT_FLOORPLAN_LIMIT = 8;

function selectedPlanHistoryStorageKey(): string {
  // 历史记录按登录用户隔离；未登录时使用临时访客空间，避免不同账号
  // 共用一台设备时互相看到户型记录。
  const userId = getSession()?.user_id ?? "guest";
  return `${MINIAPP_STORAGE_KEYS.selectedPlanHistory}:${userId}`;
}

export function getSelectedPlanHistory(): FloorPlanSearchResult[] {
  const plans = readStorage<FloorPlanSearchResult[]>(selectedPlanHistoryStorageKey());
  if (!Array.isArray(plans)) {
    return [];
  }
  return plans.filter(
    (plan): plan is FloorPlanSearchResult =>
      Boolean(plan)
      && typeof plan.plan_id === "string"
      && typeof plan.name === "string"
      && typeof plan.community_name === "string",
  );
}

export function saveSelectedPlanHistory(plans: FloorPlanSearchResult[]): void {
  const existing = getSelectedPlanHistory();
  const merged = [...plans, ...existing];
  const unique: FloorPlanSearchResult[] = [];
  const seen = new Set<string>();
  for (const plan of merged) {
    if (seen.has(plan.plan_id)) {
      continue;
    }
    seen.add(plan.plan_id);
    unique.push(plan);
    if (unique.length >= RECENT_FLOORPLAN_LIMIT) {
      break;
    }
  }
  writeStorage(selectedPlanHistoryStorageKey(), unique);
}

export function saveSelectedPlan(plan: FloorPlanSearchResult): void {
  writeStorage(MINIAPP_STORAGE_KEYS.selectedPlan, plan);
  saveSelectedPlanHistory([plan]);
  // 换户型后清空下游流程残留，避免旧流程的空间命名/风格模板污染新流程
  wx.removeStorageSync(MINIAPP_STORAGE_KEYS.selectedRoomNameOverrides);
  wx.removeStorageSync(MINIAPP_STORAGE_KEYS.selectedStructureSnapshot);
  wx.removeStorageSync(MINIAPP_STORAGE_KEYS.selectedStyleTemplate);
}

export function getSelectedPlan(): FloorPlanSearchResult | null {
  return readStorage<FloorPlanSearchResult>(MINIAPP_STORAGE_KEYS.selectedPlan);
}

export function saveSelectedRoomNameOverrides(overrides: SelectedRoomNameOverride[]): void {
  writeStorage(MINIAPP_STORAGE_KEYS.selectedRoomNameOverrides, overrides);
}

export function getSelectedRoomNameOverrides(): SelectedRoomNameOverride[] {
  return readStorage<SelectedRoomNameOverride[]>(
    MINIAPP_STORAGE_KEYS.selectedRoomNameOverrides,
  ) ?? [];
}

export function saveSelectedStructureSnapshot(
  planId: string,
  snapshot: StructureSnapshot,
): void {
  writeStorage<SelectedStructureSnapshot>(MINIAPP_STORAGE_KEYS.selectedStructureSnapshot, {
    edit_revision: snapshot.edit_revision,
    plan_id: planId,
    source_structure_snapshot_id: snapshot.source_structure_snapshot_id ?? null,
    structure_snapshot_id: snapshot.id,
  });
}

export function getSelectedStructureSnapshot(
  planId?: string,
): SelectedStructureSnapshot | null {
  const selected = readStorage<SelectedStructureSnapshot>(
    MINIAPP_STORAGE_KEYS.selectedStructureSnapshot,
  );
  if (
    !selected
    || typeof selected.plan_id !== "string"
    || typeof selected.structure_snapshot_id !== "string"
    || !selected.structure_snapshot_id
    || (planId && selected.plan_id !== planId)
  ) {
    return null;
  }
  return selected;
}

export function clearSelectedStructureSnapshot(): void {
  wx.removeStorageSync(MINIAPP_STORAGE_KEYS.selectedStructureSnapshot);
}

export function saveSelectedStyleTemplate(style: StyleTemplate): void {
  writeStorage(MINIAPP_STORAGE_KEYS.selectedStyleTemplate, style);
}

export function getSelectedStyleTemplate(): StyleTemplate | null {
  return readStorage<StyleTemplate>(MINIAPP_STORAGE_KEYS.selectedStyleTemplate);
}

export function saveLatestRenderJob(job: RenderJob): void {
  writeStorage(MINIAPP_STORAGE_KEYS.latestRenderJob, job);
}

export function getLatestRenderJob(): RenderJob | null {
  return readStorage<RenderJob>(MINIAPP_STORAGE_KEYS.latestRenderJob);
}

export function getErrorMessage(error: unknown, fallback = "操作失败"): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function getApiErrorCode(error: unknown): string | null {
  if (!(error instanceof ApiError) || typeof error.detail !== "object" || error.detail === null) {
    return null;
  }
  const code = (error.detail as { code?: unknown }).code;
  return typeof code === "string" && code ? code : null;
}

export function isLayoutSolverError(
  error: unknown,
): error is ApiError & { detail: LayoutSolverErrorDetail } {
  if (!(error instanceof ApiError) || typeof error.detail !== "object" || error.detail === null) {
    return false;
  }
  const detail = error.detail as Partial<LayoutSolverErrorDetail>;
  const hasSolverCode = typeof detail.code === "string"
    && (detail.code.startsWith("LAYOUT_SOLVER_")
      || detail.code.startsWith("LAYOUT_GEOMETRY_"));
  return hasSolverCode
    && typeof detail.message === "string"
    && typeof detail.retryable === "boolean"
    && (detail.room_id === null
      || typeof detail.room_id === "string");
}

export function getWallEditErrorCode(error: unknown): string | null {
  return getApiErrorCode(error);
}

export function createIdempotencyKey(scope: string): string {
  const suffix = Math.random().toString(36).slice(2, 10);
  return `${scope}-${Date.now()}-${suffix}`;
}

function requireSession(): AuthSession {
  const session = getSession();

  if (!session) {
    throw new Error("请先登录");
  }

  return session;
}

function buildUrl(path: string, query?: ApiRequestOptions["query"]): string {
  const url = `${env.apiBaseUrl}${path}`;

  if (!query) {
    return url;
  }

  const search = Object.entries(query)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join("&");

  return search ? `${url}?${search}` : url;
}

function getValidationMessage(item: unknown): string {
  if (typeof item !== "object" || item === null || !("msg" in item)) {
    return "请求参数不正确";
  }

  const message = (item as { msg?: unknown }).msg;
  return typeof message === "string" ? message : "请求参数不正确";
}

function formatApiError(statusCode: number, data: unknown): string {
  if (typeof data === "object" && data !== null && "detail" in data) {
    const detail = (data as { detail?: unknown }).detail;

    if (typeof detail === "string") {
      return detail;
    }

    if (Array.isArray(detail) && detail.length > 0) {
      return detail.map(getValidationMessage).join("；");
    }

    // 结构化错误(如布局校验 {message, violations}):取 message 展示
    if (typeof detail === "object" && detail !== null) {
      const message = (detail as { message?: unknown }).message;
      if (typeof message === "string" && message) {
        return message;
      }
    }
  }

  return FRIENDLY_STATUS_MESSAGES[statusCode] ?? "操作暂时失败，请稍后再试。";
}

export class ApiError extends Error {
  statusCode: number;
  // 服务端结构化错误体(如布局校验的 violations),供调用方精细处理
  detail: unknown;

  constructor(message: string, statusCode: number, detail?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

function performRequest<TResponse>(options: ApiRequestOptions): Promise<TResponse> {
  // content-type 仅在有 body 时设置,GET 等无 body 请求不携带
  const header: Record<string, string> =
    options.body === undefined ? {} : { "content-type": "application/json" };
  const data = options.body as WechatMiniprogram.IAnyObject | string | ArrayBuffer | undefined;

  if (options.auth) {
    const session = requireSession();
    header.Authorization = `Bearer ${session.session_token}`;
  }
  if (options.headers) {
    Object.assign(header, options.headers);
  }

  return new Promise<TResponse>((resolve, reject) => {
    wx.request({
      data,
      header,
      method: options.method,
      timeout: options.timeoutMs ?? env.requestTimeoutMs,
      url: buildUrl(options.path, options.query),
      fail(error) {
        const message = error.errMsg || "网络请求失败";
        if (/CONNECTION_REFUSED|fail connect/i.test(message)) {
          reject(new Error("无法连接服务器，请稍后重试"));
          return;
        }
        reject(new Error(message));
      },
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(response.data as TResponse);
          return;
        }

        const responseDetail =
          typeof response.data === "object" && response.data !== null
            ? (response.data as { detail?: unknown }).detail
            : undefined;
        reject(
          new ApiError(
            formatApiError(response.statusCode, response.data),
            response.statusCode,
            responseDetail,
          ),
        );
      },
    });
  });
}

export async function request<TResponse>(options: ApiRequestOptions): Promise<TResponse> {
  try {
    return await performRequest<TResponse>(options);
  } catch (error) {
    // 服务端会话 token 过期或失效时静默重登一次并重试;重登失败则按原错误抛出
    if (
      options.auth &&
      error instanceof ApiError &&
      error.statusCode === 401 &&
      (await silentRelogin())
    ) {
      return performRequest<TResponse>(options);
    }
    throw error;
  }
}

function wxLoginCode(): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.login({
      fail(error) {
        reject(new Error(error.errMsg || "微信登录失败"));
      },
      success(result) {
        if (!result.code) {
          reject(new Error("微信登录失败"));
          return;
        }
        resolve(result.code);
      },
    });
  });
}

let reloginPromise: Promise<AuthSession | null> | null = null;

function silentRelogin(): Promise<AuthSession | null> {
  if (!reloginPromise) {
    reloginPromise = doSilentRelogin().finally(() => {
      reloginPromise = null;
    });
  }
  return reloginPromise;
}

async function doSilentRelogin(): Promise<AuthSession | null> {
  try {
    // dev-login 判断与 login-sheet 同口径:env.devLoginOpenid 非空即走 dev-login
    if (env.devLoginOpenid) {
      return await devLogin(env.devLoginOpenid, env.devLoginPhone || undefined);
    }
    return await wechatLogin(await wxLoginCode());
  } catch {
    clearSession();
    return null;
  }
}

export async function wechatLogin(code: string): Promise<AuthSession> {
  const session = await request<WechatLoginResponse>({
    body: { code },
    method: "POST",
    path: "/api/v1/auth/wechat-login",
  });

  saveSession(session);
  return session;
}

export async function devLogin(
  openid: string,
  phone?: string,
): Promise<AuthSession> {
  const session = await request<WechatLoginResponse>({
    body: { openid, ...(phone ? { phone } : {}) },
    method: "POST",
    path: "/api/v1/auth/dev-login",
  });

  saveSession(session);
  return session;
}

export function bindWechatPhone(code: string): Promise<BindWechatPhoneResponse> {
  return request<BindWechatPhoneResponse>({
    auth: true,
    body: { code },
    method: "POST",
    path: "/api/v1/users/me/phone/wechat",
  });
}

/** 退出登录：服务端撤销 session；成功为 204。调用方无论成败都应再 clearSession。 */
export function consumerLogout(): Promise<void> {
  return request<void>({
    auth: true,
    method: "POST",
    path: "/api/v1/auth/consumer-logout",
  });
}

export function getTodayQuota(): Promise<QuotaSummary> {
  return request<QuotaSummary>({
    auth: true,
    method: "GET",
    path: "/api/v1/quotas/me/today",
  });
}

export interface AppConfig {
  consult_lead_enabled: boolean;
}

export function getAppConfig(): Promise<AppConfig> {
  return request<AppConfig>({
    method: "GET",
    path: "/api/v1/app-config",
  });
}

export function hasMoreFloorplanPages(
  response: Pick<FloorPlanSearchResponse, "start" | "num" | "total">,
): boolean {
  return response.start + response.num < response.total;
}

export function searchFloorplans(query: FloorPlanSearchQuery): Promise<FloorPlanSearchResponse> {
  return request<FloorPlanSearchResponse>({
    method: "GET",
    path: "/api/v1/floorplans/search",
    query,
  });
}

export function listFloorplanAreas(): Promise<FloorPlanAreaCatalog> {
  return request<FloorPlanAreaCatalog>({
    method: "GET",
    path: "/api/v1/floorplans/areas",
  });
}

export function searchFloorplanCommunities(query: {
  area_id: number;
  keyword: string;
}): Promise<FloorPlanCommunitySearchResult[]> {
  return request<FloorPlanCommunitySearchResult[]>({
    method: "GET",
    path: "/api/v1/floorplans/communities/search",
    query,
  });
}

export function createFloorplanSnapshot(
  planId: string,
  metadata?: {
    city?: string;
    community_name?: string;
    name?: string;
    area_square_meters?: number;
    room_summary?: string;
    thumbnail_url?: string | null;
    community_id?: string | null;
    province?: string | null;
  },
): Promise<CreateFloorplanSnapshotResponse> {
  return request<CreateFloorplanSnapshotResponse>({
    auth: true,
    method: "POST",
    path: `/api/v1/floorplans/${encodeURIComponent(planId)}/snapshots`,
    body: metadata ?? {},
  });
}

// 布局读取/覆盖(LI-1/LI-2/LI-3):结构快照家具布局 + 用户拖拽覆盖
export type StructureLayout =
  paths["/api/v1/structure-snapshots/{snapshot_id}/layout"]["get"]["responses"][200]["content"]["application/json"];
export type StructureRoomLayout = StructureLayout["rooms"][number];
export type FurnitureItemView = StructureRoomLayout["items"][number];
export type LayoutAssetBinding = components["schemas"]["LayoutAssetBinding"];
export type RoomLayoutFailure = components["schemas"]["RoomLayoutFailureView"];
type GetStructureLayoutQuery = NonNullable<
  paths["/api/v1/structure-snapshots/{snapshot_id}/layout"]["get"]["parameters"]["query"]
>;
export type SaveLayoutOverrideRequest =
  paths["/api/v1/structure-snapshots/{snapshot_id}/layout"]["put"]["requestBody"]["content"]["application/json"];

export async function getStructureSnapshot(
  snapshotId: string,
): Promise<GetStructureSnapshotResponse> {
  return request<GetStructureSnapshotResponse>({
    auth: true,
    method: "GET",
    path: `/api/v1/structure-snapshots/${encodeURIComponent(snapshotId)}`,
  });
}

export function getWallEditCapabilities(
  snapshotId: string,
): Promise<WallEditCapabilitiesResponse> {
  return request<WallEditCapabilitiesResponse>({
    auth: true,
    method: "GET",
    path: `/api/v1/structure-snapshots/${encodeURIComponent(snapshotId)}/wall-edit-capabilities`,
  });
}

export function applyWallEdits(
  snapshotId: string,
  body: ApplyWallEditsRequest,
  idempotencyKey: string,
): Promise<ApplyWallEditsResponse> {
  return request<ApplyWallEditsResponse>({
    auth: true,
    body,
    headers: { "Idempotency-Key": idempotencyKey },
    method: "POST",
    path: `/api/v1/structure-snapshots/${encodeURIComponent(snapshotId)}/wall-edits`,
  });
}

export async function getStructureLayout(snapshotId: string): Promise<StructureLayout> {
  const query: GetStructureLayoutQuery = { allow_partial: true };
  return request<StructureLayout>({
    auth: true,
    method: "GET",
    path: `/api/v1/structure-snapshots/${encodeURIComponent(snapshotId)}/layout`,
    // 新版页面会消费 failed_rooms，并在部分布局下切换为只读；显式 opt-in，
    // 避免服务端按旧客户端的整户失败语义返回 422。
    query,
    timeoutMs: LAYOUT_SOLVER_REQUEST_TIMEOUT_MS,
  });
}

/** 只读取布局依赖版本，不运行布局求解器。 */
export function getStructureLayoutVersion(snapshotId: string): Promise<StructureLayoutVersion> {
  return request<StructureLayoutVersion>({
    auth: true,
    method: "GET",
    path: `/api/v1/structure-snapshots/${encodeURIComponent(snapshotId)}/layout-version`,
  });
}

export async function saveLayoutOverride(
  snapshotId: string,
  body: SaveLayoutOverrideRequest,
): Promise<StructureLayout> {
  return request<StructureLayout>({
    auth: true,
    method: "PUT",
    path: `/api/v1/structure-snapshots/${encodeURIComponent(snapshotId)}/layout`,
    body,
    timeoutMs: LAYOUT_SOLVER_REQUEST_TIMEOUT_MS,
  });
}

export function listStyleTemplates(): Promise<StyleTemplatesResponse> {
  return request<StyleTemplatesResponse>({
    method: "GET",
    path: "/api/v1/style-templates",
  });
}

/** 渲染绑定 prepare：签发短期 binding_preparation_token，不建任务、不扣额度。 */
export function prepareRenderBindings(
  snapshotId: string,
  body: PrepareRenderRequest,
): Promise<PrepareRenderBindingsResponse> {
  return request<PrepareRenderBindingsResponse>({
    auth: true,
    body,
    method: "POST",
    path: `/api/v1/structure-snapshots/${encodeURIComponent(snapshotId)}/render-bindings/prepare`,
  });
}

export function createRenderJob(
  body: CreateRenderJobRequest,
  options?: CreateRenderJobOptions,
): Promise<CreateRenderJobResponse> {
  return request<CreateRenderJobResponse>({
    auth: true,
    body,
    headers: options?.idempotencyKey
      ? { "Idempotency-Key": options.idempotencyKey }
      : undefined,
    method: "POST",
    path: "/api/v1/render-jobs",
  });
}

export function getRenderJob(jobId: string): Promise<GetRenderJobResponse> {
  return request<GetRenderJobResponse>({
    auth: true,
    method: "GET",
    path: `/api/v1/render-jobs/${jobId}`,
  });
}

/** 场景 / 免费房间 3D preview artifact 响应（两端点共用 CompiledPreviewArtifactResponse schema）。 */
export type CompiledPreviewArtifactResponse =
  RoomPreviewArtifactPost["responses"][200]["content"]["application/json"];
export type RoomPreviewArtifactRequest =
  RoomPreviewArtifactPost["requestBody"]["content"]["application/json"];
export type PreviewManifestV1 = components["schemas"]["PreviewManifestV1"];

/**
 * 免费 3D 预览：不建 RenderJob、不扣额度、不触发 AI。
 */
export function postRoomPreviewArtifact(
  structureSnapshotId: string,
  roomId: string,
  expectedDependencyHash?: string | null,
): Promise<CompiledPreviewArtifactResponse> {
  const body: RoomPreviewArtifactRequest = {
    room_id: roomId,
    ...(expectedDependencyHash ? { expected_dependency_hash: expectedDependencyHash } : {}),
  };
  return request<CompiledPreviewArtifactResponse>({
    auth: true,
    body,
    method: "POST",
    path: `/api/v1/structure-snapshots/${encodeURIComponent(structureSnapshotId)}/preview-artifact`,
    timeoutMs: PREVIEW_ARTIFACT_REQUEST_TIMEOUT_MS,
  });
}

/** 已建渲染任务后的场景 3D 资产（幂等编译/复用）。 */
export function putScenePreviewArtifact(
  jobId: string,
  sceneId: string,
): Promise<ScenePreviewArtifactPut["responses"][200]["content"]["application/json"]> {
  return request<ScenePreviewArtifactPut["responses"][200]["content"]["application/json"]>({
    auth: true,
    method: "PUT",
    path: `/api/v1/render-jobs/${encodeURIComponent(jobId)}/scenes/${encodeURIComponent(sceneId)}/preview-artifact`,
    timeoutMs: PREVIEW_ARTIFACT_REQUEST_TIMEOUT_MS,
  });
}

export function retryRenderScene(
  jobId: string,
  sceneId: string,
): Promise<RetryRenderSceneResponse> {
  return request<RetryRenderSceneResponse>({
    auth: true,
    method: "POST",
    path: `/api/v1/render-jobs/${encodeURIComponent(jobId)}/scenes/${encodeURIComponent(sceneId)}/retry`,
  });
}

export function reverseRenderJobQuota(
  jobId: string,
): Promise<ReverseRenderJobQuotaResponse> {
  return request<ReverseRenderJobQuotaResponse>({
    auth: true,
    method: "POST",
    path: `/api/v1/render-jobs/${encodeURIComponent(jobId)}/quota-reversal`,
  });
}

export function listUserRenderJobs(
  status?: RenderJobStatusFilter,
): Promise<ListUserRenderJobsResponse> {
  return request<ListUserRenderJobsResponse>({
    auth: true,
    method: "GET",
    path: "/api/v1/users/me/render-jobs",
    query: status ? { status } : undefined,
  });
}

/** 一次恢复当前布局各空间最新任务，并核实被旧记录遮住的进行中任务。 */
export function getRenderSpaceTaskSummary(
  snapshotId: string,
  styleId: string,
): Promise<RenderSpaceTaskSummary> {
  return request<RenderSpaceTaskSummary>({
    auth: true,
    method: "GET",
    path: "/api/v1/users/me/render-jobs/space-summary",
    query: { structure_snapshot_id: snapshotId, style_template_id: styleId },
  });
}

export function submitConsultLead(
  body: CreateConsultLeadRequest,
): Promise<CreateConsultLeadResponse> {
  return request<CreateConsultLeadResponse>({
    auth: true,
    body,
    method: "POST",
    path: "/api/v1/leads",
  });
}
