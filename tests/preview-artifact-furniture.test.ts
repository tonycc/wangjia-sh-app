import { describe, expect, it } from "vitest";
import type { CompiledPreviewArtifactResponse } from "../miniprogram/services/api";
import type { ThreeFurnitureItem } from "../miniprogram/pkg-design/lib/floorplan/three-scene";
import {
  applyPreviewLodToFurniture,
  forEachPreviewArtifactRoom,
  previewLodReuseKey,
  previewLodSourcesBySlot,
  reusablePreviewLodSourcesByKey,
  selectPreviewArtifactRoomIds,
} from "../miniprogram/pkg-design/lib/gltf/preview-artifact-furniture";
import type { LayoutAssetBinding } from "../miniprogram/pkg-design/lib/floorplan/layout-asset-bindings";
import { resolveFurnitureLoad } from "../miniprogram/pkg-design/lib/gltf/furniture-models";

function baseItem(overrides: Partial<ThreeFurnitureItem> = {}): ThreeFurnitureItem {
  return {
    depthMm: 800,
    heightMm: 900,
    name: "沙发",
    orientationDeg: 90,
    slotId: "slot-sofa",
    widthMm: 2000,
    worldX: 1000,
    worldY: 2000,
    ...overrides,
  };
}

function lod(uri: string, hash: string) {
  return {
    byte_size: 10,
    content_hash: hash,
    content_version: "1",
    format: "glb",
    license_id: "lic",
    lod_id: "lod",
    purpose: "preview_lod2",
    quality_version: "q1",
    uri,
  };
}

function artifactWithBindings(
  bindings: CompiledPreviewArtifactResponse["manifest"]["furniture_bindings"],
): CompiledPreviewArtifactResponse {
  return {
    artifact_id: "a1",
    artifact_kind: "preview",
    compile_input_hash: "ci",
    compiler_version: "scene-compiler-v7",
    glb_byte_size: 1,
    glb_content_hash: "gh",
    glb_url: "https://signed.example/scene.glb",
    manifest: {
      artifact_kind: "preview",
      asset_bindings_hash: "ab",
      asset_match_rules_version: "scene-asset-match-v6",
      camera: {},
      compile_input_hash: "ci",
      compiler_version: "scene-compiler-v7",
      furniture_bindings: bindings,
      geometry_rules_version: "scene-geometry-v3",
      glb_byte_size: 1,
      glb_content_hash: "gh",
      glb_writer_version: "scene-glb-writer-v2",
      nodes: [],
      scene_spec_content_hash: "ss",
      schema_version: 1,
      target_room_id: "room-1",
    },
    reused: true,
    scene_spec_content_hash: "ss",
    scene_spec_snapshot_id: "snap",
  };
}

describe("preview-artifact 家具 LOD", () => {
  it("优先 preview_lod2，其次 lod1 / preview_lod", () => {
    const sources = previewLodSourcesBySlot(
      artifactWithBindings([
        {
          match_rule_version: "scene-asset-match-v6",
          preview_lod: lod("https://signed.example/sofa-lod1.glb", "hash-lod1"),
          preview_lod1: lod("https://signed.example/sofa-lod1.glb", "hash-lod1"),
          preview_lod2: lod("https://signed.example/sofa-lod2.glb", "hash-lod2"),
          slot_id: "slot-sofa",
          status: "resolved",
        },
        {
          match_rule_version: "scene-asset-match-v6",
          preview_lod1: lod("https://signed.example/chair-lod1.glb", "hash-chair-lod1"),
          slot_id: "slot-chair",
          status: "resolved",
        },
        {
          match_rule_version: "scene-asset-match-v6",
          slot_id: "slot-missing",
          status: "unresolved",
        },
      ]),
    );

    expect(sources.get("slot-sofa")).toEqual({
      contentHash: "hash-lod2",
      offsetDeg: 0,
      url: "https://signed.example/sofa-lod2.glb",
    });
    expect(sources.get("slot-chair")).toEqual({
      contentHash: "hash-chair-lod1",
      offsetDeg: 0,
      url: "https://signed.example/chair-lod1.glb",
    });
    expect(sources.has("slot-missing")).toBe(false);
  });

  it("保留 manifest 下发的有效模型朝向偏移", () => {
    const sources = previewLodSourcesBySlot(
      artifactWithBindings([
        {
          default_orientation_deg: 90,
          match_rule_version: "scene-asset-match-v7",
          preview_lod2: lod("https://signed.example/bed-lod2.glb", "hash-bed-lod2"),
          semantic_category: "bed",
          slot_id: "slot-bed",
          status: "resolved",
        },
      ]),
    );

    expect(sources.get("slot-bed")).toEqual({
      contentHash: "hash-bed-lod2",
      offsetDeg: 90,
      semanticCategory: "bed",
      url: "https://signed.example/bed-lod2.glb",
    });
  });

  it("只在资产版本与品类同时匹配时跨 slot 复用 artifact 绑定", () => {
    const artifact = artifactWithBindings([
      {
        content_version: "v2",
        default_orientation_deg: 90,
        derivation_job_id: "job-2",
        design_asset_id: "asset-bed",
        match_rule_version: "scene-asset-match-v7",
        preview_lod2: lod("https://signed.example/bed-lod2.glb", "hash-bed-lod2"),
        semantic_category: "bed",
        slot_id: "bedroom-1:bed",
        status: "resolved",
      },
    ]);
    const expectedBinding: LayoutAssetBinding = {
      content_version: "v2",
      derivation_job_id: "job-2",
      design_asset_id: "asset-bed",
      slot_id: "bedroom-1:bed",
      status: "resolved",
    };
    const expectedBySlot = new Map([[expectedBinding.slot_id, expectedBinding]]);

    const reusable = reusablePreviewLodSourcesByKey(
      artifact,
      expectedBySlot,
      new Map([[expectedBinding.slot_id, "床"]]),
    );
    expect(reusable.get(previewLodReuseKey(expectedBinding, "床")!)).toEqual({
      contentHash: "hash-bed-lod2",
      offsetDeg: 90,
      semanticCategory: "bed",
      url: "https://signed.example/bed-lod2.glb",
    });

    expect(reusablePreviewLodSourcesByKey(
      artifact,
      new Map([[expectedBinding.slot_id, { ...expectedBinding, content_version: "v3" }]]),
      new Map([[expectedBinding.slot_id, "床"]]),
    ).size).toBe(0);
    expect(reusablePreviewLodSourcesByKey(
      artifact,
      new Map([[expectedBinding.slot_id, { ...expectedBinding, derivation_job_id: "job-3" }]]),
      new Map([[expectedBinding.slot_id, "床"]]),
    ).size).toBe(0);
    expect(reusablePreviewLodSourcesByKey(
      artifact,
      expectedBySlot,
      new Map([[expectedBinding.slot_id, "床头柜"]]),
    ).size).toBe(0);
  });

  it("按 slot 注入 modelUrl；无 URL 时 resolveFurnitureLoad 返回 null", () => {
    const sources = new Map([
      [
        "slot-sofa",
        {
          contentHash: "hash-sofa",
          offsetDeg: 0,
          url: "https://signed.example/sofa.glb",
        },
      ],
    ]);
    const items = applyPreviewLodToFurniture(
      [baseItem(), baseItem({ name: "茶几", slotId: "slot-table" })],
      sources,
    );
    expect(resolveFurnitureLoad(items[0])?.url).toBe("https://signed.example/sofa.glb");
    expect(resolveFurnitureLoad(items[1])).toBeNull();
  });

  it("床头柜绑到 bed 类别时丢弃 LOD，避免缩放出第二张床", () => {
    const items = applyPreviewLodToFurniture(
      [baseItem({ name: "床头柜", slotId: "slot-nightstand" })],
      new Map([
        [
          "slot-nightstand",
          {
            contentHash: "hash-bed",
            offsetDeg: 0,
            semanticCategory: "bed",
            url: "https://signed.example/bed.glb",
          },
        ],
      ]),
    );
    expect(resolveFurnitureLoad(items[0])).toBeNull();
  });

  it("床绑定 bed 类别时正常注入", () => {
    const items = applyPreviewLodToFurniture(
      [baseItem({ name: "床", slotId: "slot-bed" })],
      new Map([
        [
          "slot-bed",
          {
            contentHash: "hash-bed",
            offsetDeg: 0,
            semanticCategory: "bed",
            url: "https://signed.example/bed.glb",
          },
        ],
      ]),
    );
    expect(resolveFurnitureLoad(items[0])?.url).toBe("https://signed.example/bed.glb");
  });
});

