// 用 @tonycc/plan-editor/furniture3d 真实 3D 模型离屏渲染商品抽屉缩略图（64 款）。
// 纯 Node 零外部依赖：2× 超采样软光栅 + Z-Buffer + 柔和工作室布光，输出透明背景 PNG。
import { mkdirSync, writeFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { catalogData, furnitureStyles, isWallMounted } from "@tonycc/plan-editor";
import { createFurniture3DBuilder } from "@tonycc/plan-editor/furniture3d";
import threejsMiniprogram from "threejs-miniprogram";

const { createScopedThreejs } = threejsMiniprogram;

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(repo, "miniprogram/pkg-design/assets/goods");
const previewSheet = resolve(repo, "test-results/goods-thumbnails-sheet.png");

const WIDTH = 160;
const HEIGHT = 120;
const SS = 2;
const SW = WIDTH * SS;
const SH = HEIGHT * SS;
const MM_TO_M = 0.001;

const FALLBACK_COLORS = {
  "soft-decor": 0x9cb39e,
  "wall-art": 0x8f7355,
  "wall-mirror": 0xb9a27f,
  "wall-tv": 0x1f2326,
  "wall-shelf": 0xb08a62,
  "wall-lamp": 0xf3e3c3,
};

const t = createScopedThreejs({});

const roundSeg = (radius, segments) => Math.min(segments, radius < 0.03 ? 8 : radius < 0.12 ? 12 : 20);

function roundedBox(width, height, depth, segments, radius) {
  const n = Math.min(segments, radius > 0.04 ? 2 : 1) * 2 + 1;
  const size = [width, height, depth];
  const r = Math.min(radius, ...size.map(v => v / 2));
  const geometry = new t.BoxBufferGeometry(1, 1, 1, n, n, n);
  const position = geometry.attributes.position.array;
  const normal = geometry.attributes.normal.array;
  for (let i = 0; i < position.length; i += 3) {
    const corner = [0, 1, 2].map(k => Math.sign(position[i + k]) * Math.max(0, Math.abs(position[i + k]) - 0.5 / n));
    const len = Math.hypot(...corner) || 1;
    for (let k = 0; k < 3; k++) {
      normal[i + k] = corner[k] / len;
      position[i + k] = Math.sign(position[i + k]) * (size[k] / 2 - r) + normal[i + k] * r;
    }
  }
  return geometry;
}

function createEngine() {
  const make = (name, args) => new t[name](...args);
  const shape = build => function (...args) { return build(...args); };
  const paint = function (params) { return { ...params, transparent: !!params?.transparent }; };
  return {
    DoubleSide: t.DoubleSide,
    Box3: t.Box3,
    Vector2: t.Vector2,
    Vector3: t.Vector3,
    CatmullRomCurve3: t.CatmullRomCurve3,
    Shape: t.Shape,
    Group: t.Group,
    Mesh: t.Mesh,
    MeshStandardMaterial: paint,
    MeshPhysicalMaterial: paint,
    BoxGeometry: t.BoxBufferGeometry,
    RoundedBoxGeometry: shape((w, h, d, segments, radius) => roundedBox(w, h, d, segments, radius)),
    CylinderGeometry: shape((top, bottom, height, segments = 12, ...rest) => make("CylinderBufferGeometry", [top, bottom, height, roundSeg(Math.max(top, bottom), segments), ...rest])),
    SphereGeometry: shape((r, w, h, ...rest) => make("SphereBufferGeometry", [r, Math.min(w, r < 0.03 ? 8 : 12), Math.min(h, r < 0.03 ? 6 : 8), ...rest])),
    CircleGeometry: shape((r, segments, ...rest) => make("CircleBufferGeometry", [r, roundSeg(r, segments), ...rest])),
    TorusGeometry: shape((r, tube, radial, tubular, ...rest) => make("TorusBufferGeometry", [r, tube, Math.min(radial, 6), roundSeg(r, tubular), ...rest])),
    LatheGeometry: function (points, segments) { return make("LatheBufferGeometry", [points, Math.min(segments, 20)]); },
    TubeGeometry: function (path, tubular, r, radial, ...rest) { return make("TubeBufferGeometry", [path, Math.min(tubular, 16), r, Math.min(radial, 6), ...rest]); },
    ExtrudeGeometry: function (outline, options) {
      return make("ExtrudeBufferGeometry", [outline, { ...options, curveSegments: Math.min(options?.curveSegments ?? 6, 6), bevelSegments: Math.min(options?.bevelSegments ?? 1, 1) }]);
    },
  };
}

const buildFurniture = createFurniture3DBuilder(createEngine());

const norm3 = (x, y, z) => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};
const cross3 = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function extractTriangles(root) {
  root.updateMatrixWorld(true);
  const opaque = [];
  const transparent = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  root.traverse(o => {
    if (!o.isMesh) return;
    const { geometry, material, matrixWorld } = o;
    const pos = geometry.attributes.position;
    const nor = geometry.attributes.normal;
    if (!pos || !nor) return;

    const m = matrixWorld.elements;
    const nm = new t.Matrix3().getNormalMatrix(matrixWorld).elements;
    const base = new t.Color(material?.color ?? 0xffffff);
    const glow = new t.Color(material?.emissive ?? 0);
    const k = material?.emissiveIntensity ?? 1;
    const cr = Math.min(1, base.r * 0.96 + glow.r * k);
    const cg = Math.min(1, base.g * 0.96 + glow.g * k);
    const cb = Math.min(1, base.b * 0.96 + glow.b * k);
    const opacity = material?.transparent ? (material.opacity ?? 0.5) : 1;

    const vx = new Float32Array(pos.count);
    const vy = new Float32Array(pos.count);
    const vz = new Float32Array(pos.count);
    const nx = new Float32Array(pos.count);
    const ny = new Float32Array(pos.count);
    const nz = new Float32Array(pos.count);

    for (let i = 0; i < pos.count; i++) {
      const px = pos.array[i * 3], py = pos.array[i * 3 + 1], pz = pos.array[i * 3 + 2];
      const wx = m[0] * px + m[4] * py + m[8] * pz + m[12];
      const wy = m[1] * px + m[5] * py + m[9] * pz + m[13];
      const wz = m[2] * px + m[6] * py + m[10] * pz + m[14];
      vx[i] = wx; vy[i] = wy; vz[i] = wz;
      if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
      if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;

      const a = nor.array[i * 3], b = nor.array[i * 3 + 1], c = nor.array[i * 3 + 2];
      const d0 = nm[0] * a + nm[3] * b + nm[6] * c;
      const d1 = nm[1] * a + nm[4] * b + nm[7] * c;
      const d2 = nm[2] * a + nm[5] * b + nm[8] * c;
      const len = Math.hypot(d0, d1, d2) || 1;
      nx[i] = d0 / len; ny[i] = d1 / len; nz[i] = d2 / len;
    }

    const idx = geometry.index ? geometry.index.array : null;
    const count = idx ? idx.length : pos.count;
    const flip = matrixWorld.determinant() < 0;
    const target = opacity < 0.99 ? transparent : opaque;

    for (let i = 0; i + 2 < count; i += 3) {
      const i0 = idx ? idx[i] : i;
      const i1 = idx ? idx[i + (flip ? 2 : 1)] : i + (flip ? 2 : 1);
      const i2 = idx ? idx[i + (flip ? 1 : 2)] : i + (flip ? 1 : 2);
      target.push({
        x0: vx[i0], y0: vy[i0], z0: vz[i0], nx0: nx[i0], ny0: ny[i0], nz0: nz[i0],
        x1: vx[i1], y1: vy[i1], z1: vz[i1], nx1: nx[i1], ny1: ny[i1], nz1: nz[i1],
        x2: vx[i2], y2: vy[i2], z2: vz[i2], nx2: nx[i2], ny2: ny[i2], nz2: nz[i2],
        r: cr, g: cg, b: cb, a: opacity,
      });
    }
  });

  return { opaque, transparent, bounds: { minX, minY, minZ, maxX, maxY, maxZ } };
}

