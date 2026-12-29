import type { components, paths } from "@tonycc/api-client";
import { env } from "../config/env";
import type { Furniture, Opening, PlanLayoutSeed, PlanStructure, Point, Room, Wall } from "./plan-document/model";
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
/** C 端风格模板（公开契约，不含 prompt/enabled）。 */
export type StyleTemplate = components["schemas"]["PublicStyleTemplate"];
export type RenderJob = components["schemas"]["RenderJob"];
export type RenderJobListItem = components["schemas"]["RenderJobListItem"];
export type RenderJobStatusFilter = components["schemas"]["RenderJobStatus"];
export type RenderSpaceTaskSummary = components["schemas"]["RenderSpaceTaskSummary"];
export type RenderSpaceTaskSummaryItem = components["schemas"]["RenderSpaceTaskSummaryItem"];
export type CreateConsultLeadRequest = components["schemas"]["CreateConsultLeadRequest"];

/** POST /api/v1/plan-render-jobs 表单中的 payload JSON 结构（0.65.0+ 直通出图与多轮微调）。 */
export interface PlanRenderJobPayload {
  plan_id: string;
  structure_snapshot_id?: string | null;
  room_id?: string | null;
  room_type?: string | null;
  room_label?: string | null;
  focal_zone?: string | null;
  style_template_id: string;
  clay_categories?: string[];
  user_prompt?: string | null;
  parent_job_id?: string | null;
}

export interface CreatePlanRenderJobParams {
  payload: PlanRenderJobPayload;
  /** 首图生成时必传的本地 1280×960 JPEG 路径；传 parent_job_id 做多轮微调时可省略。 */
  baseImagePath?: string;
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
type GetRenderJobResponse =
  paths["/api/v1/render-jobs/{job_id}"]["get"]["responses"][200]["content"]["application/json"];
type ListUserRenderJobsResponse =
  paths["/api/v1/users/me/render-jobs"]["get"]["responses"][200]["content"]["application/json"];
type GetStructureSnapshotResponse =
  paths["/api/v1/structure-snapshots/{snapshot_id}"]["get"]["responses"][200]["content"]["application/json"];
type CreatePlanRenderJobResponse =
  paths["/api/v1/plan-render-jobs"]["post"]["responses"][201]["content"]["application/json"];
type CreateConsultLeadResponse =
  paths["/api/v1/leads"]["post"]["responses"][201]["content"]["application/json"];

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

// 户型、风格、最近任务等流程缓存都按登录用户隔离；未登录时使用临时访客空间，
// 避免不同账号共用一台设备时看到上一个账号的户型或效果图。
export function userScopedStorageKey(key: string): string {
  const userId = getSession()?.user_id ?? "guest";
  return `${key}:${userId}`;
}

function selectedPlanHistoryStorageKey(): string {
  return userScopedStorageKey(MINIAPP_STORAGE_KEYS.selectedPlanHistory);
}

// 旧版本把以下缓存存成全设备共享的键；删除它们，防止跨账号残留。
export function purgeLegacySharedCache(): void {
  for (const key of [
    MINIAPP_STORAGE_KEYS.latestRenderJob,
    MINIAPP_STORAGE_KEYS.selectedPlan,
    MINIAPP_STORAGE_KEYS.selectedStyleTemplate,
  ]) {
    try {
      wx.removeStorageSync(key);
    } catch {
      // 清理失败不影响启动
    }
  }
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
  writeStorage(userScopedStorageKey(MINIAPP_STORAGE_KEYS.selectedPlan), plan);
  saveSelectedPlanHistory([plan]);
  // 换户型后清空下游流程残留，避免旧流程的空间命名/风格模板污染新流程
  wx.removeStorageSync(userScopedStorageKey(MINIAPP_STORAGE_KEYS.selectedStyleTemplate));
}

export function getSelectedPlan(): FloorPlanSearchResult | null {
  return readStorage<FloorPlanSearchResult>(userScopedStorageKey(MINIAPP_STORAGE_KEYS.selectedPlan));
}

export function saveSelectedStyleTemplate(style: StyleTemplate): void {
  writeStorage(userScopedStorageKey(MINIAPP_STORAGE_KEYS.selectedStyleTemplate), style);
}

export function getSelectedStyleTemplate(): StyleTemplate | null {
  return readStorage<StyleTemplate>(userScopedStorageKey(MINIAPP_STORAGE_KEYS.selectedStyleTemplate));
}

export function saveLatestRenderJob(job: RenderJob): void {
  writeStorage(userScopedStorageKey(MINIAPP_STORAGE_KEYS.latestRenderJob), job);
}

export function getLatestRenderJob(): RenderJob | null {
  return readStorage<RenderJob>(userScopedStorageKey(MINIAPP_STORAGE_KEYS.latestRenderJob));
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
    auth: true,
    method: "GET",
    path: "/api/v1/floorplans/search",
    query,
  });
}

