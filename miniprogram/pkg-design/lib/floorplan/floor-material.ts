import type { ThreeNamespace, ThreeTexture } from "threejs-miniprogram";

// 中性浅灰米色底材，降低地面的存在感，兼容浅色布艺、深木色与彩色家具。
export const NEUTRAL_FLOOR_COLOR = 0xc1c1bd;

export type FloorPattern = "wood" | "tile";
export type FloorPatternSpace = { worldScale: number; originXMm: number; originYMm: number };

/** 优先由调用方传入原始空间用途，避免用户修改房间展示名后改变铺装。 */
export function floorPatternForRoom(roomType: string): FloorPattern {
  return ["kitchen", "bathroom", "balcony", "laundry"].includes(roomType)
    || /厨|卫|浴|洗手|阳台|洗衣|家政/.test(roomType) ? "tile" : "wood";
}

function linearChannel(value: number): number {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

/** 仅调整结构地板，家具贴图和全局灯光继续使用原始颜色。 */
export function createFloorMaterial(
  THREE: ThreeNamespace,
  texture: ThreeTexture | null,
  pattern: FloorPattern,
  space: FloorPatternSpace,
) {
  const material = new THREE.MeshStandardMaterial({
    ...(texture ? { map: texture } : {}),
    metalness: 0,
    roughness: pattern === "wood" ? 0.64 : 0.48,
    side: THREE.DoubleSide,
  });
  // r108 不会自动将十六进制材质色解码为线性值；与 sRGB 贴图保持一致，避免发白。
  material.color.setRGB(
    linearChannel((NEUTRAL_FLOOR_COLOR >> 16) & 255),
    linearChannel((NEUTRAL_FLOOR_COLOR >> 8) & 255),
    linearChannel(NEUTRAL_FLOOR_COLOR & 255),
  );
  // r108 会以 defines 区分程序缓存；两类材质不能只依赖回调闭包切换图案。
  material.defines = { ...material.defines, FLOOR_TILE: pattern === "tile" ? 1 : 0 };
  material.extensions = { derivatives: true };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.floorUnitsToMm = { value: 1 / space.worldScale };
    shader.uniforms.floorOriginMm = { value: { x: space.originXMm, y: space.originYMm } };
    // 使用原始毫米坐标，保证全屋/单空间切换、不同户型尺寸下板宽与砖缝都稳定。
    shader.vertexShader = `varying vec2 vFloorPlanMm;
uniform float floorUnitsToMm;
uniform vec2 floorOriginMm;
${shader.vertexShader}`.replace("#include <begin_vertex>", `#include <begin_vertex>
vFloorPlanMm = position.xy * floorUnitsToMm + floorOriginMm;`);
    shader.fragmentShader = `varying vec2 vFloorPlanMm;
uniform float floorUnitsToMm;
${shader.fragmentShader}`;
    // 无拼缝的自然纹理按板材独立采样，避免贴图原缝与程序拼缝重叠。
    // 底色保持不变，只将纹理亮度用于色差、表面起伏及粗糙度。
    shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", `
  vec2 floorCellSize = vec2(1800.0, 240.0);
  float floorJointHalfMm = 0.5;
#if FLOOR_TILE == 1
  floorCellSize = vec2(600.0);
  floorJointHalfMm = 1.0;
#endif
  vec2 floorGrid = vFloorPlanMm / floorCellSize;
#if FLOOR_TILE == 0
  floorGrid.x += mod(floor(floorGrid.y), 3.0) / 3.0;
#endif
  vec2 floorCell = floor(floorGrid);
  vec2 floorLocalUv = fract(floorGrid);
  vec2 floorEdgeMm = min(floorLocalUv, 1.0 - floorLocalUv) * floorCellSize;
  vec2 floorFootprintMm = vec2(1.0);
#if defined(GL_OES_standard_derivatives) || __VERSION__ >= 300
  floorFootprintMm = max(fwidth(vFloorPlanMm), vec2(0.1));
#endif
  // 以真实缝宽覆盖像素；缩远时缝线变淡，不能将毫米缝扩大为固定像素黑线。
  vec2 floorJoint = clamp((vec2(floorJointHalfMm) + floorFootprintMm * 0.5 - floorEdgeMm)
    / floorFootprintMm, 0.0, 1.0);
  floorJoint = min(floorJoint, vec2(floorJointHalfMm * 2.0) / floorFootprintMm);
  float floorSeam = max(floorJoint.x, floorJoint.y);
  float floorPanelTone = fract(sin(dot(floorCell, vec2(12.9898, 78.233))) * 43758.5453);
  vec2 floorSurfaceUv = floorLocalUv;
#if FLOOR_TILE == 0
  floorSurfaceUv.y *= 0.24;
  floorSurfaceUv += vec2(floorPanelTone, fract(floorPanelTone * 7.13));
#else
  if (floorPanelTone > 0.5) floorSurfaceUv = vec2(floorSurfaceUv.y, 1.0 - floorSurfaceUv.x);
  floorSurfaceUv += vec2(fract(floorPanelTone * 3.17), floorPanelTone);
#endif
  float floorDetail = 0.0;
#ifdef USE_MAP
  vec4 floorTexel = texture2D(map, floorSurfaceUv);
  // 对原始 sRGB 亮度做归一化，保留细节；最终颜色仍由中性底材和标准光照决定。
  float floorLuminance = dot(floorTexel.rgb, vec3(0.2126, 0.7152, 0.0722));
  floorDetail = clamp((floorLuminance - 0.72) * 2.0, -0.7, 0.7);
  diffuseColor.a *= floorTexel.a;
#endif
  float floorTone = (floorPanelTone - 0.5) * 0.10;
  float floorReliefMm = floorDetail * 0.25 - floorSeam * 0.35;
#if FLOOR_TILE == 1
  floorTone *= 0.45;
  floorReliefMm = floorDetail * 0.12 - floorSeam * 0.45;
#endif
  diffuseColor.rgb *= (1.0 + floorDetail * 0.42 + floorTone) * mix(1.0, 0.82, floorSeam);
`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <roughnessmap_fragment>", `
#include <roughnessmap_fragment>
  roughnessFactor = clamp(roughnessFactor - floorDetail * 0.12 + floorTone * 0.4 + floorSeam * 0.2, 0.32, 0.9);
`);
    // 高度按毫米转换到当前世界比例；利用屏幕导数形成微法线，不增加纹理或几何体。
    // 不支持导数的设备保留颜色和粗糙度，避免整个材质编译失败。
    shader.fragmentShader = shader.fragmentShader.replace("#include <normal_fragment_maps>", `
#include <normal_fragment_maps>
#if defined(GL_OES_standard_derivatives) || __VERSION__ >= 300
  vec3 floorSigmaX = dFdx(-vViewPosition);
  vec3 floorSigmaY = dFdy(-vViewPosition);
  vec3 floorR1 = cross(floorSigmaY, normal);
  vec3 floorR2 = cross(normal, floorSigmaX);
  float floorDet = dot(floorSigmaX, floorR1) * (float(gl_FrontFacing) * 2.0 - 1.0);
  float floorHeight = floorReliefMm / floorUnitsToMm;
  vec3 floorGradient = sign(floorDet) * (dFdx(floorHeight) * floorR1 + dFdy(floorHeight) * floorR2);
  normal = normalize(abs(floorDet) * normal - floorGradient);
#endif
`);
  };
  return material;
}
