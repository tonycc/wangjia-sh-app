import { afterEach, describe, expect, it, vi } from "vitest";
import { createScopedThreejs } from "threejs-miniprogram";
import { emptyDocument } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { furniture } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-candidates";
import { ModelResolver, modelRequestItem, placeModel, type ModelResponse } from "../miniprogram/pkg-design/lib/plan-editor/view3d/furniture-models";
import { linearToDisplay, parseGlb } from "../miniprogram/pkg-design/lib/plan-editor/view3d/glb";
import { ModelByteCache } from "../miniprogram/pkg-design/lib/plan-editor/view3d/model-loader";
import { Plan3D } from "../miniprogram/pkg-design/lib/plan-editor/view3d/render";

vi.mock("../miniprogram/pkg-design/vendor/threejs", async () => {
  const { createScopedThreejs } = await import("threejs-miniprogram");
  return { createScopedThreejs: () => ({ ...createScopedThreejs({}), WebGLRenderer: class {
    setPixelRatio() {} setSize() {} setClearColor() {} render() {} dispose() {}
  } }) };
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const t = createScopedThreejs({}) as Any;

/** canonical 模板：主体盒 + 正面（+Z）标记，单位米、底面 y=0。 */
function template(width: number, height: number, depth: number, frontAxis: "z" | "x" = "z") {
  const group = new t.Group();
  const body = new t.Mesh(new t.BoxGeometry(width, height, depth), new t.MeshLambertMaterial({ color: 0xffffff }));
  body.position.set(0, height / 2, 0);
  const marker = new t.Mesh(new t.BoxGeometry(0.02, 0.02, 0.02), new t.MeshLambertMaterial({ color: 0xff0000 }));
  marker.userData.front = true;
  if (frontAxis === "z") marker.position.set(0, height / 2, depth / 2 - 0.02);
  else marker.position.set(width / 2 - 0.02, height / 2, 0);
  group.add(body); group.add(marker);
  return group;
}

function measure(object: Any) {
  object.updateMatrixWorld(true);
  const box = new t.Box3().setFromObject(object);
  let front: Any = null;
  object.traverse((node: Any) => { if (node.userData.front) front = new t.Vector3().setFromMatrixPosition(node.matrixWorld); });
  return { box, front };
}

afterEach(() => { vi.useRealTimers(); });
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe("通用家具模型摆放", () => {
  it("分轴缩放填满占地，贴地居中，正面朝向文档局部 +y", () => {
    const f = furniture("sofa", [2400, 950, 850], 1800, 2000, 0);
    const { box, front } = measure(placeModel(t, { template: template(2, 0.8, 1), contentHash: "h", defaultOrientationDeg: 0 }, f, 300));
    expect(box.min.x).toBeCloseTo(600); expect(box.max.x).toBeCloseTo(3000);
    expect(box.min.y).toBeCloseTo(300); expect(box.max.y).toBeCloseTo(1150);
    // 文档 y 在 Three 中取反为 -z。
    expect(box.min.z).toBeCloseTo(-2475); expect(box.max.z).toBeCloseTo(-1525);
    expect(front.z).toBeLessThan(-2400);
  });

  it("旋转 90° 后面宽沿文档 y、正面朝文档 -x", () => {
    const f = { ...furniture("sofa", [2400, 950, 850], 1800, 2000, 0), rotation: 90 };
    const { box, front } = measure(placeModel(t, { template: template(2, 0.8, 1), contentHash: "h", defaultOrientationDeg: 0 }, f, 0));
    expect(box.max.x - box.min.x).toBeCloseTo(950); expect(box.max.z - box.min.z).toBeCloseTo(2400);
    expect(front.x).toBeLessThan(1400);
  });

  it("资产默认朝向先校正再量尺寸，宽深不互换", () => {
    // 资产正面朝 +X、面宽沿 Z；default_orientation=-90 把正面转到 +Z。
    const f = furniture("bed", [1500, 2000, 900], 4000, 2500, 0);
    const { box, front } = measure(placeModel(t, { template: template(2.1, 0.9, 1.6, "x"), contentHash: "h", defaultOrientationDeg: -90 }, f, 0));
    expect(box.max.x - box.min.x).toBeCloseTo(1500); expect(box.max.z - box.min.z).toBeCloseTo(2000);
    expect(front.z).toBeLessThan(-3400);
  });
});

describe("模型请求与解析", () => {
  it("请求项按类别与取整尺寸合并，开放淋浴不请求", () => {
    const f = furniture("sofa", [2400.4, 950, 850], 0, 0, 0);
    expect(modelRequestItem(f, "living")).toEqual({ key: "sofa|2400|950|850|living", category_id: "sofa", width_mm: 2400, depth_mm: 950, height_mm: 850, room_type: "living" });
    expect(modelRequestItem({ ...furniture("shower", [900, 900, 2000], 0, 0, 0), presetId: "shower-open-1" }, null)).toBeNull();
  });

  it("合批去重，resolved 可用，unavailable 不再询问，签名过期后重新换取", async () => {
    vi.useFakeTimers();
    let now = 0;
    const fetch = vi.fn(async (items: { key: string }[]): Promise<ModelResponse> => ({ url_expires_in_seconds: 900, models: items.filter(i => i.key.startsWith("sofa")).map(i => ({ key: i.key, status: "resolved", url: "https://x/a.glb", content_hash: "h1", default_orientation_deg: 90 })) }));
    const settled = vi.fn(), resolver = new ModelResolver(fetch, settled, 250, 30000, () => now);
    const sofa = modelRequestItem(furniture("sofa", [2400, 950, 850], 0, 0, 0), null)!, rug = modelRequestItem(furniture("rug", [2000, 1400, 10], 0, 0, 0), null)!;
    expect(resolver.lookup(sofa)).toBeNull(); expect(resolver.lookup(sofa)).toBeNull(); expect(resolver.lookup(rug)).toBeNull();
    await vi.advanceTimersByTimeAsync(250);
    expect(fetch).toHaveBeenCalledTimes(1); expect(fetch.mock.calls[0][0]).toHaveLength(2); expect(settled).toHaveBeenCalledTimes(1);
    expect(resolver.lookup(sofa)).toMatchObject({ contentHash: "h1", defaultOrientationDeg: 90 });
    expect(resolver.lookup(rug)).toBeNull();
    now = 900000;
    expect(resolver.lookup(sofa)).toBeNull();
    expect(resolver.known(sofa.key)?.contentHash).toBe("h1");
    await vi.advanceTimersByTimeAsync(250);
    expect(fetch).toHaveBeenCalledTimes(2); expect(fetch.mock.calls[1][0]).toEqual([sofa]);
  });

  it("请求失败隔一段时间再重试", async () => {
    vi.useFakeTimers();
    let now = 0;
    const fetch = vi.fn(() => Promise.reject(new Error("未登录"))), resolver = new ModelResolver(fetch, () => {}, 250, 30000, () => now);
    const sofa = modelRequestItem(furniture("sofa", [2400, 950, 850], 0, 0, 0), null)!;
    resolver.lookup(sofa); await vi.advanceTimersByTimeAsync(250);
    resolver.lookup(sofa); await vi.advanceTimersByTimeAsync(250);
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 30001; resolver.lookup(sofa); await vi.advanceTimersByTimeAsync(250);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("字节缓存按内容哈希复用并限制并发", async () => {
    const pending: (() => void)[] = [];
    const download = vi.fn((url: string) => new Promise<ArrayBuffer>(resolve => pending.push(() => resolve(new ArrayBuffer(url.length)))));
    const cache = new ModelByteCache(download, 1024, 8, 2);
    const loads = ["a", "b", "c"].map(h => cache.load(h, `https://x/${h}`));
    cache.load("a", "https://x/a-new-signature");
    await tick();
    expect(download).toHaveBeenCalledTimes(2);
    pending.shift()!(); await loads[0]; await tick();
    expect(download).toHaveBeenCalledTimes(3);
    pending.splice(0).forEach(done => done()); await Promise.all(loads);
    await cache.load("a", "https://x/expired");
    expect(download).toHaveBeenCalledTimes(3);
  });
});

/** 一个三角形、带节点平移与基础色因子的最小 GLB。 */
function minimalGlb() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]), indices = new Uint16Array([0, 1, 2, 0]);
  const bin = new Uint8Array(positions.byteLength + indices.byteLength);
  bin.set(new Uint8Array(positions.buffer), 0); bin.set(new Uint8Array(indices.buffer), positions.byteLength);
  const json = JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, translation: [0, 1, 0], name: "椅子" }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.5, 0.25, 1, 1] } }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }, { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength }, { buffer: 0, byteOffset: positions.byteLength, byteLength: 6 }],
    buffers: [{ byteLength: bin.byteLength }],
  });
  const jsonBytes = new TextEncoder().encode(json), jsonLength = Math.ceil(jsonBytes.length / 4) * 4;
  const total = 12 + 8 + jsonLength + 8 + bin.byteLength, out = new Uint8Array(total), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLength, true); dv.setUint32(16, 0x4e4f534a, true); out.fill(0x20, 20, 20 + jsonLength); out.set(jsonBytes, 20);
  dv.setUint32(20 + jsonLength, bin.byteLength, true); dv.setUint32(24 + jsonLength, 0x004e4942, true); out.set(bin, 28 + jsonLength);
  return out.buffer;
}

