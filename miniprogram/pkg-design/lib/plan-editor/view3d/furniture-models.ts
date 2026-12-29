// 效果图结果页视角缩略图的家具模型：按所选风格、类别与真实尺寸向服务端批量换取 preview_lod2 模型
// （选型与该风格出图绑定一致）。户型编辑器的 3D 视图不加载真实模型。
// 拿到前、未登录、无合格资产或加载失败时都保留参数化家具。
import type { ThreeNamespace, ThreeObject } from "threejs-miniprogram";
import type { Document, Furniture } from "../core/model";
import { contains } from "../core/geometry";
import type { Region } from "../core/projection";
import { isOpenShower } from "../core/shower";
import { ModelTemplates } from "./model-loader";

export interface ModelRequestItem {
  key: string;
  category_id: string;
  width_mm: number;
  depth_mm: number;
  height_mm: number;
  room_type?: string | null;
}

export interface ModelResponseItem {
  key: string;
  status: string;
  url?: string | null;
  content_hash?: string | null;
  default_orientation_deg?: number | null;
}

export interface ModelResponse {
  url_expires_in_seconds: number;
  models?: ModelResponseItem[];
}
export type FetchModels = (items: ModelRequestItem[]) => Promise<ModelResponse>;
export interface ResolvedModel { contentHash: string; url: string; expiresAt: number; defaultOrientationDeg: number }
export interface ReadyModel { template: ThreeObject; contentHash: string; defaultOrientationDeg: number }

const BATCH_LIMIT = 200;
// 签名 URL 提前一分钟视为过期，留出下载时间。
const URL_SAFETY_MS = 60000;

/** 同类别、同尺寸、同房型的家具共用一个请求项；没有模型可用的家具返回 null。 */
export function modelRequestItem(f: Furniture, roomType: string | null): ModelRequestItem | null {
  if (isOpenShower(f) || !(f.width > 0 && f.depth > 0 && f.height > 0)) return null;
  const [w, d, h] = [f.width, f.depth, f.height].map(v => Math.round(v));
  const room = roomType ? roomType.slice(0, 32) : null;
  return { key: [f.categoryId, w, d, h, room ?? ""].join("|").slice(0, 128), category_id: f.categoryId.slice(0, 64), width_mm: w, depth_mm: d, height_mm: h, room_type: room };
}

type Entry =
  | { state: "unavailable" }
  // 重新换取签名期间保留上一次结果：内容哈希不变，已加载的模板可继续使用。
  | { state: "pending"; model?: ResolvedModel }
  | { state: "failed"; retryAt: number; model?: ResolvedModel }
  | { state: "resolved"; model: ResolvedModel };

/** 去重、合批地解析模型；unavailable 在本页内不再询问，请求失败隔一段时间重试。 */
export class ModelResolver {
  private entries = new Map<string, Entry>();
  private queue = new Map<string, ModelRequestItem>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight = 0;
  private disposed = false;
  constructor(private fetch: FetchModels, private onSettled: () => void, private delayMs = 250, private retryMs = 30000, private now = () => Date.now()) {}
  lookup(item: ModelRequestItem): ResolvedModel | null {
    const entry = this.entries.get(item.key);
    if (entry?.state === "resolved") {
      if (entry.model.expiresAt > this.now()) return entry.model;
    } else if (entry && (entry.state !== "failed" || entry.retryAt > this.now())) return null;
    this.entries.set(item.key, { state: "pending", model: entry && "model" in entry ? entry.model : undefined });
    this.queue.set(item.key, item);
    if (this.timer === null) this.timer = setTimeout(() => { this.timer = null; this.flush(); }, this.delayMs);
    return null;
  }
  /** 已解析过的内容哈希：签名过期但模板已加载时仍可直接使用。 */
  known(key: string): ResolvedModel | null {
    const entry = this.entries.get(key);
    return entry && "model" in entry ? entry.model ?? null : null;
  }
  /** 仍有排队或在途的请求。 */
  get busy() { return this.timer !== null || this.inflight > 0; }
  dispose() { this.disposed = true; if (this.timer !== null) clearTimeout(this.timer); this.timer = null; this.queue.clear(); }
  private flush() {
    const items = [...this.queue.values()];
    this.queue.clear();
    for (let i = 0; i < items.length; i += BATCH_LIMIT) {
      const batch = items.slice(i, i + BATCH_LIMIT), requested = this.now();
      this.inflight += 1;
      this.fetch(batch).finally(() => { this.inflight -= 1; }).then(response => {
        if (this.disposed) return;
        const expiresAt = requested + Math.max(0, response.url_expires_in_seconds * 1000 - URL_SAFETY_MS);
        const byKey = new Map((response.models ?? []).map(m => [m.key, m]));
        for (const item of batch) {
          const m = byKey.get(item.key);
          this.entries.set(item.key, m?.status === "resolved" && m.url && m.content_hash
            ? { state: "resolved", model: { contentHash: m.content_hash, url: m.url, expiresAt, defaultOrientationDeg: m.default_orientation_deg ?? 0 } }
            : { state: "unavailable" });
        }
        const resolved = batch.filter(item => this.entries.get(item.key)?.state === "resolved").length;
        // 仅开发排查用：真实模型没出现时，在控制台区分「没有合格资产」与「请求失败」。
        console.info(`[家具模型] ${batch.length} 类家具，${resolved} 类有通用模型`);
        this.onSettled();
      }, (error: unknown) => {
        if (this.disposed) return;
        console.warn("[家具模型] 请求失败，保持参数化家具：", error instanceof Error ? error.message : error);
        for (const item of batch) {
          const entry = this.entries.get(item.key);
          this.entries.set(item.key, { state: "failed", retryAt: this.now() + this.retryMs, model: entry && "model" in entry ? entry.model : undefined });
        }
      });
    }
  }
}

