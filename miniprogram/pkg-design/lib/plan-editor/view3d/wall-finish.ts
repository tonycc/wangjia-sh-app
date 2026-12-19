// 房间墙面材质：贴着墙体向房间内移出 3mm，同一材质合并为一个网格。
import { wallFinishes, type WallFinish } from "@tonycc/plan-editor";
import type { ThreeNamespace, ThreeObject } from "threejs-miniprogram";
import { wallMaterialOf, wallMaterials, type WallMaterial } from "../core/materials";
import type { Document } from "../core/model";
import { WALL_FINISH_OFFSET_MM } from "../core/navigation";
import type { Region } from "../core/projection";

const TEXTURE_SIZE = 256;

export function wallFinishMeshes(t: ThreeNamespace, d: Document, rs: Region[], target: ThreeObject) {
  if (!Object.values(d.rooms).some(room => wallMaterialOf(room))) return;
  const finishes = wallFinishes(d, rs);
  for (const material of wallMaterials) {
    const list = finishes.filter(f => f.materialId === material.id);
    if (list.length) target.add(mesh(t, d, material, list));
  }
}

function mesh(t: ThreeNamespace, d: Document, material: WallMaterial, finishes: WallFinish[]): ThreeObject {
  const positions: number[] = [], uv: number[] = [], unit = material.texture ?? { width: 1000, height: 1000 };
  for (const { roomId, start, end, inward, bottom, top } of finishes) {
    // 同一面墙会拆成多个矩形，纹理按统一的世界位置铺设才能对齐；竖直方向从房间地面起铺。
    const floor = d.rooms[roomId].floorElevation ?? 0;
    const vertex = (p: { x: number; y: number }, z: number) => {
      positions.push(p.x + inward.x * WALL_FINISH_OFFSET_MM, z, p.y + inward.y * WALL_FINISH_OFFSET_MM);
      uv.push((p.x * inward.y - p.y * inward.x) / unit.width, (z - floor) / unit.height);
    };
    vertex(start, bottom); vertex(end, bottom); vertex(end, top);
    vertex(start, bottom); vertex(end, top); vertex(start, top);
  }
  const geometry = new t.BufferGeometry();
  const attribute = (name: string, data: number[], size: number) => {
    const value = new t.BufferAttribute(new Float32Array(data), size);
    if (geometry.setAttribute) geometry.setAttribute(name, value); else geometry.addAttribute!(name, value);
  };
  attribute("position", positions, 3); attribute("uv", uv, 2); geometry.computeVertexNormals();
  const color = parseInt(material.color.slice(1), 16);
  return new t.Mesh(geometry, new t.MeshLambertMaterial({ color, side: t.DoubleSide, ...(material.texture ? { map: texture(t, material.id) } : {}) }));
}

function texture(t: ThreeNamespace, id: string) {
  const size = TEXTURE_SIZE, pixels = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) pixels.fill(shade(id, x, y), (y * size + x) * 3, (y * size + x) * 3 + 3);
  const map = new t.DataTexture(pixels, size, size, t.RGBFormat);
  map.wrapS = map.wrapT = t.RepeatWrapping;
  // 远处的细缝和细纹需要逐级缩小，否则转动视角时会闪。
  map.magFilter = t.LinearFilter; map.minFilter = t.LinearMipMapLinearFilter; map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

/** 纹理的明暗，与材质颜色相乘；周期须整除纹理尺寸，接缝处才连续。 */
function shade(id: string, x: number, y: number): number {
  const wave = (value: number, cycles: number) => Math.sin(value / TEXTURE_SIZE * 2 * Math.PI * cycles);
  if (id.startsWith("wall-tile")) return x < 3 || y < 2 ? 200 : 253;
  // 一个单元 600mm 宽，竖向分为 4 块板，木纹沿高度方向。
  if (id.startsWith("wall-wood")) return x % 64 < 1 ? 190 : Math.round(244 + 6 * wave(x + 2 * wave(y, 1), 13) + 4 * wave(x, 37));
  return Math.round(246 + 5 * wave(x, 16) + 3 * wave(y, 32) * wave(x, 8));
}
