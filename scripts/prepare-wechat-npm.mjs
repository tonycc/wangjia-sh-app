import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 微信会对普通 .js 做 ES6/enhance 转译，threejs 会从 583KB 胀到约 4MB。
// 放到设计分包并命名为 *.min.js，跳过转译且不占主包。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "node_modules/threejs-miniprogram/dist/index.js");
const vendorDir = path.join(root, "miniprogram/pkg-design/vendor");
const minFile = path.join(vendorDir, "threejs-miniprogram.min.js");
const npmRoot = path.join(root, "miniprogram/miniprogram_npm");
const npmThree = path.join(npmRoot, "threejs-miniprogram");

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

// @tonycc/plan-editor：设计分包 shim 通过 require('@tonycc/plan-editor') 引用。
// 未执行「工具 → 构建 npm」时也会缺模块；此处按 package.json 的 miniprogram 字段同步 CJS。
const planEditorPkgRoot = path.join(root, "node_modules/@tonycc/plan-editor");
const planEditorPkgJsonPath = path.join(planEditorPkgRoot, "package.json");
if (!existsSync(planEditorPkgJsonPath)) {
  console.error("缺少 node_modules/@tonycc/plan-editor，请先 npm ci");
  process.exit(1);
}
const planEditorPkg = JSON.parse(readFileSync(planEditorPkgJsonPath, "utf8"));
const planEditorSrc = path.join(
  planEditorPkgRoot,
  planEditorPkg.miniprogram || "dist/cjs",
);
if (!existsSync(path.join(planEditorSrc, "index.js"))) {
  console.error(`缺少 ${planEditorSrc}/index.js，请确认 vendor tarball 含 CJS 构建产物`);
  process.exit(1);
}
const planEditorDst = path.join(npmRoot, "@tonycc/plan-editor");
rmSync(planEditorDst, { recursive: true, force: true });
mkdirSync(path.dirname(planEditorDst), { recursive: true });
cpSync(planEditorSrc, planEditorDst, { recursive: true });
writeFileSync(
  path.join(planEditorDst, "package.json"),
  `${JSON.stringify({
    name: planEditorPkg.name,
    version: planEditorPkg.version,
    main: "index.js",
    type: "commonjs",
  }, null, 2)}\n`,
);
console.log("已同步 miniprogram_npm/@tonycc/plan-editor（CJS）");

// plan-editor CJS 已内嵌 polygon-clipping UMD，运行时不再 require 该包。
// 微信「构建 npm」仍可能打出缺 splaytree 的 polygon-clipping；删掉以免误用。
const pcDst = path.join(npmRoot, "polygon-clipping");
if (existsSync(pcDst)) {
  rmSync(pcDst, { recursive: true, force: true });
  console.log("已移除 miniprogram_npm/polygon-clipping（改由 plan-editor 内嵌）");
}
const splayDst = path.join(npmRoot, "splaytree");
if (existsSync(splayDst)) {
  rmSync(splayDst, { recursive: true, force: true });
}