export function listFloorplanAreas(): Promise<FloorPlanAreaCatalog> {
  return request<FloorPlanAreaCatalog>({
    auth: true,
    method: "GET",
    path: "/api/v1/floorplans/areas",
  });
}

export function searchFloorplanCommunities(query: {
  area_id: number;
  keyword: string;
}): Promise<FloorPlanCommunitySearchResult[]> {
  return request<FloorPlanCommunitySearchResult[]>({
    auth: true,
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
  const selected = getSelectedPlan();
  const summary = metadata ?? (selected?.plan_id === planId ? selected : undefined);
  return request<CreateFloorplanSnapshotResponse>({
    auth: true,
    method: "POST",
    path: `/api/v1/floorplans/${encodeURIComponent(planId)}/snapshots`,
    body: summary,
  });
}

export async function getStructureSnapshot(
  snapshotId: string,
  options?: { timeoutMs?: number },
): Promise<GetStructureSnapshotResponse> {
  return request<GetStructureSnapshotResponse>({
    auth: true,
    method: "GET",
    path: `/api/v1/structure-snapshots/${encodeURIComponent(snapshotId)}`,
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });
}

export type { PlanLayoutSeed };

const RESERVED_IDS = new Set(["__proto__", "constructor", "prototype"]);

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= 128;
}

function coordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= -1_000_000 && value <= 1_000_000;
}

function dimension(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 100_000;
}

// 离地高度范围与后端 PlanFurniture.elevation 一致。
function elevation(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 4000;
}

function parseFurniture(value: unknown): Furniture {
  if (typeof value !== "object" || value === null) throw new Error("运营布局种子无效");
  const raw = value as Record<string, unknown>;
  const rotation = raw.rotation;
  if (
    !identifier(raw.categoryId) ||
    !identifier(raw.presetId) ||
    !coordinate(raw.x) ||
    !coordinate(raw.y) ||
    typeof rotation !== "number" ||
    !Number.isFinite(rotation) ||
    rotation < -360 ||
    rotation > 360 ||
    !dimension(raw.width) ||
    !dimension(raw.depth) ||
    !dimension(raw.height) ||
    (raw.elevation != null && !elevation(raw.elevation)) ||
    typeof raw.locked !== "boolean" ||
    (raw.origin !== "auto" && raw.origin !== "user")
  ) {
    throw new Error("运营布局种子无效");
  }
  return {
    categoryId: raw.categoryId,
    presetId: raw.presetId,
    x: raw.x,
    y: raw.y,
    rotation,
    width: raw.width,
    depth: raw.depth,
    height: raw.height,
    ...(raw.elevation != null ? { elevation: raw.elevation as number } : {}),
    locked: raw.locked,
    origin: raw.origin,
  };
}

function invalidSeed(): never {
  throw new Error("运营布局种子无效");
}

function parseRecord<T>(value: unknown, limit: number, parse: (item: Record<string, unknown>) => T): Record<string, T> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalidSeed();
  const entries = Object.entries(value);
  if (entries.length > limit) invalidSeed();
  const result: Record<string, T> = {};
  for (const [id, item] of entries) {
    if (!identifier(id) || RESERVED_IDS.has(id) || typeof item !== "object" || item === null) invalidSeed();
    result[id] = parse(item as Record<string, unknown>);
  }
  return result;
}

function parsePoint(raw: Record<string, unknown>): Point {
  if (!coordinate(raw.x) || !coordinate(raw.y)) invalidSeed();
  return { x: raw.x, y: raw.y };
}

