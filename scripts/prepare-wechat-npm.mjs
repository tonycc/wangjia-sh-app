import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 微信会对普通 .js 做 ES6/enhance 转译，threejs 会从 583KB 胀到约 4MB。
// 放到设计分包并命名为 *.min.js，跳过转译且不占主包。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "node_modules/threejs-miniprogram/dist/index.js");
const vendorDir = path.join(root, "miniprogram/pkg-design/vendor");
const minFile = path.join(vendorDir, "threejs-miniprogram.min.js");
const npmThree = path.join(root, "miniprogram/miniprogram_npm/threejs-miniprogram");

if (!existsSync(source)) {
  console.error("缺少 node_modules/threejs-miniprogram，请先 npm ci");
  process.exit(1);
}

mkdirSync(vendorDir, { recursive: true });
copyFileSync(source, minFile);
if (existsSync(npmThree)) {
  rmSync(npmThree, { recursive: true, force: true });
}
console.log("已写入 pkg-design/vendor/threejs-miniprogram.min.js");
console.log("已移除 miniprogram_npm/threejs-miniprogram，避免计入主包");

// 任意多边形地面裁剪只在设计分包使用，固定依赖版本并保留许可证。
copyFileSync(path.join(root, "node_modules/polygon-clipping/dist/polygon-clipping.umd.min.js"),
  path.join(vendorDir, "polygon-clipping.min.js"));
copyFileSync(path.join(root, "node_modules/polygon-clipping/LICENSE.md"),
  path.join(vendorDir, "polygon-clipping.LICENSE.md"));
