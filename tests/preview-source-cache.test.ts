import { afterEach, describe, expect, it, vi } from "vitest";
import type { StructureLayout } from "../miniprogram/services/api";

function layout(overrides: Record<string, unknown> = {}): StructureLayout {
  return {
    structure_hash: "structure", layout_revision: 1, dependency_hash: "dependencies-v1",
    asset_bindings: [{
      slot_id: "sofa", status: "resolved", design_asset_id: "asset", content_version: 1,
      derivation_job_id: "job", preview_lod2: { content_hash: "hash" },
    }],
    rooms: [{ room_id: "living", items: [{ slot_id: "sofa", name: "沙发" }] }],
    ...overrides,
  } as unknown as StructureLayout;
}

const sources = () => new Map([["sofa", { url: "signed", contentHash: "hash", offsetDeg: 0 }]]);

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("跨页面预览来源缓存", () => {
  it("同一布局复用副本，用户、依赖、布局和绑定版本变化均失效", async () => {
    let userId = "user-one";
    vi.stubGlobal("wx", { getStorageSync: () => ({ user_id: userId }) });
    const { rememberLayoutPreviewSources, getLayoutPreviewSources } = await import(
      "../miniprogram/pkg-design/lib/gltf/preview-source-cache"
    );
    rememberLayoutPreviewSources("snapshot", layout(), sources());
    const cached = getLayoutPreviewSources("snapshot", layout(), "living");
    expect(cached).toEqual(sources());
    cached.get("sofa")!.url = "mutated";
    expect(getLayoutPreviewSources("snapshot", layout()).get("sofa")!.url).toBe("signed");
    expect(getLayoutPreviewSources("other", layout()).size).toBe(0);
    expect(getLayoutPreviewSources("snapshot", layout(), "other-room").size).toBe(0);
    for (const overrides of [
      { layout_revision: 2 }, { dependency_hash: "dependencies-v2" }, { structure_hash: "new" },
      { asset_bindings: [{ ...layout().asset_bindings![0], content_version: 2 }] },
    ]) {
      expect(getLayoutPreviewSources("snapshot", layout(overrides)).size).toBe(0);
    }
    userId = "user-two";
    expect(getLayoutPreviewSources("snapshot", layout()).size).toBe(0);
  });

  it("同一签名反复交接不延长有效期，显式刷新立即淘汰来源", async () => {
    vi.useFakeTimers();
    const { rememberLayoutPreviewSources, getLayoutPreviewSources, forgetLayoutPreviewSources } = await import(
      "../miniprogram/pkg-design/lib/gltf/preview-source-cache"
    );
    rememberLayoutPreviewSources("snapshot", layout(), sources());
    vi.advanceTimersByTime(9 * 60 * 1000);
    rememberLayoutPreviewSources("snapshot", layout(), sources());
    vi.advanceTimersByTime(60 * 1000);
    expect(getLayoutPreviewSources("snapshot", layout()).size).toBe(0);
    rememberLayoutPreviewSources("snapshot", layout(), sources());
    forgetLayoutPreviewSources("snapshot", layout());
    expect(getLayoutPreviewSources("snapshot", layout()).size).toBe(0);
  });

  it("有界保留最近两个布局，拒绝不匹配的LOD hash与未解析绑定", async () => {
    const { rememberLayoutPreviewSources, getLayoutPreviewSources } = await import(
      "../miniprogram/pkg-design/lib/gltf/preview-source-cache"
    );
    rememberLayoutPreviewSources("first", layout(), sources());
    rememberLayoutPreviewSources("second", layout(), sources());
    getLayoutPreviewSources("first", layout());
    rememberLayoutPreviewSources("third", layout(), sources());
    expect(getLayoutPreviewSources("first", layout()).size).toBe(1);
    expect(getLayoutPreviewSources("second", layout()).size).toBe(0);
    const wrong = sources();
    wrong.get("sofa")!.contentHash = "other-hash";
    rememberLayoutPreviewSources("wrong", layout(), wrong);
    expect(getLayoutPreviewSources("wrong", layout()).size).toBe(0);
    const unresolved = layout({ asset_bindings: [{ ...layout().asset_bindings![0], status: "unresolved" }] });
    rememberLayoutPreviewSources("unresolved", unresolved, sources());
    expect(getLayoutPreviewSources("unresolved", unresolved).size).toBe(0);
  });
});
