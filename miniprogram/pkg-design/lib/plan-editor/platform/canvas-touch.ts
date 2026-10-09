export interface CanvasTouch { x?: number; y?: number; clientX?: number; clientY?: number }
export function canvasPoint(touch: CanvasTouch, offset: { left: number; top: number }) {
  return {
    x: touch.x ?? ((touch.clientX ?? NaN) - offset.left),
    y: touch.y ?? ((touch.clientY ?? NaN) - offset.top),
  };
}
