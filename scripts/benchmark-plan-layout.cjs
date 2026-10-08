// 同进程预热后交错运行旧/新内核，只计布局，不混入导入、编译和画布耗时。
const fs = require('node:fs'), path = require('node:path');
const { performance } = require('node:perf_hooks');
const load = require('./lib/plan-editor-benchmark-core.cjs');
const { capture, read, sha } = require('./lib/plan-editor-source-snapshot.cjs');
const { snapshot } = require('./audit-plan-editor-samples.cjs');
const [manifestFile, baselineFile, outputFile, ...flags] = process.argv.slice(2);
if (!outputFile) throw new Error('用法：node scripts/benchmark-plan-layout.cjs <脱敏样本清单> <内核源码基线.json> <输出.json> [--check]');
const baseline = read(JSON.parse(fs.readFileSync(baselineFile, 'utf8'))), current = read(capture());
const before = load(baseline.sources, baseline), after = load(current.sources, current);
const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const samples = manifest.samples.map(s => ({ id: s.id, document: after.importStructure(snapshot(JSON.parse(fs.readFileSync(path.resolve(path.dirname(manifestFile), s.file), 'utf8'))), s.id, s.id).document }));
for (const s of samples) { before.defaultLayout(s.document); after.defaultLayout(s.document); }
const quality = { before: { grades: {}, house_passed: 0 }, after: { grades: {}, house_passed: 0 } };
for (const s of samples) for (const name of ['before', 'after']) {
  const document = (name === 'before' ? before : after).defaultLayout(s.document).document;
  const diagnostic = after.diagnose(document);
  quality[name].house_passed += Number(diagnostic.house.passed);
  for (const r of diagnostic.results) quality[name].grades[r.grade] = (quality[name].grades[r.grade] ?? 0) + 1;
}
const values = samples.map(s => ({ id: s.id, before: [], after: [] }));
for (let round = 0; round < 3; round++) for (const [index, s] of samples.entries()) for (const name of (index + round) % 2 ? ['after', 'before'] : ['before', 'after']) {
  const start = performance.now(); (name === 'before' ? before : after).defaultLayout(s.document); values[index][name].push(performance.now() - start);
}
const median = a => [...a].sort((x, y) => x - y)[1];
const totals = Object.fromEntries(['before', 'after'].map(k => [k, values.reduce((s, v) => s + median(v[k]), 0)]));
const result = { source_provenance: { before: baseline.provenance, after: current.provenance },
  input_sha256: manifest.samples.map(s => ({ id: s.id, sha256: sha(fs.readFileSync(path.resolve(path.dirname(manifestFile), s.file))) })),
  quality_under_current_rules: quality, samples: values, median_totals_ms: totals, ratio: totals.after / totals.before, within_20_percent: totals.after <= totals.before * 1.2,
  note: baseline.strictSources ? '同环境完整 M2 源码快照对照；不代表 M1 原始基线、真机性能或布局质量通过。' : '旧版局部 M2 源码对照，未留存模块使用当前文件；不能证明完整历史版本、M1 基线或真机性能。' };
fs.mkdirSync(path.dirname(outputFile), { recursive: true }); fs.writeFileSync(outputFile, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ quality_under_current_rules: quality, median_totals_ms: totals, ratio: result.ratio, within_20_percent: result.within_20_percent }));

// 严格模式用于阶段/CI 门禁；保留报告后再以非零状态阻止性能退化。
if (flags.includes("--check") && !result.within_20_percent) process.exitCode = 1;
