import { describe, expect, it } from "vitest";
import { birdviewDistance } from "../miniprogram/pkg-design/lib/plan-editor/view3d/camera";

describe("鸟瞰初始镜头", () => {
  it.each([375 / 590, 590 / 375])("宽高比 %s 下完整包围户型及墙高", aspect => {
    const distance = birdviewDistance(6200, 6200, 2800, aspect);
    const sphereAngle = Math.asin(Math.hypot(3100, 3100, 2800) / distance);
    const verticalHalf = 25 * Math.PI / 180;
    expect(sphereAngle).toBeLessThan(verticalHalf);
    expect(sphereAngle).toBeLessThan(Math.atan(Math.tan(verticalHalf) * aspect));
  });
  it("竖屏需要更远的距离，退化边界仍有有效视距", () => {
    expect(birdviewDistance(6200, 6200, 2800, 0.6)).toBeGreaterThan(birdviewDistance(6200, 6200, 2800, 1.6));
    expect(birdviewDistance(0, 0, 0, 1)).toBe(1000);
  });
});
