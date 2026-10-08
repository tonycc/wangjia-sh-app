// 仅加载本仓内核与已留存的源码基线；各版本独立模块缓存，不替换运行中的产品模块。
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
module.exports = function loadCore(sources = {}, { strictSources = false } = {}) {
  const root = path.resolve(__dirname, '../../miniprogram'), cache = new Map();
  function load(filename) {
    if (!filename.startsWith(root + path.sep)) throw new Error('模块超出小程序目录');
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} }; cache.set(filename, module);
    const key = path.relative(root, filename);
    if (strictSources && !Object.hasOwn(sources, key)) throw new Error('源码快照缺少模块：' + key);
    const source = Object.hasOwn(sources, key) ? sources[key] : fs.readFileSync(filename, 'utf8');
    const js = filename.endsWith('.ts') ? ts.transpileModule(source, { fileName: filename,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText : source;
    new Function('require', 'module', 'exports', js)(id => {
      if (!id.startsWith('.')) throw new Error('内核不应依赖未打包模块');
      const base = path.resolve(path.dirname(filename), id), file = [base, base + '.ts', base + '.js'].find(p => strictSources ? Object.hasOwn(sources, path.relative(root, p)) : fs.existsSync(p) && fs.statSync(p).isFile());
      if (!file) throw new Error('找不到内核模块'); return load(file);
    }, module, module.exports);
    return module.exports;
  }
  return { diagnose: d => load(path.join(root, "pkg-design/lib/plan-editor/core/layout-diagnostics.ts")).layoutDiagnostics(d), ...load(path.join(root, 'pkg-design/lib/plan-editor/core/import.ts')), ...load(path.join(root, 'pkg-design/lib/plan-editor/core/layout.ts')), ...load(path.join(root, 'pkg-design/lib/plan-editor/core/circulation.ts')) };
};