describe("preview-artifact 请求调度", () => {
  it("相同资产版本和家具语义共用一个代表房间", () => {
    const sofa: LayoutAssetBinding = {
      content_version: "v1",
      design_asset_id: "asset-sofa",
      slot_id: "living:sofa",
      status: "resolved",
    };
    const bed: LayoutAssetBinding = {
      content_version: "v2",
      design_asset_id: "asset-bed",
      slot_id: "bedroom:bed",
      status: "resolved",
    };
    const sofaKey = previewLodReuseKey(sofa, "沙发");
    const bedKey = previewLodReuseKey(bed, "床");

    expect(sofaKey).not.toBeNull();
    expect(bedKey).not.toBeNull();
    expect(previewLodReuseKey({ ...bed, content_version: "v3" }, "床")).not.toBe(bedKey);
    expect(previewLodReuseKey({
      ...bed,
      preview_lod2: {
        byte_size: 1,
        content_hash: "hash-bed-lod2",
        content_version: "v2",
        format: "glb",
        purpose: "preview_lod2",
        uri: "https://signed.example/bed-lod2.glb",
      },
    }, "床")).not.toBe(bedKey);
    expect(previewLodReuseKey(bed, "儿童床")).not.toBe(bedKey);
    expect(selectPreviewArtifactRoomIds([
      { requiresExactRoom: false, reuseKeys: [sofaKey!], roomId: "living" },
      { requiresExactRoom: false, reuseKeys: [bedKey!], roomId: "bedroom-1" },
      { requiresExactRoom: false, reuseKeys: [bedKey!], roomId: "bedroom-2" },
    ])).toEqual(["living", "bedroom-1"]);
  });

  it("空绑定或无法验证复用时保留具体房间请求", () => {
    expect(selectPreviewArtifactRoomIds([
      { requiresExactRoom: true, reuseKeys: [], roomId: "living" },
      { requiresExactRoom: true, reuseKeys: [], roomId: "bedroom" },
    ])).toEqual(["living", "bedroom"]);
    expect(previewLodReuseKey({
      design_asset_id: "asset-without-version",
      slot_id: "slot-without-version",
      status: "resolved",
    }, "床")).toBeNull();
    expect(previewLodReuseKey({
      slot_id: "slot-missing",
      status: "unresolved",
    }, "床")).toBeNull();
  });

  it("整屋请求最多同时执行两个房间", async () => {
    let active = 0;
    let maximumActive = 0;
    const completed: string[] = [];

    await forEachPreviewArtifactRoom(
      ["living", "bedroom", "kitchen", "bathroom"],
      async (roomId) => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        completed.push(roomId);
        active -= 1;
      },
      2,
    );

    expect(maximumActive).toBe(2);
    expect(completed.sort()).toEqual(["bathroom", "bedroom", "kitchen", "living"]);
  });
});
