import { afterEach, describe, expect, it } from "vitest";

import type {
  StructureLayout,
  StructureSnapshot,
} from "../miniprogram/services/api";
import {
  clearRenderSpaceHandoff,
  stageRenderSpaceHandoff,
  takeRenderSpaceHandoff,
  type RenderSpaceHandoff,
} from "../miniprogram/pkg-design/lib/render-space/handoff";

function createHandoff(): RenderSpaceHandoff {
  return {
    layout: {
      structure_snapshot_id: "snapshot-1",
    } as StructureLayout,
    sourcePlanId: "plan-1",
    snapshotId: "snapshot-1",
    structure: {
      id: "snapshot-1",
    } as StructureSnapshot,
    styleId: "style-1",
  };
}

afterEach(() => {
  clearRenderSpaceHandoff();
});

describe("设计效果页首屏数据交接", () => {
  it("匹配的交接数据只允许目标页消费一次", () => {
    const handoff = createHandoff();
    stageRenderSpaceHandoff(handoff, 1_000);

    expect(takeRenderSpaceHandoff({
      sourcePlanId: "plan-1",
      snapshotId: "snapshot-1",
      styleId: "style-1",
    }, 1_001)).toEqual(handoff);
    expect(takeRenderSpaceHandoff({
      sourcePlanId: "plan-1",
      snapshotId: "snapshot-1",
      styleId: "style-1",
    }, 1_002)).toBeNull();
  });

  it("身份不匹配或超过时效的数据不能用于首屏", () => {
    stageRenderSpaceHandoff(createHandoff(), 1_000);
    expect(takeRenderSpaceHandoff({
      sourcePlanId: "plan-1",
      snapshotId: "snapshot-1",
      styleId: "style-2",
    }, 1_001)).toBeNull();

    stageRenderSpaceHandoff(createHandoff(), 1_000);
    expect(takeRenderSpaceHandoff({
      sourcePlanId: "plan-1",
      snapshotId: "snapshot-1",
      styleId: "style-1",
    }, 31_001)).toBeNull();
  });

  it("布局或结构自身的快照标识不一致时拒绝交接", () => {
    const handoff = createHandoff();
    stageRenderSpaceHandoff({
      ...handoff,
      structure: { id: "snapshot-old" } as StructureSnapshot,
    }, 1_000);

    expect(takeRenderSpaceHandoff({
      sourcePlanId: "plan-1",
      snapshotId: "snapshot-1",
      styleId: "style-1",
    }, 1_001)).toBeNull();
  });
});
