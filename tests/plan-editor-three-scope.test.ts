import { describe, expect, it } from "vitest";
import { createScopedThreejs } from "../miniprogram/pkg-design/vendor/threejs";
describe("微信画布的 Three.js 作用域复用",()=>{
  it("同一画布重复初始化不再重定义适配属性",()=>{
    const canvas={},first=createScopedThreejs(canvas),style=Object.getOwnPropertyDescriptor(canvas,"style");
    expect(style).toBeDefined();
    expect(()=>createScopedThreejs(canvas)).not.toThrow();
    expect(createScopedThreejs(canvas)).toBe(first);
    expect(Object.getOwnPropertyDescriptor(canvas,"style")).toEqual(style);
  });
  it("不同画布隔离作用域和场景对象",()=>{
    const a={},b={},first=createScopedThreejs(a),second=createScopedThreejs(b);
    expect(first).not.toBe(second);
    expect(createScopedThreejs(a)).toBe(first);expect(createScopedThreejs(b)).toBe(second);
    expect(new first.Scene()).not.toBe(new second.Scene());
  });
});
