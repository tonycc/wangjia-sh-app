import { doorDirectionNotes } from "./door-directions";
import { RECESS_NOTE } from "./window-recess";
// 分级由当前文档派生，重开和编辑后都重新计算，不保存过期的生成结论。
import { roomRequirements, roomTemplate } from "./room-requirements";
import type { Document } from "./model";
import { regions, type Region } from "./projection";
import { contains } from "./geometry";
import { catalog, reducedFurniture } from "./layout-candidates";
import { analyzeCirculation } from "./circulation";
import { kitchenIssues } from "./kitchen-layout";
import { placementProblems } from "./rules";
import { isWallMounted } from "./floor-items";
export function layoutDiagnostics(d: Document, rs = regions(d)) {
  const analysis = analyzeCirculation(d, rs), problems = placementProblems(d, rs), problemIds = new Set(problems.map(p => p.id));
  const issues = [...problems.map(p => p.message), ...doorDirectionNotes(d)], results: { roomId: string; grade: string; reasons: string[] }[] = [];
  for (const r of rs) {
    if (r.parentRoomId) { issues.push(`${r.room.name}：${r.room.type === "enclosed_recess" ? "附属封闭区域，默认留空" : RECESS_NOTE}`); continue; }
    const template = roomTemplate(d,r,rs);
    if (!template) { issues.push(`${r.room.name}：请选择房间用途`); continue; }
    const entries = Object.entries(d.furniture).filter(([, f]) => contains(r.polygon, f));
    const check = analysis.checks.get(analysis.topology.byRoom.get(r.id)!.id)!;
    const requirements = roomRequirements(d, r, entries.map(([, f]) => f), undefined, rs), missing = requirements.missing;
    // 与生成端一致：附加书桌、休闲椅、餐边柜的小标准档不降低核心功能等级。
    const reduced = requirements.omitted.length > 0 || entries.some(([, f]) => template.includes(f.categoryId) && reducedFurniture(f));
    const composition = r.room.type === "kitchen" ? kitchenIssues(entries.map(([, f]) => f)) : [];
    const reasons = [...requirements.reasons, ...composition, ...missing.map(c => `${catalog.categories[c].label}未放置`), ...check.reasons];
    const unreachable = analysis.house.unreachableRooms.includes(r.id), geometryProblem = entries.some(([id]) => problemIds.has(id));
    if (unreachable) reasons.push("无法从推定入户门到达此房间");
    if (geometryProblem) reasons.push("存在家具重叠、越界或门区冲突，请检查标红家具");
    if (composition.length) entries.filter(([, f]) => ["sink", "stove", "kitchen-cabinet"].includes(f.categoryId)).forEach(([id]) => problemIds.add(id));
    // 窄门等原始结构限制只给结构提示，不把所有家具标成错误。
    if (!check.layoutPassed && !check.structuralReasons.some(v => v.includes("未识别"))) entries.filter(([, f]) => !isWallMounted(f)).forEach(([id]) => problemIds.add(id));
    const grade = composition.length || missing.length || !check.passed || unreachable || geometryProblem ? "需调整" : reduced ? "减配" : "完整";
    results.push({ roomId: r.id, grade, reasons });
    issues.push(`${r.room.name}：${grade}${reasons.length ? `；${reasons.join("；")}` : ""}`);
  }
  issues.push(...analysis.house.notes, analysis.house.entryReason);
  return { issues: [...new Set(issues)], problemIds, results, house: analysis.house };
}
// 兼容本开发分支早期的本机缓存：只去除可识别的旧布局结论，保留结构导入提示。
export function importNotes(notes: string[], rs: Region[]): string[] {
  return notes.filter(note => !rs.some(r => {
    const prefix = `${r.room.name}：`;
    if (!note.startsWith(prefix)) return false;
    const value = note.slice(prefix.length);
    return /^(完整|减配|需调整)(；|$)/.test(value) || value.endsWith("未找到标准尺寸位置，需手动调整") || value.endsWith("已按可通行入口处理，请确认");
  }) && !["入户门按外墙洞口推定，请确认", "未识别外墙入户门，暂以客厅门为起点，请确认", "未识别入户门，请确认户型入口"].includes(note));
}
