import type { ThreeNamespace } from "threejs-miniprogram";

type CreateScopedThreejs = (canvas: unknown) => ThreeNamespace;

// 放在设计分包内的已压缩构建，避免主包 npm 二次转译超过 2MB。
const loaded = require("./threejs-miniprogram.min.js") as {
  createScopedThreejs: CreateScopedThreejs;
};

// 适配器会为画布定义不可重复的 style 等属性；同一画布重建渲染器时复用作用域。
// WeakMap 不延长页面画布寿命，不同画布仍有各自的运行环境。
const scopes = new WeakMap<object, ThreeNamespace>();
export const createScopedThreejs: CreateScopedThreejs = canvas => {
  if (typeof canvas !== "object" || canvas === null) return loaded.createScopedThreejs(canvas);
  const existing = scopes.get(canvas);
  if (existing) return existing;
  const scope = loaded.createScopedThreejs(canvas);
  scopes.set(canvas, scope);
  return scope;
};
