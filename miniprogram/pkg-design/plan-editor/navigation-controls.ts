import type { Plan3D } from "../lib/plan-editor/view3d/render";
export const navigationData = { walking: false, joystickX: 0, joystickY: 0 };
interface Host {
  data: typeof navigationData & { mode: string; transitioning?:boolean }; three: Plan3D | null;
  joystickTimer: ReturnType<typeof setInterval> | null; joystickOrigin: {x:number;y:number} | null;
  setData(patch: Record<string, unknown>): void; reportError(e: unknown): void; stopJoystick(): void;
}
export const navigationControls = {
  toggleWalk(this: Host) {
    if(this.data.transitioning||this.three?.busy)return;
    this.stopJoystick();
    const enabled=!this.data.walking;
    if(this.three?.setWalk(enabled)) this.setData({walking:enabled});
    else this.reportError(new Error("未找到安全的漫游起点，请调整阻挡家具"));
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
