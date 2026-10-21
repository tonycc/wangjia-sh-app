import { describe, expect, it } from "vitest";
// @ts-expect-error 验收工具在 Node 运行，生产小程序不注入 Node 类型。
import { readFileSync, existsSync } from "node:fs";
// @ts-expect-error 验收工具在 Node 运行，生产小程序不注入 Node 类型。
import { resolve, dirname } from "node:path";
// @ts-expect-error 验收工具在 Node 运行，生产小程序不注入 Node 类型。
import { createRequire } from "node:module";
// @ts-expect-error 验收工具在 Node 运行，生产小程序不注入 Node 类型。
import { runInNewContext } from "node:vm";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const repo = resolve(".");
const root = resolve("miniprogram");
const npmRoot = resolve(repo, "node_modules");
const planEditorRoot = resolve(npmRoot, "@tonycc/plan-editor");

// 模拟微信「构建 npm」后可解析 miniprogram_npm 依赖；布局实现来自 @tonycc/plan-editor。
function loadRuntime(entry: string) {
  const modules = new Map<string, { exports: unknown }>();
  function allowed(filename: string) {
    return filename.startsWith(root + "/")
      || filename.startsWith(planEditorRoot + "/")
      || filename.startsWith(resolve(npmRoot, "polygon-clipping") + "/")
      || filename.startsWith(resolve(npmRoot, "splaytree") + "/");
  }
  function resolveRequired(fromFile: string, id: string) {
    if (id.startsWith(".")) {
      const base = resolve(dirname(fromFile), id);
      const file = (base.endsWith(".js") ? [base] : [base + ".ts", base + ".js"]).find(existsSync);
      if (!file) throw new Error(`微信代码模块不存在：${id}`);
      return file;
    }
    if (id === "@tonycc/plan-editor") {
      const main = resolve(planEditorRoot, "dist/cjs/index.js");
      if (!existsSync(main)) throw new Error("缺少 @tonycc/plan-editor，请先 npm ci 并构建 npm");
      return main;
    }
    return nodeRequire.resolve(id, { paths: [dirname(fromFile), repo, planEditorRoot] });
  }
  function load(filename: string): unknown {
    if (!allowed(filename)) throw new Error("模块超出允许目录: " + filename);
    const cached = modules.get(filename);
    if (cached) return cached.exports;
    const module = { exports: {} as unknown };
    modules.set(filename, module);
    const source = readFileSync(filename, "utf8");
    const js = filename.endsWith(".ts") ? ts.transpileModule(source, {
      fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText : source;
    runInNewContext(js, { module, exports: module.exports, require: (id: string) => load(resolveRequired(filename, id)) }, { filename, timeout: 5000 });
    return module.exports;
  }
  return load(resolve(root, entry));
}

describe("编辑器微信代码模块", () => {
  it("规格、布局和二维家具符号均可通过 JS 模块解析加载", () => {
    const layout = loadRuntime("pkg-design/lib/plan-editor/core/layout.ts") as { catalog: { categories: Record<string, unknown> }; defaultLayout: unknown };
    expect(layout.catalog.categories.bed).toBeDefined();
    expect(typeof layout.defaultLayout).toBe("function");
    expect(loadRuntime("pkg-design/lib/plan-editor/view2d/symbol.ts")).toBeDefined();
  });
});
