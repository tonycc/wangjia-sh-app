// 留存可独立加载的内核依赖闭包；历史快照缺失不能用当前文件暗中补齐。
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const ts = require('typescript');
const root = path.resolve(__dirname, '../../miniprogram');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const digest = sources => sha(JSON.stringify(Object.keys(sources).sort().map(k => [k, sources[k]])));
function capture() {
  const sources = {};
  function visit(filename) {
    if (!filename.startsWith(root + path.sep)) throw new Error('依赖超出小程序目录');
    const key = path.relative(root, filename);
    if (Object.hasOwn(sources, key)) return;
    const source = sources[key] = fs.readFileSync(filename, 'utf8');
    const js = filename.endsWith('.ts') ? ts.transpileModule(source, { fileName: filename,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText : source;
    for (const match of js.matchAll(/\brequire\(["']([^"']+)["']\)/g)) {
      if (!match[1].startsWith('.')) throw new Error('内核含外部依赖：' + match[1]);
      const base = path.resolve(path.dirname(filename), match[1]);
      const file = [base, base + '.ts', base + '.js'].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
      if (!file) throw new Error('无法解析源码依赖');
      visit(file);
    }
  }
  for (const entry of ['import', 'layout', 'circulation', 'layout-diagnostics']) visit(path.join(root, 'pkg-design/lib/plan-editor/core/' + entry + '.ts'));
  return { snapshot_version: 1, purpose: 'm2_validation_reference', captured_at: new Date().toISOString(),
    node_version: process.version, typescript_version: ts.version,
    package_lock_sha256: sha(fs.readFileSync(path.join(root, '../package-lock.json'))),
    source_sha256: digest(sources), sources };
}
function read(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效源码基线');
  if (!Object.hasOwn(value, 'snapshot_version')) return { sources: value, strictSources: false,
    provenance: { kind: 'legacy_partial_m2', source_sha256: digest(value), self_contained: false } };
  if (value.snapshot_version !== 1 || value.purpose !== 'm2_validation_reference' || !value.sources || Array.isArray(value.sources) || typeof value.sources !== 'object') throw new Error('无效源码快照版本或用途');
  if (!Object.keys(value.sources).length || Object.entries(value.sources).some(([k, v]) => typeof v !== 'string' || path.isAbsolute(k) || k.split(/[\\/]/).includes('..'))) throw new Error('无效源码快照内容');
  if (digest(value.sources) !== value.source_sha256) throw new Error('源码快照摘要不一致');
  if (value.typescript_version !== ts.version) throw new Error('源码快照 TypeScript 工具链不一致');
  return { sources: value.sources, strictSources: true, provenance: { kind: value.purpose, source_sha256: value.source_sha256,
    captured_at: value.captured_at, node_version: value.node_version, typescript_version: value.typescript_version,
    package_lock_sha256: value.package_lock_sha256, self_contained: true } };
}
module.exports = { capture, read, sha };
