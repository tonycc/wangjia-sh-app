import { describe, expect, it, vi } from "vitest";
import { createScopedThreejs } from "threejs-miniprogram";
import type { ThreeStandardMaterial } from "threejs-miniprogram";
import type { StructureSnapshot } from "../miniprogram/services/api";
import { createFloorMaterial, NEUTRAL_FLOOR_COLOR } from "../miniprogram/pkg-design/lib/floorplan/floor-material";
import { buildStructureModelGroup, toThreeSceneData } from "../miniprogram/pkg-design/lib/floorplan/three-scene";

const THREE = createScopedThreejs({} as WechatMiniprogram.Canvas);
const rectangle = (x: number, y: number) => {
  const points = [{ x, y }, { x: x + 4000, y }, { x: x + 4000, y: y + 5000 }, { x, y: y + 5000 }];
  return { curves: points.map((p0, index) => ({ p0, p1: points[(index + 1) % 4] })) };
};
const snapshot = { rooms: [
  { roomId: "living", name: "客餐厅", roomType: "客餐厅", roomContour: rectangle(-3000, -2000) },
  { roomId: "bedroom", name: "主卧", roomType: "主卧", roomContour: rectangle(1000, -2000) },
  { roomId: "kitchen", name: "用户改名空间", roomType: "厨房", roomContour: rectangle(-3000, 3000) },
  { roomId: "bathroom", name: "卫生间", room_type_code: "bathroom", roomContour: rectangle(1000, 3000) },
], walls: [], openings: [], element_mesh_summary: [] } as unknown as StructureSnapshot;

describe("3D 地板和瓷砖铺装", () => {
  it("按原始用途选择铺装，房间改名不影响类型，底色保持用户确认值", () => {
    const scene = toThreeSceneData(snapshot)!;
    expect(scene.floors.map(floor => [floor.roomId, floor.pattern])).toEqual([
      ["living", "wood"], ["bedroom", "wood"], ["kitchen", "tile"], ["bathroom", "tile"],
    ]);
    expect(scene.floors.every(floor => floor.color === NEUTRAL_FLOOR_COLOR)).toBe(true);
    expect(NEUTRAL_FLOOR_COLOR).toBe(0xc1c1bd);
  });

  it("木地板和瓷砖各用自己的贴图、反光与缓存，资源只释放一次", () => {
    const texture = new THREE.CanvasTexture({ width: 512, height: 512 });
    const tileTexture = new THREE.CanvasTexture({ width: 1024, height: 1024 });
    const result = buildStructureModelGroup(THREE, toThreeSceneData(snapshot)!, {
      floorTexture: texture, floorTileTexture: tileTexture,
    });
    const floors = result.modelGroup.children!.filter(child => child.isMesh && child.userData.roomId);
    const materials = floors.map(child => child.material as ThreeStandardMaterial);
    expect(materials[0]).toBe(materials[1]);
    expect(materials[2]).toBe(materials[3]);
    expect(materials[0]).not.toBe(materials[2]);
    expect(materials[0].map).toBe(texture);
    expect(materials[2].map).toBe(tileTexture);
    expect(materials[2].roughness).toBeLessThan(materials[0].roughness);
    expect(materials[0].defines.FLOOR_TILE).not.toBe(materials[2].defines.FLOOR_TILE);
    expect(materials[0].color).toEqual(materials[2].color);
    const woodDispose = vi.spyOn(materials[0], "dispose"), tileDispose = vi.spyOn(materials[2], "dispose");
    result.materials.forEach(material => material.dispose());
    expect(woodDispose).toHaveBeenCalledOnce();
    expect(tileDispose).toHaveBeenCalledOnce();
  });

  it("瓷砖贴图缺失时使用底材，不回退为木纹", () => {
    const texture = new THREE.CanvasTexture({ width: 1024, height: 1024 });
    const result = buildStructureModelGroup(THREE, toThreeSceneData(snapshot)!, { floorTexture: texture });
    const tile = result.modelGroup.children!.find(child => child.userData.roomId === "kitchen")!;
    expect((tile.material as ThreeStandardMaterial).map).toBeNull();
  });

  it("全屋和单空间缩放、居中不同，同一地板顶点仍对应同一铺装毫米坐标", () => {
    const coordinates = [undefined, "living"].map(focus => {
      const scene = toThreeSceneData(snapshot, focus)!;
      const result = buildStructureModelGroup(THREE, scene);
      const mesh = result.modelGroup.children!.find(child => child.userData.roomId === "living")!;
      const material = mesh.material as ThreeStandardMaterial;
      const shader = { uniforms: {} as Record<string, { value: unknown }>,
        vertexShader: "#include <begin_vertex>", fragmentShader: "#include <map_fragment>" };
      material.onBeforeCompile(shader);
      const factor = shader.uniforms.floorUnitsToMm.value as number;
      const origin = shader.uniforms.floorOriginMm.value as { x: number; y: number };
      const geometry = mesh.geometry as unknown as { vertices: Array<{ x: number; y: number }> };
      const values = new Set<string>();
      for (const point of geometry.vertices) {
        values.add(`${Math.round(point.x * factor + origin.x)},${Math.round(point.y * factor + origin.y)}`);
      }
      return [...values].sort();
    });
    expect(coordinates[0]).toEqual(coordinates[1]);
    expect(coordinates[0]).toEqual(["-3000,-2000", "-3000,3000", "1000,-2000", "1000,3000"].sort());
  });

  it("缺贴图时保留相同底色和板缝着色入口，无需加载替代图片", () => {
    const space = { worldScale: 0.001, originXMm: 0, originYMm: 0 };
    const texture = new THREE.CanvasTexture({ width: 512, height: 512 });
    const mapped = createFloorMaterial(THREE, texture, "wood", space);
    const fallback = createFloorMaterial(THREE, null, "wood", space);
    expect(fallback.map).toBeNull();
    expect(fallback.color).toEqual(mapped.color);
    expect(fallback.defines).toEqual(mapped.defines);
    expect(fallback.onBeforeCompile.toString()).toBe(mapped.onBeforeCompile.toString());
  });
});
