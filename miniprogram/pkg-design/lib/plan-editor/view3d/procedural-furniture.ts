// 精细家具：建模代码与管理端共用（@tonycc/plan-editor/furniture3d），这里适配 r108，
// 并把每件家具的部件合并成一两个网格；单位由米换成毫米。
import { furnitureStyle, isWallMounted, wallFinishes, type WallFinish } from "@tonycc/plan-editor";
import { createFurniture3DBuilder, needsWallClear, type Furniture3DBuilder, type Furniture3DItem, type FurnitureEngine } from "@tonycc/plan-editor/furniture3d";
import type { ThreeBufferAttribute, ThreeNamespace, ThreeObject } from "threejs-miniprogram";
import { contains } from "../core/geometry";
import type { Document, Furniture } from "../core/model";
import { WALL_FINISH_OFFSET_MM, type LocalBox } from "../core/navigation";
import type { Region } from "../core/projection";
import { isOpenShower } from "../core/shower";

const MM_TO_M = 0.001;
// 顶点索引用 16 位，超出时退回方块。
const MAX_VERTICES = 65535;
// 场景灯光在朝上的面上约为 1.2 倍亮度，预先压低颜色，浅色家具才不会发白。
const EXPOSURE = 0.84;
/** 没有参考模型的品类的主色，与管理端一致；其余品类的颜色由模型决定。 */
const COLORS: Readonly<Record<string, number>> = {
  "soft-decor": 0x9cb39e, "wall-art": 0x8f7355, "wall-mirror": 0xb9a27f, "wall-tv": 0x1f2326, "wall-shelf": 0xb08a62, "wall-lamp": 0xf3e3c3,
};

interface Attribute { array: ArrayLike<number>; count: number }
interface Geometry { attributes: { position: Attribute; normal: Attribute }; index: Attribute | null }
interface Matrix { elements: number[]; determinant(): number }
interface Matrix3 { elements: number[]; getNormalMatrix(m: Matrix): Matrix3 }
interface Color { r: number; g: number; b: number }
type Constructor<T = unknown> = new (...args: never[]) => T;
/** r108 中本模块用到、公共类型声明未包含的部分。 */
type Engine108 = Record<string, Constructor> & {
  DoubleSide: number;
  VertexColors: number;
  Color: new (value: number | string) => Color;
  Matrix3: new () => Matrix3;
  BoxBufferGeometry: new (...args: number[]) => Geometry;
  BufferAttribute: new (array: ArrayLike<number>, itemSize: number, normalized?: boolean) => ThreeBufferAttribute;
};
interface Paint { color?: number | string; emissive?: number | string; emissiveIntensity?: number; opacity?: number; transparent: boolean }

/** 手机屏幕上看不出的分段一律降低：细小圆柱 8 段，大件最多 20 段；球面多为单位球缩放成的叶片、靠垫，另行限制。 */
const round = (radius: number, segments: number) => Math.min(segments, radius < 0.03 ? 8 : radius < 0.12 ? 12 : 20);

/** 圆角盒：每面 3×3（大圆角 5×5），中间一格保持平直。 */
function roundedBox(t: Engine108, width: number, height: number, depth: number, segments: number, radius: number): Geometry {
  const n = Math.min(segments, radius > 0.04 ? 2 : 1) * 2 + 1, size = [width, height, depth], r = Math.min(radius, ...size.map(v => v / 2));
  const geometry = new t.BoxBufferGeometry(1, 1, 1, n, n, n);
  const position = geometry.attributes.position.array as Float32Array, normal = geometry.attributes.normal.array as Float32Array;
  for (let i = 0; i < position.length; i += 3) {
    const corner = [0, 1, 2].map(k => Math.sign(position[i + k]) * Math.max(0, Math.abs(position[i + k]) - 0.5 / n));
    const length = Math.hypot(...corner) || 1;
    for (let k = 0; k < 3; k++) {
      normal[i + k] = corner[k] / length;
      position[i + k] = Math.sign(position[i + k]) * (size[k] / 2 - r) + normal[i + k] * r;
    }
  }
  return geometry;
}

