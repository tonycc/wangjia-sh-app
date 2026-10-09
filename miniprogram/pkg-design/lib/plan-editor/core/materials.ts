// 目录 ID 发布后保持含义；材质比例采用世界毫米，不随房间拉伸。
export const floorMaterials = [
  { id: "floor-wood-1", label: "浅木地板", color: "#e9e0d4", color3d: 0xe3d9cb, width: 180, length: 1200 },
  { id: "floor-wood-2", label: "深木地板", color: "#c4ad91", color3d: 0xc4ad91, width: 180, length: 1200 },
  { id: "floor-tile-1", label: "浅色瓷砖", color: "#e7ece8", color3d: 0xe4e9e5, width: 600, length: 600 },
  { id: "floor-tile-2", label: "灰色瓷砖", color: "#bfc6c5", color3d: 0xbfc6c5, width: 800, length: 800 },
];
export const roomTypes = [
  ["bedroom", "卧室"], ["living", "客厅"], ["living_dining", "客餐厅"], ["dining", "餐厅"],
  ["kitchen", "厨房"], ["bathroom", "卫生间"], ["study", "书房"], ["balcony", "阳台"], ["hallway", "过道"], ["unknown", "待确认"], ["window_recess", "附属飘窗"], ["enclosed_recess", "附属封闭凹位"],
].map(([id, label]) => ({ id, label }));