function parseWall(raw: Record<string, unknown>): Wall {
  const { a, b, thickness, bottom, top } = raw;
  const structure = (["load_bearing", "partition", "unknown", "virtual"] as const).find(v => v === raw.structure);
  if (
    !identifier(a) || !identifier(b) || !coordinate(thickness) || thickness < 0 || thickness > 10_000 ||
    !coordinate(bottom) || !coordinate(top) || top <= bottom ||
    !structure || (structure === "virtual") !== (thickness === 0)
  ) invalidSeed();
  return { a, b, thickness, bottom, top, structure };
}

function parseOpening(raw: Record<string, unknown>): Opening {
  const { wallId, offset, width, sill, head } = raw;
  const kind = (["swing_door", "sliding_door", "opening", "window"] as const).find(v => v === raw.kind);
  const hinge = raw.hinge == null ? null : (["start", "end"] as const).find(v => v === raw.hinge);
  const swingSide = raw.swingSide == null ? null : (["left", "right"] as const).find(v => v === raw.swingSide);
  if (
    !identifier(wallId) || !coordinate(offset) || !dimension(width) || !coordinate(sill) || !coordinate(head) ||
    head <= sill || !kind || hinge === undefined || swingSide === undefined
  ) invalidSeed();
  return { wallId, offset, width, sill, head, kind, hinge, swingSide };
}

// 未设置时不写该字段，已有布局的摘要才不会变化。
function parseWallMaterial(raw: Record<string, unknown>): Pick<Room, "wallMaterialId"> {
  const { wallMaterialId } = raw;
  if (wallMaterialId == null) return {};
  if (!identifier(wallMaterialId)) invalidSeed();
  return { wallMaterialId };
}

function parseRoomOverride(raw: Record<string, unknown>): Pick<Room, "name" | "type" | "wallMaterialId"> {
  if (!identifier(raw.name) || !identifier(raw.type)) invalidSeed();
  return { name: raw.name, type: raw.type, ...parseWallMaterial(raw) };
}

function parseRoom(raw: Record<string, unknown>): Room {
  const { type, name, floorMaterialId, anchor } = raw;
  const floorElevation = raw.floorElevation ?? 0, ceilingHeight = raw.ceilingHeight ?? 2800;
  if (
    !identifier(type) || typeof name !== "string" || name.length > 128 || !identifier(floorMaterialId) ||
    !coordinate(floorElevation) || !dimension(ceilingHeight) || typeof anchor !== "object" || anchor === null
  ) invalidSeed();
  return { type, name, floorMaterialId, ...parseWallMaterial(raw), floorElevation, ceilingHeight, anchor: parsePoint(anchor as Record<string, unknown>) };
}

// 校验规则与后端 PlanStructureOverride 一致；墙体无效时拒绝整包，避免家具落在旧墙体上。
function parseStructure(value: unknown): PlanStructure {
  if (typeof value !== "object" || value === null) invalidSeed();
  const raw = value as Record<string, unknown>;
  const nodes = parseRecord(raw.nodes, 5000, parsePoint), walls = parseRecord(raw.walls, 5000, parseWall);
  const openings = parseRecord(raw.openings, 1000, parseOpening), rooms = parseRecord(raw.rooms, 200, parseRoom);
  const has = (map: object, id: string) => Object.prototype.hasOwnProperty.call(map, id);
  if (
    Object.values(walls).some(w => !has(nodes, w.a) || !has(nodes, w.b)) ||
    Object.values(openings).some(o => !has(walls, o.wallId))
  ) invalidSeed();
  return { nodes, walls, openings, rooms };
}

function parsePlanLayoutSeed(value: unknown): PlanLayoutSeed {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("运营布局种子无效");
  const raw = value as Record<string, unknown>;
  const furnitureValue = raw.furniture;
  if (
    raw.schemaVersion !== 1 ||
    !identifier(raw.catalogVersion) ||
    !identifier(raw.generatorVersion) ||
    typeof furnitureValue !== "object" ||
    furnitureValue === null ||
    Array.isArray(furnitureValue)
  ) {
    throw new Error("运营布局种子无效");
  }
  const entries = Object.entries(furnitureValue as Record<string, unknown>);
  if (entries.length > 2000) throw new Error("运营布局种子无效");
  const furniture: PlanLayoutSeed["furniture"] = {};
  for (const [id, item] of entries) {
    if (!identifier(id) || RESERVED_IDS.has(id)) throw new Error("运营布局种子无效");
    furniture[id] = parseFurniture(item);
  }
  const rooms = raw.rooms == null ? {} : parseRecord(raw.rooms, 200, parseRoomOverride);
  return {
    schemaVersion: 1,
    catalogVersion: raw.catalogVersion,
    generatorVersion: raw.generatorVersion,
    furniture,
    ...(Object.keys(rooms).length ? { rooms } : {}),
    ...(raw.structure != null ? { structure: parseStructure(raw.structure) } : {}),
  };
}