function renderModelToRGBA(spec) {
  const wallMounted = isWallMounted({ categoryId: spec.categoryId });
  const item = {
    id: spec.key,
    categoryId: spec.categoryId,
    presetId: spec.presetId,
    label: spec.label,
    position: { x: 0, y: 0, z: 0 },
    rotationY: 0,
    width: Math.max(50, spec.width) * MM_TO_M,
    depth: (wallMounted ? spec.depth : Math.max(50, spec.depth)) * MM_TO_M,
    height: Math.max(20, spec.height || 750) * MM_TO_M,
    color: FALLBACK_COLORS[spec.categoryId] ?? 0xb8b1a6,
    isWallMounted: wallMounted,
  };
  const root = buildFurniture(item, { keepWallClear: true });
  const { opaque, transparent, bounds } = extractTriangles(root);

  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const cz = (bounds.minZ + bounds.maxZ) / 2;
  const sizeX = bounds.maxX - bounds.minX;
  const sizeY = bounds.maxY - bounds.minY;
  const sizeZ = bounds.maxZ - bounds.minZ;

  // 正面在 -Z，右侧在 +X，上方在 +Y。
  let azDeg = 32;
  let elDeg = 24;
  if (spec.categoryId === "rug") {
    azDeg = 24;
    elDeg = 48;
  } else if (wallMounted || (sizeZ < 0.14 && sizeY > 0.35)) {
    azDeg = 20;
    elDeg = 14;
  }
  const az = azDeg * Math.PI / 180;
  const el = elDeg * Math.PI / 180;

  // 从原点指向相机的单位向量（用于正交投影深度与视线）
  const viewDir = norm3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
  const worldUp = [0, 1, 0];
  const rightRaw = cross3(worldUp, viewDir);
  const right = norm3(rightRaw[0], rightRaw[1], rightRaw[2]);
  const upRaw = cross3(viewDir, right);
  const up = norm3(upRaw[0], upRaw[1], upRaw[2]);

  // 工作室三点柔光（在世界坐标中固定于相机前上方）
  const keyLight = norm3(
    viewDir[0] * 0.62 - right[0] * 0.48 + up[0] * 0.62,
    viewDir[1] * 0.62 - right[1] * 0.48 + up[1] * 0.62,
    viewDir[2] * 0.62 - right[2] * 0.48 + up[2] * 0.62,
  );
  const fillLight = norm3(
    viewDir[0] * 0.55 + right[0] * 0.72 + up[0] * 0.25,
    viewDir[1] * 0.55 + right[1] * 0.72 + up[1] * 0.25,
    viewDir[2] * 0.55 + right[2] * 0.72 + up[2] * 0.25,
  );

  // 计算全部顶点在相机平面上的实际包围盒，确保 100% 完整居中不裁切
  let pMinX = Infinity, pMaxX = -Infinity, pMinY = Infinity, pMaxY = -Infinity;
  const allTris = [...opaque, ...transparent];
  for (const tri of allTris) {
    const pts = [[tri.x0, tri.y0, tri.z0], [tri.x1, tri.y1, tri.z1], [tri.x2, tri.y2, tri.z2]];
    for (const [px, py, pz] of pts) {
      const dx = px - cx, dy = py - cy, dz = pz - cz;
      const u = dx * right[0] + dy * right[1] + dz * right[2];
      const v = dx * up[0] + dy * up[1] + dz * up[2];
      if (u < pMinX) pMinX = u; if (u > pMaxX) pMaxX = u;
      if (v < pMinY) pMinY = v; if (v > pMaxY) pMaxY = v;
    }
  }
  const spanX = Math.max(pMaxX - pMinX, 1e-4);
  const spanY = Math.max(pMaxY - pMinY, 1e-4);
  const midU = (pMinX + pMaxX) / 2;
  const midV = (pMinY + pMaxY) / 2;
  const padX = SW * 0.80;
  const padY = SH * 0.78;
  const scale = Math.min(padX / spanX, padY / spanY);
  const screenCx = SW * 0.5;
  const screenCy = SH * 0.49;

  const rgba = new Float32Array(SW * SH * 4);
  const zbuf = new Float32Array(SW * SH);
  zbuf.fill(-Infinity);

  // 落地家具绘制柔和底部接触阴影
  if (!wallMounted && sizeX > 0.05 && sizeZ > 0.05) {
    const baseY = bounds.minY;
    const baseDx = 0, baseDy = baseY - cy, baseDz = 0;
    const bu = baseDx * right[0] + baseDy * right[1] + baseDz * right[2];
    const bv = baseDx * up[0] + baseDy * up[1] + baseDz * up[2];
    const scx = screenCx + (bu - midU) * scale;
    const scy = screenCy - (bv - midV) * scale + 3 * SS;
    const rx = Math.max(12 * SS, (spanX * scale) * 0.44);
    const ry = Math.max(4 * SS, Math.min(16 * SS, rx * 0.28));
    const x0 = Math.max(0, Math.floor(scx - rx));
    const x1 = Math.min(SW - 1, Math.ceil(scx + rx));
    const y0 = Math.max(0, Math.floor(scy - ry));
    const y1 = Math.min(SH - 1, Math.ceil(scy + ry));
    for (let y = y0; y <= y1; y++) {
      const ny = (y - scy) / ry;
      for (let x = x0; x <= x1; x++) {
        const nx = (x - scx) / rx;
        const d2 = nx * nx + ny * ny;
        if (d2 >= 1) continue;
        const falloff = (1 - d2);
        const alpha = falloff * falloff * 0.14;
        const idx = (y * SW + x) * 4;
        rgba[idx] = 0.18;
        rgba[idx + 1] = 0.20;
        rgba[idx + 2] = 0.22;
        rgba[idx + 3] = alpha;
      }
    }
  }

  function project(x, y, z) {
    const dx = x - cx, dy = y - cy, dz = z - cz;
    const u = dx * right[0] + dy * right[1] + dz * right[2];
    const v = dx * up[0] + dy * up[1] + dz * up[2];
    const depth = dx * viewDir[0] + dy * viewDir[1] + dz * viewDir[2];
    return [screenCx + (u - midU) * scale, screenCy - (v - midV) * scale, depth];
  }

  function shade(nx, ny, nz, r, g, b) {
    let f = 1;
    if (nx * viewDir[0] + ny * viewDir[1] + nz * viewDir[2] < 0) f = -1;
    const fnx = nx * f, fny = ny * f, fnz = nz * f;
    const hemi = 0.42 + 0.16 * (fny * 0.5 + 0.5);
    const diffKey = Math.max(0, fnx * keyLight[0] + fny * keyLight[1] + fnz * keyLight[2]) * 0.54;
    const diffFill = Math.max(0, fnx * fillLight[0] + fny * fillLight[1] + fnz * fillLight[2]) * 0.20;
    const light = hemi + diffKey + diffFill;
    return [
      Math.min(1, r * light),
      Math.min(1, g * light),
      Math.min(1, b * light),
    ];
  }

  function rasterize(tri, blend) {
    const [sx0, sy0, sz0] = project(tri.x0, tri.y0, tri.z0);
    const [sx1, sy1, sz1] = project(tri.x1, tri.y1, tri.z1);
    const [sx2, sy2, sz2] = project(tri.x2, tri.y2, tri.z2);

    const area = (sx1 - sx0) * (sy2 - sy0) - (sx2 - sx0) * (sy1 - sy0);
    if (Math.abs(area) < 1e-4) return;
    const invArea = 1 / area;

    const minX = Math.max(0, Math.floor(Math.min(sx0, sx1, sx2)));
    const maxX = Math.min(SW - 1, Math.ceil(Math.max(sx0, sx1, sx2)));
    const minY = Math.max(0, Math.floor(Math.min(sy0, sy1, sy2)));
    const maxY = Math.min(SH - 1, Math.ceil(Math.max(sy0, sy1, sy2)));

    const c0 = shade(tri.nx0, tri.ny0, tri.nz0, tri.r, tri.g, tri.b);
    const c1 = shade(tri.nx1, tri.ny1, tri.nz1, tri.r, tri.g, tri.b);
    const c2 = shade(tri.nx2, tri.ny2, tri.nz2, tri.r, tri.g, tri.b);

    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const w0 = ((sx1 - px) * (sy2 - py) - (sx2 - px) * (sy1 - py)) * invArea;
        const w1 = ((sx2 - px) * (sy0 - py) - (sx0 - px) * (sy2 - py)) * invArea;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;

        const z = w0 * sz0 + w1 * sz1 + w2 * sz2;
        const pIdx = y * SW + x;
        if (z <= zbuf[pIdx]) continue;

        const r = w0 * c0[0] + w1 * c1[0] + w2 * c2[0];
        const g = w0 * c0[1] + w1 * c1[1] + w2 * c2[1];
        const b = w0 * c0[2] + w1 * c1[2] + w2 * c2[2];
        const idx = pIdx * 4;

        if (!blend) {
          zbuf[pIdx] = z;
          rgba[idx] = r;
          rgba[idx + 1] = g;
          rgba[idx + 2] = b;
          rgba[idx + 3] = 1;
        } else {
          const sa = tri.a;
          const da = rgba[idx + 3];
          const outA = sa + da * (1 - sa);
          if (outA > 1e-4) {
            rgba[idx] = (r * sa + rgba[idx] * da * (1 - sa)) / outA;
            rgba[idx + 1] = (g * sa + rgba[idx + 1] * da * (1 - sa)) / outA;
            rgba[idx + 2] = (b * sa + rgba[idx + 2] * da * (1 - sa)) / outA;
            rgba[idx + 3] = outA;
          }
        }
      }
    }
  }

  for (const tri of opaque) rasterize(tri, false);
  if (transparent.length) {
    transparent.sort((a, b) => {
      const za = ((a.x0 + a.x1 + a.x2) / 3 - cx) * viewDir[0] + ((a.y0 + a.y1 + a.y2) / 3 - cy) * viewDir[1] + ((a.z0 + a.z1 + a.z2) / 3 - cz) * viewDir[2];
      const zb = ((b.x0 + b.x1 + b.x2) / 3 - cx) * viewDir[0] + ((b.y0 + b.y1 + b.y2) / 3 - cy) * viewDir[1] + ((b.z0 + b.z1 + b.z2) / 3 - cz) * viewDir[2];
      return za - zb;
    });
    for (const tri of transparent) rasterize(tri, true);
  }

  // 2×2 超采样降采样（预乘 alpha 正确混合，避免黑边）
  const out = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      let pr = 0, pg = 0, pb = 0, pa = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const idx = ((y * SS + sy) * SW + (x * SS + sx)) * 4;
          const a = rgba[idx + 3];
          pr += rgba[idx] * a;
          pg += rgba[idx + 1] * a;
          pb += rgba[idx + 2] * a;
          pa += a;
        }
      }
      const avgA = pa / (SS * SS);
      const oIdx = (y * WIDTH + x) * 4;
      if (avgA > 1e-4) {
        out[oIdx] = Math.round(Math.min(1, pr / pa) * 255);
        out[oIdx + 1] = Math.round(Math.min(1, pg / pa) * 255);
        out[oIdx + 2] = Math.round(Math.min(1, pb / pa) * 255);
        out[oIdx + 3] = Math.round(Math.min(1, avgA) * 255);
      }
    }
  }
  return out;
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, "ascii");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}
function encodePNG(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 1; // Sub filter for better compression on flat-shaded renders
    for (let i = 0; i < stride; i++) {
      const cur = rgba[y * stride + i];
      const left = i >= 4 ? rgba[y * stride + i - 4] : 0;
      raw[rowStart + 1 + i] = (cur - left) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function quantizeRGBA(rgba, maxColors = 256) {
  const pixelCount = rgba.length / 4;
  // 统计非完全透明像素的唯一 RGBA 颜色及出现次数
  const counts = new Map();
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0) continue;
    const key = ((rgba[i] << 24) | (rgba[i + 1] << 16) | (rgba[i + 2] << 8) | a) >>> 0;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const palette = [[0, 0, 0, 0]]; // 索引 0 固定为全透明背景
  const entries = [];
  for (const [key, count] of counts) {
    entries.push([
      (key >>> 24) & 0xff,
      (key >>> 16) & 0xff,
      (key >>> 8) & 0xff,
      key & 0xff,
      count,
    ]);
  }
  const limit = maxColors - 1;
  if (entries.length <= limit) {
    for (const [r, g, b, a] of entries) palette.push([r, g, b, a]);
  } else {
    // 4D RGBA 中位切分（Alpha 权重 ×2，保护抗锯齿边缘与底部柔和阴影）
    const makeBox = list => {
      let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0, aMin = 255, aMax = 0;
      let total = 0;
      for (const p of list) {
        if (p[0] < rMin) rMin = p[0]; if (p[0] > rMax) rMax = p[0];
        if (p[1] < gMin) gMin = p[1]; if (p[1] > gMax) gMax = p[1];
        if (p[2] < bMin) bMin = p[2]; if (p[2] > bMax) bMax = p[2];
        if (p[3] < aMin) aMin = p[3]; if (p[3] > aMax) aMax = p[3];
        total += p[4];
      }
      const ranges = [rMax - rMin, gMax - gMin, bMax - bMin, (aMax - aMin) * 2];
      let ch = 0;
      for (let k = 1; k < 4; k++) if (ranges[k] > ranges[ch]) ch = k;
      return { list, total, ch, score: ranges[ch] * Math.sqrt(total) };
    };
    const boxes = [makeBox(entries)];
    while (boxes.length < limit) {
      let bestIdx = -1, bestScore = 0;
      for (let i = 0; i < boxes.length; i++) {
        if (boxes[i].list.length > 1 && boxes[i].score > bestScore) {
          bestScore = boxes[i].score;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) break;
      const box = boxes.splice(bestIdx, 1)[0];
      const ch = box.ch;
      box.list.sort((x, y) => x[ch] - y[ch]);
      let acc = 0, split = 1;
      const half = box.total / 2;
      for (let i = 0; i < box.list.length - 1; i++) {
        acc += box.list[i][4];
        split = i + 1;
        if (acc >= half) break;
      }
      boxes.push(makeBox(box.list.slice(0, split)), makeBox(box.list.slice(split)));
    }
    for (const box of boxes) {
      let sr = 0, sg = 0, sb = 0, sa = 0, w = 0;
      for (const [r, g, b, a, c] of box.list) {
        sr += r * c; sg += g * c; sb += b * c; sa += a * c; w += c;
      }
      palette.push([Math.round(sr / w), Math.round(sg / w), Math.round(sb / w), Math.round(sa / w)]);
    }
  }
  // 将半透明色排在前面，以便裁剪 tRNS 尾部连续的 255
  const opaquePart = [];
  const alphaPart = [];
  for (let i = 1; i < palette.length; i++) {
    if (palette[i][3] < 255) alphaPart.push(palette[i]);
    else opaquePart.push(palette[i]);
  }
  const ordered = [[0, 0, 0, 0], ...alphaPart, ...opaquePart];
  const indices = new Uint8Array(pixelCount);
  const quantized = new Uint8Array(rgba.length);
  const cache = new Map();
  for (let p = 0; p < pixelCount; p++) {
    const o = p * 4;
    const a = rgba[o + 3];
    if (a === 0) {
      indices[p] = 0;
      continue;
    }
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
    const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    let best = cache.get(key);
    if (best === undefined) {
      best = 1;
      let bestDist = Infinity;
      for (let i = 1; i < ordered.length; i++) {
        const c = ordered[i];
        const dr = r - c[0], dg = g - c[1], db = b - c[2], da = a - c[3];
        const d = dr * dr + dg * dg + db * db + 4 * da * da;
        if (d < bestDist) { bestDist = d; best = i; if (d === 0) break; }
      }
      cache.set(key, best);
    }
    indices[p] = best;
    const chosen = ordered[best];
    quantized[o] = chosen[0];
    quantized[o + 1] = chosen[1];
    quantized[o + 2] = chosen[2];
    quantized[o + 3] = chosen[3];
  }
  return { palette: ordered, indices, quantized };
}

function encodeIndexedPNG(width, height, rgba) {
  const { palette, indices, quantized } = quantizeRGBA(rgba, 256);
  // 索引图对比 Filter=0 (None) 与 Filter=1 (Sub) 取更小压缩体积
  const rawNone = Buffer.alloc((width + 1) * height);
  const rawSub = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width + 1);
    const srcStart = y * width;
    rawNone[rowStart] = 0;
    rawSub[rowStart] = 1;
    for (let x = 0; x < width; x++) {
      const cur = indices[srcStart + x];
      const left = x > 0 ? indices[srcStart + x - 1] : 0;
      rawNone[rowStart + 1 + x] = cur;
      rawSub[rowStart + 1 + x] = (cur - left) & 0xff;
    }
  }
  const idatNone = deflateSync(rawNone, { level: 9 });
  const idatSub = deflateSync(rawSub, { level: 9 });
  const idat = idatNone.length <= idatSub.length ? idatNone : idatSub;

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // Indexed-color (PLTE + tRNS)

  const plte = Buffer.alloc(palette.length * 3);
  for (let i = 0; i < palette.length; i++) {
    plte[i * 3] = palette[i][0];
    plte[i * 3 + 1] = palette[i][1];
    plte[i * 3 + 2] = palette[i][2];
  }

  let trnsLen = palette.length;
  while (trnsLen > 0 && palette[trnsLen - 1][3] === 255) trnsLen--;
  const chunks = [
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("PLTE", plte),
  ];
  if (trnsLen > 0) {
    const trns = Buffer.alloc(trnsLen);
    for (let i = 0; i < trnsLen; i++) trns[i] = palette[i][3];
    chunks.push(pngChunk("tRNS", trns));
  }
  chunks.push(pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0)));
  return { png: Buffer.concat(chunks), quantized };
}

