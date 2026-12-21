import type { EditorStore } from "../lib/plan-editor/core/store";
import type { Document } from "../lib/plan-editor/core/model";

import type { Plan3D } from "../lib/plan-editor/view3d/render";
import { contains } from "../lib/plan-editor/core/geometry";
import { regions, isConcealedRegion } from "../lib/plan-editor/core/projection";
import { wallMaterialOf, wallMaterials } from "../lib/plan-editor/core/materials";
import { getSelectedPlan } from "../../services/api";
import { builtinGoodsModels, goodsByGroup, goodsGroups, goodsModelMap, type GoodsModel } from "./goods-catalog";

let goodsSerial = 0;

export const shellData = { drawer: "", drawerPreview: "", advancing: false, selectedSpace: "",
  spaceChoices: [] as { id: string; label: string }[],
  goodsGroups: [...goodsGroups],
  goodsGroup: "全部",
  goodsTotal: builtinGoodsModels.length,
  furnitureChoices: goodsByGroup("全部") as GoodsModel[],
  replacingFurnitureId: "",
  // 第一项为未设置时的默认墙面。
  wallChoices: [{ id: "", label: "默认", color: "#ecece6" }, ...wallMaterials.map(({ id, label, color }) => ({ id, label, color }))],
  wallRoom: "", wallRoomName: "", wallMaterial: "" };
