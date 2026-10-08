import { describe, expect, it } from "vitest";
// @ts-expect-error 验收工具在 Node 运行，生产小程序不注入 Node 类型。
import { readFileSync, existsSync } from "node:fs";
// @ts-expect-error 验收工具在 Node 运行，生产小程序不注入 Node 类型。
import { resolve, dirname } from "node:path";
// @ts-expect-error 验收工具在 Node 运行，生产小程序不注入 Node 类型。
import { runInNewContext } from "node:vm";
import ts from "typescript";

// 微信代码包不将 JSON 资源注册为 JS 模块；避免 Node 的 JSON require 掩盖故障。
function loadRuntime(entry: string) {
  const root = resolve("miniprogram");
  const modules = new Map<string, { exports: unknown }>();
  function load(filename: string): unknown {
    if (!filename.startsWith(root + "/")) throw new Error("模块超出小程序目录");
    const cached = modules.get(filename);
    if (cached) return cached.exports;
    const module = { exports: {} as unknown };
    modules.set(filename, module);
    const source = readFileSync(filename, "utf8");
    const js = filename.endsWith(".ts") ? ts.transpileModule(source, {
      fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText : source;
    runInNewContext(js, { module, exports: module.exports, require: (id: string) => {
      if (!id.startsWith(".")) throw new Error(`未打包模块：${id}`);
      const base = resolve(dirname(filename), id);
      const file = (base.endsWith(".js") ? [base] : [base + ".ts", base + ".js"]).find(existsSync);
      if (!file) throw new Error(`微信代码模块不存在：${id}`);
      return load(file);
    } }, { filename, timeout: 5000 });
    return module.exports;
  }
  return load(resolve(root, entry));
}

describe("编辑器微信代码模块", () => {
  it("规格、布局和固定 SVG 符号均可通过 JS 模块解析加载", () => {
    const layout = loadRuntime("pkg-design/lib/plan-editor/core/layout.ts") as { catalog: { categories: Record<string, unknown> }; defaultLayout: unknown };
    expect(layout.catalog.categories.bed).toBeDefined();
    expect(typeof layout.defaultLayout).toBe("function");
    expect(loadRuntime("pkg-design/lib/plan-editor/view2d/symbol.ts")).toBeDefined();
  });
});
