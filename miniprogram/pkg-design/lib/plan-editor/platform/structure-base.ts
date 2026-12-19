import { getStructureSnapshot } from "../../../../services/api";
import { importStructure } from "../core/import";
import type { Document } from "../core/model";

/** 重新导入方案对应的原始户型，作为还原墙体和识别用户改动的基线。 */
export async function fetchStructureBase(document: Document, timeoutMs?: number): Promise<Document> {
  const { kujialePlanId, structureSnapshotId } = document.source;
  const snapshot = await getStructureSnapshot(structureSnapshotId, timeoutMs === undefined ? undefined : { timeoutMs });
  return importStructure(snapshot, kujialePlanId, document.name).document;
}
