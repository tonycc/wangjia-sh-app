import { canonicalJson, clone, type Document, type PlanLayoutSeed, type PlanStructure, type Point, type RoomEdit, type StructureSync } from "./model";
import { contains, distance } from "./geometry";
import { regions } from "./projection";
import { normalize } from "./topology";

type Room = Document["rooms"][string];

/** 位置仍落在同一空间内才算对应，防止标识复用后套到别的空间。 */
function sameRoom(document: Document, id: string, anchor: Point): boolean {
  const room = document.rooms[id];
  if (!room) return false;
  return distance(room.anchor, anchor) <= 1 || regions(document).some(r => r.id === id && contains(r.polygon, anchor));
}

function structureOf(document: PlanStructure): PlanStructure {
  return clone({ nodes: document.nodes, walls: document.walls, openings: document.openings, rooms: document.rooms });
}

// 名称和用途在界面上一次选定，任一改动都成对保留，避免拼出“主卧 + 书房用途”。
function roomEdit(before: Room, after: Room): RoomEdit | null {
  const edit: RoomEdit = {
    ...(after.name !== before.name || after.type !== before.type ? { name: after.name, type: after.type } : {}),
    ...(after.floorMaterialId !== before.floorMaterialId ? { floorMaterialId: after.floorMaterialId } : {}),
    // 从未设置与主动选回默认（null）不同，后者须覆盖运营设置。
    ...(after.wallMaterialId !== before.wallMaterialId ? { wallMaterialId: after.wallMaterialId ?? null } : {}),
    ...(after.floorElevation !== before.floorElevation ? { floorElevation: after.floorElevation } : {}),
    ...(after.ceilingHeight !== before.ceilingHeight ? { ceilingHeight: after.ceilingHeight } : {}),
  };
  return Object.keys(edit).length ? edit : null;
}

/** 刚导入的户型：导入结果就是运营改动前的基线。 */
export function newStructureSync(imported: Document): StructureSync {
  return { base: structureOf(imported), rooms: clone(imported.rooms), userRooms: {} };
}

/** 升级前的方案没有基线：与重新导入的原始户型对比，推断用户改过的空间。 */
export function inferStructureSync(document: Document, imported: Document): StructureSync {
  const userRooms: StructureSync["userRooms"] = {};
  const importedRegions = regions(imported);
  for (const [id, room] of Object.entries(document.rooms)) {
    // 导入规则升级后空间标识可能变化，此时按位置对应。
    const same = imported.rooms[id] && distance(imported.rooms[id].anchor, room.anchor) <= 1;
    const target = same ? id : importedRegions.find(r => contains(r.polygon, room.anchor))?.id;
    const before = target ? imported.rooms[target] : undefined;
    const edit = before && roomEdit(before, room);
    if (target && edit) userRooms[target] = { anchor: room.anchor, edit };
  }
  return { base: structureOf(imported), rooms: clone(document.rooms), userRooms };
}

/** 运营改过墙体或空间名，而方案还没有基线时，须先取回原始户型。 */
export function needsStructureBase(sync: StructureSync | undefined, seed: PlanLayoutSeed | null): boolean {
  return !sync && Boolean(seed?.structure || seed?.rooms);
}

/**
 * 依次套用运营墙体（没有则还原为原始户型）、运营空间名、用户改过的空间属性。
 * 顺序与管理端 createLayoutDraft 一致；家具由调用方处理。
 */
export function applySeedStructure(document: Document, sync: StructureSync, seed: PlanLayoutSeed | null): { document: Document; sync: StructureSync } {
  const userRooms = clone(sync.userRooms);
  for (const [id, room] of Object.entries(document.rooms)) {
    const before = sync.rooms[id], edit = before && distance(before.anchor, room.anchor) <= 1 && roomEdit(before, room);
    if (!edit) continue;
    const previous = userRooms[id] && sameRoom(document, id, userRooms[id].anchor) ? userRooms[id].edit : {};
    userRooms[id] = { anchor: clone(room.anchor), edit: { ...previous, ...edit } };
  }
  let next: Document = { ...document, ...clone(seed?.structure ?? sync.base) };
  if (seed?.structure) next = normalize(next, [], true);
  for (const [id, edit] of Object.entries(seed?.rooms ?? {}))
    if (next.rooms[id]) next.rooms[id] = { ...next.rooms[id], ...edit };
  for (const [id, { anchor, edit }] of Object.entries(userRooms))
    if (sameRoom(next, id, anchor)) next.rooms[id] = { ...next.rooms[id], ...edit };
  return { document: next, sync: { base: sync.base, rooms: clone(next.rooms), userRooms } };
}

/** 方案墙体是否与种子一致；不一致时种子家具的位置不可用。 */
export function matchesSeedStructure(document: Document, sync: StructureSync | undefined, seed: PlanLayoutSeed | null): boolean {
  const expected = seed?.structure ? normalize({ ...document, ...clone(seed.structure) }, [], true) : sync?.base;
  if (!expected) return true;
  const geometry = (d: PlanStructure) => canonicalJson([d.nodes, d.walls, d.openings]);
  return geometry(expected) === geometry(document);
}
