// 极简 GLB → three 解析器：覆盖派生产物 preview_lod2 用到的子集（索引三角、POSITION/NORMAL/TEXCOORD_0、
// 基础色与基础色贴图）。编辑器预览统一用 Lambert 材质，与参数化家具同一光照，移动端开销更低。
// 环境无关：注入 three 命名空间与 loadTexture(bytes, mime)，小程序端由 model-loader 提供贴图工厂。
import type { ThreeBufferAttribute, ThreeBufferGeometry, ThreeLambertMaterial, ThreeNamespace, ThreeObject, ThreeTexture } from "threejs-miniprogram";

export type LoadTexture = (bytes: Uint8Array, mime: string) => Promise<ThreeTexture>;

type TextureRef = { index: number };
type Accessor = { bufferView: number; byteOffset?: number; componentType: number; count: number; type: keyof typeof NUM };
type BufferView = { byteLength: number; byteOffset?: number; byteStride?: number };
type Material = {
  alphaMode?: string;
  pbrMetallicRoughness?: { baseColorFactor?: number[]; baseColorTexture?: TextureRef };
};
type Primitive = { attributes: Record<string, number>; indices?: number; material?: number; mode?: number };
type Node = { children?: number[]; matrix?: number[]; mesh?: number; rotation?: number[]; scale?: number[]; translation?: number[] };
type Gltf = {
  accessors: Accessor[];
  bufferViews: BufferView[];
  images?: { bufferView: number; mimeType: string }[];
  materials?: Material[];
  meshes: { primitives: Primitive[] }[];
  nodes: Node[];
  scene?: number;
  scenes: { nodes: number[] }[];
  textures?: { source: number }[];
};

const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const NUM = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const ATTRIBUTES: Record<string, string> = { NORMAL: "normal", POSITION: "position", TEXCOORD_0: "uv" };

