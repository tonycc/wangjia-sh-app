// 仅加载本仓桥接与已留存的源码基线；布局实现来自 @tonycc/plan-editor。
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
module.exports = function loadCore(sources = {}, { strictSources = false } = {}) {
  const root = path.resolve(__dirname, '../../miniprogram');
  const repo = path.resolve(root, '..');
  const npmRoot = path.join(repo, 'node_modules');
  const planEditorRoot = path.join(npmRoot, '@tonycc/plan-editor');
  const cache = new Map();

  function npmKey(filename) {
    return '__npm__/' + path.relative(npmRoot, filename).split(path.sep).join('/');
  }

  function sourceKey(filename) {
    const file = path.resolve(filename);
    if (file.startsWith(root + path.sep)) return path.relative(root, file).split(path.sep).join('/');
    return npmKey(file);
  }

  function allowed(filename) {
    const file = path.resolve(filename);
    return file.startsWith(root + path.sep) || file.startsWith(npmRoot + path.sep);
  }

  function resolveRequired(fromFile, id) {
    if (id.startsWith('.')) {
      const base = path.resolve(path.dirname(fromFile), id);
      const candidates = [base, base + '.ts', base + '.js'];
      if (strictSources) {
        const file = candidates.find(p => Object.hasOwn(sources, sourceKey(p)));
        if (!file) throw new Error('找不到内核模块: ' + id);
        return file;
      }
      const file = candidates.find(p => fs.existsSync(p) && fs.statSync(p).isFile());
      if (!file) throw new Error('找不到内核模块: ' + id);
      return file;
    }
    if (id === '@tonycc/plan-editor') {
      const main = path.join(planEditorRoot, 'dist/cjs/index.js');
      if (strictSources && !Object.hasOwn(sources, sourceKey(main))) throw new Error('源码快照缺少 @tonycc/plan-editor');
      if (!strictSources && !fs.existsSync(main)) throw new Error('缺少 @tonycc/plan-editor，请先 npm ci');
      return main;
    }
    try {
      const resolved = require.resolve(id, { paths: [path.dirname(fromFile), repo, planEditorRoot] });
      if (strictSources && !Object.hasOwn(sources, sourceKey(resolved))) throw new Error('源码快照缺少模块: ' + id);
      return resolved;
    } catch (error) {
      throw new Error('内核不应依赖未打包模块: ' + id);
    }
  }

  function load(filename) {
    const file = path.resolve(filename);
    if (!allowed(file)) throw new Error('模块超出允许目录: ' + file);
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} }; cache.set(file, module);
    const key = sourceKey(file);
    if (strictSources && !Object.hasOwn(sources, key)) throw new Error('源码快照缺少模块：' + key);
    const source = Object.hasOwn(sources, key) ? sources[key] : fs.readFileSync(file, 'utf8');
    const js = file.endsWith('.ts') ? ts.transpileModule(source, { fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText : source;
    new Function('require', 'module', 'exports', js)(id => load(resolveRequired(file, id)), module, module.exports);
    return module.exports;
  }

  return {
    diagnose: d => load(path.join(root, 'pkg-design/lib/plan-editor/core/layout-diagnostics.ts')).layoutDiagnostics(d),
    ...load(path.join(root, 'pkg-design/lib/plan-editor/core/import.ts')),
    ...load(path.join(root, 'pkg-design/lib/plan-editor/core/layout.ts')),
    ...load(path.join(root, 'pkg-design/lib/plan-editor/core/circulation.ts')),
  };
};
