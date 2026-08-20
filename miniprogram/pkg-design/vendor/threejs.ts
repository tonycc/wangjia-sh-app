import type { ThreeNamespace } from "threejs-miniprogram";

type CreateScopedThreejs = (canvas: unknown) => ThreeNamespace;

// 放在设计分包内的已压缩构建，避免主包 npm 二次转译超过 2MB。
const loaded = require("./threejs-miniprogram.min.js") as {
  createScopedThreejs: CreateScopedThreejs;
};

export const createScopedThreejs: CreateScopedThreejs = loaded.createScopedThreejs;