/** 手写 UTF-8 解码（不依赖 TextDecoder，小程序运行时更稳）。 */
export function decodeUtf8(u8: Uint8Array): string {
  let s = "", i = 0;
  while (i < u8.length) {
    const c = u8[i++];
    if (c < 0x80) s += String.fromCharCode(c);
    else if (c < 0xe0) s += String.fromCharCode(((c & 0x1f) << 6) | (u8[i++] & 0x3f));
    else if (c < 0xf0) s += String.fromCharCode(((c & 0x0f) << 12) | ((u8[i++] & 0x3f) << 6) | (u8[i++] & 0x3f));
    else {
      const cp = (((c & 0x07) << 18) | ((u8[i++] & 0x3f) << 12) | ((u8[i++] & 0x3f) << 6) | (u8[i++] & 0x3f)) - 0x10000;
      s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return s;
}

function readComponent(dv: DataView, p: number, type: number): number {
  if (type === 5126) return dv.getFloat32(p, true);
  if (type === 5125) return dv.getUint32(p, true);
  if (type === 5123) return dv.getUint16(p, true);
  if (type === 5121) return dv.getUint8(p);
  if (type === 5122) return dv.getInt16(p, true);
  return dv.getInt8(p);
}

// glTF 基础色因子是线性值；渲染器不做输出伽马，按 sRGB 显示才与参数化家具的十六进制颜色一致。
export const linearToDisplay = (c: number) => {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
};

function setAttribute(geometry: ThreeBufferGeometry, name: string, attribute: ThreeBufferAttribute) {
  if (geometry.setAttribute) geometry.setAttribute(name, attribute);
  else geometry.addAttribute?.(name, attribute);
}

export function parseGlb(t: ThreeNamespace, buffer: ArrayBuffer, loadTexture: LoadTexture): Promise<ThreeObject> {
  const dv = new DataView(buffer);
  if (dv.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) return Promise.reject(new Error("不是 GLB 模型"));
  let offset = 12, json: Gltf | null = null, binary = 0;
  while (offset + 8 <= dv.byteLength) {
    const length = dv.getUint32(offset, true), type = dv.getUint32(offset + 4, true);
    offset += 8;
    if (type === 0x4e4f534a) json = JSON.parse(decodeUtf8(new Uint8Array(buffer, offset, length))) as Gltf;
    else if (type === 0x004e4942) binary = offset;
    offset += length;
  }
  if (!json) return Promise.reject(new Error("GLB 缺少 JSON 段"));
  const g = json;

  // 按 stride/offset 逐元素读取，交错布局与紧凑布局都正确。
  const accessor = (index: number) => {
    const a = g.accessors[index], view = g.bufferViews[a.bufferView], size = NUM[a.type], bytes = COMPONENT_BYTES[a.componentType];
    const stride = view.byteStride || size * bytes, start = binary + (view.byteOffset || 0) + (a.byteOffset || 0);
    const out = a.componentType === 5125 ? new Uint32Array(a.count * size) : a.componentType === 5123 || a.componentType === 5121 ? new Uint16Array(a.count * size) : new Float32Array(a.count * size);
    for (let i = 0; i < a.count; i++) for (let c = 0; c < size; c++) out[i * size + c] = readComponent(dv, start + i * stride + c * bytes, a.componentType);
    return out;
  };

  const textures = (g.textures ?? []).map(texture => {
    const image = g.images?.[texture.source];
    if (!image) return Promise.resolve(null);
    const view = g.bufferViews[image.bufferView];
    return loadTexture(new Uint8Array(buffer, binary + (view.byteOffset || 0), view.byteLength), image.mimeType).then(tex => {
      tex.flipY = false; // glTF 约定，否则贴图上下颠倒。
      tex.wrapS = t.RepeatWrapping; tex.wrapT = t.RepeatWrapping; tex.needsUpdate = true;
      return tex;
    }, () => null); // 单张贴图失败只退回纯色，不让整件家具不可用。
  });

  return Promise.all(textures).then(loaded => {
    const materials = new Map<number, ThreeLambertMaterial>();
    const material = (index: number) => {
      const cached = materials.get(index);
      if (cached) return cached;
      const source = g.materials?.[index] ?? {}, base = source.pbrMetallicRoughness ?? {};
      const factor = base.baseColorFactor ?? [1, 1, 1, 1];
      const map = base.baseColorTexture ? loaded[base.baseColorTexture.index] : null;
      const opacity = factor[3] ?? 1, transparent = source.alphaMode === "BLEND" || opacity < 1;
      // 双面绘制兜住个别反向面，避免家具上出现缺块。
      const m = new t.MeshLambertMaterial({ side: t.DoubleSide, ...(map ? { map } : {}), ...(transparent ? { transparent: true, opacity, depthWrite: false } : {}) });
      m.color.setRGB(linearToDisplay(factor[0]), linearToDisplay(factor[1]), linearToDisplay(factor[2]));
      materials.set(index, m);
      return m;
    };
    const nodeMatrix = (n: Node) => n.matrix ? new t.Matrix4().fromArray(n.matrix) : new t.Matrix4().compose(
      new t.Vector3().fromArray(n.translation ?? [0, 0, 0]), new t.Quaternion().fromArray(n.rotation ?? [0, 0, 0, 1]), new t.Vector3().fromArray(n.scale ?? [1, 1, 1]));
    const group = new t.Group();
    const walk = (index: number, parent: ReturnType<typeof nodeMatrix>) => {
      const n = g.nodes[index], world = new t.Matrix4().multiplyMatrices(parent, nodeMatrix(n));
      if (n.mesh != null) for (const primitive of g.meshes[n.mesh].primitives) {
        if (primitive.mode != null && primitive.mode !== 4) continue; // 只画三角形。
        const geometry = new t.BufferGeometry();
        for (const [name, index] of Object.entries(primitive.attributes)) {
          const key = ATTRIBUTES[name];
          if (key) setAttribute(geometry, key, new t.BufferAttribute(accessor(index), NUM[g.accessors[index].type]));
        }
        if (primitive.indices != null) geometry.setIndex(new t.BufferAttribute(accessor(primitive.indices), 1));
        if (primitive.attributes.NORMAL == null) geometry.computeVertexNormals();
        const mesh = new t.Mesh(geometry, material(primitive.material ?? -1));
        world.decompose(mesh.position, mesh.quaternion, mesh.scale);
        group.add(mesh);
      }
      for (const child of n.children ?? []) walk(child, world);
    };
    for (const root of g.scenes[g.scene ?? 0]?.nodes ?? []) walk(root, new t.Matrix4());
    return group;
  });
}
