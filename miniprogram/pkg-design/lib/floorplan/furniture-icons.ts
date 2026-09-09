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

// 与 generate-furniture-cad-icons.mjs 的 viewBox 保持一致。外层家具容器继续表示
// CP-SAT/Shapely 的真实占地；线稿在容器内按这里的品类比例等比缩放。
const FURNITURE_ICON_VIEWBOX: Record<string, { depth: number; width: number }> = {
  "沙发": { width: 400, depth: 164 },
  "茶几": { width: 400, depth: 200 },
  "电视柜": { width: 400, depth: 89 },
  "床": { width: 360, depth: 400 },
  "床头柜": { width: 320, depth: 256 },
  "衣柜": { width: 400, depth: 150 },
  "儿童床": { width: 240, depth: 400 },
  "书桌": { width: 400, depth: 200 },
  "书架": { width: 400, depth: 150 },
  "座椅": { width: 256, depth: 256 },
  "餐桌": { width: 400, depth: 300 },
  "餐边柜": { width: 400, depth: 133 },
  "橱柜": { width: 400, depth: 120 },
  "灶台": { width: 350, depth: 300 },
  "水槽": { width: 400, depth: 300 },
  "马桶": { width: 229, depth: 400 },
  "洗手台": { width: 400, depth: 250 },
  "浴室柜": { width: 400, depth: 250 },
  "淋浴": { width: 360, depth: 360 },
  "休闲椅": { width: 280, depth: 280 },
  "洗衣机": { width: 300, depth: 300 },
  "鞋柜": { width: 400, depth: 140 },
  "挂衣架": { width: 400, depth: 240 },
  "储物柜": { width: 400, depth: 200 },
};

function percent(value: number): string {
  return `${Math.max(0, Math.min(100, value)).toFixed(3)}%`;
}

export function furnitureIconStyleText(
  name: string,
  footprintWidthMm: number,
  footprintDepthMm: number,
  rearAligned: boolean,
): string {
  const viewBox = FURNITURE_ICON_VIEWBOX[name];
  if (
    !viewBox
    || !Number.isFinite(footprintWidthMm)
    || !Number.isFinite(footprintDepthMm)
    || footprintWidthMm <= 0
    || footprintDepthMm <= 0
  ) {
    return "left: 0%; top: 0%; width: 100%; height: 100%";
  }

  const scale = Math.min(
    footprintWidthMm / viewBox.width,
    footprintDepthMm / viewBox.depth,
  );
  const widthPercent = viewBox.width * scale / footprintWidthMm * 100;
  const depthPercent = viewBox.depth * scale / footprintDepthMm * 100;
  const leftPercent = (100 - widthPercent) / 2;
  // 图标坐标的上沿是家具后沿。靠墙家具向上对齐，确保视觉后沿与真实墙面一致；
  // 茶几、餐桌、座椅等中心家具则在真实占地框中居中。
  const topPercent = rearAligned ? 0 : (100 - depthPercent) / 2;
  return [
    `left: ${percent(leftPercent)}`,
    `top: ${percent(topPercent)}`,
    `width: ${percent(widthPercent)}`,
    `height: ${percent(depthPercent)}`,
  ].join("; ");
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
  // 碰撞边界不一致。外层容器仍使用真实宽深；CAD 符号自身保持品类
  // 基准比例，靠墙件把后沿对齐容器边界，避免绑定模型的异常宽深比
  // 把 2D 线稿拉伸变形。
  void name;
  return { depthMm, widthMm };
}
