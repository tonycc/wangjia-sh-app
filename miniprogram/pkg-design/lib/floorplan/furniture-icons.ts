// 家具名 -> 品类统一俯视图(本地 PNG)。正面朝下(+y),渲染按 orientation 旋转;缺图回退无字色块。
export const FURNITURE_ICONS: Record<string, string> = {
  "沙发": "/pkg-design/assets/furniture-icons/sofa.png",
  "茶几": "/pkg-design/assets/furniture-icons/coffee-table.png",
  "电视柜": "/pkg-design/assets/furniture-icons/tv-cabinet.png",
  "床": "/pkg-design/assets/furniture-icons/bed.png",
  "床头柜": "/pkg-design/assets/furniture-icons/nightstand.png",
  "衣柜": "/pkg-design/assets/furniture-icons/wardrobe.png",
  "儿童床": "/pkg-design/assets/furniture-icons/kids-bed.png",
  "书桌": "/pkg-design/assets/furniture-icons/desk.png",
  "书架": "/pkg-design/assets/furniture-icons/bookshelf.png",
  "座椅": "/pkg-design/assets/furniture-icons/chair.png",
  "餐桌": "/pkg-design/assets/furniture-icons/dining-table.png",
  "餐边柜": "/pkg-design/assets/furniture-icons/sideboard.png",
  "橱柜": "/pkg-design/assets/furniture-icons/kitchen-cabinet.png",
  "灶台": "/pkg-design/assets/furniture-icons/stove.png",
  "水槽": "/pkg-design/assets/furniture-icons/sink.png",
  "马桶": "/pkg-design/assets/furniture-icons/toilet.png",
  "洗手台": "/pkg-design/assets/furniture-icons/washbasin.png",
  "淋浴": "/pkg-design/assets/furniture-icons/shower.png",
  "休闲椅": "/pkg-design/assets/furniture-icons/lounge-chair.png",
  "洗衣机": "/pkg-design/assets/furniture-icons/washing-machine.png",
  "鞋柜": "/pkg-design/assets/furniture-icons/shoe-cabinet.png",
  "挂衣架": "/pkg-design/assets/furniture-icons/coat-rack.png",
  "储物柜": "/pkg-design/assets/furniture-icons/storage-cabinet.png",
};

export function furnitureIconForName(name: string): string {
  return FURNITURE_ICONS[name] ?? "";
}

export function furniturePlanSizeMm(
  _name: string,
  widthMm: number,
  depthMm: number,
): { depthMm: number; widthMm: number } {
  // 布局尺寸是 2D、3D 与后端出图的唯一事实源，不能按品类覆盖成固定展示尺寸。
  return { depthMm, widthMm };
}