interface Host {
  data: typeof shellData & { mode: string; loading: boolean; readonly: boolean; transitioning: boolean };
  store: EditorStore | null;  three: Plan3D | null;
  viewport?: { x: number; y: number } | null;
  ctx: CanvasRenderingContext2D | null; canvas3d: { toDataURL(type?: string): string } | null;
  alive: boolean; planId: string; drawerDocument: Document | null;
  setData(patch: Record<string, unknown>, callback?: () => void): void;
  focusSpace(): void; redraw(options?: { menu?: boolean }): void; touchCancel(): void; refreshControls(): void;
  reportError(error: unknown): void; closeDrawer(): void; openDrawer(event: WechatMiniprogram.BaseEvent): void;
  openReplaceGoods(id: string): void;
  switchMode(): Promise<void>;
  persistPlan(): void; deletePlan(): Promise<void>; regenerateLayout(): Promise<void>;
}
export const shellControls = {
  drawerDocument: null as Document | null,
  noop() {},
  openWall(this: Host, id: string) {
    const room = this.store?.document.rooms[id];
    if (!this.store || !room || this.data.readonly || this.data.mode !== "3d") return;
    this.store.selected = null;
    this.setData({ wallRoom: id, wallRoomName: room.name.trim() || "未命名房间", wallMaterial: wallMaterialOf(room)?.id ?? "" });
    this.openDrawer({ currentTarget: { dataset: { drawer: "wall" } } } as unknown as WechatMiniprogram.BaseEvent);
  },
  chooseWall(this: Host, event: WechatMiniprogram.BaseEvent) {
    const id = String(event.currentTarget.dataset.id ?? ""), { wallRoom } = this.data;
    if (!this.store?.document.rooms[wallRoom] || this.data.readonly || this.data.drawer !== "wall" || !this.data.wallChoices.some(c => c.id === id)) return;
    try {
      // 保存与重绘由方案变更回调完成。
      this.store.updateRoom(wallRoom, { wallMaterialId: id || null });
      this.setData({ wallMaterial: id });
    } catch (error) { this.reportError(error); }
  },
  chooseView(this: Host, event: WechatMiniprogram.BaseEvent) {
    const mode = event.currentTarget.dataset.mode;
    if (!this.data.loading && !this.data.advancing && !this.data.drawer && !this.data.transitioning && ["2d", "3d"].includes(mode) && mode !== this.data.mode) void this.switchMode();
  },
  openDrawer(this: Host, event: WechatMiniprogram.BaseEvent) {
    const drawer = String(event.currentTarget.dataset.drawer);
    if (!this.store || this.data.loading || this.data.advancing || this.data.transitioning || !["more", "room", "goods", "wall"].includes(drawer)) return;
    if (drawer === "room" && this.data.mode !== "2d") { wx.showToast({ title: "请在 2D 视图中选择空间", icon: "none" }); return; }
    if (drawer === this.data.drawer && !this.data.replacingFurnitureId) { this.closeDrawer(); return; }
    this.touchCancel(); this.refreshControls();
    if (drawer === "room") {
      const spaceChoices = regions(this.store.document).filter(r => !r.parentRoomId && !isConcealedRegion(r) && this.store!.document.rooms[r.id])
        .map(r => ({ id: r.id, label: r.room.name }));
      this.setData({ spaceChoices, selectedSpace: spaceChoices.some(r => r.id === this.data.selectedSpace) ? this.data.selectedSpace : "" });
    }
    try {
      let drawerPreview = this.data.drawer && this.data.drawerPreview?.startsWith("data:image/png") ? this.data.drawerPreview : "";
      if (!drawerPreview) {
        if (this.data.mode === "3d") { this.three?.setMenu?.(null); this.three?.draw(); } else this.redraw({ menu: false });
        const canvas = this.data.mode === "3d" ? this.canvas3d : this.ctx?.canvas;
        drawerPreview = canvas?.toDataURL("image/png") ?? "";
        if (!drawerPreview.startsWith("data:image/png")) throw Error("画布暂未就绪，请重试");
        this.three?.setVisible(false);
        this.drawerDocument = this.store.document;
      }
      this.setData({ drawer, drawerPreview, replacingFurnitureId: "",
        ...(drawer === "goods" ? { furnitureChoices: goodsByGroup(this.data.goodsGroup) } : {}) }, () => { if (drawer === "room") this.focusSpace(); });
    } catch (error) { this.reportError(error); }
  },
  openReplaceGoods(this: Host, id: string) {
    const item = this.store?.document.furniture[id];
    if (!this.store || !item || item.locked || this.data.loading || this.data.advancing || this.data.transitioning || this.data.readonly) return;
    this.touchCancel(); this.refreshControls();
    try {
      let drawerPreview = this.data.drawer && this.data.drawerPreview?.startsWith("data:image/png") ? this.data.drawerPreview : "";
      if (!drawerPreview) {
        if (this.data.mode === "3d") { this.three?.setMenu?.(null); this.three?.draw(); } else this.redraw({ menu: false });
        const canvas = this.data.mode === "3d" ? this.canvas3d : this.ctx?.canvas;
        drawerPreview = canvas?.toDataURL("image/png") ?? "";
        if (!drawerPreview.startsWith("data:image/png")) throw Error("画布暂未就绪，请重试");
        this.three?.setVisible(false);
        this.drawerDocument = this.store.document;
      }
      this.setData({
        drawer: "goods",
        drawerPreview,
        replacingFurnitureId: id,
        furnitureChoices: goodsByGroup(this.data.goodsGroup),
      });
    } catch (error) { this.reportError(error); }
  },
  closeDrawer(this: Host) {
    const wasRoom = this.data.drawer === "room";
    this.setData({ drawer: "", drawerPreview: "", replacingFurnitureId: "" }, () => {
      if (!this.alive) return;
      this.three?.setVisible(this.data.mode === "3d");
      if (wasRoom) this.focusSpace(); else this.redraw();
    });
  },
  drawerAction(this: Host, event: WechatMiniprogram.BaseEvent) {
    const action = String(event.currentTarget.dataset.action);
    if (!["deletePlan", "regenerateLayout"].includes(action)) return;
    this.closeDrawer();
    void this[action as "deletePlan" | "regenerateLayout"]();
  },
  selectSpace(this: Host, event: WechatMiniprogram.BaseEvent) {
    const id = String(event.currentTarget.dataset.id ?? "");
    if (!this.store || this.data.drawer !== "room" || this.data.mode !== "2d" || (id && !this.data.spaceChoices.some(r => r.id === id))) return;
    this.store.selected = null;
    this.setData({ selectedSpace: id }, () => this.focusSpace());
  },
  chooseGoodsGroup(this: Host, event: WechatMiniprogram.BaseEvent) {
    const group = String(event.currentTarget.dataset.group ?? "全部");
    if (!this.data.goodsGroups.includes(group) || group === this.data.goodsGroup) return;
    this.setData({ goodsGroup: group, furnitureChoices: goodsByGroup(group) });
  },
  selectGoods(this: Host, event: WechatMiniprogram.BaseEvent) {
    const model = goodsModelMap.get(String(event.currentTarget.dataset.id ?? ""));
    if (!this.store || !model || this.data.transitioning) return;
    if (this.data.readonly) { wx.showToast({ title: "当前方案不可编辑", icon: "none" }); return; }
    const replacingId = this.data.replacingFurnitureId;
    if (replacingId) {
      try {
        this.store.replaceFurniture(replacingId, {
          categoryId: model.categoryId, presetId: model.presetId,
          width: model.width, depth: model.depth, height: model.height,
        });
        this.closeDrawer();
      } catch (error) { this.reportError(error); }
      return;
    }
    const d = this.store.document;
    const rs = regions(d).filter(r => !r.parentRoomId && !isConcealedRegion(r) && d.rooms[r.id]);
    const selectedRoom = this.data.selectedSpace ? d.rooms[this.data.selectedSpace] : undefined;
    const vp = this.data.mode === "3d" ? this.three?.view2d : this.viewport;
    const target = selectedRoom?.anchor
      ?? (vp && rs.some(r => contains(r.polygon, vp)) ? { x: vp.x, y: vp.y } : undefined)
      ?? rs.find(r => ["living_dining", "living", "dining"].includes(r.room.type))?.room.anchor
      ?? rs[0]?.room.anchor
      ?? { x: 0, y: 0 };
    let id = `goods-${Date.now()}-${++goodsSerial}`;
    while (d.furniture[id]) id = `goods-${Date.now()}-${++goodsSerial}`;
    try {
      this.store.add(model.categoryId, Math.round(target.x), Math.round(target.y), id, {
        presetId: model.presetId, width: model.width, depth: model.depth, height: model.height,
      });
      this.closeDrawer();
    } catch (error) { this.reportError(error); }
  },
  async nextStep(this: Host) {
    if (!this.store || this.data.loading || this.data.readonly || this.data.advancing || this.data.transitioning) return;
    if (getSelectedPlan()?.plan_id !== this.planId) { this.reportError(Error("所选户型已变化，请返回重新选择")); return; }
    this.setData({ advancing: true, error: "" });
    try {
      this.persistPlan();
      if (!this.alive) return;
      await new Promise<void>((resolve, reject) => wx.navigateTo({ url: "/pages/style-select/index?fromEditor=1",
        success: () => resolve(), fail: () => reject(Error("风格页面打开失败，请重试")) }));
    } catch (error) { this.reportError(error); }
    finally { if (this.alive) this.setData({ advancing: false }); }
  },
};