/** 解析 + 模板加载的组合；ready() 返回本帧已可替换为真实模型的家具。 */
export class FurnitureModels {
  private resolver: ModelResolver;
  constructor(fetch: FetchModels, private templates: Pick<ModelTemplates, "get" | "request" | "dispose" | "busy">, private onChange: () => void) {
    this.resolver = new ModelResolver(fetch, onChange);
  }
  ready(d: Document, rs: Region[]): Map<string, ReadyModel> {
    const result = new Map<string, ReadyModel>();
    for (const [id, f] of Object.entries(d.furniture)) {
      const roomType = rs.find(r => contains(r.polygon, f))?.room.type ?? null;
      const item = modelRequestItem(f, roomType);
      if (!item) continue;
      const known = this.resolver.known(item.key), template = known && this.templates.get(known.contentHash);
      if (known && template) { result.set(id, { template, contentHash: known.contentHash, defaultOrientationDeg: known.defaultOrientationDeg }); continue; }
      const model = this.resolver.lookup(item);
      if (model) this.templates.request(model.contentHash, model.url, this.onChange);
    }
    return result;
  }
  /** 仍在换取签名或加载模板；截图前据此等待。 */
  get busy() { return this.resolver.busy || this.templates.busy; }
  dispose() { this.resolver.dispose(); this.templates.dispose(); }
}

/**
 * 摆放模板克隆。模型为 canonical 帧（米，正面 +Z，底面 y=0），与服务端出图同序：
 * 先按资产默认朝向校正，再量包围盒按宽、高、深分轴缩放填满占地（毫米），最后按布局朝向旋转、平移。
 * 编辑器 rotation 为面宽方向、正面为局部 +y；Three 中文档 y 取反为 -z，故绕 +Y 的角度为 180° + rotation。
 */
export function placeModel(t: ThreeNamespace, model: ReadyModel, f: Furniture, elevation: number): ThreeObject {
  const clone = model.template.clone();
  const oriented = new t.Group();
  oriented.add(clone);
  oriented.rotation.y = model.defaultOrientationDeg * Math.PI / 180;
  const fitted = new t.Group();
  fitted.add(oriented);
  fitted.updateMatrixWorld(true);
  const box = new t.Box3().setFromObject(fitted), size = box.getSize(new t.Vector3());
  const sx = f.width / Math.max(size.x, 1e-4), sy = f.height / Math.max(size.y, 1e-4), sz = f.depth / Math.max(size.z, 1e-4);
  fitted.scale.set(sx, sy, sz);
  fitted.position.set(-(box.min.x + box.max.x) / 2 * sx, -box.min.y * sy, -(box.min.z + box.max.z) / 2 * sz);
  const placed = new t.Group();
  placed.add(fitted);
  placed.rotation.y = (180 + f.rotation) * Math.PI / 180;
  placed.position.set(f.x, elevation, -f.y);
  placed.userData.modelHash = model.contentHash;
  return placed;
}
