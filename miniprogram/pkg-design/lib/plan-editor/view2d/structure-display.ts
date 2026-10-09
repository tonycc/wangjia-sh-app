// 只简化二维示意图；不修改真实结构、房间面积、保存文档或家具可用范围。
import type { Document } from "../core/model";
import { regions, isConcealedRegion, type Region } from "../core/projection";
import { RECESS_TYPE } from "../core/window-recess";
import { floors } from "../core/topology";
import { add, sub, mul, unit, normal, dot, contains, area, polygon, bounds, box, intersection, wallPolygon } from "../core/geometry";

export function isDisplayAttachment(r: Region): boolean {
  return isConcealedRegion(r) || r.room.type === RECESS_TYPE && !!r.parentRoomId;
}

export function structureDisplay(d: Document, rs: Region[] = regions(d)) {
  const hiddenWalls = new Set<string>(), hiddenElements = new Set<string>();
  const walls = Object.entries(d.walls);
  const opened = new Set(Object.values(d.openings).map(o => o.wallId));
  for (const child of rs.filter(isDisplayAttachment)) {
    const parent = rs.find(r => r.id === child.parentRoomId);
    if (!parent) continue;
    for (const [id, w] of walls) {
      if (w.structure === "virtual" || opened.has(id)) continue;
      if (child.room.type === RECESS_TYPE) {
        // 已确认归属的飘窗只省略内侧矮墙，不按承重标记把窗台画成整面隔墙。
        const level = child.room.floorElevation;
        if (w.bottom > level + 20 || w.top < level + 150 || w.top > level + 900) continue;
      } else if (w.structure !== "partition" || w.thickness > 100) continue;
      const a = d.nodes[w.a], b = d.nodes[w.b], n = normal(unit(sub(b, a))), mid = mul(add(a, b), .5);
      const sides = [-1, 1].map(side => add(mid, mul(n, side * (w.thickness / 2 + 10))));
      if (sides.some(p => contains(child.polygon, p)) && sides.some(p => contains(parent.polygon, p))) hiddenWalls.add(id);
    }
  }
  // 小型墙角结构块须贴着两条不同方向的实体墙。独立柱、大结构块不省略。
  for (const [id, e] of Object.entries(d.structuralElements)) {
    if (e.kind !== "pillar" || (e.top != null && e.top <= 0)) continue;
    const shape = polygon(e.polygon), size = area(shape), b = bounds(shape);
    if (size <= 0 || size > 500000) continue;
    const near = box((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, b.maxX - b.minX + 4, b.maxY - b.minY + 4);
    const axes = walls.filter(([, w]) => w.structure !== "virtual" && w.thickness > 100
      && area(intersection(near, wallPolygon(d.nodes[w.a], d.nodes[w.b], w.thickness))) > 1)
      .map(([, w]) => unit(sub(d.nodes[w.b], d.nodes[w.a])));
    if (!axes.some(a => axes.some(v => Math.abs(dot(a, v)) < .1))) continue;
    // 同一结构块旁的短包管线一起省略，且整个包围盒仍不得超过面积上限。
    const nearby = walls.filter(([wid, w]) => {
      if (w.structure !== "partition" || w.thickness > 100 || opened.has(wid)) return false;
      const a = d.nodes[w.a], c = d.nodes[w.b];
      return Math.hypot(c.x-a.x,c.y-a.y) <= 300 && [a,c].every(p =>
        p.x >= b.minX-250 && p.x <= b.maxX+250 && p.y >= b.minY-250 && p.y <= b.maxY+250);
    });
    const pts = nearby.flatMap(([, w]) => [d.nodes[w.a],d.nodes[w.b]]);
    const x0=Math.min(b.minX,...pts.map(p=>p.x)),x1=Math.max(b.maxX,...pts.map(p=>p.x));
    const y0=Math.min(b.minY,...pts.map(p=>p.y)),y1=Math.max(b.maxY,...pts.map(p=>p.y));
    const patch = box((x0+x1)/2,(y0+y1)/2,x1-x0+2,y1-y0+2);
    if (area(patch) > 500000) continue;
    // 包管线不能是两个独立房间的分隔墙，也不能切到开口。
    const owners = rs.filter(r => area(intersection(patch, r.polygon)) > 1);
    if (owners.length !== 1 || owners[0].parentRoomId) continue;
    if (Object.values(d.openings).some(o => {
      const w = d.walls[o.wallId], a = d.nodes[w.a], u = unit(sub(d.nodes[w.b], a));
      return area(intersection(patch, wallPolygon(add(a, mul(u, o.offset-o.width/2)),
        add(a, mul(u, o.offset+o.width/2)), w.thickness, false))) > 1;
    })) continue;
    hiddenElements.add(id);
    nearby.forEach(([wid]) => hiddenWalls.add(wid));
    // 地下复制件同样从显示用地面扣洞中排除，真实文档仍保留。
    for (const [otherId, other] of Object.entries(d.structuralElements))
      if (other.kind === "pillar" && Math.abs(area(polygon(other.polygon)) - size) <= 1
        && area(intersection(shape, polygon(other.polygon))) >= size - 1) hiddenElements.add(otherId);
  }
  const visible = rs.filter(r => !isDisplayAttachment(r));
  if (!hiddenWalls.size && !hiddenElements.size) return { regions: visible, hiddenWalls, hiddenElements };
  const displayDocument = { ...d, walls: Object.fromEntries(walls.filter(([id]) => !hiddenWalls.has(id))),
    structuralElements: Object.fromEntries(Object.entries(d.structuralElements).filter(([id]) => !hiddenElements.has(id))) };
  const displayFloors = floors(displayDocument);
  return { regions: visible.map(r => {
    const p = displayFloors.find(p => contains(p, r.room.anchor));
    // 简化失败时保留原图，不合并两个正常房间。
    return p && visible.filter(other => contains(p, other.room.anchor)).length === 1 ? { ...r, polygon: p } : r;
  }), hiddenWalls, hiddenElements };
}
