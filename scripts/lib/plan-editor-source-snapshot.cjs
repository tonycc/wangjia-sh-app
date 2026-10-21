// 留存可独立加载的内核依赖闭包；历史快照缺失不能用当前文件暗中补齐。
// 布局算法唯一源为 @tonycc/plan-editor（vendor tarball）；快照可包含其 dist 与 npm 依赖闭包。
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const ts = require('typescript');
const root = path.resolve(__dirname, '../../miniprogram');
const repo = path.resolve(root, '..');
const npmRoot = path.join(repo, 'node_modules');
const planEditorRoot = path.join(npmRoot, '@tonycc/plan-editor');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const digest = sources => sha(JSON.stringify(Object.keys(sources).sort().map(k => [k, sources[k]])));

function npmKey(filename) {
  return '__npm__/' + path.relative(npmRoot, filename).split(path.sep).join('/');
}

function allowed(filename) {
  const file = path.resolve(filename);
  return file.startsWith(root + path.sep) || file.startsWith(npmRoot + path.sep);
}

function sourceKey(filename) {
  const file = path.resolve(filename);
  if (file.startsWith(root + path.sep)) return path.relative(root, file).split(path.sep).join('/');
  return npmKey(file);
}

function resolveRequired(fromFile, id) {
  if (id.startsWith('.')) {
    const base = path.resolve(path.dirname(fromFile), id);
    const file = [base, base + '.ts', base + '.js'].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
    if (!file) throw new Error('无法解析源码依赖: ' + id + ' from ' + fromFile);
    return file;
  }
  if (id === '@tonycc/plan-editor') {
    const main = path.join(planEditorRoot, 'dist/cjs/index.js');
    if (!fs.existsSync(main)) throw new Error('缺少 @tonycc/plan-editor，请先 npm ci');
    return main;
  }
  try {
    return require.resolve(id, { paths: [path.dirname(fromFile), repo, planEditorRoot] });
  } catch (error) {
    throw new Error('内核含外部依赖：' + id);
  }
}

function capture() {
  const sources = {};
  function visit(filename) {
    const file = path.resolve(filename);
    if (!allowed(file)) throw new Error('依赖超出允许目录: ' + file);
    const key = sourceKey(file);
    if (Object.hasOwn(sources, key)) return;
    const source = sources[key] = fs.readFileSync(file, 'utf8');
    const js = file.endsWith('.ts') ? ts.transpileModule(source, { fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText : source;
    for (const match of js.matchAll(/\brequire\(["']([^"']+)["']\)/g)) {
      visit(resolveRequired(file, match[1]));
    }
  }
  for (const entry of ['import', 'layout', 'circulation', 'layout-diagnostics']) visit(path.join(root, 'pkg-design/lib/plan-editor/core/' + entry + '.ts'));
  return { snapshot_version: 1, purpose: 'm2_validation_reference', captured_at: new Date().toISOString(),
    node_version: process.version, typescript_version: ts.version,
    package_lock_sha256: sha(fs.readFileSync(path.join(repo, 'package-lock.json'))),
    source_sha256: digest(sources), sources };
}

function read(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效源码基线');
  if (!Object.hasOwn(value, 'snapshot_version')) return { sources: value, strictSources: false,
    provenance: { kind: 'legacy_partial_m2', source_sha256: digest(value), self_contained: false } };
  if (value.snapshot_version !== 1 || value.purpose !== 'm2_validation_reference' || !value.sources || Array.isArray(value.sources) || typeof value.sources !== 'object') throw new Error('无效源码快照版本或用途');
  if (!Object.keys(value.sources).length || Object.entries(value.sources).some(([k, v]) => {
    if (typeof v !== 'string' || path.isAbsolute(k)) return true;
    if (k.startsWith('__npm__/')) return k.split(/[\\/]/).includes('..');
    return k.split(/[\\/]/).includes('..');
  })) throw new Error('无效源码快照内容');
  if (digest(value.sources) !== value.source_sha256) throw new Error('源码快照摘要不一致');
  if (value.typescript_version !== ts.version) throw new Error('源码快照 TypeScript 工具链不一致');
  return { sources: value.sources, strictSources: true, provenance: { kind: value.purpose, source_sha256: value.source_sha256,
    captured_at: value.captured_at, node_version: value.node_version, typescript_version: value.typescript_version,
    package_lock_sha256: value.package_lock_sha256, self_contained: true } };
}

module.exports = { capture, read, sha };
