import { RECESS_NOTE } from "./window-recess";
// 默认布局仅用于新方案；已保存家具保持原样。按确定性预算比较功能组。
import { roomRequirements } from "./room-requirements";
import { optionalFurniture } from "./optional-layout";
import { roomOptions } from "./room-options";
import { clone, type Document, type Furniture } from "./model";
import { regions } from "./projection";
import { contains, bounds, intersection, area, type MultiPolygon } from "./geometry";
import { catalog, wallCandidates, sofaCandidates, diningCandidates, oppositeTV, furniture, reducedFurniture } from "./layout-candidates";
import { placementChecker, doorZones, doorApproaches, mainRegions, local, footprint } from "./layout-space";
import { groupCirculation, houseCirculation, type CirculationResult } from "./circulation";
import { passageTopology } from "./circulation-topology";
import { kitchenOptions, kitchenIssues } from "./kitchen-layout";
export { catalog } from "./layout-candidates";
export interface RoomLayoutResult { roomId: string; grade: "完整" | "减配" | "需调整"; reasons: string[]; checks: number; combinations: number; circulation: CirculationResult }
interface Option { composition: string[]; items: Furniture[]; missing: string[]; reduced: number; sleepTier: number; core: number; score: number; circulation: CirculationResult }
export function defaultLayout(input: Document) {
  const d = clone(input), issues: string[] = [], results: RoomLayoutResult[] = [], rs = regions(d), reserved = doorZones(d);
  const approaches = doorApproaches(d), refinable = approaches.filter((zone, i) => area(zone) > area(reserved[i]) + 1);
  const topology = passageTopology(d, rs), evaluators = new Map(topology.groups.map(g => [g.id, groupCirculation(g)]));
  const preferredPaths = new Map(topology.groups.map(g => [g.id, [...g.portals.flatMap(p => p.zone ? [p.zone] : []), ...evaluators.get(g.id)!.reserve()]]));
  const qualities = new Map<string, { missing: string[]; reduced: number; composition: string[] }>();
  for (const r of rs) {
    if (r.parentRoomId) { issues.push(`${r.room.name}：${r.room.type === "enclosed_recess" ? "附属封闭区域，默认留空" : RECESS_NOTE}`); continue; }
    const template = catalog.templates[r.room.type];
    if (!template) { issues.push(`${r.room.name}：请选择房间用途`); continue; }
    let checks = 0, combinations = 0;
    const group = topology.byRoom.get(r.id)!;
    const neighbors = Object.values(d.furniture).filter(f => contains(group.polygon, f) && !contains(r.polygon, f));
    const checkCirculation = (items: Furniture[]) => evaluators.get(group.id)!.evaluate([...neighbors, ...items]);
    let canPlace = placementChecker(d, r, reserved, group.polygon);
    const paths=(preferredPaths.get(group.id)??[]).map(p=>({polygon:p,box:bounds(p)})),penalties=new WeakMap<Furniture,number>();
    const routePenalty=(f:Furniture)=>{
      const cached=penalties.get(f);if(cached!==undefined)return cached;
      const body=footprint(f),box=bounds(body);
      const value=paths.reduce((sum,p)=>box.maxX<=p.box.minX||box.minX>=p.box.maxX||box.maxY<=p.box.minY||box.minY>=p.box.maxY?sum:sum+area(intersection(body,p.polygon))/1e6,0);
      penalties.set(f,value);return value;
    };
    const fixed = Object.values(d.furniture).filter(f => contains(r.polygon, f));
    // 卫浴保留 40 次终态淋浴检查，避免搜索配额耗尽被误判成空间不足。
    const searchLimit = r.room.type === "bathroom" ? 4960 : 5000;
    const accept = (f: Furniture, others: Furniture[]) => checks < searchLimit && (++checks > 0) && canPlace(f, [...neighbors, ...others]);
    const makeOption = (items: Furniture[], reduced: number, score: number): Option => {
      const missing = template.filter(c => !items.some(f => f.categoryId === c));
      const has = (categories: string[]) => categories.every(c => items.some(f => f.categoryId === c));
      const composition = r.room.type === "kitchen" ? kitchenIssues(items) : [];
      const core = r.room.type === "bedroom" ? Number(has(["bed"])) * 2 + Number(has(["wardrobe"])) : r.room.type === "living_dining" ? Number(has(["dining-set"])) + Number(has(["sofa", "coffee-table", "tv-cabinet"])) : r.room.type === "bathroom" ? Number(has(["toilet"])) * 2 + Number(has(["washbasin"])) * 2 + Number(has(["shower"])) : template.length - missing.length;
      const penalty = items.reduce((sum, f) => sum + routePenalty(f), 0);
      // 同等功能完整性和通路下先缩衣柜，再降低床的标准档。
      const sleepTier = r.room.type === "bedroom" ? catalog.categories.bed.sizes.findIndex(size => items.some(f => f.categoryId === "bed" && f.width === size[0] && f.depth === size[1])) : 0;
      return { items, missing, reduced, sleepTier: sleepTier < 0 ? catalog.categories.bed.sizes.length : sleepTier, composition, score: score - penalty, core, circulation: checkCirculation(items) };
    };
    const solve = (zones: MultiPolygon[]): Option => {
      canPlace = placementChecker(d, r, zones, group.polygon);
      let best: Option;
      if (fixed.length) {
        // 不为已有用户方案补件或改位；加载和重复调用均不覆盖实例 ID。
        best = makeOption(fixed, 0, 0);
      } else if (["living", "living_dining", "dining"].includes(r.room.type)) {
        const dining = r.room.type === "living" ? [] : diningCandidates(d, rs, r, mainRegions(d, r, zones),item=>accept(item,[]));
        const sofas = r.room.type === "dining" ? [] : sofaCandidates(d, r, accept, zones);
        // 共线墙常被门窗或导入拓扑拆成多段；方向配额不能被同一朝向的墙段占满。
        const direction = (f: Furniture) => Math.round(f.rotation / 5) % 72;
        const directions = [...new Set(sofas.map(c => direction(c.item)))].slice(0, 4);
        const options: Option[] = [];
        // 同一 16 组合配额内保留一档餐区减配，避免唯一餐区占位把整个会客组挤掉。
        const diningChoices = r.room.type === "living_dining" ? [...dining.slice(0, 3), undefined] : dining.length ? dining : [undefined];
        for (const table of diningChoices) for (const facing of directions.length ? directions : [undefined]) {
          if (combinations >= 16 || checks >= searchLimit) break;
          combinations++;
          const base = table && accept(table.item, []) ? [table.item] : [];
          let partial: Option | undefined;
          const groups: { items: Furniture[]; reduced: number; score: number; family:string }[] = [];
          for (const sofa of sofas.filter(c => direction(c.item) === facing)) {
            if (checks >= 5000) break;
            if (!accept(sofa.item, base)) continue;
            const tvs = oppositeTV(d, sofa.item, r.room.floorElevation ?? 0).filter(c => accept(c.item, [...base, sofa.item])).slice(0, 2);
            for (const tv of tvs.length ? tvs : [undefined]) {
              const group = tv ? [sofa.item, tv.item] : [sofa.item];
              let coffee: Furniture | undefined, coffeeTier = 0;
              for (const [tier, size] of catalog.categories["coffee-table"].sizes.entries()) {
                const p = local(sofa.item, 0, sofa.item.depth / 2 + 600 + size[1] / 2);
                const f = furniture("coffee-table", size, p.x, p.y, sofa.item.rotation);
                if (accept(f, [...base, ...group])) { coffee = f; coffeeTier = tier; break; }
              }
              if (coffee) group.push(coffee);
              groups.push({ family:`${sofa.wallId}:${sofa.tier}:${tv?.wallId}`, items: [...base, ...group], reduced: sofa.tier + (tv?.tier ?? 0) + coffeeTier + (table?.tier ?? 0), score: sofa.score + (table?.score ?? 0) });
            }
          }
          // 先比较几何成立的功能组完整性，再分配至多 8 次通路验证。
          // 缺电视柜的前几个大沙发不能耗尽小沙发完整组的验证机会。
          groups.sort((a,b)=>b.items.length-a.items.length||a.items.reduce((s,f)=>s+routePenalty(f),0)-b.items.reduce((s,f)=>s+routePenalty(f),0)||a.reduced-b.reduced||b.score-a.score);
          // 相同墙面的大沙发相近位置不能独占终检名额；先覆盖同等完整的墙面/标准档组合。
          const selected:typeof groups=[],families=new Set<string>();
          for(const g of groups){if(g.items.length===groups[0].items.length&&!families.has(g.family)){families.add(g.family);selected.push(g);if(selected.length===8)break;}}
          for(const g of groups){if(selected.length===8)break;if(!selected.includes(g))selected.push(g);}
          for (const group of selected) {
            const option = makeOption(group.items, group.reduced, group.score);
            if (!partial || better(option, partial)) partial = option;
            if (partial.circulation.layoutPassed && !partial.missing.length && partial.reduced === 0) break;
          }
          options.push(partial ?? makeOption(base, table?.tier ?? 0, table?.score ?? 0));
        }
        const viable = options.some(o => o.items.length) ? options.filter(o => o.items.length) : options;
        best = viable.length ? viable.reduce((a, b) => better(b, a) ? b : a) : makeOption([], 0, -Infinity);
      } else {
        // 床等锚点换位后重试附属靠墙件，最多回退两层；全部检查共享房间配额。
        const lists = template.map(c => wallCandidates(d, r, c, c === "bed" ? 60 : 40, f => accept(f, []), zones));
        let saved: Option | undefined;
        if (r.room.type === "kitchen") for (const run of kitchenOptions(d, r, accept)) {
          if (combinations >= 16 || checks >= searchLimit) break;
          combinations++;
          const option = makeOption(run.items, run.reduced, run.score);
          if (!saved || better(option, saved)) saved = option;
        }
        if (!saved?.circulation.layoutPassed || saved.missing.length) {
          for(const state of roomOptions(lists,accept,r.room.type === "bathroom" ? "shower" : undefined,routePenalty,r.room.type === "bedroom" ? "bed" : undefined).slice(0,16-combinations)){
            combinations++;const option=makeOption(state.items,state.reduced,state.score);
            if(!saved||better(option,saved))saved=option;
            // 当前池已放齐所有可用类别且均为首档时，继续比较无法补齐空池类别。
            // 卫浴及时结束本阶段，把剩余预算留给推拉门旁的既定回退。
            const exhaustedCategories = r.room.type === "bathroom" && saved.missing.every(c => !lists[template.indexOf(c)].length);
            if(saved.circulation.layoutPassed&&!saved.reduced&&(!saved.missing.length||exhaustedCategories))break;
          }
        }
        best = saved ?? makeOption([], 0, -Infinity);
      }
      return best;
    };
    // 缺件或通路不合格时，用剩余配额扩展推拉门旁候选；家具齐全也可能挡路。
    let best = solve(approaches);
    if (!fixed.length && (best.missing.length || !best.circulation.layoutPassed) && combinations < 16 && checks < searchLimit && refinable.some(zone => area(intersection(zone, r.polygon)) > 1)) {
      const refined = solve(reserved);
      // 扩池不能丢掉已验证的核心类别；预算耗尽或没有严格改善就保留原结果。
      if (refined.missing.length <= best.missing.length && best.items.every(f => refined.items.some(n => n.categoryId === f.categoryId)) && better(refined, best)) best = refined;
    }
    canPlace = placementChecker(d, r, reserved, group.polygon);
    if(!fixed.length&&!best.missing.length&&best.circulation.layoutPassed){
      const items=optionalFurniture(d,r,best.items,accept,items=>checkCirculation(items).layoutPassed);
      if(items.length>best.items.length)best=makeOption(items,best.reduced,best.score);
    }
    const requirements = roomRequirements(d, r, best.items, (f, others) => { checks++; return canPlace(f, [...neighbors, ...others]); });
    best.missing = requirements.missing;
    const smaller = best.items.some(reducedFurniture);
    best.reduced=Number(smaller || requirements.omitted.length > 0);
    const reasons = [...requirements.reasons, ...best.missing.map(c => `${catalog.categories[c].label} 未找到可用标准位置`), ...best.composition];
    qualities.set(r.id, { missing: best.missing, reduced: best.reduced, composition: best.composition });
    if (smaller) reasons.push("部分家具已使用较小标准规格");
    if (checks >= 5000) reasons.push("已达到本房间搜索配额，保留当前方案");
    const grade = best.missing.length || !best.circulation.passed ? "需调整" : best.reduced ? "减配" : "完整";
    if (!fixed.length) best.items.forEach((f, index) => { let id = `auto-${r.id}-${index}`; while (d.furniture[id]) id += "-new"; d.furniture[id] = f; });
    results.push({ roomId: r.id, grade, reasons, checks, combinations, circulation: best.circulation });
  }
  // 后放房间也可能改变共享通路；整户家具齐备后统一终检，不能沿用中间成功结果。
  const finalChecks = new Map(topology.groups.map(group => [group.id, evaluators.get(group.id)!.evaluate(Object.values(d.furniture).filter(f => contains(group.polygon, f)))]));
  const house = houseCirculation(d, topology, finalChecks);
  for (const result of results) {
    const quality = qualities.get(result.roomId)!, check = finalChecks.get(topology.byRoom.get(result.roomId)!.id)!;
    result.circulation = check; result.reasons.push(...check.reasons);
    if (house.unreachableRooms.includes(result.roomId)) result.reasons.push("无法从推定入户门到达此房间");
    result.grade = quality.missing.length || quality.composition.length || !check.passed || house.unreachableRooms.includes(result.roomId) ? "需调整" : quality.reduced ? "减配" : "完整";
    const name = rs.find(r => r.id === result.roomId)!.room.name;
    issues.push(`${name}：${result.grade}${result.reasons.length ? `；${result.reasons.join("；")}` : ""}`);
  }
  issues.push(house.entryReason);
  return { document: d, issues, results, house };
}
function better(a: Option, b: Option): boolean {
  // 完整使用空间不满足时仍优先保留房间间可达性，不能为多放一件堵断阳台等后续房间。
  const left = [Number(a.circulation.layoutPassed), Number(a.circulation.passagePassed), a.core, -a.composition.length, -a.sleepTier, -a.missing.length - a.reduced, a.score];
  const right = [Number(b.circulation.layoutPassed), Number(b.circulation.passagePassed), b.core, -b.composition.length, -b.sleepTier, -b.missing.length - b.reduced, b.score];
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return left[i] > right[i];
  return false;
}
