import type { Plan3D } from "../lib/plan-editor/view3d/render";
import type { EditorStore } from "../lib/plan-editor/core/store";
import { regions, isConcealedRegion } from "../lib/plan-editor/core/projection";
export const navigationData = { walking: false, joystickX: 0, joystickY: 0, walkRooms: [] as { id: string; label: string }[], walkRoom: "" };
interface Host {
  data: typeof navigationData & { mode: string; transitioning?:boolean }; three: Plan3D | null; store: EditorStore | null;
  joystickTimer: ReturnType<typeof setInterval> | null; joystickOrigin: {x:number;y:number} | null;
  setData(patch: Record<string, unknown>): void; reportError(e: unknown): void; stopJoystick(): void;
}
export const navigationControls = {
  toggleWalk(this: Host) {
    if(this.data.transitioning||this.three?.busy)return;
    this.stopJoystick();
    const enabled=!this.data.walking;
    // 进入漫游前取消选中，漫游中不保留任何编辑状态。
    if(enabled&&this.store)this.store.selected=null;
    if(this.three?.setWalk(enabled)){
      // 漫游控制条里的房间列表，与「空间」面板一致：不含附属飘窗和封闭凹位。
      const d=this.store?.document;
      const walkRooms=enabled&&d?regions(d).filter(r=>!r.parentRoomId&&!isConcealedRegion(r)&&d.rooms[r.id]).map(r=>({id:r.id,label:r.room.name})):[];
      this.setData({walking:enabled,walkRooms,walkRoom:""});
    }
    else this.reportError(new Error("未找到安全的漫游起点，请调整阻挡家具"));
  },
  goWalkRoom(this: Host,e:WechatMiniprogram.BaseEvent){
    const id=String(e.currentTarget.dataset.id??"");
    if(!this.data.walking||this.data.transitioning||this.three?.busy||!this.data.walkRooms.some(r=>r.id===id))return;
    this.stopJoystick();
    if(this.three?.goToRoom(id))this.setData({walkRoom:id});
    else this.reportError(new Error("该房间内没有可站立的空地"));
  },
  joystickStart(this: Host,e:WechatMiniprogram.TouchEvent){
    if(this.data.mode!=="3d"||this.data.transitioning||this.three?.busy||!this.data.walking||!e.touches.length)return;
    this.stopJoystick();this.joystickOrigin={x:e.touches[0].clientX,y:e.touches[0].clientY};
    let previous=Date.now();this.joystickTimer=setInterval(()=>{const now=Date.now(),dt=Math.min(50,now-previous);previous=now;this.three?.step(-this.data.joystickY/45*1.2*dt,this.data.joystickX/45*1.2*dt);},33);
  },
  joystickMove(this: Host,e:WechatMiniprogram.TouchEvent){
    if(!this.joystickOrigin||!e.touches.length)return;
    let x=e.touches[0].clientX-this.joystickOrigin.x,y=e.touches[0].clientY-this.joystickOrigin.y;const ratio=Math.min(1,45/(Math.hypot(x,y)||1));x*=ratio;y*=ratio;this.setData({joystickX:x,joystickY:y});
  },
  stopJoystick(this: Host){if(this.joystickTimer)clearInterval(this.joystickTimer);this.joystickTimer=null;this.joystickOrigin=null;this.setData({joystickX:0,joystickY:0});},
};
