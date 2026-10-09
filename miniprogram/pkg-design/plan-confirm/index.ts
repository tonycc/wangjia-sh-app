import { doorDirectionNotes } from "../lib/plan-editor/core/door-directions";
import { canvasPoint, type CanvasTouch } from "../lib/plan-editor/platform/canvas-touch";
import { getSelectedPlan, getSession } from "../../services/api";
import { loadPlanConfirmation, openPlan } from "../lib/plan-editor/platform/cloud";
import { roomNameOptions, type RoomConfirmation } from "../lib/plan-editor/core/room-confirmation";
import { EditorStore } from "../lib/plan-editor/core/store";
import { contains, distance } from "../lib/plan-editor/core/geometry";
import { regions, isConcealedRegion } from "../lib/plan-editor/core/projection";
import { Plan3D } from "../lib/plan-editor/view3d/render";
import { fit, render, world, type Viewport } from "../lib/plan-editor/view2d/render";

type Point = { x: number; y: number };
type TouchEvent = { touches: CanvasTouch[]; changedTouches: CanvasTouch[] };
type CanvasResult = { node: { width: number; height: number; getContext(type: "2d"): CanvasRenderingContext2D; toDataURL(type?: string): string }; width: number; height: number; left?: number; top?: number };

Page({
  data: { mode: "2d", switching: false, loading: true, loadError: "", error: "", busy: false, selectedRoom: "", selectedName: "",
    sheetError: "", sheetPreview: "", directionNote: "", roomOptions: roomNameOptions, canUndo: false, canRedo: false },
  alive: false, generation: 0, planId: "", planName: "",
  confirmation: null as RoomConfirmation | null,
  store: null as EditorStore | null,
  ctx: null as CanvasRenderingContext2D | null,
  three: null as Plan3D | null,
  viewport: null as Viewport | null,
  canvasOffset: { left: 0, top: 0 },
  roomRegions: [] as ReturnType<typeof regions>,
  gesture: null as { start: Point; last: Point; gap: number; moved: boolean } | null,

  onLoad(options: Record<string, string>) {
    this.alive = true;
    const selected = getSelectedPlan();
    this.planId = options.planId ?? selected?.plan_id ?? "";
    this.planName = selected?.name ?? "我的户型";
    void this.load();
  },
  onReady() { this.createCanvas(); },
  onHide() { this.three?.setVisible(false); },
  onShow() { this.three?.setVisible(this.data.mode === "3d" && !this.data.selectedRoom); this.redraw(); },
  onUnload() { this.alive = false; this.generation++; this.three?.dispose(); },
  async load() {
    const generation = ++this.generation;
    this.setData({ loading: true, loadError: "", error: "", selectedRoom: "", sheetPreview: "" });
    try {
      if (!this.planId) throw new Error("请先选择户型");
      const confirmation = await loadPlanConfirmation(this.planId, this.planName);
      if (!this.alive || generation !== this.generation) return;
      this.confirmation = confirmation;
      this.store = new EditorStore(confirmation.edited, () => this.redraw());
      this.roomRegions = regions(this.store.document);
      if (!this.roomRegions.length) throw new Error("暂未识别到可确认的空间，请重新选择户型");
      this.setData({ loading: false });
      if (this.ctx) this.fitPlan(); else this.createCanvas();
    } catch (error) {
      if (this.alive && generation === this.generation) this.setData({ loading: false, loadError: error instanceof Error ? error.message : "户型加载失败" });
    }
  },
  retry() { if (!this.data.loading) void this.load(); },
  createCanvas() {
    if (!this.store || this.ctx || !this.alive) return;
    this.createSelectorQuery().select("#confirmationCanvas").fields({ node: true, size: true, rect: true }).exec((result: CanvasResult[]) => {
      const item = result[0];
      if (!item?.node || !this.alive || this.ctx) return;
      const dpr = wx.getWindowInfo().pixelRatio;
      item.node.width = item.width * dpr;
      item.node.height = item.height * dpr;
      this.canvasOffset = { left: item.left ?? 0, top: item.top ?? 0 };
      this.ctx = item.node.getContext("2d");
      this.ctx.scale(dpr, dpr);
      this.viewport = fit(this.store!.document, item.width, item.height);
      this.redraw();
    });
  },
  redraw(selectedRoom?: string) {
    if (!this.store) return;
    this.roomRegions = regions(this.store.document);
    if (this.ctx && this.viewport) {
      render(this.ctx, { ...this.store.document, furniture: {} }, this.viewport, null, this.roomRegions,
        new Set(), [], undefined, undefined, { confirmation: true, selectedRoom: selectedRoom ?? this.data.selectedRoom });
    }
    if (this.data.mode === "3d") this.three?.update({ ...this.store.document, furniture: {} }, null, this.roomRegions);
    this.setData({ canUndo: this.store.canUndo, canRedo: this.store.canRedo, directionNote: [...doorDirectionNotes(this.store.document), ...(this.confirmation?.issues.filter(note => note.startsWith("旧方案门")) ?? [])].join("；") });
  },
  fitPlan() {
    if (!this.store || !this.viewport) return;
    this.viewport = fit(this.store.document, this.viewport.width, this.viewport.height);
    this.redraw();
  },
  async switchMode(event: WechatMiniprogram.BaseEvent) {
    const mode = event.currentTarget.dataset.mode;
    if (!this.store || this.data.loading || this.data.loadError || this.data.busy || this.data.switching || this.data.selectedRoom || mode === this.data.mode || !["2d", "3d"].includes(mode)) return;
    const previousMode = this.data.mode;
    this.gesture = null;
    this.three?.setVisible(false);
    this.setData({ switching: true });
    try {
      // 原生画布用 hidden 切换；等目标画布显示后再测量、初始化和绘制。
      await new Promise<void>(resolve => this.setData({ mode, error: "" }, resolve));
      if (!this.alive) return;
      if (mode === "3d" && !this.three) {
        await new Promise<void>((resolve, reject) => {
          this.createSelectorQuery().select("#confirmation3d").fields({ node: true, size: true, rect: true }).exec((items: CanvasResult[]) => {
            if (!items[0]?.node || !this.alive) { reject(new Error("鸟瞰画布尚未就绪")); return; }
            try {
              const item = items[0];
              this.three = new Plan3D(item.node, item.width, item.height, wx.getWindowInfo().pixelRatio);
              resolve();
            } catch (error) { reject(error); }
          });
        });
      }
      if (!this.alive) return;
      this.three?.setVisible(mode === "3d"); this.redraw();
    } catch {
      if (this.alive) {
        await new Promise<void>(resolve => this.setData({ mode: previousMode,
          error: mode === "3d" ? "鸟瞰暂不可用，请使用 2D 确认空间" : "2D 暂不可用，请重试" }, resolve));
        if (this.alive) { this.three?.setVisible(previousMode === "3d"); this.redraw(); }
      }
    } finally { if (this.alive) this.setData({ switching: false }); }
  },
  touchStart(event: TouchEvent) {
    if (!this.store || !this.viewport || this.data.busy || this.data.loading || this.data.selectedRoom) return;
    const [a, b] = event.touches.map(touch => canvasPoint(touch, this.canvasOffset));
    if (a) this.gesture = { start: a, last: a, gap: b ? distance(a, b) : 0, moved: !!b };
  },
  touchMove(event: TouchEvent) {
    const gesture = this.gesture, viewport = this.viewport;
    const [a, b] = event.touches.map(touch => canvasPoint(touch, this.canvasOffset));
    if (!gesture || !viewport || !a) return;
    if (this.data.mode === "3d") {
      if (b && gesture.gap > 0) this.three?.zoom(gesture.gap / Math.max(1, distance(a, b)));
      else if (!b && !gesture.gap) this.three?.orbit(a.x - gesture.last.x, a.y - gesture.last.y);
      gesture.gap = b ? distance(a, b) : 0;
      gesture.moved ||= !!b || distance(a, gesture.start) > 6;
      gesture.last = a; return;
    }
    if (b) {
      const gap = distance(a, b);
      if (gesture.gap > 0) {
        const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, anchor = world(viewport, center);
        viewport.scale = Math.max(0.005, Math.min(2, viewport.scale * gap / gesture.gap));
        const shifted = world(viewport, center);
        viewport.x += anchor.x - shifted.x; viewport.y += anchor.y - shifted.y;
      }
      gesture.gap = gap; gesture.moved = true;
    } else if (!gesture.gap) {
      viewport.x -= (a.x - gesture.last.x) / viewport.scale;
      viewport.y += (a.y - gesture.last.y) / viewport.scale;
      gesture.moved ||= distance(a, gesture.start) > 6;
    }
    gesture.last = a;
    this.redraw();
  },
  touchEnd(event: TouchEvent) {
    const gesture = this.gesture;
    if (event.touches?.length) return;
    this.gesture = null;
    if (this.data.mode !== "2d" || !gesture || gesture.moved || !this.viewport || !this.store) return;
    const screen = event.changedTouches[0] ? canvasPoint(event.changedTouches[0], this.canvasOffset) : gesture.last;
    const point = world(this.viewport, screen);
    const room = this.roomRegions.find(r => contains(r.polygon, point));
    if (!room || isConcealedRegion(room) || !this.store.document.rooms[room.id]) return;
    this.openRoomSheet(room.id);
  },
  openRoomSheet(roomId: string) {
    if (this.data.mode !== "2d") return;
    const room = this.store?.document.rooms[roomId];
    if (!room) return;
    try {
      // 原生 Canvas 会盖住普通 view；打开浮窗时用同一帧截图替代，关闭后恢复画布。
      this.redraw(roomId);
      const sheetPreview = this.ctx?.canvas.toDataURL("image/png");
      if (!sheetPreview?.startsWith("data:image/png")) throw new Error("画布截图不可用");
      this.setData({ selectedRoom: roomId, selectedName: room.name, sheetError: "", sheetPreview, error: "" });
      this.three?.setVisible(false);
    } catch {
      this.setData({ error: "空间预览暂不可用，请重试" });
      this.redraw();
    }
  },
  touchCancel() { this.gesture = null; },
  chooseName(event: WechatMiniprogram.BaseEvent) {
    const option = roomNameOptions.find(item => item.name === event.currentTarget.dataset.name);
    if (this.data.mode !== "2d" || !option || !this.store || !this.data.selectedRoom) return;
    this.store.updateRoom(this.data.selectedRoom, { name: option.name, type: option.type });
    this.closeSheet();
  },
  closeSheet() {
    this.setData({ selectedRoom: "", sheetError: "", sheetPreview: "" }, () => {
      if (!this.alive) return;
      this.three?.setVisible(this.data.mode === "3d"); this.redraw();
    });
  },
  noop() {},
  undo() { if (this.data.mode === "2d" && !this.data.busy) this.store?.undo(); },
  redo() { if (this.data.mode === "2d" && !this.data.busy) this.store?.redo(); },
  back() { if (!this.data.busy) wx.navigateBack(); },
  async confirm() {
    if (!this.store || !this.confirmation || this.data.loading || this.data.busy || this.data.loadError) return;
    this.setData({ busy: true, error: "" });
    try {
      const { sync } = await openPlan(this.planId, this.planName, () => {},
        { ...this.confirmation, edited: this.store.document });
      try {
        await sync.flush();
        const cache = sync.cache;
        if (getSession()?.user_id !== this.confirmation.owner) throw new Error("账号已切换，请重新登录后确认");
        if (["conflict", "competition", "deleted", "deleting"].includes(cache.status) || cache.deleting)
          throw new Error("云端方案已变化，请返回后重新确认");
        // flush 会捕获上传错误；返回并不代表本地修改已被云端确认。
        if (cache.status !== "synced" || cache.revision <= 0 || cache.localSeq !== cache.syncedSeq || cache.inFlight || cache.remoteAhead)
          throw new Error("方案尚未保存到云端，请检查网络或登录状态后重试");
      } finally { sync.detach(); }
      if (!this.alive) return;
      wx.redirectTo({ url: `/pkg-design/plan-editor/index?planId=${encodeURIComponent(this.planId)}`,
        fail: () => { if (this.alive) this.setData({ busy: false, error: "页面打开失败，请重试" }); } });
    } catch (error) {
      if (this.alive) this.setData({ busy: false, error: error instanceof Error ? error.message : "确认失败，请重试" });
    }
  },
});
