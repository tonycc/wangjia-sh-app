import { wallFinishes, type WallFinish } from "@tonycc/plan-editor";
import type { ThreeNamespace, ThreeObject, ThreeRenderer, ThreeCamera, ThreeLambertMaterial } from "threejs-miniprogram";
import { createScopedThreejs } from "../../../vendor/threejs";
import { startWalk, moveWalk, walkSpace, rayPick, wallPick, teleportPoint, roomViewpoint, type WalkPose, type Ray, type LocalBox } from "../core/navigation";
import { birdviewDistance, distanceForScale, scaleForDistance, ease } from "./camera";
import type { Document } from "../core/model";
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
  private walk: WalkPose | null = null;
  private lastWalk: WalkPose | null = null;
  private space: ReturnType<typeof walkSpace> | null = null;
  private sceneBounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  private width: number; private height: number;
  private targetHeight = 0;
  private transitionBird={yaw:0,pitch:55*Math.PI/180};
  prepareTransition(from3d:boolean){this.transitionBird=from3d?{yaw:this.yaw,pitch:this.pitch}:{yaw:0,pitch:55*Math.PI/180};}
  private instances: FurnitureInstances;
  private entities = new Map<string,{key:string;group:ThreeObject;shared?:boolean;owned?:ThreeLambertMaterial[]}>();
  // 真实家具模型不放进 z 镜像的参数化家具组，避免模型被镜像；坐标在摆放时转换。
  private modelGroup: ThreeObject;
  private procedural: ProceduralFurniture;
  private parts = new Map<string, LocalBox[]>();
  private models: FurnitureModels | null = null;
  private lastSelected: string | null = null;
  private lastDerived: Region[] | undefined;
  private disposed = false;
  private visible = true;
  private flight: ReturnType<typeof setInterval> | null = null;
  private flying = false;
  private savedBird: {center:{x:number;y:number};distance:number;yaw:number;pitch:number}|null=null;
  private structureVersion=0;
  private drawn: Surface[] = [];
  // 首次点选时计算，墙体或材质变化后重算。
  private finishes: WallFinish[] | null = null;
  setVisible(value:boolean){this.visible=value;if(!value)this.stopFlight();}
  private stopFlight(){if(this.flight)clearInterval(this.flight);this.flight=null;this.flying=false;}
  get busy(){return this.flying;}
  get view2d(){return {x:this.walk?.x??this.center.x,y:this.walk?.y??this.center.y,scale:scaleForDistance(this.height,this.distance)};}
  transition(progress:number,view:{x:number;y:number;scale:number}) {
    this.stopFlight();if(this.walk)this.lastWalk={...this.walk};this.walk=null;this.space=null;
    this.center={x:view.x,y:view.y};const t=ease(progress);this.yaw=this.transitionBird.yaw*t;
    this.camera.fov=10+40*t;this.camera.updateProjectionMatrix();
    this.distance=distanceForScale(this.height,view.scale,this.camera.fov);
    this.pitch=Math.PI/2+(this.transitionBird.pitch-Math.PI/2)*t;
    this.group.scale.y=this.furniture.scale.y=this.modelGroup.scale.y=Math.max(.001,t);this.draw();
  }
  constructor(canvas: unknown, width: number, height: number, dpr: number) {
    this.width=width; this.height=height;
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
    this.renderer = new t.WebGLRenderer({ canvas, antialias: true });
    const instancing=!!(this.renderer.capabilities?.isWebGL2||this.renderer.extensions?.get("ANGLE_instanced_arrays"));
    this.instances=new FurnitureInstances(t,this.furniture,g=>this.release(g),instancing);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height);
    this.renderer.setClearColor(0xf7f3ec);
    // 近裁剪面越近，远处的深度越粗，贴墙 3mm 的饰面会与墙体闪烁；漫游时离墙和家具至少 180mm。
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
    if(this.document!==d&&this.walk)this.space=walkSpace(d,derived??regions(d)); this.document = d;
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
        this.modelGroup.add(group);this.entities.set(id,{key:entityKey,group,shared:true,owned});continue;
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
    if(this.flying)return;
    if(this.walk){this.walk.yaw+=dx*.008;this.walk.pitch=Math.max(-Math.PI/3,Math.min(Math.PI/3,this.walk.pitch+dy*.006));}
    else {this.yaw -= dx * .008; this.pitch = Math.max(20*Math.PI/180,Math.min(89*Math.PI/180,this.pitch+dy*.006));}
    this.draw();
  }
  pan(dx:number,dy:number){if(this.walk)return;const factor=this.distance/Math.max(this.height,1);this.center.x=Math.max(this.sceneBounds.minX,Math.min(this.sceneBounds.maxX,this.center.x-(dx*Math.cos(this.yaw)+dy*Math.sin(this.yaw))*factor));this.center.y=Math.max(this.sceneBounds.minY,Math.min(this.sceneBounds.maxY,this.center.y+(dy*Math.cos(this.yaw)-dx*Math.sin(this.yaw))*factor));this.draw();}
  zoom(ratio: number) { if(this.walk)return; this.distance = Math.max(1000, Math.min(100000, this.distance * ratio)); this.draw(); }
  setWalk(enabled:boolean){
    if(this.flying)return false;
    const origin={x:this.camera.position.x,y:this.camera.position.y,z:this.camera.position.z};
    const before=this.walk;
    if(enabled){if(!this.document)return false;const pose=startWalk(this.document);if(!pose)return false;
      this.savedBird={center:{...this.center},distance:this.distance,yaw:this.yaw,pitch:this.pitch};this.walk=pose;this.space=walkSpace(this.document);
    }else{this.walk=null;this.space=null;if(this.savedBird)Object.assign(this,this.savedBird);}
    this.draw();const target={x:this.camera.position.x,y:this.camera.position.y,z:this.camera.position.z};
    const lookTo=this.walk?{x:this.walk.x+Math.sin(this.walk.yaw)*1000,y:this.walk.elevation+1600,z:-(this.walk.y+Math.cos(this.walk.yaw)*1000)}:{x:this.center.x,y:0,z:-this.center.y};
    const lookFrom=before?{x:before.x+Math.sin(before.yaw)*1000,y:before.elevation+1600+Math.sin(before.pitch)*1000,z:-(before.y+Math.cos(before.yaw)*1000)}:{x:this.center.x,y:0,z:-this.center.y};
    const started=Date.now();this.flying=true;
    this.flight=setInterval(()=>{const t=ease((Date.now()-started)/600),lerp=(a:number,b:number)=>a+(b-a)*t;
      this.camera.position.set(lerp(origin.x,target.x),lerp(origin.y,target.y),lerp(origin.z,target.z));this.camera.lookAt(lerp(lookFrom.x,lookTo.x),lerp(lookFrom.y,lookTo.y),lerp(lookFrom.z,lookTo.z));
      if(this.visible)this.renderer.render(this.scene,this.camera);if(t===1){this.stopFlight();this.draw();}
    },16);return true;
  }
  // 漫游中飞到指定房间的观察点，沿用进入漫游的 0.6 秒过渡。
  goToRoom(roomId:string){
    if(this.flying||!this.walk||!this.space||!this.document)return false;
    const pose=roomViewpoint(this.document,roomId,this.space);if(!pose)return false;
    const before=this.walk,origin={x:this.camera.position.x,y:this.camera.position.y,z:this.camera.position.z};
    this.walk=pose;const target={x:pose.x,y:pose.elevation+1600,z:-pose.y};
    const lookFrom={x:before.x+Math.sin(before.yaw)*1000,y:before.elevation+1600+Math.sin(before.pitch)*1000,z:-(before.y+Math.cos(before.yaw)*1000)};
    const lookTo={x:pose.x+Math.sin(pose.yaw)*1000,y:pose.elevation+1600,z:-(pose.y+Math.cos(pose.yaw)*1000)};
    const started=Date.now();this.flying=true;
    this.flight=setInterval(()=>{const t=ease((Date.now()-started)/600),lerp=(a:number,b:number)=>a+(b-a)*t;
      this.camera.position.set(lerp(origin.x,target.x),lerp(origin.y,target.y),lerp(origin.z,target.z));this.camera.lookAt(lerp(lookFrom.x,lookTo.x),lerp(lookFrom.y,lookTo.y),lerp(lookFrom.z,lookTo.z));
      if(this.visible)this.renderer.render(this.scene,this.camera);if(t===1){this.stopFlight();this.draw();}
    },16);return true;
  }
  step(forward:number,side:number){if(this.flying||!this.walk||!this.space)return;const y=this.walk.yaw;this.walk=moveWalk(this.space,this.walk,Math.sin(y)*forward+Math.cos(y)*side,Math.cos(y)*forward-Math.sin(y)*side);this.draw();}
  get walkPose(){const pose=this.walk??this.lastWalk;return pose?{...pose}:null;}
  ray(x:number,y:number):Ray{
    const origin={x:this.camera.position.x,y:this.camera.position.y,z:this.camera.position.z};
    const forward=this.walk?{x:Math.sin(this.walk.yaw)*Math.cos(this.walk.pitch),y:Math.sin(this.walk.pitch),z:-Math.cos(this.walk.yaw)*Math.cos(this.walk.pitch)}:{x:this.center.x-origin.x,y:this.targetHeight-origin.y,z:-this.center.y-origin.z};
    const len=Math.hypot(forward.x,forward.y,forward.z)||1;forward.x/=len;forward.y/=len;forward.z/=len;
    const h=Math.hypot(forward.x,forward.z)||1,right={x:-forward.z/h,y:0,z:forward.x/h};
    const up={x:-right.z*forward.y,y:right.z*forward.x-right.x*forward.z,z:right.x*forward.y};
    const factor=Math.tan(this.camera.fov*Math.PI/360),nx=(2*x/this.width-1)*factor*this.aspect,ny=(1-2*y/this.height)*factor;
    // 拾取、碰撞和漫游内核继续使用文档坐标，射线离开展示层时转换回来。
    return {origin:{...origin,z:-origin.z},direction:{x:forward.x+right.x*nx+up.x*ny,y:forward.y+up.y*ny,z:-(forward.z+right.z*nx+up.z*ny)}};
  }
  pick(x:number,y:number){return this.document?rayPick(this.document,this.ray(x,y),undefined,this.parts):null;}
  pickWall(x:number,y:number):WallFinish|null{
    if(!this.document||this.flying)return null;
    const rs=this.lastDerived??regions(this.document);
    this.finishes??=wallFinishes(this.document,rs);
    return wallPick(this.document,this.ray(x,y),rs,this.finishes,this.drawn,this.parts);
  }
  teleport(x:number,y:number){
    if(this.flying||!this.walk||!this.space||!this.document)return false;
    const p=teleportPoint(this.document,this.space,this.ray(x,y));if(!p)return false;
    this.walk={...this.walk,...p};this.draw();return true;
  }

  // 按服务端出图机位（文档毫米，水平视场）取景并立即绘制一帧，供视角缩略图导出。
  shoot(c:ShotCamera,elevation=0){
    this.stopFlight();if(this.walk)this.lastWalk={...this.walk};this.walk=null;this.space=null;
    this.group.scale.y=this.furniture.scale.y=this.modelGroup.scale.y=1;
    const half=c.fov_horizontal_deg*Math.PI/360;
    this.camera.fov=2*Math.atan(Math.tan(half)/Math.max(.01,this.aspect))*180/Math.PI;this.camera.updateProjectionMatrix();
    this.camera.position.set(c.eye.x,elevation+c.eye_height_mm,-c.eye.y);
    this.camera.lookAt(c.target.x,elevation+c.target_height_mm,-c.target.y);
    this.renderer.render(this.scene,this.camera);
  }
  draw() {
    if(!this.visible||this.flying)return;
    if(this.walk){const w=this.walk;this.camera.position.set(w.x,w.elevation+1600,-w.y);this.camera.lookAt(w.x+Math.sin(w.yaw)*Math.cos(w.pitch)*1000,w.elevation+1600+Math.sin(w.pitch)*1000,-(w.y+Math.cos(w.yaw)*Math.cos(w.pitch)*1000));}
    else {const horizontal=this.distance*Math.cos(this.pitch);this.camera.position.set(this.center.x+horizontal*Math.sin(this.yaw),this.targetHeight+this.distance*Math.sin(this.pitch),-this.center.y+horizontal*Math.cos(this.yaw));this.camera.lookAt(this.center.x,this.targetHeight,-this.center.y);}
    this.renderer.render(this.scene,this.camera);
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
  dispose() { this.disposed = true; this.stopFlight(); this.instances.dispose(); for (const entry of this.entities.values()) this.releaseEntity(entry); this.entities.clear(); this.models?.dispose(); this.models = null; this.procedural.dispose(); this.release(this.group); this.release(this.furniture); this.renderer.dispose(); }
}
