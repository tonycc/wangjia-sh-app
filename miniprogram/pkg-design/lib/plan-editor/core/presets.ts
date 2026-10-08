import { catalog } from "./layout-candidates";
export function presets(category: string) {
  if (!catalog.categories[category]) return [];
  return [{ id: `${category}-1`, label: "自然浅色", color: 0xcad1c8 }, { id: `${category}-2`, label: "暖木深色", color: 0xa88e73 }];
}
export const presetColor = (category: string, id: string) => presets(category).find(p => p.id === id)?.color;
