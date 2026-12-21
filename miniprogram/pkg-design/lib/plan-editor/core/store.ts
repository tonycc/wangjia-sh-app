import { defaultElevation } from "@tonycc/plan-editor";
import { clone, readOnly, type Document, type Furniture, type PlanLayoutSeed, type PlanStructure, type Room } from "./model";
import { floors } from "./topology";
import { catalog } from "./layout";
import { composePlanLayout } from "./compose-layout";
import { resize, snapAngle } from "./editing";
import { presets } from "./presets";
import { roomTypes, floorMaterials, wallMaterials } from "./materials";
import { regions } from "./projection";
import { contains } from "./geometry";
type Collection = "furniture" | "rooms";
type ItemEdit = { field: Collection; id: string; before?: unknown; after?: unknown };
// 墙体、洞口和空间相互引用，整体替换、整体撤销。
type StructureEdit = { field: "structure"; before: PlanStructure; after: PlanStructure };
type Edit = ItemEdit | StructureEdit;
const structureOf = ({ nodes, walls, openings, rooms }: Document): PlanStructure => ({ nodes, walls, openings, rooms });
export class EditorStore {
  document: Document;
  selected: string | null = null;
  private past: Edit[][] = [];
  private future: Edit[][] = [];
  private issued = new Set<string>();
  private geometry: ReturnType<typeof floors> | null = null;
  constructor(document: Document, private changed: (document: Document) => void = () => { }) {
    this.document = clone(document);
    [...Object.keys(document.furniture), ...Object.keys(document.measurements)].forEach(id => this.issued.add(id));
  }
  get regions() { return this.geometry ?? (this.geometry = floors(this.document)); }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  private editable() { if (readOnly(this.document)) throw new Error("请更新小程序后编辑此方案"); }
  private apply(edits: Edit[], reverse = false) {
    const next = { ...this.document };
    const items = edits.filter((e): e is ItemEdit => e.field !== "structure");
    for (const field of new Set(items.map(e => e.field))) next[field] = { ...this.document[field] } as never;
    for (const edit of edits) if (edit.field === "structure") {
      Object.assign(next, clone(reverse ? edit.before : edit.after));
      this.geometry = null;
    }
    for (const edit of items) {
      const map = next[edit.field] as Record<string, unknown>, value = reverse ? edit.before : edit.after;
      if (value !== undefined) map[edit.id] = clone(value); else delete map[edit.id];
    }
    this.document = next;
    if (this.selected && !next.furniture[this.selected]) this.selected = null;
    this.changed(next);
  }
  private record(edits: Edit[]) {
    this.editable();
    if (!edits.length) return;
    this.past.push(clone(edits)); if (this.past.length > 200) this.past.shift();
    this.future = []; this.apply(edits);
  }
  private commit(id: string, after?: Furniture) {
    this.editable();
    const before = this.document.furniture[id];
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    if (after) {
      if (![after.x, after.y, after.rotation, after.width, after.depth, after.height].every(Number.isFinite)
        || Math.abs(after.x) > 1e6 || Math.abs(after.y) > 1e6 || Math.abs(after.rotation) > 360
        || [after.width, after.depth, after.height].some(v => v <= 0 || v > 100000)) throw new Error("家具尺寸或位置无效");
      if (!before && Object.keys(this.document.furniture).length >= 2000) throw new Error("方案家具数量已达上限");
    }
    this.record([{ field: "furniture", id, before, after }]);
  }

