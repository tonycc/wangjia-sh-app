import { navigationData, navigationControls } from "./navigation-controls";
import { controlData, editorControls } from "./editor-controls";
import { hitHandle, dragHandle } from "../lib/plan-editor/core/handles";
import { catalog } from "../lib/plan-editor/core/layout";
import { snap, type Guide } from "../lib/plan-editor/core/snap";
import { layoutDiagnostics, importNotes } from "../lib/plan-editor/core/layout-diagnostics";
import { getSelectedPlan } from "../../services/api";
import { openPlan } from "../lib/plan-editor/platform/cloud";
import { PlanSync, type CachedPlan } from "../lib/plan-editor/core/sync";
import { EditorStore } from "../lib/plan-editor/core/store";
import { readOnly, type Document } from "../lib/plan-editor/core/model";
import { regions } from "../lib/plan-editor/core/projection";
import { render, fit, world, hit, type Viewport, type BackgroundLayer } from "../lib/plan-editor/view2d/render";
import { Plan3D } from "../lib/plan-editor/view3d/render";
type Canvas = {
  width: number;
  height: number;
  getContext(type: "2d"): CanvasRenderingContext2D;
};
const statusText = { synced: "已同步", pending: "待上传", uploading: "正在保存", offline: "离线，已保存在本机", conflict: "另一台设备已修改", competition: "已有云端方案", deleted: "方案已删除", deleting: "正在删除", blocked: "无法同步，请检查登录或更新小程序" };
Page({
  ...editorControls, ...navigationControls,
  joystickTimer: null as ReturnType<typeof setInterval> | null, joystickOrigin: null as {x:number;y:number} | null,
  data: { ...controlData, ...navigationData, transitioning:false, viewOpacity:0, loading: true, error: "", mode: "2d", status: "", syncStatus: "", issues: [] as string[], selected: "", canUndo: false, canRedo: false, readonly: false,
    itemLabel: "", itemLocked: false, angle: "", itemWidth: "", itemDepth: "" },
  store: null as EditorStore | null, sync: null as PlanSync | null, ctx: null as CanvasRenderingContext2D | null,
  three: null as Plan3D | null, viewport: null as Viewport | null, preview: null as Document | null,
  background: undefined as BackgroundLayer|undefined,
  guides: [] as Guide[], panelKey: "",
  transitionTimer: null as ReturnType<typeof setInterval>|null, viewProgress:0, viewTarget:0, transitionView:null as {x:number;y:number;scale:number}|null,
  problemIds: new Set<string>(),
  importIssues: [] as string[],
  validatedDocument: null as Document|null,
  roomRegions: null as ReturnType<typeof regions> | null,
  drag: null as {
    id: string | null;
    x: number;
    y: number;
    startX: number;
    startY: number;
    distance: number;
    moved?: boolean;
    handle?: "rotate" | null;
  } | null,
  networkListener: null as ((event: unknown) => void) | null,
  alive: false, planId: "", planName: "", timer: 0 as ReturnType<typeof setTimeout> | number,
  async onLoad(options: Record<string, string>) {
    this.alive = true;
    this.networkListener = event => { if ((event as {isConnected?: boolean}).isConnected)
      this.runSync(); };
    wx.onNetworkStatusChange(this.networkListener);
    const selected = getSelectedPlan();
    this.planId = options.planId ?? selected?.plan_id ?? "";
    this.planName = selected?.name ?? "我的方案";
    if (!this.planId) {
      this.setData({ loading: false, error: "请先选择户型" });
      return;
    }
    try {
      const { sync, issues } = await openPlan(this.planId, this.planName, cache => this.synced(cache));
      if (!this.alive)
        return;
      this.sync = sync;
      this.store = new EditorStore(sync.cache.document, d => { try {
        sync.edit(d);
        this.schedule(3000);
      }
      catch (e) {
        this.reportError(e);
      } this.redraw(); });
      this.importIssues=issues;
      this.roomRegions = regions(this.store.document);
      this.setData({ issues, loading: false, readonly: readOnly(this.store.document) });
      this.synced(sync.cache);
      this.createCanvas();
      await sync.resume();
    }
    catch (e) {
      if (this.alive)
        this.setData({ loading: false, error: e instanceof Error ? e.message : "方案打开失败" });
    }
  },
  onReady() { this.createCanvas(); },
  onShow() { this.three?.setVisible(this.data.mode === "3d"); this.redraw(); if (this.sync) {
    this.schedule(0);
  } },
  onHide() { this.stopTransition(); this.three?.setVisible(false); this.stopJoystick(); clearTimeout(this.timer); this.runSync(); },
  onUnload() { this.stopTransition(); this.stopJoystick(); this.alive = false; if (this.networkListener)
    wx.offNetworkStatusChange(this.networkListener); clearTimeout(this.timer); this.runSync(); this.sync?.detach(); this.three?.dispose(); },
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
  synced(cache: CachedPlan) {
    if (!this.alive)
      return;
    if (this.store && JSON.stringify(this.store.document) !== JSON.stringify(cache.document)) {
      this.store.replace(cache.document);
      this.roomRegions = regions(cache.document);
      this.preview = null;
      this.redraw();
    }
    this.setData({ status: statusText[cache.status], syncStatus: cache.status, readonly: readOnly(cache.document) });
    if (["pending", "offline", "deleting"].includes(cache.status))
      this.schedule(cache.status === "pending" ? 3000 : this.sync?.retryDelay ?? 2000);
  },
  schedule(delay: number) { clearTimeout(this.timer); if (!this.alive)
    return; this.timer = setTimeout(() => { this.runSync(); }, delay); },
  redraw() {
    if (!this.store)
      return;
    const d = this.preview ?? this.store.document;
    if (this.validatedDocument?.rooms !== this.store.document.rooms) this.roomRegions = regions(this.store.document);
    if(this.validatedDocument!==this.store.document){
      const rs = this.roomRegions ?? regions(this.store.document), diagnostic = layoutDiagnostics(this.store.document, rs);
      this.problemIds = diagnostic.problemIds; this.validatedDocument = this.store.document;
      this.setData({ issues: [...new Set([...importNotes(this.importIssues, rs), ...diagnostic.issues])].slice(0, 100) });
    }
    if (this.ctx && this.viewport)
      render(this.ctx, d, this.viewport, this.store.selected, this.roomRegions ?? undefined, this.problemIds, this.guides, this.three?.walkPose ?? undefined, this.background);
    if (this.data.mode === "3d")
      this.three?.update(d, this.store.selected, this.roomRegions ?? undefined);
    const item = this.store.selected ? this.store.document.furniture[this.store.selected] : undefined;
    const key = JSON.stringify([this.store.selected, item]);
    if (key !== this.panelKey) {
      this.panelKey = key;
      this.setData({ itemLabel: item ? catalog.categories[item.categoryId]?.label ?? "家具" : "", itemLocked: item?.locked ?? false,
        angle: String(item?.rotation ?? 0), itemWidth: String(item?.width ?? 0), itemDepth: String(item?.depth ?? 0) });
    }
    this.refreshControls();
    this.setData({ selected: this.store.selected ?? "", canUndo: this.store.canUndo, canRedo: this.store.canRedo });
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
    this.setData({mode:"3d",walking:false,transitioning:true,viewOpacity:going3d?0:1});
    try{
      if(!this.three)await new Promise<void>((resolve,reject)=>{
        this.createSelectorQuery().select("#plan3d").fields({node:true,size:true}).exec((result:{node:unknown;width:number;height:number}[])=>{
          if(!result[0]?.node||!this.alive){reject(new Error("3D 画布尚未就绪"));return;}
          try{const c=result[0];this.three=new Plan3D(c.node,c.width,c.height,wx.getWindowInfo().pixelRatio);resolve();}catch(e){reject(e);}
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
    if (this.data.transitioning || this.three?.busy || !this.store || !this.viewport || !e.touches.length)
      return;
    const p = e.touches[0], q = world(this.viewport, { x: p.x, y: p.y });
    if (this.data.mode === "2d" && this.data.tool !== "furniture") { this.toolTap(q); this.drag = null; return; }
    const selected = this.store.selected ? this.store.document.furniture[this.store.selected] : undefined;
    const handle = this.data.mode === "2d" && selected && !this.data.readonly ? hitHandle(selected, q, this.viewport.scale) : null;
    const id = handle ? this.store.selected : this.data.mode === "2d" ? hit(this.store.document, q) : null;
    if (this.data.mode === "2d")
      this.store.selected = id;
    this.drag = { id, handle, x: p.x, y: p.y, startX: q.x, startY: q.y, distance: e.touches.length > 1 ? Math.hypot(p.x - e.touches[1].x, p.y - e.touches[1].y) : 0 };
    this.redraw();
  },
  touchMove(e: WechatMiniprogram.TouchCanvas) {
    if (!this.drag || !this.viewport || !this.store || !e.touches.length)
      return;
    const p = e.touches[0], drag = this.drag;
    if (Math.hypot(p.x-drag.x,p.y-drag.y)>2) drag.moved=true;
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
    if(this.data.mode==="3d"&&this.drag&&!this.drag.moved&&this.store){
      const id=this.three?.pick(this.drag.x,this.drag.y)??null;this.store.selected=id;
      if(!id&&this.data.walking)this.three?.teleport(this.drag.x,this.drag.y);
    }
    if (this.preview && this.drag?.id && this.store) {
    const f = this.preview.furniture[this.drag.id];
    this.store.updateFurniture(this.drag.id, { x: f.x, y: f.y, rotation: f.rotation });
  } this.preview = null; this.drag = null; this.guides = []; this.redraw(); },
  touchCancel() { this.preview = null; this.drag = null; this.guides = []; this.redraw(); },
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
    const delta = Number(e.currentTarget.dataset.delta ?? 0);
    if (!delta && !this.data.angle.trim()) { this.reportError(new Error("请输入角度")); return; }
    this.editFurniture((store, id) => { const f = store.document.furniture[id]; if (f) store.rotate(id, delta ? f.rotation + delta : Number(this.data.angle)); });
  },
  undo() { if(this.data.transitioning)return; this.store?.undo(); this.redraw(); }, redo() { if(this.data.transitioning)return; this.store?.redo(); this.redraw(); },
  fitView() { if(this.data.transitioning)return; if(this.data.mode==="3d"){this.three?.fit();return;} if (this.store && this.viewport)
    this.viewport = fit(this.store.document, this.viewport.width, this.viewport.height); this.redraw(); },
  reportError(e: unknown) { if (this.alive)
    this.setData({ error: e instanceof Error ? e.message : "方案保存失败，请重试" }); },
  runSync() { void this.sync?.flush().catch(e => this.reportError(e)); },
  save() { this.runSync(); },
  async resolve(e: WechatMiniprogram.TouchEvent) {
    if (!this.sync)
      return;
    const action = String(e.currentTarget.dataset.action);
    const confirm = await new Promise<boolean>(resolve => wx.showModal({ title: "确认方案操作", content: action === "cloud" ? "使用云端方案会丢弃本机未上传修改。" : action === "replace" ? "将删除另一台设备的方案，并用本机内容创建新方案。" : "确认使用本机内容继续保存？", success: r => resolve(r.confirm), fail: () => resolve(false) }));
    if (!confirm)
      return;
    try {
      if (action === "cloud")
        await this.sync.useCloud();
      else if (action === "overwrite")
        await this.sync.overwrite();
      else if (action === "replace")
        await this.sync.replaceDifferentSource();
      else
        await this.sync.saveAsNew();
    }
    catch (e) {
      this.setData({ error: e instanceof Error ? e.message : "操作失败" });
    }
  },
  async deletePlan() { const confirmed = await new Promise<boolean>(resolve => wx.showModal({ title: "删除方案", content: "删除后其他设备的旧请求不能恢复此方案。", success: r => resolve(r.confirm), fail: () => resolve(false) })); if (confirmed)
    await this.sync?.delete(); },
});
