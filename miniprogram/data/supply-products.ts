export interface SupplyProduct {
  id: string;
  name: string;
  category: string;
  categoryTag: string;
  spec: string;
  brand: string;
  price: string;
  priceUnit: string;
  image: string;
  highlights: string[];
  services: string[];
}

export interface SupplyCategory {
  key: string;
  label: string;
}

export interface SupplyGroup {
  category: string;
  label: string;
  products: SupplyProduct[];
}

export const SUPPLY_CATEGORIES: SupplyCategory[] = [
  { key: "all", label: "全部" },
  { key: "tile-floor", label: "瓷砖地板" },
  { key: "bathroom", label: "卫浴洁具" },
  { key: "furniture", label: "家具定制" },
  { key: "appliance", label: "厨电净水" },
];

export const SUPPLY_PRODUCTS: SupplyProduct[] = [
  {
    id: "prod-tile-1",
    name: "通体大理石瓷砖",
    category: "tile-floor",
    categoryTag: "瓷砖",
    spec: "MC48010-S · 800×800",
    brand: "马可波罗",
    price: "31.77",
    priceUnit: "/㎡",
    image: "/assets/images/products/product-tile-marble.jpg",
    highlights: ["通体大理石纹理，通铺自然", "柔光釉面防污易打理", "防滑耐磨，厨卫客厅通用"],
    services: ["免费上门测量", "送货入户", "破损补发"],
  },
  {
    id: "prod-floor-1",
    name: "鱼骨拼木地板",
    category: "tile-floor",
    categoryTag: "地板",
    spec: "NDY7032E · 深灰鱼骨拼",
    brand: "圣象",
    price: "64.5",
    priceUnit: "/㎡",
    image: "/assets/images/products/product-floor-oak.jpg",
    highlights: ["鱼骨拼纹理，立体感强", "ENF 级环保基材", "锁扣安装免龙骨"],
    services: ["免费寄样", "送货入户", "专业安装"],
  },
  {
    id: "prod-bath-1",
    name: "淋浴花洒组合",
    category: "bathroom",
    categoryTag: "花洒",
    spec: "26899007 · 恒温",
    brand: "汉斯格雅",
    price: "1,692.04",
    priceUnit: "",
    image: "/assets/images/products/product-bath-shower.jpg",
    highlights: ["恒温阀芯防烫", "顶喷+手持双出水", "空气注入节水"],
    services: ["免费安装", "五年质保"],
  },
  {
    id: "prod-bath-2",
    name: "一体式智能坐便器",
    category: "bathroom",
    categoryTag: "马桶",
    spec: "K-29777T-0 · 即热",
    brand: "科勒",
    price: "5,110.62",
    priceUnit: "",
    image: "/assets/images/products/product-bath-toilet.jpg",
    highlights: ["即热式恒温冲洗", "自动除臭烘干", "夜灯缓降盖板"],
    services: ["免费安装", "三年质保"],
  },
  {
    id: "prod-wardrobe-1",
    name: "双人衣柜",
    category: "furniture",
    categoryTag: "衣柜",
    spec: "对开门 · 含五金",
    brand: "连盛",
    price: "795",
    priceUnit: "",
    image: "/assets/images/products/product-wardrobe.jpg",
    highlights: ["大容量分区收纳", "E0 级环保板材", "含挂杆抽屉五金"],
    services: ["送货入户", "免费安装"],
  },
  {
    id: "prod-door-1",
    name: "实木复合板门",
    category: "furniture",
    categoryTag: "木门",
    spec: "劳伦士橡木色 · 静音",
    brand: "江山欧派",
    price: "643",
    priceUnit: "",
    image: "/assets/images/products/product-door.jpg",
    highlights: ["实木复合结构稳定", "静音磁吸锁体", "多色可选适配风格"],
    services: ["免费测量", "送货安装", "五年质保"],
  },
  {
    id: "prod-water-1",
    name: "末端净水器",
    category: "appliance",
    categoryTag: "净水",
    spec: "J3458-ROC90 · RO反渗透",
    brand: "安吉尔",
    price: "899",
    priceUnit: "",
    image: "/assets/images/products/product-water.jpg",
    highlights: ["RO 反渗透直饮", "五级精滤除垢", "滤芯更换提醒"],
    services: ["免费安装", "滤芯年包", "三年质保"],
  },
  {
    id: "prod-hood-1",
    name: "超薄吸油烟机",
    category: "appliance",
    categoryTag: "烟机",
    spec: "CXW-258-X2A · 大吸力",
    brand: "方太",
    price: "2,298",
    priceUnit: "",
    image: "/assets/images/products/product-hood.jpg",
    highlights: ["超薄近吸不碰头", "大风量瞬吸油烟", "挥手智控易清洁"],
    services: ["免费安装", "烟管改造", "五年质保"],
  },
];

const CATEGORY_LABELS: Record<string, string> = {
  "tile-floor": "瓷砖地板",
  bathroom: "卫浴洁具",
  furniture: "家具定制",
  appliance: "厨电净水",
};

export function groupSupplyProducts(categoryKey: string): SupplyGroup[] {
  const filtered =
    categoryKey === "all"
      ? SUPPLY_PRODUCTS
      : SUPPLY_PRODUCTS.filter((item) => item.category === categoryKey);

  const order = ["tile-floor", "bathroom", "furniture", "appliance"];
  return order
    .map((category) => ({
      category,
      label: CATEGORY_LABELS[category],
      products: filtered.filter((item) => item.category === category),
    }))
    .filter((group) => group.products.length > 0);
}

export function findSupplyProduct(id: string): SupplyProduct | undefined {
  return SUPPLY_PRODUCTS.find((item) => item.id === id);
}
