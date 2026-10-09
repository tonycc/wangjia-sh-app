import type { components } from "@tonycc/api-client";
import { clone, type Document } from "./model";
import { importStructure } from "./import";
// 旧版没有记录方向来源。只有快照几何、旧导入默认结果都一致时，才撤销旧默认值。
export function restoreDoorSources(current: Document, snapshot: components["schemas"]["StructureSnapshot"]): Document {
  if (snapshot.id !== current.source.structureSnapshotId) return current;
  const imported = importStructure(snapshot, current.source.kujialePlanId, current.name, true).document;
  const legacySnapshot = { ...snapshot, openings: (snapshot.openings ?? []).map(value => {
    const o = value as Record<string, unknown>;
    return { ...o, hinge: o.hinge === "end" ? "end" : "start", swingSide: o.swingSide === "right" ? "right" : "left" };
  }) };
  const legacy = importStructure(legacySnapshot, current.source.kujialePlanId, current.name, true).document;
  const sameWall = (id: string) => {
    const a = current.walls[id], b = imported.walls[id];
    return a && b && a.a === b.a && a.b === b.b && a.thickness === b.thickness && a.bottom === b.bottom && a.top === b.top
      && [a.a, a.b].every(key => current.nodes[key]?.x === imported.nodes[key]?.x && current.nodes[key]?.y === imported.nodes[key]?.y);
  };
  const result = clone(current);
  for (const [id, o] of Object.entries(result.openings)) {
    const raw = imported.openings[id], old = legacy.openings[id];
    if (o.kind !== "swing_door" || !raw || !old || !sameWall(o.wallId)
      || o.wallId !== raw.wallId || o.offset !== raw.offset || o.width !== raw.width || o.kind !== raw.kind || o.sill !== raw.sill || o.head !== raw.head
      || o.hinge !== old.hinge || o.swingSide !== old.swingSide) continue;
    result.openings[id] = { ...o, hinge: raw.hinge ?? null, swingSide: raw.swingSide ?? null };
  }
  return result;
}

// 仅升级能精确复现旧导入几何的文档；任何自定义结构都保留，家具不重排。
export function refreshImportedStructure(current: Document, snapshot: components["schemas"]["StructureSnapshot"]): Document {
  if(snapshot.id!==current.source.structureSnapshotId)return current;
  const old=importStructure(snapshot,current.source.kujialePlanId,current.name,true).document;
  const geometry=(d:Document)=>JSON.stringify({nodes:d.nodes,walls:d.walls,structuralElements:d.structuralElements,
    openings:Object.fromEntries(Object.entries(d.openings).map(([id,o])=>[id,{...o,hinge:null,swingSide:null}]))});
  if(geometry(current)!==geometry(old))return current;
  const restored=restoreDoorSources(current,snapshot),fresh=importStructure(snapshot,current.source.kujialePlanId,current.name).document;
  // 房间按旧锚点保持身份；只有来源默认名称/用途随导入修正，自定义信息不覆盖。
  const rooms:Document["rooms"]={};
  for(const [id,room] of Object.entries(fresh.rooms)) {
    const prior=Object.entries(old.rooms).find(([,v])=>Math.hypot(v.anchor.x-room.anchor.x,v.anchor.y-room.anchor.y)<1);
    const saved=prior&&current.rooms[prior[0]];
    rooms[prior?.[0]??id]=saved?{...room,floorMaterialId:saved.floorMaterialId,floorElevation:saved.floorElevation,ceilingHeight:saved.ceilingHeight,
      name:saved.name===prior![1].name?room.name:saved.name,type:saved.type===prior![1].type?room.type:saved.type}:room;
  }
  // 未被旧默认修复命中的显式门向，按墙段几何对应保留。
  for(const o of Object.values(fresh.openings)) {
    if(o.kind!=="swing_door")continue;
    const w=fresh.walls[o.wallId],a=fresh.nodes[w.a],b=fresh.nodes[w.b];
    const prior=Object.values(restored.openings).find(v=>{const h=restored.walls[v.wallId];return v.kind===o.kind&&v.offset===o.offset&&v.width===o.width
      && JSON.stringify([restored.nodes[h.a],restored.nodes[h.b]])===JSON.stringify([a,b]);});
    if(prior){o.hinge=prior.hinge;o.swingSide=prior.swingSide;}
  }
  return {...current,nodes:fresh.nodes,walls:fresh.walls,openings:fresh.openings,structuralElements:fresh.structuralElements,rooms};
}
