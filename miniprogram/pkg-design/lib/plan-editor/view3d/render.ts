import { catalogData, wallFinishes, type WallFinish } from "@tonycc/plan-editor";
import type { ThreeNamespace, ThreeObject, ThreeRenderer, ThreeCamera, ThreeLambertMaterial, ThreeMaterial, ThreeTexture } from "threejs-miniprogram";
import { createScopedThreejs } from "../../../vendor/threejs";
import { rayPick, wallPick, type Ray, type LocalBox } from "../core/navigation";
import { birdviewDistance, distanceForScale, scaleForDistance, ease } from "./camera";
import type { Document, Furniture, Point } from "../core/model";
import { drawItemMenu, MENU_HEIGHT, MENU_MARGIN, MENU_WIDTH, type ItemMenu } from "../view2d/item-menu";
import { structuralSurfaces, furnitureSurfaces, regions, type Region, type Surface } from "../core/projection";
import { bounds, contains, polygon } from "../core/geometry";
import { FurnitureInstances } from "./instances";
import { surfaceMeshes } from "./mesh";
import { wallFinishMeshes } from "./wall-finish";
import { styledOpeningSurfaces } from "./openings";
import { ProceduralFurniture, placeFurniture } from "./procedural-furniture";
import { FurnitureModels, placeModel, type FetchModels } from "./furniture-models";
import { ModelTemplates, wxTextureLoader } from "./model-loader";
import { parseGlb } from "./glb";
export interface ShotCamera { eye:{x:number;y:number}; target:{x:number;y:number}; eye_height_mm:number; target_height_mm:number; fov_horizontal_deg:number }
const CLAY_COLOR_HEX = 0xd8d5ce;
const CLAY_ROUGHNESS = 0.85;
const MAX_CLAY_CATEGORIES = 20;
const MIN_CLAY_SCREEN_AREA = 0.0025;
const CATALOG_CATEGORIES = catalogData.categories as Record<string, { label?: string } | undefined>;

function resolveClayCategoryLabel(categoryId: string): string | null {
  const key = categoryId.trim();
  if (!key) return null;
  return CATALOG_CATEGORIES[key]?.label ?? key;
}

