// 将地面中心到最高点的包围球放入较窄视场，兼顾竖屏和横屏。
export function birdviewDistance(width: number, depth: number, height: number, aspect: number, fov = 50) {
  const verticalHalf = fov * Math.PI / 360;
  const horizontalHalf = Math.atan(Math.tan(verticalHalf) * Math.max(0.01, aspect));
  const radius = Math.hypot(width / 2, depth / 2, height);
  return Math.max(1000, radius / Math.sin(Math.min(verticalHalf, horizontalHalf)) * 1.1);
}

export const distanceForScale = (height:number, scale:number, fov=50) => height / (2*Math.max(.00001,scale)*Math.tan(fov*Math.PI/360));
export const scaleForDistance = (height:number, distance:number, fov=50) => height / (2*Math.max(1,distance)*Math.tan(fov*Math.PI/360));
export const ease = (t:number) => { const p=Math.max(0,Math.min(1,t));return p*p*(3-2*p); };
