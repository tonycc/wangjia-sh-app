import { describe, expect, it } from "vitest";

import {
  furnitureFitScale,
  furnitureModelYawDeg,
  hasRenderableFurnitureMesh,
  visibleFurnitureBounds,
} from "../miniprogram/pkg-design/lib/gltf/furniture-models";
import type { ThreeNamespace, ThreeObject } from "threejs-miniprogram";

describe("furnitureModelYawDeg", () => {
  it("maps layout 0° (+X) so canonical +Z faces Three +X", () => {
    expect(furnitureModelYawDeg(0)).toBe(90);
  });

  it("maps layout -90° (sofa against +Y wall) so front faces Three +Z", () => {
    // plan -Y 经 toThreePoint 翻成 Three +Z；若误用 90-ori 会得到 180°（背朝房间）
    expect(furnitureModelYawDeg(-90)).toBe(0);
  });

  it("maps layout 90° so canonical +Z faces Three -Z (plan +Y)", () => {
    expect(furnitureModelYawDeg(90)).toBe(180);
  });

  it("adds default_orientation_deg after the +Z baseline", () => {
    expect(furnitureModelYawDeg(0, 15)).toBe(105);
    expect(furnitureModelYawDeg(-90, -10)).toBe(-10);
  });
});

describe("furnitureFitScale", () => {
  it("等比内接服务端按真实模型比例求解的三维包围盒", () => {
    // 三轴目标均来自同一个 0.75 倍率，客户端不再二次推测模型比例。
    const fit = furnitureFitScale(
      { x: 2, y: 3, z: 1.2 },
      { widthMm: 1500, depthMm: 900, heightMm: 2250 },
      0.001,
    );
    expect(fit.x).toBeCloseTo(0.75, 6);
    expect(fit.y).toBe(fit.x);
    expect(fit.z).toBe(fit.x);
    expect(2 * fit.x).toBeLessThanOrEqual(1.5);
    expect(1.2 * fit.z).toBeLessThanOrEqual(0.9);
    expect(3 * fit.y).toBeLessThanOrEqual(2.25);
  });

  it("床应用 90° 宽深轴校正后完整贴合布局尺寸", () => {
    // 原始资产为 3229.49 × 2530.52 × 1006.07 mm；先绕 Y 轴旋转 90°，
    // 客户端量到的 canonical 尺寸应交换为 X=2530.52、Z=3229.49。
    const rotatedModelSize = { x: 2530.52, y: 1006.07, z: 3229.49 };
    const fit = furnitureFitScale(
      rotatedModelSize,
      { widthMm: 1881, depthMm: 2400, heightMm: 748 },
      0.001,
    );

    expect(rotatedModelSize.x * fit.x).toBeCloseTo(1.881, 3);
    expect(rotatedModelSize.z * fit.z).toBeCloseTo(2.4, 3);
    expect(rotatedModelSize.y * fit.y).toBeCloseTo(0.748, 3);
  });
});

describe("visibleFurnitureBounds", () => {
  it("忽略隐藏与完全透明的辅助网格，只用可见家具网格归一化", () => {
    type Bounds = { min: [number, number, number]; max: [number, number, number] };
    type FakeNode = {
      bounds: Bounds;
      children: FakeNode[];
      geometry?: object;
      isMesh?: boolean;
      material?: { opacity?: number; visible?: boolean };
      parent?: FakeNode;
      updateMatrixWorld(force?: boolean): void;
      traverse(callback: (node: FakeNode) => void): void;
      visible?: boolean;
    };

    class FakeVector {
      x = 0;
      y = 0;
      z = 0;

      set(x: number, y: number, z: number): void {
        this.x = x;
        this.y = y;
        this.z = z;
      }
    }

    class FakeBox {
      min = new FakeVector();
      max = new FakeVector();

      constructor() {
        this.min.set(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
        this.max.set(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);
      }

      setFromObject(object: FakeNode): FakeBox {
        const expand = (current: FakeNode): void => {
          this.min.set(
            Math.min(this.min.x, current.bounds.min[0]),
            Math.min(this.min.y, current.bounds.min[1]),
            Math.min(this.min.z, current.bounds.min[2]),
          );
          this.max.set(
            Math.max(this.max.x, current.bounds.max[0]),
            Math.max(this.max.y, current.bounds.max[1]),
            Math.max(this.max.z, current.bounds.max[2]),
          );
          current.children.forEach(expand);
        };
        expand(object);
        return this;
      }

      union(other: FakeBox): FakeBox {
        this.min.set(
          Math.min(this.min.x, other.min.x),
          Math.min(this.min.y, other.min.y),
          Math.min(this.min.z, other.min.z),
        );
        this.max.set(
          Math.max(this.max.x, other.max.x),
          Math.max(this.max.y, other.max.y),
          Math.max(this.max.z, other.max.z),
        );
        return this;
      }

      getSize(target: FakeVector): FakeVector {
        target.set(
          this.max.x - this.min.x,
          this.max.y - this.min.y,
          this.max.z - this.min.z,
        );
        return target;
      }
    }

    const node = (bounds: Bounds, overrides: Partial<FakeNode> = {}): FakeNode => ({
      bounds,
      children: [],
      updateMatrixWorld: () => undefined,
      traverse(callback): void {
        callback(this);
        this.children.forEach((child) => child.traverse(callback));
      },
      ...overrides,
    });
    const visibleMesh = node(
      { min: [0, 0, 0], max: [2, 1, 1] },
      { geometry: {}, isMesh: true },
    );
    const nestedHiddenHelper = node(
      { min: [-200, -200, -200], max: [200, 200, 200] },
      { geometry: {}, isMesh: true, visible: false },
    );
    visibleMesh.children = [nestedHiddenHelper];
    nestedHiddenHelper.parent = visibleMesh;
    const hiddenHelper = node(
      { min: [-100, -100, -100], max: [100, 100, 100] },
      { geometry: {}, isMesh: true, visible: false },
    );
    const transparentHelper = node(
      { min: [-50, -50, -50], max: [50, 50, 50] },
      { geometry: {}, isMesh: true, material: { opacity: 0 } },
    );
    const root = node(
      { min: [-100, -100, -100], max: [100, 100, 100] },
      { children: [visibleMesh, hiddenHelper, transparentHelper] },
    );
    root.children.forEach((child) => {
      child.parent = root;
    });
    const THREE = {
      Box3: FakeBox,
      Vector3: FakeVector,
    } as unknown as ThreeNamespace;

    const bounds = visibleFurnitureBounds(THREE, root as unknown as ThreeObject);
    const size = bounds.getSize(new FakeVector() as unknown as ThreeObject["position"]);

    expect(size.x).toBe(2);
    expect(size.y).toBe(1);
    expect(size.z).toBe(1);
    expect(hasRenderableFurnitureMesh(THREE, root as unknown as ThreeObject)).toBe(true);

    const emptyRoot = node(
      { min: [0, 0, 0], max: [0, 0, 0] },
      { children: [hiddenHelper, transparentHelper] },
    );
    hiddenHelper.parent = emptyRoot;
    transparentHelper.parent = emptyRoot;
    expect(hasRenderableFurnitureMesh(THREE, emptyRoot as unknown as ThreeObject)).toBe(false);
  });
});
