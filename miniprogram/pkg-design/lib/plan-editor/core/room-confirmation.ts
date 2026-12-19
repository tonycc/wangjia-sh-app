import { clone, type Document, type PlanLayoutSeed, type StructureSync } from "./model";

// 名称预设同时确定自动布局用途；自定义名称保留原用途。
export const roomNameOptions = [
  ["客餐厅", "living_dining"], ["厨房", "kitchen"], ["阳台", "balcony"], ["洗衣房", "balcony"], ["卧室", "bedroom"],
  ["卫生间", "bathroom"], ["主卧", "bedroom"], ["次卧", "bedroom"], ["客厅", "living"],
  ["儿童房", "bedroom"], ["书房", "study"], ["长辈房", "bedroom"], ["衣帽间", "unknown"],
  ["入户花园", "hallway"], ["其他", "unknown"],
].map(([name, type]) => ({ name, type }));

export interface RoomConfirmation {
  owner: string;
  instanceId?: string;
  original: Document;
  edited: Document;
  issues: string[];
  /** 新户型确认时已套用的运营种子；确认后沿用，保证空间标识一致。 */
  seed?: { value: PlanLayoutSeed | null; signature: string | null };
  structureSync?: StructureSync;
}

export function applyRoomConfirmation(current: Document, confirmation: RoomConfirmation): Document {
  const { original, edited } = confirmation;
  if (current.source.kujialePlanId !== original.source.kujialePlanId
    || current.source.structureSnapshotId !== original.source.structureSnapshotId) {
    throw new Error("户型已更新，请返回后重新确认空间");
  }
  const result = clone(current);
  for (const [id, room] of Object.entries(edited.rooms)) {
    const before = original.rooms[id];
    if (!before || (room.name === before.name && room.type === before.type)) continue;
    const latest = current.rooms[id];
    if (!latest || (latest.name !== before.name && latest.name !== room.name)
      || (latest.type !== before.type && latest.type !== room.type)) {
      throw new Error("空间信息已在其他位置修改，请返回后重新确认");
    }
    // 只合并空间名称和用途，保留确认期间的家具、地面及其他改动。
    result.rooms[id] = { ...latest, name: room.name, type: room.type };
  }
  return result;
}