  private reserveId(id: string) {
    if (!id || id.length > 128 || ["__proto__", "constructor", "prototype"].includes(id) || this.issued.has(id)) throw new Error("家具标识无效或已使用");
    this.issued.add(id);
  }
  add(categoryId: string, x: number, y: number, id: string, options?: { presetId?: string; width?: number; depth?: number; height?: number; elevation?: number }) {
    this.editable();
    const size = catalog.categories[categoryId]?.sizes[0];
    if (!size) throw new Error("该家具类别暂不可添加");
    this.reserveId(id);
    const elevation = options?.elevation ?? defaultElevation(categoryId);
    this.commit(id, {
      categoryId,
      presetId: options?.presetId ?? `${categoryId}-1`,
      x, y, rotation: 0,
      width: options?.width ?? size[0],
      depth: options?.depth ?? size[1],
      height: options?.height ?? size[2],
      ...(elevation > 0 ? { elevation } : {}),
      locked: false,
      origin: "user",
    });
    this.selected = id;
    return id;
  }
  // 清空全部家具（含手动调整与锁定件），按当前布局规则重新自动布局；整体记为一步编辑，可撤销。
  // target 为套用运营墙体和空间名后的方案，缺省沿用当前墙体。
  regenerateLayout(seed: PlanLayoutSeed | null = null, target: Document = this.document) {
    this.editable();
    const before = this.document.furniture, after = composePlanLayout({ ...target, furniture: {} }, seed).document.furniture, edits: Edit[] = [];
    const from = structureOf(this.document), to = structureOf(target);
    if (JSON.stringify(from) !== JSON.stringify(to)) edits.push({ field: "structure", before: from, after: to });
    for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (JSON.stringify(before[id]) === JSON.stringify(after[id])) continue;
      if (after[id]) this.issued.add(id);
      edits.push({ field: "furniture", id, before: before[id], after: after[id] });
    }
    this.selected = null;
    this.record(edits);
  }
  move(id: string, x: number, y: number) { this.updateFurniture(id, { x, y }); }
  updateFurniture(id: string, patch: Partial<Furniture>) {
    this.editable();
    const item = this.document.furniture[id];
    if (!item || item.locked) return;
    const next = { ...item, ...patch };
    if (JSON.stringify(item) !== JSON.stringify(next)) this.commit(id, { ...next, origin: "user" });
  }
  rotate(id: string, angle: number) { this.updateFurniture(id, { rotation: snapAngle(angle) }); }
  resize(id: string, width: number, depth?: number) {
    this.editable();
    const item = this.document.furniture[id];
    if (item && !item.locked) this.updateFurniture(id, resize(item, width, depth));
  }
  setLocked(id: string, locked: boolean) {
    const item = this.document.furniture[id];
    if (item) this.commit(id, { ...item, locked });
  }
  remove(id: string) {
    this.editable();
    const item = this.document.furniture[id];
    if (item && !item.locked) this.commit(id);
  }
  duplicate(id: string, copy: string) {
    this.editable();
    const item = this.document.furniture[id];
    if (!item || item.locked) return;
    this.reserveId(copy);
    this.commit(copy, { ...item, x: item.x + 200, y: item.y + 200, origin: "user" });
    this.selected = copy;
    return copy;
  }
  replaceFurniture(
    id: string,
    next: { categoryId: string; presetId: string; width: number; depth: number; height: number; elevation?: number },
  ) {
    this.editable();
    const item = this.document.furniture[id];
    if (!item || item.locked) return;
    if (!catalog.categories[next.categoryId]) throw new Error("该家具类别暂不可替换");
    const elevation = next.elevation ?? defaultElevation(next.categoryId);
    const { elevation: _oldElevation, ...base } = item;
    void _oldElevation;
    this.commit(id, {
      ...base,
      categoryId: next.categoryId,
      presetId: next.presetId,
      width: next.width,
      depth: next.depth,
      height: next.height,
      ...(elevation > 0 ? { elevation } : {}),
      origin: "user",
    });
    this.selected = id;
  }
  changePreset(id: string, presetId: string) {
    const item = this.document.furniture[id];
    if (!item || !presets(item.categoryId).some(p => p.id === presetId)) throw new Error("请选择同类家具款式");
    this.updateFurniture(id, { presetId });
  }
  updateRoom(id: string, patch: Partial<Pick<Room, "name" | "type" | "floorMaterialId" | "wallMaterialId" | "floorElevation" | "ceilingHeight">>) {
    this.editable(); const before = this.document.rooms[id]; if (!before) throw new Error("房间不存在");
    const { wallMaterialId, ...others } = patch;
    // 本来就是默认墙面时再选默认，不算修改。
    const after = { ...before, ...others, ...(wallMaterialId !== undefined && wallMaterialId !== (before.wallMaterialId ?? null) ? { wallMaterialId } : {}) };
    // 导入的名称可能为空或超长，只在改名时校验。
    if ((after.name !== before.name && (!after.name.trim() || after.name.length > 128)) || (after.type!==before.type&&!roomTypes.some(t => t.id === after.type))
      || (after.floorMaterialId!==before.floorMaterialId&&!floorMaterials.some(m => m.id === after.floorMaterialId))
      || (after.wallMaterialId != null && after.wallMaterialId !== before.wallMaterialId && !wallMaterials.some(m => m.id === after.wallMaterialId)) || !Number.isFinite(after.floorElevation)
      || Math.abs(after.floorElevation) > 1e6 || !Number.isFinite(after.ceilingHeight) || after.ceilingHeight <= 0 || after.ceilingHeight > 100000) throw new Error("房间属性无效");
    if (JSON.stringify(before) !== JSON.stringify(after)) this.record([{ field: "rooms", id, before, after }]);
  }
  resetRoom(id: string, seed: PlanLayoutSeed | null = null) {
    this.editable(); const r = regions(this.document).find(r => r.id === id); if (!r) throw new Error("房间不存在");
    const entries = Object.entries(this.document.furniture).filter(([, f]) => contains(r.polygon, f));
    if (entries.some(([, f]) => f.locked)) throw new Error("请先解锁房间内的家具");
    const input = clone(this.document); entries.forEach(([key]) => { delete input.furniture[key]; });
    // 其他房间保持真实类型：门向推断、入户门识别和朝门偏好都依赖房间类型。
    const result = composePlanLayout(input, seed, { only: id }), edits: Edit[] = entries.map(([key, before]) => ({ field: "furniture", id: key, before }));
    let serial = 0;
    for (const [key, after] of Object.entries(result.document.furniture)) if (!input.furniture[key]) {
      let fresh: string; do { fresh = `reset-f-${++serial}`; } while (this.issued.has(fresh));
      this.reserveId(fresh); edits.push({ field: "furniture", id: fresh, after });
    }
    const count = Object.keys(this.document.furniture).length - entries.length + edits.length - entries.length;
    if (count > 2000) throw new Error("方案家具数量已达上限");
    this.record(edits);
    return result.issues;
  }
  undo() {
    if (readOnly(this.document) || !this.past.length) return;
    const edit = this.past.pop()!; this.future.push(edit); this.apply(edit, true);
  }
  redo() {
    if (readOnly(this.document) || !this.future.length) return;
    const edit = this.future.pop()!; this.past.push(edit); this.apply(edit);
  }
  replace(document: Document) {
    this.document = clone(document); this.past = []; this.future = []; this.geometry = null; this.selected = null;
    [...Object.keys(document.furniture), ...Object.keys(document.measurements)].forEach(id => this.issued.add(id));
  }
}
