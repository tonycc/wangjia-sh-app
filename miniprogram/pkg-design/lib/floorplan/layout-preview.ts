import type { ConfirmRoom } from "./plan-view";

export type LayoutDecorStyle = "light-luxury" | "modern-minimal" | "warm-wood";

export function toLayoutDecorStyle(styleCode: string): LayoutDecorStyle {
  if (styleCode === "warm_wood") {
    return "warm-wood";
  }
  if (styleCode === "light_luxury") {
    return "light-luxury";
  }
  return "modern-minimal";
}

// 彩平图用地板 CSS 颗粒，不叠照片材质；风格只改 CSS 滤镜。
export function applyRoomMaterialProfile(
  rooms: readonly ConfirmRoom[],
  style: LayoutDecorStyle,
): ConfirmRoom[] {
  void style;
  return rooms.map((room) => ({
    ...room,
    materialSrc: "",
  }));
}
