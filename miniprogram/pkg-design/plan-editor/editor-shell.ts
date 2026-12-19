import { roomView, inRoomView } from "../lib/plan-editor/view2d/room-view";
import type { EditorStore } from "../lib/plan-editor/core/store";
import type { Document } from "../lib/plan-editor/core/model";

import type { Plan3D } from "../lib/plan-editor/view3d/render";
import { regions, isConcealedRegion } from "../lib/plan-editor/core/projection";
import { wallMaterialOf, wallMaterials } from "../lib/plan-editor/core/materials";
import { catalog } from "../lib/plan-editor/core/layout";
import { getSelectedPlan } from "../../services/api";
export const shellData = { drawer: "", drawerPreview: "", advancing: false, selectedSpace: "",
  spaceChoices: [] as { id: string; label: string }[],
  furnitureChoices: [] as { id: string; label: string }[],
  // 第一项为未设置时的默认墙面。
  wallChoices: [{ id: "", label: "默认", color: "#ecece6" }, ...wallMaterials.map(({ id, label, color }) => ({ id, label, color }))],
  wallRoom: "", wallRoomName: "", wallMaterial: "" };
interface Host {
  data: typeof shellData & { mode: string; loading: boolean; readonly: boolean; transitioning: boolean };
  store: EditorStore | null;  three: Plan3D | null;
  ctx: CanvasRenderingContext2D | null; canvas3d: { toDataURL(type?: string): string } | null;
  alive: boolean; planId: string; drawerDocument: Document | null;
  setData(patch: Record<string, unknown>, callback?: () => void): void;
  focusSpace(): void; redraw(options?: { menu?: boolean }): void; touchCancel(): void; stopJoystick(): void; refreshControls(): void;
  reportError(error: unknown): void; closeDrawer(): void; openDrawer(event: WechatMiniprogram.BaseEvent): void;
  switchMode(): Promise<void>; toggleWalk(): void;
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
    if (!this.store || this.data.loading || this.data.advancing || this.data.transitioning || !["more", "room", "goods", "furniture", "wall"].includes(drawer)) return;
    if (drawer === "room" && this.data.mode !== "2d") { wx.showToast({ title: "请在 2D 视图中选择空间", icon: "none" }); return; }
    if (drawer === this.data.drawer) { this.closeDrawer(); return; }
    this.touchCancel(); this.stopJoystick(); this.refreshControls();
    if (drawer === "room") {
      const spaceChoices = regions(this.store.document).filter(r => !r.parentRoomId && !isConcealedRegion(r) && this.store!.document.rooms[r.id])
        .map(r => ({ id: r.id, label: r.room.name }));
      this.setData({ spaceChoices, selectedSpace: spaceChoices.some(r => r.id === this.data.selectedSpace) ? this.data.selectedSpace : "" });
    }
    try {
      if (this.data.mode === "3d") this.three?.draw(); else this.redraw({ menu: false });
      const canvas = this.data.mode === "3d" ? this.canvas3d : this.ctx?.canvas;
      const drawerPreview = canvas?.toDataURL("image/png");
      if (!drawerPreview?.startsWith("data:image/png")) throw Error("画布暂未就绪，请重试");
      this.three?.setVisible(false);
      this.drawerDocument = this.store.document;
      this.setData({ drawer, drawerPreview,
        furnitureChoices: Object.entries(this.store.document.furniture).filter(([, item]) => inRoomView(this.data.mode === "2d" ? roomView(this.store!.document, this.data.selectedSpace) : undefined, item)).map(([id, item]) => ({ id, label: catalog.categories[item.categoryId]?.label ?? "家具" })) }, () => { if (drawer === "room") this.focusSpace(); });
    } catch (error) { this.reportError(error); }
  },
  closeDrawer(this: Host) {
    const wasRoom = this.data.drawer === "room";
    this.setData({ drawer: "", drawerPreview: "" }, () => {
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
  selectGoods(this: Host, event: WechatMiniprogram.BaseEvent) {
    const id = String(event.currentTarget.dataset.id);
    if (!this.store?.document.furniture[id] || !inRoomView(this.data.mode === "2d" ? roomView(this.store.document, this.data.selectedSpace) : undefined, this.store.document.furniture[id])) return;
    this.store.selected = id; this.redraw(); this.setData({ drawer: "furniture" });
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