/** 估算家具包围盒在指定 4:3 相机视锥中的可见投影面积占比（0..1）。 */
function furnitureProjectedArea(
  f: Furniture,
  elevation: number,
  c: ShotCamera,
  aspect: number,
): number {
  const origin = { x: c.eye.x, y: elevation + c.eye_height_mm, z: -c.eye.y };
  const target = { x: c.target.x, y: elevation + c.target_height_mm, z: -c.target.y };
  const fx = target.x - origin.x, fy = target.y - origin.y, fz = target.z - origin.z;
  const fLen = Math.hypot(fx, fy, fz);
  if (fLen < 1) return 0;
  const fwd = { x: fx / fLen, y: fy / fLen, z: fz / fLen };
  const h = Math.hypot(fwd.x, fwd.z) || 1;
  const right = { x: -fwd.z / h, y: 0, z: fwd.x / h };
  const up = {
    x: -right.z * fwd.y,
    y: right.z * fwd.x - right.x * fwd.z,
    z: right.x * fwd.y,
  };
  const tanHalfH = Math.tan((c.fov_horizontal_deg * Math.PI) / 360);
  const tanHalfV = tanHalfH / Math.max(0.1, aspect);

  const rad = (f.rotation * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const baseElev = elevation + (f.elevation ?? 0);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let anyInFront = false;

  for (const zH of [baseElev, baseElev + f.height]) {
    for (const [sx, sy] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) {
      const wx = f.x + cos * sx * f.width - sin * sy * f.depth;
      const wy = f.y + sin * sx * f.width + cos * sy * f.depth;
      const vx = wx - origin.x, vy = zH - origin.y, vz = -wy - origin.z;
      const depth = vx * fwd.x + vy * fwd.y + vz * fwd.z;
      if (depth <= 50) continue;
      anyInFront = true;
      const nx = (vx * right.x + vy * right.y + vz * right.z) / (depth * tanHalfH);
      const ny = (vx * up.x + vy * up.y + vz * up.z) / (depth * tanHalfV);
      if (nx < minX) minX = nx;
      if (nx > maxX) maxX = nx;
      if (ny < minY) minY = ny;
      if (ny > maxY) maxY = ny;
    }
  }
  if (!anyInFront) return 0;
  const cMinX = Math.max(-1, minX), cMaxX = Math.min(1, maxX);
  const cMinY = Math.max(-1, minY), cMaxY = Math.min(1, maxY);
  if (cMaxX <= cMinX || cMaxY <= cMinY) return 0;
  return ((cMaxX - cMinX) * (cMaxY - cMinY)) / 4;
}
export class Plan3D {
  private three: ThreeNamespace;
  private scene: ThreeObject;
  private group: ThreeObject;
  private furniture: ThreeObject;
  private structureKey = "";
  private renderer: ThreeRenderer;
  private camera: ThreeCamera;
  private center = { x: 0, y: 0 };
  private distance = 12000;
  private yaw = 0.4;
  private pitch = 0.85;
  private aspect: number;
  private document: Document | null = null;
  private sceneBounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  private width: number; private height: number; private dpr: number;
  private targetHeight = 0;
  private hudScene: ThreeObject | null = null;
  private hudCamera: ThreeCamera | null = null;
  private hudMesh: ThreeObject | null = null;
  private menuTextures = new Map<string, ThreeTexture>();
  private transitionBird={yaw:0,pitch:55*Math.PI/180};
  prepareTransition(from3d:boolean){this.transitionBird=from3d?{yaw:this.yaw,pitch:this.pitch}:{yaw:0,pitch:55*Math.PI/180};}
  private instances: FurnitureInstances;
  private entities = new Map<string,{key:string;group:ThreeObject;shared?:boolean;owned?:ThreeLambertMaterial[];isRealGlb?:boolean}>();
  // 真实家具模型不放进 z 镜像的参数化家具组，避免模型被镜像；坐标在摆放时转换。
  private modelGroup: ThreeObject;
  private procedural: ProceduralFurniture;
  private parts = new Map<string, LocalBox[]>();
  private models: FurnitureModels | null = null;
  private lastSelected: string | null = null;
  private lastDerived: Region[] | undefined;
  private disposed = false;
  private visible = true;
  private structureVersion=0;
  private drawn: Surface[] = [];
  // 首次点选时计算，墙体或材质变化后重算。
  private finishes: WallFinish[] | null = null;
  setVisible(value:boolean){this.visible=value;}
  get view2d(){return {x:this.center.x,y:this.center.y,scale:scaleForDistance(this.height,this.distance)};}
  transition(progress:number,view:{x:number;y:number;scale:number}) {
    if(this.hudMesh)this.hudMesh.visible=false;
    this.center={x:view.x,y:view.y};const t=ease(progress);this.yaw=this.transitionBird.yaw*t;
    this.camera.fov=10+40*t;this.camera.updateProjectionMatrix();
    this.distance=distanceForScale(this.height,view.scale,this.camera.fov);
    this.pitch=Math.PI/2+(this.transitionBird.pitch-Math.PI/2)*t;
    this.group.scale.y=this.furniture.scale.y=this.modelGroup.scale.y=Math.max(.001,t);this.draw();
  }
  constructor(
    canvas: unknown,
    width: number,
    height: number,
    dpr: number,
    options?: { preserveDrawingBuffer?: boolean },
  ) {
    this.width=width; this.height=height; this.dpr=Math.max(1,Math.min(3,dpr||1));
    this.aspect = width / Math.max(1, height);
    this.three = createScopedThreejs(canvas);
    const t = this.three;
    this.scene = new t.Scene();
    this.group = new t.Group();
    // 文档 Y 向北，Three.js 中北为 -Z；普通和实例化家具共用此边界转换。
    this.group.scale.z = -1;
    this.scene.add(this.group);
    this.furniture = new t.Group();
    this.furniture.scale.z = -1;
    this.scene.add(this.furniture);
    this.modelGroup = new t.Group();
    this.scene.add(this.modelGroup);
    this.procedural = new ProceduralFurniture(t);
    this.renderer = new t.WebGLRenderer({
      canvas,
      antialias: true,
      preserveDrawingBuffer: Boolean(options?.preserveDrawingBuffer),
    });
    const instancing=!!(this.renderer.capabilities?.isWebGL2||this.renderer.extensions?.get("ANGLE_instanced_arrays"));
    this.instances=new FurnitureInstances(t,this.furniture,g=>this.release(g),instancing);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height);
    this.renderer.setClearColor(0xf7f3ec);
    // 近裁剪面越近，远处的深度越粗，贴墙 3mm 的饰面会与墙体闪烁。
    this.camera = new t.PerspectiveCamera(50, this.aspect, 50, 200000);
    this.scene.add(new t.AmbientLight(0xffffff, 0.7));
    const sun = new t.DirectionalLight(0xffffff, 0.6);
    sun.position.set(10000, 20000, 10000);
    this.scene.add(sun);
  }
  /** 开启家具模型（结果页缩略图按所选风格）：拿到并加载完成的家具替换参数化外形，其余保持不变。 */
  enableModels(fetch: FetchModels, templates?: ConstructorParameters<typeof FurnitureModels>[1]) {
    if (this.models) return;
    const t = this.three;
    this.models = new FurnitureModels(fetch, templates ?? new ModelTemplates(buffer => parseGlb(t, buffer, wxTextureLoader(t))), () => {
      if (!this.disposed && this.document) this.update(this.document, this.lastSelected, this.lastDerived);
    });
  }
  /** 等到家具模型的请求与加载都结束（或超时）；未开启模型时立即返回。 */
  modelsSettled(timeoutMs = 8000, pollMs = 100): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    return new Promise(resolve => {
      const check = () => {
        if (this.disposed || !this.models?.busy || Date.now() >= deadline) { resolve(); return; }
        setTimeout(check, pollMs);
      };
      check();
    });
  }
  update(d: Document, selected: string | null = null, derived?: Region[]) {
    this.lastSelected = selected; this.lastDerived = derived;
    this.document = d;
    const key = JSON.stringify([d.nodes, d.walls, d.openings, d.rooms, d.structuralElements]);
    if (key !== this.structureKey) {
      const initial=!this.structureKey;
      this.release(this.group);
      this.group = new this.three.Group();
      this.group.scale.z = -1;
      this.scene.add(this.group);
      const rs = derived ?? regions(d);
      const surfaces = structuralSurfaces(d, rs);
      this.drawn = styledOpeningSurfaces(d, surfaces); this.finishes = null;
      surfaceMeshes(this.three,this.drawn,this.group);
      wallFinishMeshes(this.three,d,rs,this.group);
      this.structureKey = key; this.structureVersion++;
      const b = bounds(polygon(Object.values(d.nodes))); this.sceneBounds = b;
      if(initial)this.center = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
      const height = surfaces.reduce((h, s) => Math.max(h, Math.abs(s.top), Math.abs(s.bottom)), 0);
      if(initial)this.distance = birdviewDistance(b.maxX - b.minX, b.maxY - b.minY, height, this.aspect);
    }
    const rs=derived??regions(d);
    const ready=this.models?.ready(d,rs)??new Map();
    // 优先用真实模型，其次是共享的精细模型；两者都没有的家具才画成方块。
    this.finishes??=wallFinishes(d,rs);
    const detailed=this.procedural.update(d,rs,this.finishes,new Set(ready.keys()));
    this.parts=new Map([...detailed].map(([id,m])=>[id,m.parts]));
    const instanced=this.instances.update(d,rs,selected,this.structureVersion,new Set([...ready.keys(),...detailed.keys()]));
    for(const [id,entry] of this.entities)if(!d.furniture[id]||instanced.has(id)){this.releaseEntity(entry);this.entities.delete(id);}
    for(const [id,f] of Object.entries(d.furniture)){
      if(instanced.has(id))continue;
      const model=ready.get(id),detail=detailed.get(id);
      const entityKey=JSON.stringify([f,id===selected,this.structureVersion,model?.contentHash??detail?.key??null]),previous=this.entities.get(id);
      if(previous?.key===entityKey)continue;
      if(previous)this.releaseEntity(previous);
      if(model||detail){
        const elevation=(rs.find(r=>contains(r.polygon,f))?.room.floorElevation??0)+(f.elevation??0);
        const group=model?placeModel(this.three,model,f,elevation):placeFurniture(detail!,f,elevation),owned:ThreeLambertMaterial[]=[];
        // 选中件复制材质后加绿色自发光，不影响共享模板。
        if(id===selected)group.traverse(o=>{if(!o.material||Array.isArray(o.material))return;const m=(o.material as ThreeLambertMaterial).clone();m.emissive?.setHex(0x2f6040);owned.push(m);o.material=m;});
        this.modelGroup.add(group);this.entities.set(id,{key:entityKey,group,shared:true,owned,isRealGlb:Boolean(model)});continue;
      }
      const group=new this.three.Group();this.furniture.add(group);
      const surfaces=furnitureSurfaces({...d,furniture:{[id]:f}},rs);
      if(id===selected)surfaces.forEach(s=>{s.color=0x82aa8e;});
      surfaceMeshes(this.three,surfaces,group);
      this.entities.set(id,{key:entityKey,group});
    }
    this.draw();
  }
  orbit(dx: number, dy: number) {
    this.yaw -= dx * .008; this.pitch = Math.max(20*Math.PI/180,Math.min(89*Math.PI/180,this.pitch+dy*.006));
    this.draw();
  }
  pan(dx:number,dy:number){const factor=this.distance/Math.max(this.height,1);this.center.x=Math.max(this.sceneBounds.minX,Math.min(this.sceneBounds.maxX,this.center.x-(dx*Math.cos(this.yaw)+dy*Math.sin(this.yaw))*factor));this.center.y=Math.max(this.sceneBounds.minY,Math.min(this.sceneBounds.maxY,this.center.y+(dy*Math.cos(this.yaw)-dx*Math.sin(this.yaw))*factor));this.draw();}
  zoom(ratio: number) { this.distance = Math.max(1000, Math.min(100000, this.distance * ratio)); this.draw(); }
  ray(x:number,y:number):Ray{
    const origin={x:this.camera.position.x,y:this.camera.position.y,z:this.camera.position.z};
    const forward={x:this.center.x-origin.x,y:this.targetHeight-origin.y,z:-this.center.y-origin.z};
    const len=Math.hypot(forward.x,forward.y,forward.z)||1;forward.x/=len;forward.y/=len;forward.z/=len;
    const h=Math.hypot(forward.x,forward.z)||1,right={x:-forward.z/h,y:0,z:forward.x/h};
    const up={x:-right.z*forward.y,y:right.z*forward.x-right.x*forward.z,z:right.x*forward.y};
    const factor=Math.tan(this.camera.fov*Math.PI/360),nx=(2*x/this.width-1)*factor*this.aspect,ny=(1-2*y/this.height)*factor;
    // 拾取与遮挡计算继续使用文档坐标，射线离开展示层时转换回来。
    return {origin:{...origin,z:-origin.z},direction:{x:forward.x+right.x*nx+up.x*ny,y:forward.y+up.y*ny,z:-(forward.z+right.z*nx+up.z*ny)}};
  }
  pick(x:number,y:number){return this.document?rayPick(this.document,this.ray(x,y),undefined,this.parts):null;}
  pickWall(x:number,y:number):WallFinish|null{
    if(!this.document)return null;
    const rs=this.lastDerived??regions(this.document);
    this.finishes??=wallFinishes(this.document,rs);
    return wallPick(this.document,this.ray(x,y),rs,this.finishes,this.drawn,this.parts);
  }
  /** 屏幕坐标射线与水平面 y=elevation 的交点（文档毫米坐标），用于 3D 拖动选中家具。 */
  groundPoint(x:number,y:number,elevation=0):Point|null{
    const r=this.ray(x,y);
    if(Math.abs(r.direction.y)<1e-5)return null;
    const dist=(elevation-r.origin.y)/r.direction.y;
    if(dist<=0)return null;
    return {x:r.origin.x+r.direction.x*dist,y:r.origin.z+r.direction.z*dist};
  }
  /** 将文档 3D 坐标投影到画布 CSS 像素，用于 3D 选中家具浮窗定位。 */
  project(docX:number,docY:number,elevation=0):Point|null{
    const origin={x:this.camera.position.x,y:this.camera.position.y,z:this.camera.position.z};
    const forward={x:this.center.x-origin.x,y:this.targetHeight-origin.y,z:-this.center.y-origin.z};
    const len=Math.hypot(forward.x,forward.y,forward.z)||1;forward.x/=len;forward.y/=len;forward.z/=len;
    const h=Math.hypot(forward.x,forward.z)||1,right={x:-forward.z/h,y:0,z:forward.x/h};
    const up={x:-right.z*forward.y,y:right.z*forward.x-right.x*forward.z,z:right.x*forward.y};
    const vx=docX-origin.x,vy=elevation-origin.y,vz=-docY-origin.z;
    const depth=vx*forward.x+vy*forward.y+vz*forward.z;
    if(depth<=10)return null;
    const factor=Math.tan(this.camera.fov*Math.PI/360);
    const nx=(vx*right.x+vy*right.y+vz*right.z)/(depth*factor*this.aspect);
    const ny=(vx*up.x+vy*up.y+vz*up.z)/(depth*factor);
    return {x:(nx+1)*0.5*this.width,y:(1-ny)*0.5*this.height};
  }
  /** 计算 3D 选中家具操作浮窗的屏幕位置，规则与 2D 浮窗一致。 */
  furnitureMenuPosition(f:Furniture,elevation=0):Point|null{
    const a=f.rotation*Math.PI/180,c=Math.cos(a),s=Math.sin(a),pts:Point[]=[];
    for(const z of [elevation,elevation+f.height])for(const [i,j] of [[-1,-1],[1,-1],[1,1],[-1,1]]){
      const p=this.project(f.x+c*i*f.width/2-s*j*f.depth/2,f.y+s*i*f.width/2+c*j*f.depth/2,z);
      if(p)pts.push(p);
    }
    if(!pts.length)return null;
    const left=Math.min(...pts.map(p=>p.x)),right=Math.max(...pts.map(p=>p.x));
    const top=Math.min(...pts.map(p=>p.y)),bottom=Math.max(...pts.map(p=>p.y));
    const gap=10;
    const x=Math.round(Math.max(MENU_MARGIN,Math.min(this.width-MENU_WIDTH-MENU_MARGIN,(left+right)/2-MENU_WIDTH/2)));
    const below=bottom+gap,above=top-gap-MENU_HEIGHT;
    const y=Math.round(below+MENU_HEIGHT+MENU_MARGIN<=this.height?below:above>=MENU_MARGIN?above
      :Math.max(MENU_MARGIN,Math.min(this.height-MENU_HEIGHT-MENU_MARGIN,below)));
    return {x,y};
  }

  /** 直接在 3D WebGL 画布顶层绘制与 2D 相同的操作浮窗，避免原生 canvas 遮挡普通 view。 */
  setMenu(menu: ItemMenu | null) {
    if (!menu) {
      if (this.hudMesh?.visible) { this.hudMesh.visible = false; this.draw(); }
      return;
    }
    const pad = 20;
    const key = menu.actions.map(a => `${a.id}:${a.label}:${a.disabled ? 1 : 0}`).join("|");
    let tex = this.menuTextures.get(key);
    if (!tex) {
      tex = this.rasterizeMenu(menu, pad) ?? undefined;
      if (!tex) { if (this.hudMesh) this.hudMesh.visible = false; return; }
      this.menuTextures.set(key, tex);
    }
    if (!this.hudScene) {
      const t = this.three;
      this.hudScene = new t.Scene();
      this.hudCamera = new t.OrthographicCamera(0, this.width, this.height, 0, -10, 10);
      const geo = new t.PlaneBufferGeometry(MENU_WIDTH + pad * 2, MENU_HEIGHT + pad * 2);
      const mat = new t.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
      this.hudMesh = new t.Mesh(geo, mat);
      this.hudMesh.frustumCulled = false;
      this.hudScene.add(this.hudMesh);
    }
    const mat = this.hudMesh!.material as ThreeMaterial & { needsUpdate?: boolean };
    if (mat.map !== tex) { mat.map = tex; mat.needsUpdate = true; }
    this.hudMesh!.position.set(menu.x + MENU_WIDTH / 2, this.height - (menu.y + MENU_HEIGHT / 2), 0);
    this.hudMesh!.visible = true;
    this.draw();
  }
  private rasterizeMenu(menu: ItemMenu, pad: number): ThreeTexture | null {
    if (typeof wx === "undefined" || typeof wx.createOffscreenCanvas !== "function") return null;
    try {
      const dpr = this.dpr;
      const pw = Math.round((MENU_WIDTH + pad * 2) * dpr), ph = Math.round((MENU_HEIGHT + pad * 2) * dpr);
      const off = wx.createOffscreenCanvas({ type: "2d", width: pw, height: ph });
      const ctx = off.getContext("2d") as unknown as CanvasRenderingContext2D;
      if (!ctx) return null;
      ctx.scale(dpr, dpr);
      drawItemMenu(ctx, { ...menu, x: pad, y: pad });
      const src = ctx.getImageData(0, 0, pw, ph).data;
      // 手动垂直翻转行序并关闭 flipY，避免不同 WebGL 驱动对 UNPACK_FLIP_Y_WEBGL 行为差异。
      const pixels = new Uint8Array(pw * ph * 4), rowBytes = pw * 4;
      for (let y = 0; y < ph; y++) pixels.set(src.subarray(y * rowBytes, (y + 1) * rowBytes), (ph - 1 - y) * rowBytes);
      const t = this.three;
      const tex = new t.DataTexture(pixels, pw, ph, t.RGBAFormat);
      tex.flipY = false; tex.minFilter = t.LinearFilter; tex.magFilter = t.LinearFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
      return tex;
    } catch { return null; }
  }
  // 按出图机位（文档毫米，水平视场）取景并立即绘制一帧，供视角缩略图导出。
  shoot(c:ShotCamera,elevation=0){
    if(this.hudMesh)this.hudMesh.visible=false;
    this.group.scale.y=this.furniture.scale.y=this.modelGroup.scale.y=1;
    const half=c.fov_horizontal_deg*Math.PI/360;
    this.camera.fov=2*Math.atan(Math.tan(half)/Math.max(.01,this.aspect))*180/Math.PI;this.camera.updateProjectionMatrix();
    this.camera.position.set(c.eye.x,elevation+c.eye_height_mm,-c.eye.y);
    this.camera.lookAt(c.target.x,elevation+c.target_height_mm,-c.target.y);
    this.renderer.render(this.scene,this.camera);
  }

  /** 提取当前相机视锥内可见的程序化素模家具中文品类（排除真实 .glb 家具，去重最多 20 项）。 */
  extractVisibleClayCategories(c: ShotCamera, elevation = 0, aspect = 4 / 3, maxCount = MAX_CLAY_CATEGORIES): string[] {
    const doc = this.document;
    if (!doc) return [];
    const rs = this.lastDerived ?? regions(doc);
    const scored: { label: string; area: number }[] = [];
    for (const [id, f] of Object.entries(doc.furniture)) {
      if (this.entities.get(id)?.isRealGlb) continue;
      const label = resolveClayCategoryLabel(f.categoryId);
      if (!label) continue;
      const roomElev = rs.find(r => contains(r.polygon, f))?.room.floorElevation ?? elevation;
      const area = furnitureProjectedArea(f, roomElev, c, aspect);
      if (area < MIN_CLAY_SCREEN_AREA) continue;
      scored.push({ label, area });
    }
    scored.sort((a, b) => b.area - a.area);
    const result: string[] = [];
    const seen = new Set<string>();
    for (const item of scored) {
      if (seen.has(item.label)) continue;
      seen.add(item.label);
      result.push(item.label);
      if (result.length >= maxCount) break;
    }
    return result;
  }

  /**
   * L1 差异化素模离屏渲染：
   * - 临时隐藏 HUD / 辅助交互元素；
   * - 程序化占位家具（含实例化方块与精细程序化模型）临时切换为暖灰石膏素模（#d8d5ce, roughness: 0.85）；
   * - 真实 .glb 家具与建筑墙地面材质保留原材质贴图直出；
   * - 切换为目标 4:3 分辨率（默认 1280×960）渲染一帧，并返回 clayCategories 与无痕恢复回调。
   */
  shootClay(c: ShotCamera, elevation = 0, width = 1280, height = 960): { clayCategories: string[]; redraw: () => void; restore: () => void } {
    const t = this.three;
    const prevHudVisible = this.hudMesh?.visible ?? false;
    const prevAspect = this.aspect;
    const prevCameraAspect = this.camera.aspect ?? this.aspect;
    const savedMaterials: { obj: ThreeObject; material: ThreeMaterial | ThreeMaterial[] }[] = [];
    const clayMaterial = typeof t.MeshStandardMaterial === "function"
      ? new t.MeshStandardMaterial({ color: CLAY_COLOR_HEX, roughness: CLAY_ROUGHNESS, metalness: 0.0, side: t.DoubleSide })
      : new t.MeshLambertMaterial({ color: CLAY_COLOR_HEX, side: t.DoubleSide });

    if (this.hudMesh) this.hudMesh.visible = false;
    const swapGroup = (root: ThreeObject) => {
      root.traverse(obj => {
        if (!obj.material) return;
        savedMaterials.push({ obj, material: obj.material });
        obj.material = clayMaterial;
      });
    };
    swapGroup(this.furniture);
    for (const entry of this.entities.values()) {
      if (!entry.isRealGlb) swapGroup(entry.group);
    }

    const targetAspect = width / Math.max(1, height);
    this.aspect = targetAspect;
    this.camera.aspect = targetAspect;

    const redraw = () => {
      this.shoot(c, elevation);
      // 真机 WebGL 命令异步提交，导出前强制刷帧，避免 canvasToTempFilePath 读到未提交的空白帧。
      this.renderer.getContext?.()?.finish?.();
    };
    redraw();
    const clayCategories = this.extractVisibleClayCategories(c, elevation, targetAspect, MAX_CLAY_CATEGORIES);

    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      for (const item of savedMaterials) {
        item.obj.material = item.material;
      }
      clayMaterial.dispose();
      if (this.hudMesh) this.hudMesh.visible = prevHudVisible;
      this.aspect = prevAspect;
      this.camera.aspect = prevCameraAspect;
      this.camera.updateProjectionMatrix();
      if (!this.disposed) this.draw();
    };
    return { clayCategories, redraw, restore };
  }
  draw() {
    if(!this.visible)return;
    const horizontal=this.distance*Math.cos(this.pitch);this.camera.position.set(this.center.x+horizontal*Math.sin(this.yaw),this.targetHeight+this.distance*Math.sin(this.pitch),-this.center.y+horizontal*Math.cos(this.yaw));this.camera.lookAt(this.center.x,this.targetHeight,-this.center.y);
    this.renderer.render(this.scene,this.camera);
    if(this.hudScene&&this.hudCamera&&this.hudMesh?.visible){
      const prev=this.renderer.autoClear;
      this.renderer.autoClear=false;
      this.renderer.render(this.hudScene,this.hudCamera);
      this.renderer.autoClear=prev??true;
    }
  }
  // 模型实体共享模板几何与材质，只移出场景并释放自己复制的材质。
  private releaseEntity(entry:{group:ThreeObject;shared?:boolean;owned?:ThreeLambertMaterial[]}){
    if(!entry.shared){this.release(entry.group);return;}
    entry.group.parent?.remove(entry.group);entry.owned?.forEach(m=>m.dispose());
  }
  private release(group: ThreeObject) { if (!group)
    return; const materials = new Set(); group.traverse(o => { o.geometry?.dispose(); if (o.material)
    for (const m of Array.isArray(o.material) ? o.material : [o.material])
      if (!materials.has(m)) {
        materials.add(m);
        m.map?.dispose();m.dispose();
      } }); group.parent?.remove(group); }
  dispose() { this.disposed = true; this.instances.dispose(); for (const entry of this.entities.values()) this.releaseEntity(entry); this.entities.clear(); this.models?.dispose(); this.models = null; this.procedural.dispose(); for (const tex of this.menuTextures.values()) tex.dispose(); this.menuTextures.clear(); this.hudMesh?.geometry?.dispose(); const hudMat = this.hudMesh?.material; if (hudMat && !Array.isArray(hudMat)) hudMat.dispose(); this.hudScene = null; this.hudCamera = null; this.hudMesh = null; this.release(this.group); this.release(this.furniture); this.renderer.dispose(); }
}