function engineOf(t: Engine108): FurnitureEngine<never> {
  const make = (name: string, args: unknown[]) => new (t[name] as new (...args: unknown[]) => unknown)(...args);
  // 普通函数可被 new 调用，返回对象即为构造结果。
  const shape = (build: (...args: number[]) => unknown) => function (...args: number[]) { return build(...args); };
  const paint = function (params: Record<string, unknown>) { return { ...params, transparent: !!params.transparent }; };
  return {
    DoubleSide: t.DoubleSide,
    Box3: t.Box3, Vector2: t.Vector2, Vector3: t.Vector3, CatmullRomCurve3: t.CatmullRomCurve3, Shape: t.Shape, Group: t.Group, Mesh: t.Mesh,
    MeshStandardMaterial: paint, MeshPhysicalMaterial: paint,
    BoxGeometry: t.BoxBufferGeometry,
    RoundedBoxGeometry: shape((w, h, d, segments, radius) => roundedBox(t, w, h, d, segments, radius)),
    CylinderGeometry: shape((top, bottom, height, segments = 12, ...rest) => make("CylinderBufferGeometry", [top, bottom, height, round(Math.max(top, bottom), segments), ...rest])),
    SphereGeometry: shape((r, w, h, ...rest) => make("SphereBufferGeometry", [r, Math.min(w, r < 0.03 ? 8 : 12), Math.min(h, r < 0.03 ? 6 : 8), ...rest])),
    CircleGeometry: shape((r, segments, ...rest) => make("CircleBufferGeometry", [r, round(r, segments), ...rest])),
    TorusGeometry: shape((r, tube, radial, tubular, ...rest) => make("TorusBufferGeometry", [r, tube, Math.min(radial, 6), round(r, tubular), ...rest])),
    LatheGeometry: function (points: unknown, segments: number) { return make("LatheBufferGeometry", [points, Math.min(segments, 20)]); },
    TubeGeometry: function (path: unknown, tubular: number, r: number, radial: number, ...rest: unknown[]) { return make("TubeBufferGeometry", [path, Math.min(tubular, 16), r, Math.min(radial, 6), ...rest]); },
    ExtrudeGeometry: function (outline: unknown, options: Record<string, number>) {
      return make("ExtrudeBufferGeometry", [outline, { ...options, curveSegments: Math.min(options.curveSegments ?? 6, 6), bevelSegments: Math.min(options.bevelSegments ?? 1, 1) }]);
    },
  } as unknown as FurnitureEngine<never>;
}

