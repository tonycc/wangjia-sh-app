import type { components } from "@tonycc/api-client";
export type Document = components["schemas"]["PlanDocument"];
export type Point = components["schemas"]["PlanPoint"];
export type Wall = components["schemas"]["PlanWall"];
export type Opening = components["schemas"]["PlanOpening"];
export type Furniture = components["schemas"]["PlanFurniture"];
export type Room = components["schemas"]["PlanRoom"];
export interface PlanLayoutSeed {
  schemaVersion: 1;
  catalogVersion: string;
  generatorVersion: string;
  furniture: Record<string, Furniture>;
  /** 运营改过的空间名称和用途。 */
  rooms?: Record<string, Pick<Room, "name" | "type">>;
  /** 运营改过墙体后的完整结构。 */
  structure?: PlanStructure;
}
export type PlanStructure = Pick<Document, "nodes" | "walls" | "openings" | "rooms">;
export type RoomEdit = Partial<Pick<Room, "name" | "type" | "floorMaterialId" | "floorElevation" | "ceilingHeight">>;
/** 运营结构的同步状态：用户改动由当前空间与上次同步结果对比得出。 */
export interface StructureSync {
  /** 运营改动前的原始户型，运营撤销改墙时据此还原。 */
  base: PlanStructure;
  /** 上次同步后的空间。 */
  rooms: Document["rooms"];
  /** 历次同步累计的用户空间改动；空间标识可能被运营重复使用，另以位置核对。 */
  userRooms: Record<string, { anchor: Point; edit: RoomEdit }>;
}
export const CATALOG_VERSION = "1";
export const GENERATOR_VERSION = "1";
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
/** 忽略对象键顺序的序列化，用于摘要和内容比较。 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
}
export function emptyDocument(planId: string, snapshotId: string, name: string): Document {
  return { schemaVersion: 1, catalogVersion: CATALOG_VERSION, generatorVersion: GENERATOR_VERSION,
    name, source: { kujialePlanId: planId, structureSnapshotId: snapshotId }, nodes: {}, walls: {},
    openings: {}, structuralElements: {}, rooms: {}, furniture: {}, measurements: {} };
}
export function readOnly(document: Document): boolean {
  return document.schemaVersion !== 1 || document.catalogVersion !== CATALOG_VERSION
    || document.generatorVersion !== GENERATOR_VERSION;
}
