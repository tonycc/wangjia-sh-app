import { describe, expect, it } from "vitest";

import {
  furnitureFitScale,
  furnitureModelYawDeg,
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
  it("分轴贴合：进深偏大的模型不会被 max 边均匀放大而穿墙", () => {
    // 布局足迹 2000×900；模型 bbox 宽 2、深 1.2（比足迹更深）
    const fit = furnitureFitScale(
      { x: 2, y: 1, z: 1.2 },
      { widthMm: 2000, depthMm: 900, heightMm: 800 },
      0.001,
    );
    expect(fit.x).toBeCloseTo(1, 6); // 2000*0.001/2
    expect(fit.z).toBeCloseTo(0.75, 6); // 900*0.001/1.2 —— 比均匀 max 缩放更小
    expect(fit.y).toBeCloseTo(0.8, 6);

    // 旧算法 max/max 会得到 ratio=1，进深变成 1.2 > 0.9 穿墙
    const legacyUniform = (2000 * 0.001) / 2;
    expect(1.2 * legacyUniform).toBeGreaterThan(900 * 0.001);
    expect(1.2 * fit.z).toBeCloseTo(900 * 0.001, 6);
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
        this.min.set(...object.bounds.min);
        this.max.set(...object.bounds.max);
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
  });
});