/** 颜色写入顶点，不透明部件合成一个网格；透明部件按透明度另成网格。 */
function merge(t: ThreeNamespace, source: ThreeObject): ThreeObject {
  const engine = t as unknown as Engine108, groups = new Map<number, { geometry: Geometry; matrix: Matrix; paint: Paint }[]>();
  source.updateMatrixWorld(true);
  source.traverse(o => {
    if (!o.isMesh) return;
    const { geometry, material, matrixWorld } = o as unknown as { geometry: Geometry; material: Paint; matrixWorld: Matrix };
    const opacity = material.transparent ? material.opacity ?? 1 : 1, list = groups.get(opacity) ?? [];
    list.push({ geometry, matrix: matrixWorld, paint: material }); groups.set(opacity, list);
  });
  if (!groups.size) throw new Error("模型没有部件");
  const merged = new t.Group();
  for (const [opacity, parts] of groups) {
    const total = parts.reduce((n, p) => n + p.geometry.attributes.position.count, 0);
    if (total > MAX_VERTICES) throw new Error(`顶点过多：${total}`);
    const positions = new Float32Array(total * 3), normals = new Int8Array(total * 4), colors = new Uint8Array(total * 4), indices: number[] = [];
    let offset = 0;
    for (const { geometry, matrix, paint } of parts) {
      const { position, normal } = geometry.attributes, m = matrix.elements, n = new engine.Matrix3().getNormalMatrix(matrix).elements;
      // 发光部件很小，直接提亮颜色，不为它们单独增加材质。
      const base = new engine.Color(paint.color ?? 0xffffff), glow = new engine.Color(paint.emissive ?? 0), k = paint.emissiveIntensity ?? 1;
      const rgb = [base.r * EXPOSURE + glow.r * k, base.g * EXPOSURE + glow.g * k, base.b * EXPOSURE + glow.b * k].map(v => Math.round(Math.min(1, v) * 255));
      for (let i = 0; i < position.count; i++) {
        const [x, y, z] = [position.array[i * 3], position.array[i * 3 + 1], position.array[i * 3 + 2]];
        const [a, b, c] = [normal.array[i * 3], normal.array[i * 3 + 1], normal.array[i * 3 + 2]];
        const direction = [0, 1, 2].map(r => n[r] * a + n[r + 3] * b + n[r + 6] * c), length = Math.hypot(...direction) || 1;
        for (let r = 0; r < 3; r++) {
          const value = (m[r] * x + m[r + 4] * y + m[r + 8] * z + m[r + 12]) / MM_TO_M;
          if (!Number.isFinite(value)) throw new Error("模型坐标无效");
          positions[(offset + i) * 3 + r] = value;
          normals[(offset + i) * 4 + r] = Math.round(direction[r] / length * 127);
          colors[(offset + i) * 4 + r] = rgb[r];
        }
      }
      const count = geometry.index?.count ?? position.count, at = (i: number) => offset + (geometry.index ? geometry.index.array[i] : i);
      const flip = matrix.determinant() < 0;
      for (let i = 0; i + 2 < count; i += 3) indices.push(at(i), at(i + (flip ? 2 : 1)), at(i + (flip ? 1 : 2)));
      offset += position.count;
    }
    const geometry = new t.BufferGeometry();
    const attribute = (name: string, array: ArrayLike<number>, size: number, normalized = false) => {
      const value = new engine.BufferAttribute(array, size, normalized);
      if (geometry.setAttribute) geometry.setAttribute(name, value); else geometry.addAttribute!(name, value);
    };
    attribute("position", positions, 3); attribute("normal", normals, 4, true); attribute("color", colors, 4, true);
    geometry.setIndex(new engine.BufferAttribute(new Uint16Array(indices), 1));
    const transparent = opacity < 1;
    const material = new t.MeshLambertMaterial({ side: t.DoubleSide, vertexColors: engine.VertexColors, opacity, transparent, depthWrite: !transparent });
    merged.add(new t.Mesh(geometry, material));
  }
  return merged;
}

/** 高出家具本体的部件逐个记录范围，供点选；部件之间露出的墙面仍可点选。 */
function partsAbove(t: ThreeNamespace, source: ThreeObject, height: number): LocalBox[] {
  const boxes: LocalBox[] = [];
  source.updateMatrixWorld(true);
  source.traverse(o => {
    if (!o.isMesh) return;
    const { min, max } = new t.Box3().setFromObject(o);
    // 场景中正面为 -z，点选坐标中正面为正。
    if (max.y > height + 0.02) boxes.push({ min: [min.x / MM_TO_M, min.y / MM_TO_M, -max.z / MM_TO_M], max: [max.x / MM_TO_M, max.y / MM_TO_M, -min.z / MM_TO_M] });
  });
  return boxes;
}

export interface FurnitureModel { template: ThreeObject; key: string; parts: LocalBox[] }
interface Entry extends Omit<FurnitureModel, "template"> { template: ThreeObject | null }

/** 按家具缓存合并后的模型；移动、旋转不重建，建模失败的家具不返回。 */
export class ProceduralFurniture {
  private build: Furniture3DBuilder;
  private entries = new Map<string, Entry>();
  constructor(private t: ThreeNamespace) { this.build = createFurniture3DBuilder(engineOf(t as unknown as Engine108)); }

