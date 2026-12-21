import { fitRoomView } from "../lib/plan-editor/view2d/room-view";
import { shellData, shellControls } from "./editor-shell";
import { navigationData, navigationControls } from "./navigation-controls";
import { controlData, editorControls, replaceablePresets } from "./editor-controls";
import { hitHandle, dragHandle } from "../lib/plan-editor/core/handles";
import { catalog } from "../lib/plan-editor/core/layout";
import { snap, type Guide } from "../lib/plan-editor/core/snap";
import { layoutDiagnostics, importNotes } from "../lib/plan-editor/core/layout-diagnostics";
import { getSelectedPlan, readPlanLayoutSeed } from "../../services/api";
import { openPlan, type PendingSeedUpdate } from "../lib/plan-editor/platform/local";
import { NO_SEED_SIGNATURE, planLayoutSeedSignature, type LocalPlan, type SavePlanOptions } from "../../services/plan-document/local";
import { EditorStore } from "../lib/plan-editor/core/store";
import { readOnly, type Document, type PlanLayoutSeed } from "../lib/plan-editor/core/model";
import { applySeedStructure, inferStructureSync, matchesSeedStructure, needsStructureBase } from "../lib/plan-editor/core/seed-structure";
import { fetchStructureBase } from "../lib/plan-editor/platform/structure-base";
import { regions } from "../lib/plan-editor/core/projection";
import { render, fit, world, hit, type Viewport, type BackgroundLayer } from "../lib/plan-editor/view2d/render";
import { drawItemMenu, menuHit, menuPosition, type ItemMenu } from "../lib/plan-editor/view2d/item-menu";
import { Plan3D } from "../lib/plan-editor/view3d/render";
const TAP_SLOP_PX = 5;
type Canvas = {
  width: number;
  height: number;
  getContext(type: "2d"): CanvasRenderingContext2D;
};
Page({
  ...editorControls, ...navigationControls, ...shellControls,
  joystickTimer: null as ReturnType<typeof setInterval> | null, joystickOrigin: null as {x:number;y:number} | null,
  data: { ...controlData, ...navigationData, ...shellData, transitioning:false, viewOpacity:0, loading: true, error: "", mode: "2d", selected: "", readonly: false,
    itemLabel: "", itemLocked: false, angle: "", itemWidth: "", itemDepth: "" },
  store: null as EditorStore | null, localPlan: null as LocalPlan | null, ctx: null as CanvasRenderingContext2D | null,
  canvas3d: null as { toDataURL(type?: string): string } | null,
  three: null as Plan3D | null, viewport: null as Viewport | null, preview: null as Document | null,
  background: undefined as BackgroundLayer|undefined,
  guides: [] as Guide[], panelKey: "", menu: null as ItemMenu | null,
  transitionTimer: null as ReturnType<typeof setInterval>|null, viewProgress:0, viewTarget:0, transitionView:null as {x:number;y:number;scale:number}|null,
  problemIds: new Set<string>(),
  importIssues: [] as string[], layoutIssues: [] as string[],
  validatedDocument: null as Document|null,
  roomRegions: null as ReturnType<typeof regions> | null,
  drag: null as {
    id: string | null;
    x: number;
    y: number;
    startX: number;
    startY: number;
    distance: number;
    /** 按下时的屏幕位置。 */
    downX: number;
    downY: number;
    moved: boolean;
    handle?: "rotate" | null;
  } | null,
  alive: false, planId: "", planName: "",
  // 尚未写入的同步记录；写盘失败时保留，随下次保存补写。
  pendingSaveOptions: null as SavePlanOptions | null, applyingSeed: false,
  async onLoad(options: Record<string, string>) {
    this.alive = true;
    const selected = getSelectedPlan();
    this.planId = options.planId ?? selected?.plan_id ?? "";
    this.planName = selected?.name ?? "我的方案";
    if (!this.planId) {
      this.setData({ loading: false, error: "请先选择户型" });
      return;
    }
    try {
      const { plan, issues, pendingSeedUpdate } = await openPlan(this.planId, this.planName);
      if (!this.alive) return;
      this.localPlan = plan;
      this.store = new EditorStore(plan.document, d => {
        if (this.pendingSaveOptions && !this.applyingSeed) this.pendingSaveOptions = { ...this.pendingSaveOptions, userEdited: true };
        try { this.savePlan(plan, d); this.setData({ error: "" }); }
        catch (e) { this.reportError(e); }
        this.redraw();
      });
      this.importIssues=issues;
      this.roomRegions = regions(this.store.document);
      this.layoutIssues = issues;
      this.setData({ loading: false, readonly: readOnly(this.store.document) });
      this.createCanvas();
      if (pendingSeedUpdate && !readOnly(this.store.document)) {
        void this.promptSeedUpdate(pendingSeedUpdate);
      }
    }
    catch (e) {
      if (this.alive)
        this.setData({ loading: false, error: e instanceof Error ? e.message : "方案打开失败" });
    }
  },
  onReady() { this.createCanvas(); },
  onShow() { this.three?.setVisible(this.data.mode === "3d" && !this.data.drawer); this.redraw(); },
  onHide() { this.stopTransition(); this.three?.setVisible(false); this.stopJoystick(); this.saveOnExit(); },
  onUnload() { this.stopTransition(); this.stopJoystick(); this.saveOnExit(); this.alive = false; this.three?.dispose(); },
  createCanvas() {
    if (!this.store || this.ctx)
      return;
    this.createSelectorQuery().select("#plan2d").fields({ node: true, size: true }).exec((result: {
      node: Canvas;
      width: number;
      height: number;
    }[]) => {
      const item = result[0];
      if (!item?.node || !this.alive)
        return;
      const dpr = wx.getWindowInfo().pixelRatio;
      item.node.width = item.width * dpr;
      item.node.height = item.height * dpr;
      this.ctx = item.node.getContext("2d");
      this.ctx.scale(dpr, dpr);
      if(typeof wx.createOffscreenCanvas==="function"){
        try{const canvas=wx.createOffscreenCanvas({type:"2d",width:item.node.width,height:item.node.height});const ctx=canvas.getContext("2d") as unknown as CanvasRenderingContext2D;ctx.scale(dpr,dpr);this.background={canvas:canvas as unknown as CanvasImageSource,ctx};}catch{this.background=undefined;}
      }
      this.viewport = fit(this.store!.document, item.width, item.height);
      this.redraw();
    });
  },
  focusSpace() {
    if (!this.store || !this.viewport || this.data.mode !== "2d") { this.redraw(); return; }
    const id = this.data.selectedSpace, drawer = this.data.drawer;
    const apply = (height: number) => {
      if (!this.alive || !this.store || !this.viewport || this.data.mode !== "2d" || this.data.selectedSpace !== id || this.data.drawer !== drawer) return;
      this.viewport = fitRoomView(this.store.document, this.viewport, id, height, this.roomRegions ?? undefined);
      this.redraw();
    };
    if (this.data.drawer === "room") this.createSelectorQuery().select(".space-selector").boundingClientRect().exec((result: ({height:number}|null)[]) => apply(result[0]?.height ?? 0));
    else apply(0);
  },
  // menu=false：面板截图前重绘，不把操作浮窗画进截图。
  redraw(options: { menu?: boolean } = {}) {
    if (!this.store)
      return;
    const d = this.preview ?? this.store.document;
    if (this.validatedDocument?.rooms !== this.store.document.rooms) this.roomRegions = regions(this.store.document);
    if(this.validatedDocument!==this.store.document){
      const rs = this.roomRegions ?? regions(this.store.document), diagnostic = layoutDiagnostics(this.store.document, rs);
      this.problemIds = diagnostic.problemIds; this.validatedDocument = this.store.document;
      // 布局检查结果不在小程序展示，仅保留供运营平台上报。
      this.layoutIssues = [...new Set([...importNotes(this.importIssues, rs), ...diagnostic.issues])].slice(0, 100);
    }
    if (this.ctx && this.viewport) {
      render(this.ctx, d, this.viewport, this.store.selected, this.roomRegions ?? undefined, new Set(), this.guides, this.three?.walkPose ?? undefined, this.background, { schematic: true, onlyRoom: this.data.selectedSpace });
      // 选中家具的操作浮窗画在画布最上层；拖动、平移、缩放过程中不画，松手后在新位置出现。
      const item = this.store.selected ? d.furniture[this.store.selected] : undefined;
      const locked = this.data.readonly || !!item?.locked;
      this.menu = item && options.menu !== false && this.data.mode === "2d" && !this.data.drawer && !this.data.transitioning && !this.drag?.moved
        ? { ...menuPosition(this.viewport, item, !locked), actions: [{ id: "rotate", label: "旋转", disabled: locked }, ...(replaceablePresets(item).length ? [{ id: "replace" as const, label: "替换", disabled: locked }] : []), { id: "delete", label: "删除", disabled: locked }] } : null;
      if (this.menu) drawItemMenu(this.ctx, this.menu);
    }
    if (this.data.mode === "3d" && this.three) {
      // 面板打开时 3D 画布已隐藏，方案变化后重绘一帧并更新截图，用户才能看到效果。
      const refresh = !!this.data.drawer && !!this.canvas3d && this.drawerDocument !== this.store.document;
      if (refresh) this.three.setVisible(true);
      this.three.update(d, this.store.selected, this.roomRegions ?? undefined);
      if (refresh) {
        this.drawerDocument = this.store.document;
        try { this.setData({ drawerPreview: this.canvas3d!.toDataURL("image/png") }); } catch { /* 关闭面板后重绘。 */ }
        this.three.setVisible(false);
      }
    }
    const item = this.store.selected ? this.store.document.furniture[this.store.selected] : undefined;
    const key = JSON.stringify([this.store.selected, item]);
    if (key !== this.panelKey) {
      this.panelKey = key;
      this.setData({ itemLabel: item ? catalog.categories[item.categoryId]?.label ?? "家具" : "", itemLocked: item?.locked ?? false,
        angle: String(item?.rotation ?? 0), itemWidth: String(item?.width ?? 0), itemDepth: String(item?.depth ?? 0) });
    }
    this.refreshControls();
    this.setData({ selected: this.store.selected ?? "" });
    if (this.data.drawer && this.data.mode === "2d" && this.ctx) {
      try { this.setData({ drawerPreview: this.ctx.canvas.toDataURL("image/png") }); } catch { /* 关闭面板后重绘。 */ }
    }
  },
  stopTransition() {
    if(this.transitionTimer)clearInterval(this.transitionTimer);this.transitionTimer=null;
    if(this.data.transitioning){this.viewProgress=this.viewTarget;this.applyTransition();this.setData({transitioning:false,mode:this.viewTarget?"3d":"2d"});}
  },
  applyTransition(){
    if(this.transitionView)this.three?.transition(this.viewProgress,this.transitionView);
    this.setData({viewOpacity:Math.min(1,this.viewProgress*700/150)});
  },
  async switchMode() {
    if(!this.store||!this.viewport)return;
    this.stopJoystick();this.touchCancel();
    if(this.data.transitioning){this.viewTarget=1-this.viewTarget;return;}
    const going3d=this.data.mode==="2d";
    if(!going3d&&this.three){const view=this.three.view2d;this.viewport={...this.viewport,...view};}
    this.transitionView={...this.viewport};this.viewTarget=going3d?1:0;this.viewProgress=going3d?0:1;
    await new Promise<void>(resolve => this.setData({mode:"3d",walking:false,transitioning:true,viewOpacity:going3d?0:1}, resolve));
    try{
      if(!this.three)await new Promise<void>((resolve,reject)=>{
        this.createSelectorQuery().select("#plan3d").fields({node:true,size:true}).exec((result:{node:{toDataURL(type?:string):string};width:number;height:number}[])=>{
          if(!result[0]?.node||!this.alive){reject(new Error("3D 画布尚未就绪"));return;}
          try{const c=result[0];this.three=new Plan3D(c.node,c.width,c.height,wx.getWindowInfo().pixelRatio);this.canvas3d=c.node;resolve();}catch(e){reject(e);}
        });
      });
      if(!this.alive)return;
      this.three!.prepareTransition(!going3d);this.three!.setVisible(true);this.three!.update(this.store.document,this.store.selected,this.roomRegions??undefined);this.applyTransition();
      let previous=Date.now();this.transitionTimer=setInterval(()=>{
        const now=Date.now(),step=(now-previous)/700;previous=now;
        this.viewProgress=this.viewTarget?Math.min(1,this.viewProgress+step):Math.max(0,this.viewProgress-step);this.applyTransition();
        if(this.viewProgress===this.viewTarget){clearInterval(this.transitionTimer!);this.transitionTimer=null;this.setData({mode:this.viewTarget?"3d":"2d",transitioning:false});this.three?.setVisible(!!this.viewTarget);this.redraw();}
      },16);
    }catch(e){this.setData({mode:"2d",transitioning:false,viewOpacity:0});this.reportError(e);}
  },
  touchStart(e: WechatMiniprogram.TouchCanvas) {
    if (this.data.drawer || this.data.advancing || this.data.transitioning || this.three?.busy || !this.store || !this.viewport || !e.touches.length)
      return;
    const p = e.touches[0], q = world(this.viewport, { x: p.x, y: p.y });
    if (this.data.mode === "2d" && this.data.tool !== "furniture") { this.toolTap(q); this.drag = null; return; }
    // 点在操作浮窗上：执行对应操作，不开始拖动或改选。
    const action = this.data.mode === "2d" && e.touches.length === 1 ? menuHit(this.menu, p) : null;
    if (action) {
      this.drag = null;
      if (action !== "inside") {
        if (action.id === "rotate") this.rotateFurniture({ currentTarget: { dataset: { delta: 90 } } } as unknown as WechatMiniprogram.TouchEvent);
        else if (action.id === "replace") this.replaceFurniture();
        else this.deleteFurniture();
      }
      return;
    }
    const selected = this.store.selected ? this.store.document.furniture[this.store.selected] : undefined;
    const handle = this.data.mode === "2d" && selected && !this.data.readonly ? hitHandle(selected, q, this.viewport.scale) : null;
    const id = handle ? this.store.selected : this.data.mode === "2d" ? hit(this.store.document, q, this.data.selectedSpace) : null;
    if (this.data.mode === "2d")
      this.store.selected = id;
    this.drag = { id, handle, x: p.x, y: p.y, startX: q.x, startY: q.y, downX: p.x, downY: p.y, moved: e.touches.length > 1, distance: e.touches.length > 1 ? Math.hypot(p.x - e.touches[1].x, p.y - e.touches[1].y) : 0 };
    this.redraw();
  },
  touchMove(e: WechatMiniprogram.TouchCanvas) {
    if (!this.drag || !this.viewport || !this.store || !e.touches.length)
      return;
    const p = e.touches[0], drag = this.drag;
    // 按总位移判断，慢慢拖动也不会误当成点击；双指操作一律不是点击。
    if (e.touches.length > 1 || Math.hypot(p.x-drag.downX,p.y-drag.downY)>TAP_SLOP_PX) drag.moved=true;
    if (e.touches.length > 1) {
      const distance = Math.hypot(p.x - e.touches[1].x, p.y - e.touches[1].y);
      if (drag.distance) {
        if (this.data.mode === "3d")
          this.three?.zoom(drag.distance / distance);
        else
          this.viewport.scale = Math.max(0.005, Math.min(2, this.viewport.scale * distance / drag.distance));
      }
      if(this.data.mode==="3d")this.three?.pan(p.x-drag.x,p.y-drag.y);
      else {this.viewport.x-=(p.x-drag.x)/this.viewport.scale;this.viewport.y+=(p.y-drag.y)/this.viewport.scale;}
      drag.distance = distance;
      drag.id = null;
      this.preview = null; this.guides = [];
    }
    else if (this.data.mode === "3d")
      this.three?.orbit(p.x - drag.x, p.y - drag.y);
    else if (drag.id && !this.data.readonly && !this.store.document.furniture[drag.id].locked) {
      const q = world(this.viewport, { x: p.x, y: p.y }), f = this.store.document.furniture[drag.id];
      this.preview = { ...this.store.document, furniture: { ...this.store.document.furniture } };
      const snapped = snap({ ...f, x: f.x + q.x - drag.startX, y: f.y + q.y - drag.startY }, this.store.document, drag.id, this.viewport.scale);
      this.preview.furniture[drag.id] = drag.handle ? dragHandle(f, q) : snapped.furniture;
      this.guides = drag.handle ? [] : snapped.guides;
    }
    else {
      this.viewport.x -= (p.x - drag.x) / this.viewport.scale;
      this.viewport.y += (p.y - drag.y) / this.viewport.scale;
    }
    drag.x = p.x;
    drag.y = p.y;
    if (this.data.mode === "2d")
      this.redraw();
  },
  touchEnd() {
    const tapped = !!this.drag && !this.drag.moved;
    let wall: string | undefined;
    if(this.data.mode==="3d"&&this.drag&&!this.drag.moved&&this.store){
      wall=this.data.readonly?undefined:this.three?.pickWall(this.drag.x,this.drag.y)?.roomId;
      // 漫游时点地面瞬移、点墙面更换材质；点到家具不选中、不弹面板。
      if(wall)this.store.selected=null;
      else if(this.data.walking)this.three?.teleport(this.drag.x,this.drag.y);
      else this.store.selected=this.three?.pick(this.drag.x,this.drag.y)??null;
    }
    if (this.preview && this.drag?.id && this.store) {
    const f = this.preview.furniture[this.drag.id];
    this.store.updateFurniture(this.drag.id, { x: f.x, y: f.y, rotation: f.rotation });
  } this.preview = null; this.drag = null; this.guides = []; this.redraw();
    // 2D 点选只在画布上显示操作浮窗，选中后可直接拖动；3D 不拖动家具，仍打开详情面板。
    if (wall) this.openWall(wall);
    else if (tapped && this.store?.selected && this.data.mode === "3d" && !this.data.walking) this.openDrawer({ currentTarget: { dataset: { drawer: "furniture" } } } as unknown as WechatMiniprogram.BaseEvent);
  },
  touchCancel() { this.preview = null; this.drag = null; this.guides = []; this.redraw(); },
  clearSelection() { if (!this.store) return; this.store.selected = null; this.redraw(); },
  // 浮窗画在画布上，替换款式用系统选项菜单选择。
  replaceFurniture() {
    if (this.data.itemLocked || this.data.readonly || !this.data.presetChoices.length) return;
    wx.showActionSheet({ itemList: this.data.presetChoices.map(p => p.label),
      success: r => this.changePreset({ detail: { value: r.tapIndex } } as unknown as WechatMiniprogram.PickerChange) });
  },
  deleteFurniture() {
    if (this.data.itemLocked) return;
    this.editFurniture((store, id) => { if (id) { store.remove(id); if (!store.document.furniture[id]) store.selected = null; } });
  },
  editFurniture(action: (store: EditorStore, id: string) => void) {
    if (this.data.transitioning || !this.store || this.data.readonly || this.data.mode !== "2d") return;
    this.preview = null; this.drag = null; this.guides = [];
    try { action(this.store, this.store.selected ?? ""); this.setData({ error: "" }); this.redraw(); }
    catch (e) { this.reportError(e); }
  },
  inputDimension(e: WechatMiniprogram.Input) {
    const key = String(e.currentTarget.dataset.field);
    if (key === "angle") this.setData({ [key]: e.detail.value });
  },
  rotateFurniture(e: WechatMiniprogram.TouchEvent) {
    if (this.data.itemLocked) return;
    const delta = Number(e.currentTarget.dataset.delta ?? 0);
    if (!delta && !this.data.angle.trim()) { this.reportError(new Error("请输入角度")); return; }
    this.editFurniture((store, id) => { const f = store.document.furniture[id]; if (f) store.rotate(id, delta ? f.rotation + delta : Number(this.data.angle)); });
  },
  reportError(e: unknown) { if (this.alive)
    this.setData({ error: e instanceof Error ? e.message : "方案保存失败，请重试" }); },
  persistPlan() {
    if (!this.localPlan || !this.store) throw new Error("请先打开户型");
    this.savePlan(this.localPlan, this.store.document);
  },
  savePlan(plan: LocalPlan, document: Document) {
    plan.save(document, this.pendingSaveOptions ?? undefined);
    this.pendingSaveOptions = null;
  },
  saveOnExit() { if (!this.localPlan || !this.store || this.data.readonly) return; try { this.persistPlan(); } catch (e) { this.reportError(e); } },
  async applyLayoutSeed(seed: PlanLayoutSeed | null, signature: string | null) {
    const store = this.store, plan = this.localPlan;
    if (!store || !plan || this.data.readonly) return;
    let sync = plan.structureSync;
    if (needsStructureBase(sync, seed)) {
      const imported = await fetchStructureBase(store.document);
      if (!this.alive || this.store !== store || this.localPlan !== plan) return;
      sync = inferStructureSync(store.document, imported);
    }
    const applied = sync ? applySeedStructure(store.document, sync, seed) : null, before = store.document;
    const saveOptions: SavePlanOptions = {
      userEdited: false,
      seedSynced: true,
      seedSignature: signature,
      dismissedSeedSignature: null,
      ...(applied ? { structureSync: applied.sync } : {}),
    };
    this.pendingSaveOptions = saveOptions;
    this.applyingSeed = true;
    try {
      store.regenerateLayout(seed, applied?.document);
      // 重排前后完全相同时不会触发 changed 回调，或回调写盘失败时，在此补写；仍失败则交由调用方提示。
      if (this.pendingSaveOptions) this.savePlan(plan, store.document);
      this.setData({ error: "" });
    } finally {
      this.applyingSeed = false;
      // 布局未能生成时方案没有变化，不留下同步记录。
      if (store.document === before && this.pendingSaveOptions === saveOptions) this.pendingSaveOptions = null;
      // 墙体变化后原选中空间可能已不存在，回到全屋并重新适配画布。
      if (store.document.walls !== before.walls) { this.setData({ selectedSpace: "" }); this.focusSpace(); }
      else this.redraw();
    }
  },
  async promptSeedUpdate(update: PendingSeedUpdate) {
    if (!this.store || !this.localPlan) return;
    const sameWalls = matchesSeedStructure(this.store.document, this.localPlan.structureSync, update.seed);
    const question = !update.seed ? "平台已撤销该户型的墙体调整，是否恢复原始户型并重新布局？"
      : sameWalls ? "平台已更新该户型的推荐布局，是否替换为最新布局？" : "平台已更新该户型的墙体，是否使用最新墙体和布局？";
    const confirmed = await new Promise<boolean | null>(resolve => wx.showModal({
      title: "发现最新推荐布局",
      content: `${question}当前家具调整将被替换，无法恢复；你改过的空间名称和墙面会保留。`,
      // 微信限制按钮文字最多 4 个汉字，超出时弹窗无法打开。
      confirmText: "立即更新",
      cancelText: "保留当前",
      success: r => resolve(r.confirm),
      fail: () => resolve(null),
    }));
    // 弹窗没能打开不等于用户拒绝，下次再问。
    if (confirmed === null || !this.alive || !this.localPlan) return;
    if (confirmed) {
      if (!this.store || this.data.readonly) return;
      wx.showLoading({ title: "正在更新", mask: true });
      try { await this.applyLayoutSeed(update.seed, update.signature); }
      catch (e) { this.reportError(e); }
      finally { wx.hideLoading(); }
      return;
    }
    try {
      this.localPlan.dismissSeedUpdate(update.signature ?? NO_SEED_SIGNATURE);
    } catch {
      // 忽略写盘失败，不影响用户继续编辑当前方案。
    }
  },
  // 用户主动按当前规则重新生成布局：清空全部家具后自动布局，不可恢复。
  async regenerateLayout() {
    if (!this.store || this.data.readonly || this.data.transitioning) return;
    const confirmed = await new Promise<boolean>(resolve => wx.showModal({ title: "重新生成布局", content: "将清空当前全部家具（含手动调整），按平台最新户型和规则重新摆放，无法恢复。", confirmText: "重新生成", success: r => resolve(r.confirm), fail: () => resolve(false) }));
    if (!confirmed || !this.store || !this.alive) return;
    wx.showLoading({ title: "正在生成", mask: true });
    try {
      const seed = await readPlanLayoutSeed(this.store.document.source.structureSnapshotId);
      if (!this.store || !this.alive) return;
      await this.applyLayoutSeed(seed, planLayoutSeedSignature(seed));
    }
    catch (e) { this.reportError(e); }
    finally { wx.hideLoading(); }
  },
  async deletePlan() {
    const confirmed = await new Promise<boolean>(resolve => wx.showModal({ title: "重新识别空间", content: "将清除当前布局并回到空间确认页，重新确认房间类型后自动生成布局。", confirmText: "继续", success: r => resolve(r.confirm), fail: () => resolve(false) }));
    if (!confirmed || !this.localPlan) return;
    try {
      this.localPlan.remove(); this.localPlan = null; this.store = null;
      this.setData({ loading: true });
      wx.redirectTo({ url: `/pkg-design/plan-confirm/index?planId=${encodeURIComponent(this.planId)}`,
        fail: () => this.setData({ loading: false, error: "方案已删除，请返回重新选择户型" }) });
    } catch (e) { this.reportError(e); }
  },
});