export async function readPlanLayoutSeed(
  structureSnapshotId: string,
  options?: { timeoutMs?: number },
): Promise<PlanLayoutSeed | null> {
  try {
    const body = await request<unknown>({
      auth: true,
      method: "GET",
      path: `/api/v1/plan-layout-seeds/${encodeURIComponent(structureSnapshotId)}`,
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });
    return parsePlanLayoutSeed(body);
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 404) return null;
    throw error;
  }
}

export function listStyleTemplates(): Promise<StyleTemplatesResponse> {
  return request<StyleTemplatesResponse>({
    method: "GET",
    path: "/api/v1/style-templates",
  });
}

export function getRenderJob(jobId: string): Promise<GetRenderJobResponse> {
  return request<GetRenderJobResponse>({
    auth: true,
    method: "GET",
    path: `/api/v1/render-jobs/${jobId}`,
  });
}

function parseUploadResponseData(raw: string): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function performUpload<TResponse>(options: {
  path: string;
  filePath: string;
  name: string;
  formData: Record<string, string>;
  headers?: Record<string, string>;
  timeoutMs?: number;
}): Promise<TResponse> {
  const session = requireSession();
  const header: Record<string, string> = {
    Authorization: `Bearer ${session.session_token}`,
    ...(options.headers ?? {}),
  };

  return new Promise<TResponse>((resolve, reject) => {
    wx.uploadFile({
      url: buildUrl(options.path),
      filePath: options.filePath,
      name: options.name,
      formData: options.formData,
      header,
      timeout: options.timeoutMs ?? env.requestTimeoutMs,
      fail(error) {
        const message = error.errMsg || "网络请求失败";
        if (/CONNECTION_REFUSED|fail connect/i.test(message)) {
          reject(new Error("无法连接服务器，请稍后重试"));
          return;
        }
        reject(new Error(message));
      },
      success(response) {
        const parsed = parseUploadResponseData(response.data);
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(parsed as TResponse);
          return;
        }
        const responseDetail =
          typeof parsed === "object" && parsed !== null
            ? (parsed as { detail?: unknown }).detail
            : undefined;
        reject(
          new ApiError(
            formatApiError(response.statusCode, parsed),
            response.statusCode,
            responseDetail,
          ),
        );
      },
    });
  });
}

function buildMultipartPayloadBody(payloadJson: string): { contentType: string; body: string } {
  const boundary = `----MiniappFormBoundary${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const body =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="payload"\r\n` +
    `Content-Type: application/json; charset=utf-8\r\n\r\n` +
    `${payloadJson}\r\n` +
    `--${boundary}--\r\n`;
  return { contentType: `multipart/form-data; boundary=${boundary}`, body };
}

/** 单请求 multipart/form-data 直通建单（首图上传 4:3 底图，或基于 parent_job_id 多轮微调），扣 1 次额度。 */
export async function createPlanRenderJob(
  params: CreatePlanRenderJobParams,
  idempotencyKey: string,
): Promise<CreatePlanRenderJobResponse> {
  const payloadJson = JSON.stringify(params.payload);
  const headers = { "Idempotency-Key": idempotencyKey };

  if (params.baseImagePath) {
    const upload = () =>
      performUpload<CreatePlanRenderJobResponse>({
        path: "/api/v1/plan-render-jobs",
        filePath: params.baseImagePath!,
        name: "base_image",
        formData: { payload: payloadJson },
        headers,
      });
    try {
      return await upload();
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 401 && (await silentRelogin())) {
        return upload();
      }
      throw error;
    }
  }

  const { contentType, body } = buildMultipartPayloadBody(payloadJson);
  return request<CreatePlanRenderJobResponse>({
    auth: true,
    method: "POST",
    path: "/api/v1/plan-render-jobs",
    body,
    headers: {
      ...headers,
      "content-type": contentType,
    },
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