const specs = [
  ...Object.entries(catalogData.categories).map(([categoryId, meta]) => {
    const [width, depth, height] = meta.sizes[0];
    return { key: categoryId, categoryId, presetId: `${categoryId}-1`, label: meta.label, width, depth, height };
  }),
  ...furnitureStyles.map(s => ({
    key: `style-${s.key}`,
    categoryId: s.categoryId,
    presetId: `style:${s.key}`,
    label: s.label,
    width: s.width,
    depth: s.depth,
    height: s.height,
  })),
];

mkdirSync(outDir, { recursive: true });
mkdirSync(dirname(previewSheet), { recursive: true });

const cols = 8;
const rows = Math.ceil(specs.length / cols);
const sheetW = cols * WIDTH;
const sheetH = rows * HEIGHT;
const sheet = new Uint8Array(sheetW * sheetH * 4);
for (let i = 0; i < sheet.length; i += 4) {
  sheet[i] = 246; sheet[i + 1] = 246; sheet[i + 2] = 247; sheet[i + 3] = 255;
}

let totalBytes = 0;
specs.forEach((spec, idx) => {
  const rgba = renderModelToRGBA(spec);
  const { png, quantized } = encodeIndexedPNG(WIDTH, HEIGHT, rgba);
  const filePath = resolve(outDir, `${spec.key}.png`);
  writeFileSync(filePath, png);
  totalBytes += statSync(filePath).size;

  const col = idx % cols;
  const row = Math.floor(idx / cols);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const sIdx = (y * WIDTH + x) * 4;
      const a = quantized[sIdx + 3] / 255;
      const dIdx = ((row * HEIGHT + y) * sheetW + (col * WIDTH + x)) * 4;
      sheet[dIdx] = Math.round(quantized[sIdx] * a + sheet[dIdx] * (1 - a));
      sheet[dIdx + 1] = Math.round(quantized[sIdx + 1] * a + sheet[dIdx + 1] * (1 - a));
      sheet[dIdx + 2] = Math.round(quantized[sIdx + 2] * a + sheet[dIdx + 2] * (1 - a));
      sheet[dIdx + 3] = 255;
    }
  }
});

writeFileSync(previewSheet, encodePNG(sheetW, sheetH, sheet));
console.log(`已生成 ${specs.length} 张 3D 家具商品缩略图（8-bit 索引透明 PNG），总计 ${(totalBytes / 1024).toFixed(1)} KB（平均 ${(totalBytes / specs.length / 1024).toFixed(1)} KB/张）`);
