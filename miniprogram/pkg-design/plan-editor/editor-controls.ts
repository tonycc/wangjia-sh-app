import type { EditorStore } from "../lib/plan-editor/core/store";
import type { Point } from "../lib/plan-editor/core/model";
import { roomTypes, floorMaterials } from "../lib/plan-editor/core/materials";
import { furnitureStyle, presets } from "../lib/plan-editor/core/presets";
import { regions, isConcealedRegion } from "../lib/plan-editor/core/projection";
import { contains } from "../lib/plan-editor/core/geometry";
import { matchesSeedStructure } from "../lib/plan-editor/core/seed-structure";
import type { Document, Furniture } from "../lib/plan-editor/core/model";
import { readPlanLayoutSeed } from "../../services/api";
import type { LocalPlan } from "../../services/plan-document/local";
type Regions = ReturnType<typeof regions>;
// 空间区域只取决于结构与房间字段；拖动家具时这些字段引用不变，复用上次结果，
// 避免 touchmove 每帧重跑多边形布尔运算。
let regionCache: { source: Pick<Document, "nodes" | "walls" | "openings" | "rooms" | "structuralElements">; value: Regions } | null = null;
export function editorRegions(d: Document): Regions {
  const c = regionCache?.source;
  if (c && c.nodes === d.nodes && c.walls === d.walls && c.openings === d.openings && c.rooms === d.rooms && c.structuralElements === d.structuralElements)
    return regionCache!.value;
  const value = regions(d);
  regionCache = { source: { nodes: d.nodes, walls: d.walls, openings: d.openings, rooms: d.rooms, structuralElements: d.structuralElements }, value };
  return value;
}
/** 目录款式的外形与尺寸配套，换成品类默认款会留下不匹配的尺寸，因此不提供替换。 */
export const replaceablePresets = (item: Furniture | undefined) => item && !furnitureStyle(item) ? presets(item.categoryId) : [];
export const controlData = { tool: "furniture", roomId: "", roomName: "", roomTypeIndex: 0, floorIndex: 0,
  elevation: "0", ceiling: "2800", roomTypes, floorMaterials, roomChoices: [] as { id: string; label: string }[],
  presetChoices: [] as { id: string; label: string; color: number }[] };
interface Host {
  data: typeof controlData & { mode: string; readonly: boolean; transitioning?:boolean }; store: EditorStore | null; localPlan: LocalPlan | null; viewport: { scale: number } | null;
  setData(patch: Record<string, unknown>): void; redraw(): void; reportError(e: unknown): void; touchCancel(): void;
  controlsKey: string; roomFormKey:string; refreshControls(): void; loadRoom(id: string): void;
}
function edit(host: Host, action: (store: EditorStore) => void) {
  if (!host.store || host.data.readonly || host.data.transitioning) return;
  try { action(host.store); host.setData({ error: "" }); host.refreshControls(); host.redraw(); } catch (e) { host.reportError(e); }
}
export const editorControls = {
  controlsKey: "", roomFormKey:"",
  refreshControls(this: Host) {
    if (!this.store) return;
    const d = this.store.document, item = this.store.selected ? d.furniture[this.store.selected] : undefined;
    const choices = editorRegions(d).filter(r => d.rooms[r.id] && !isConcealedRegion(r));
    const roomId=choices.find(r => r.id === this.data.roomId)?.id ?? choices[0]?.id ?? "",roomKey=JSON.stringify([roomId,d.rooms[roomId]]);
    if(roomKey!==this.roomFormKey){this.roomFormKey=roomKey;if(roomId)this.loadRoom(roomId);}
    const key=JSON.stringify([d.rooms,this.store.selected,item?.categoryId,item?.presetId]);if(key===this.controlsKey)return;this.controlsKey=key;
    this.setData({ roomChoices: choices.map(r => ({ id: r.id, label: r.room.name })),
      presetChoices: replaceablePresets(item) });
  },
  chooseTool(this: Host, e: WechatMiniprogram.TouchEvent) {
    if (this.data.mode !== "2d") return;
    const tool = String(e.currentTarget.dataset.tool);
    if (!["furniture", "room"].includes(tool)) return;
    this.touchCancel(); this.setData({ tool });
    this.refreshControls();
    if (this.data.tool === "room" && this.store) this.loadRoom(this.data.roomId || this.data.roomChoices[0]?.id);
  },
  toolTap(this: Host, p: Point) {
    if (!this.store) return;
    if (this.data.tool === "room") { const r = editorRegions(this.store.document).find(r => !isConcealedRegion(r) && contains(r.polygon, p)); if (r) this.loadRoom(r.id); }

  },
  loadRoom(this: Host, id: string) {
    if (!this.store) return;
    const region = editorRegions(this.store.document).find(r => r.id === id);
    if (!region || !this.store.document.rooms[id] || isConcealedRegion(region)) return;
    const r = region.room;
    this.roomFormKey=JSON.stringify([id,r]);
    this.setData({ roomId: id, roomName: r.name, roomTypeIndex: Math.max(0, roomTypes.findIndex(t => t.id === r.type)), floorIndex: Math.max(0, floorMaterials.findIndex(m => m.id === r.floorMaterialId)), elevation: String(r.floorElevation), ceiling: String(r.ceilingHeight) });
  },
  chooseRoom(this: Host, e: WechatMiniprogram.PickerChange) { const r = this.data.roomChoices[Number(e.detail.value)]; if (r) this.loadRoom(r.id); },
  inputRoom(this: Host, e: WechatMiniprogram.Input) { const field = String(e.currentTarget.dataset.field); if (["roomName", "elevation", "ceiling"].includes(field)) this.setData({ [field]: e.detail.value }); },
  chooseRoomValue(this: Host, e: WechatMiniprogram.PickerChange) { const field = String(e.currentTarget.dataset.field); if (["roomTypeIndex", "floorIndex"].includes(field)) this.setData({ [field]: Number(e.detail.value) }); },
  applyRoom(this: Host) {
    edit(this, s => s.updateRoom(this.data.roomId, { name: this.data.roomName.trim(), type: roomTypes[this.data.roomTypeIndex].id,
      floorMaterialId: floorMaterials[this.data.floorIndex].id, floorElevation: Number(this.data.elevation), ceilingHeight: Number(this.data.ceiling) }));
  },
  async resetRoom(this: Host) {
    if (!this.data.roomId || this.data.readonly || !this.store) return;
    const confirmed = await new Promise<boolean>(resolve => wx.showModal({ title: "重新布置房间", content: "将替换此房间的家具，可通过撤销恢复。其他房间保持原样。", success: r => resolve(r.confirm), fail: () => resolve(false) }));
    if (!confirmed || !this.store || this.data.readonly) return;
    wx.showLoading({ title: "正在生成", mask: true });
    try {
      const seed = await readPlanLayoutSeed(this.store.document.source.structureSnapshotId);
      if (!this.store || this.data.readonly) return;
      // 保留旧墙体的方案不能使用按新墙体摆放的推荐家具，改为自动布局。
      const usable = matchesSeedStructure(this.store.document, this.localPlan?.structureSync, seed) ? seed : null;
      edit(this, s => { s.resetRoom(this.data.roomId, usable); });
    } catch (e) { this.reportError(e); }
    finally { wx.hideLoading(); }
  },
  changePreset(this: Host, e: WechatMiniprogram.PickerChange) { const preset = this.data.presetChoices[Number(e.detail.value)]; if (preset) edit(this, s => { if (s.selected) s.changePreset(s.selected, preset.id); }); },
};
