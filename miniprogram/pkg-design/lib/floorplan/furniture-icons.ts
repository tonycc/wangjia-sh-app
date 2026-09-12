// 家具名 -> 品类统一 CAD 俯视符号。正面朝下(+y),渲染按 orientation 旋转;
// 图标由 scripts/generate-furniture-cad-icons.mjs 从语义几何从零生成，不依赖写实素材。
export const FURNITURE_ICONS: Record<string, string> = {
  "沙发": "/pkg-design/assets/furniture-cad/sofa.svg",
  "茶几": "/pkg-design/assets/furniture-cad/coffee-table.svg",
  "电视柜": "/pkg-design/assets/furniture-cad/tv-cabinet.svg",
  "床": "/pkg-design/assets/furniture-cad/bed.svg",
  "床头柜": "/pkg-design/assets/furniture-cad/nightstand.svg",
  "衣柜": "/pkg-design/assets/furniture-cad/wardrobe.svg",
  "儿童床": "/pkg-design/assets/furniture-cad/kids-bed.svg",
  "书桌": "/pkg-design/assets/furniture-cad/desk.svg",
  "书架": "/pkg-design/assets/furniture-cad/bookshelf.svg",
  "座椅": "/pkg-design/assets/furniture-cad/chair.svg",
  "餐桌": "/pkg-design/assets/furniture-cad/dining-table.svg",
  "餐边柜": "/pkg-design/assets/furniture-cad/sideboard.svg",
  "橱柜": "/pkg-design/assets/furniture-cad/kitchen-cabinet.svg",
  "灶台": "/pkg-design/assets/furniture-cad/stove.svg",
  "水槽": "/pkg-design/assets/furniture-cad/sink.svg",
  "马桶": "/pkg-design/assets/furniture-cad/toilet.svg",
  "洗手台": "/pkg-design/assets/furniture-cad/washbasin.svg",
  "浴室柜": "/pkg-design/assets/furniture-cad/vanity.svg",
  "淋浴": "/pkg-design/assets/furniture-cad/shower.svg",
  "休闲椅": "/pkg-design/assets/furniture-cad/lounge-chair.svg",
  "洗衣机": "/pkg-design/assets/furniture-cad/washing-machine.svg",
  "鞋柜": "/pkg-design/assets/furniture-cad/shoe-cabinet.svg",
  "挂衣架": "/pkg-design/assets/furniture-cad/coat-rack.svg",
  "储物柜": "/pkg-design/assets/furniture-cad/storage-cabinet.svg",
};

// 参数化图标的 viewBox 已与真实占地一致，不再叠加品类比例的 contain 缩放。
export function furnitureIconStyleText(): string {
  return "left: 0%; top: 0%; width: 100%; height: 100%";
}

export function furnitureIconForName(name: string): string {
  return FURNITURE_ICONS[name] ?? "";
}

export function furniturePlanSizeMm(
  name: string,
  widthMm: number,
  depthMm: number,
): { depthMm: number; widthMm: number } {
  // width_mm/depth_mm 是 CP-SAT、Shapely、拖拽校验和 3D 共用的真实占地。
  // 2D 不得为了迁就通用品类 PNG 再造另一套长宽，否则用户看到的通道与实际
  // 碰撞边界不一致。参数化图标用同一宽深重新绘制轮廓与内部构件。
  void name;
  return { depthMm, widthMm };
}