it("解析最小 GLB：节点变换、索引三角与基础色按显示色换算", async () => {
  const group = await parseGlb(t, minimalGlb(), () => Promise.reject(new Error("无贴图"))) as Any;
  expect(group.children).toHaveLength(1);
  const mesh = group.children[0];
  expect(mesh.position.y).toBe(1);
  expect(mesh.geometry.attributes.position.count).toBe(3);
  expect(mesh.geometry.index.count).toBe(3);
  expect(mesh.geometry.attributes.normal).toBeDefined();
  expect(mesh.material.color.r).toBeCloseTo(linearToDisplay(0.5));
  expect(mesh.material.color.b).toBeCloseTo(1);
  await expect(parseGlb(t, new ArrayBuffer(24), () => Promise.reject(new Error()))).rejects.toThrow("不是 GLB");
});

it("Plan3D 拿到真实模型后替换精细模型，选中件单独着色，没有资产的家具不受影响", async () => {
  vi.useFakeTimers();
  const d = emptyDocument("models", "00000000-0000-4000-8000-000000000002", "模型替换");
  [[0, 0], [6000, 0], [6000, 5000], [0, 5000]].forEach(([x, y], i) => { d.nodes[`n${i}`] = { x, y }; d.walls[`w${i}`] = { a: `n${i}`, b: `n${(i + 1) % 4}`, thickness: 200, bottom: 0, top: 2800, structure: "partition" }; });
  d.rooms.r = { anchor: { x: 3000, y: 2500 }, name: "客厅", type: "living", floorMaterialId: "floor-tile-1", floorElevation: 0, ceilingHeight: 2800 };
  d.furniture.a = furniture("sofa", [2400, 950, 850], 1800, 2000, 0);
  d.furniture.b = furniture("bed", [1500, 2000, 900], 4000, 2500, 0);
  const loaded = new Map<string, Any>(), requests: string[] = [];
  let loading = 0;
  const templates = {
    get: (hash: string) => loaded.get(hash) ?? null,
    // 模板加载耗时 500ms，用于验证截图前的等待。
    request: (hash: string, url: string, onReady: () => void) => { if (requests.includes(url)) return; requests.push(url); loading += 1; setTimeout(() => { loading -= 1; loaded.set(hash, template(2, 0.8, 1)); onReady(); }, 500); },
    get busy() { return loading > 0; },
    dispose: vi.fn(),
  };
  const fetch = vi.fn(async (items: { key: string }[]): Promise<ModelResponse> => ({ url_expires_in_seconds: 900, models: items.map(i => i.key.startsWith("sofa") ? { key: i.key, status: "resolved", url: "https://x/sofa.glb", content_hash: "sofa-hash", default_orientation_deg: 0 } : { key: i.key, status: "unavailable" }) }));
  const scene = new Plan3D({}, 400, 600, 1), internal = scene as unknown as { entities: Map<string, { group: Any; shared?: boolean; owned?: Any[] }>; modelGroup: Any };
  scene.enableModels(fetch, templates);
  scene.update(d, "a");
  expect(internal.entities.get("a")!.group.userData.modelHash).toBeUndefined();
  let settled = false;
  void scene.modelsSettled(5000, 50).then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(300); await settle();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(600); await settle();
  expect(settled).toBe(true);
  expect(fetch.mock.calls[0][0].map((i: { key: string }) => i.key)).toEqual(["sofa|2400|950|850|living", "bed|1500|2000|900|living"]);
  expect(requests).toEqual(["https://x/sofa.glb"]);
  const sofa = internal.entities.get("a")!;
  expect(sofa.group.userData.modelHash).toBe("sofa-hash");
  expect(internal.modelGroup.children).toContain(sofa.group);
  expect(sofa.owned!.length).toBeGreaterThan(0);
  expect(internal.entities.get("b")!.group.userData.modelHash).toBeUndefined();
  // 取消选中：换回共享材质，复制的材质随旧实体释放。
  const owned = sofa.owned![0], dispose = vi.spyOn(owned, "dispose");
  scene.update(d, null);
  expect(dispose).toHaveBeenCalled();
  expect(internal.entities.get("a")!.owned).toEqual([]);
  scene.dispose();
  expect(templates.dispose).toHaveBeenCalled();
  expect(internal.modelGroup.children).toHaveLength(0);
});

it("户型编辑器的 3D 视图不加载真实家具模型，只有结果页缩略图按所选风格加载", async () => {
  // @ts-expect-error 验收工具在 Node 运行，生产小程序不注入 Node 类型。
  const { readFileSync } = await import("node:fs");
  const editor = readFileSync("miniprogram/pkg-design/plan-editor/index.ts", "utf8") as string;
  expect(editor).not.toMatch(/enableModels|resolvePlanFurnitureModels/);
  const result = readFileSync("miniprogram/pages/render-result/index.ts", "utf8") as string;
  expect(result).toMatch(/resolvePlanFurnitureModels\(\{ style_template_id: style\.id, items \}\)/);
});

it("未开启模型时 modelsSettled 立即返回", async () => {
  const scene = new Plan3D({}, 400, 600, 1);
  await expect(scene.modelsSettled(10, 1)).resolves.toBeUndefined();
  scene.dispose();
});