  update(d: Document, rs: Region[], finishes: WallFinish[] = wallFinishes(d, rs), skip: ReadonlySet<string> = new Set()): Map<string, FurnitureModel> {
    const items = Object.entries(d.furniture).map(([id, f]) => itemOf(id, f, rs)), scene = { ...surroundings(d, finishes), furniture: items };
    const result = new Map<string, FurnitureModel>();
    for (const [id, entry] of this.entries) if (!d.furniture[id] || skip.has(id)) { this.release(entry); this.entries.delete(id); }
    for (const item of items) {
      // 开放淋浴区没有玻璃隔断，沿用地面示意。
      if (skip.has(item.id) || isOpenShower(d.furniture[item.id])) continue;
      const keepWallClear = needsWallClear(item, scene), key = JSON.stringify({ ...item, position: null, rotationY: null, keepWallClear });
      let entry = this.entries.get(item.id);
      if (entry?.key !== key) {
        if (entry) this.release(entry);
        entry = { key, ...this.create(item, keepWallClear) };
        this.entries.set(item.id, entry);
      }
      if (entry.template) result.set(item.id, { key, template: entry.template, parts: entry.parts });
    }
    return result;
  }
  dispose() { for (const entry of this.entries.values()) this.release(entry); this.entries.clear(); }

  private create(item: Furniture3DItem, keepWallClear: boolean): Omit<Entry, "key"> {
    try {
      const source = this.build(item, { keepWallClear }) as unknown as ThreeObject;
      return { template: merge(this.t, source), parts: partsAbove(this.t, source, item.height) };
    } catch (error) {
      console.warn(`[家具模型] ${item.categoryId} 建模失败，改用方块：`, error instanceof Error ? error.message : error);
      return { template: null, parts: [] };
    }
  }
  private release(entry: Entry) {
    entry.template?.traverse(o => { o.geometry?.dispose(); if (o.material && !Array.isArray(o.material)) o.material.dispose(); });
  }
}

/** 摆放共享模板；文档 y 向北，场景中北为 -z，家具背面在局部 +z。 */
export function placeFurniture(model: FurnitureModel, f: Furniture, elevation: number): ThreeObject {
  const placed = model.template.clone();
  placed.rotation.y = f.rotation * Math.PI / 180;
  placed.position.set(f.x, elevation, -f.y);
  return placed;
}

const toScene = (x: number, y: number, z: number) => ({ x: x * MM_TO_M, y: z * MM_TO_M, z: -y * MM_TO_M });

function itemOf(id: string, f: Furniture, rs: Region[]): Furniture3DItem {
  const wallMounted = isWallMounted(f), floor = rs.find(r => contains(r.polygon, f))?.room.floorElevation ?? 0;
  return {
    id, categoryId: f.categoryId, presetId: f.presetId, label: furnitureStyle(f)?.label ?? f.categoryId,
    position: toScene(f.x, f.y, floor + (f.elevation ?? 0)), rotationY: f.rotation * Math.PI / 180,
    width: Math.max(50, f.width) * MM_TO_M, depth: (wallMounted ? f.depth : Math.max(50, f.depth)) * MM_TO_M, height: Math.max(20, f.height || 750) * MM_TO_M,
    color: COLORS[f.categoryId] ?? 0xb8b1a6, isWallMounted: wallMounted,
  };
}

/** 墙面与门窗的位置，用来判断吊柜、烟机、镜子和电视能否挂上墙。 */
function surroundings(d: Document, finishes: WallFinish[]) {
  const wallFaces = finishes.map(({ start, end, inward, bottom, top }) => {
    const corner = (p: { x: number; y: number }, z: number) => toScene(p.x + inward.x * WALL_FINISH_OFFSET_MM, p.y + inward.y * WALL_FINISH_OFFSET_MM, z);
    return { corners: [corner(end, bottom), corner(start, bottom), corner(start, top), corner(end, top)], normal: { x: inward.x, y: 0, z: -inward.y } };
  });
  const openings = Object.values(d.openings).flatMap(o => {
    const wall = d.walls[o.wallId], a = wall && d.nodes[wall.a], b = wall && d.nodes[wall.b];
    if (!a || !b || wall.structure === "virtual") return [];
    const length = Math.hypot(b.x - a.x, b.y - a.y), bottom = Math.max(wall.bottom, wall.bottom + o.sill), top = Math.min(wall.top, wall.bottom + o.head);
    if (length <= 0 || o.width <= 0 || top <= bottom) return [];
    const ratio = o.offset / length;
    return [{ center: toScene(a.x + (b.x - a.x) * ratio, a.y + (b.y - a.y) * ratio, (bottom + top) / 2), width: o.width * MM_TO_M }];
  });
  return { wallFaces, openings };
}
