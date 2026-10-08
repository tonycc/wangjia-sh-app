// 样本审计只使用本地脱敏文件；合成/仓库样本不计入真实户型验收数量。
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const core = require('./lib/plan-editor-core.cjs');
const hash = value => createHash('sha256').update(value).digest('hex');
function snapshot(value) {
  if (value.structure_snapshot) return value.structure_snapshot;
  if (Array.isArray(value.walls) && Array.isArray(value.rooms)) return value;
  const items = value.d?.structureInfos;
  if (!Array.isArray(items)) throw new Error('需要 StructureSnapshot 或 structureInfos 响应');
  return {
    id: '00000000-0000-4000-8000-000000000001', edit_revision: 0,
    floor_plan_snapshot_id: '00000000-0000-4000-8000-000000000002',
    walls: items.filter(v => v.tp === 'wall'), rooms: items.filter(v => v.tp === 'room'),
    openings: items.filter(v => ['door', 'window', 'opening'].includes(v.tp)),
    element_mesh_summary: items.filter(v => ['pillar', 'column', 'beam', 'hole', 'floorHole', 'staircase'].includes(v.tp)),
  };
}
function run(manifestFile, outputDir) {
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (!Array.isArray(manifest.samples) || !manifest.samples.length) throw new Error('样本清单不能为空');
  const ids = new Set();
  fs.mkdirSync(outputDir, { recursive: true });
  const samples = manifest.samples.map(sample => {
    if (!/^[a-zA-Z0-9_-]+$/.test(sample.id) || ids.has(sample.id)) throw new Error('样本 ID 必须唯一且只含字母、数字、下划线或短横线');
    ids.add(sample.id);
    if (!['repository_fixture', 'synthetic', 'real_redacted'].includes(sample.source_kind)) throw new Error('必须声明样本来源');
    const result = { id: sample.id, source_kind: sample.source_kind, tags: sample.tags ?? [] };
    try {
      const raw = fs.readFileSync(path.resolve(path.dirname(manifestFile), sample.file), 'utf8');
      result.source_sha256 = hash(JSON.stringify(JSON.parse(raw)));
      const input = snapshot(JSON.parse(raw));
      const build = () => {
        const imported = core.importStructure(input, sample.id, sample.id);
        // 空房间仍失败时，不能把原因归到家具摆放；保留导入几何诊断供复核。
        const empty = core.analyzeCirculation(imported.document);
        const unfurnished = { house: empty.house, groups: [...empty.checks].map(([id, check]) => ({ id, ...check })) };
        const layout = core.defaultLayout(imported.document);
        const regions = core.regions(layout.document);
        return { unfurnished, document: layout.document, room_layouts: layout.results, house: layout.house, issues: [...imported.issues, ...layout.issues.map(message => ({ code: 'layout_baseline', message })), ...core.placementProblems(layout.document, regions)] };
      };
      const start = performance.now();
      const first = build();
      result.node_build_ms = Number((performance.now() - start).toFixed(2));
      const second = build();
      const text = JSON.stringify(first.document);
      result.deterministic = text === JSON.stringify(second.document);
      if (!result.deterministic) throw new Error('同一输入重复构建结果不一致');
      const restored = JSON.parse(text);
      const surfaces = [...core.structuralSurfaces(restored), ...core.furnitureSurfaces(restored)];
      if (!surfaces.length) throw new Error('投影为空');
      if (JSON.stringify(core.structuralSurfaces(restored)) !== JSON.stringify(core.structuralSurfaces(first.document))) throw new Error('保存重开后投影不一致');
      result.counts = Object.fromEntries(['nodes', 'walls', 'openings', 'structuralElements', 'rooms', 'furniture'].map(k => [k, Object.keys(restored[k]).length]));
      result.surface_count = surfaces.length;
      result.issues = first.issues;
      result.room_layouts = first.room_layouts;
      result.house = first.house;
      result.unfurnished = first.unfurnished;
      result.categories = Object.values(first.document.furniture).reduce((counts, f) => { counts[f.categoryId] = (counts[f.categoryId] ?? 0) + 1; return counts; }, {});
      result.document_sha256 = hash(text);
      result.status = first.issues.length ? 'review_required' : 'local_checks_passed';
      fs.writeFileSync(path.join(outputDir, `${sample.id}.document.json`), text + '\n');
    } catch (error) { result.status = 'failed'; result.error = error.message; }
    return result;
  });
  const real = samples.filter(s => s.source_kind === 'real_redacted' && s.status !== 'failed');
  const count = new Set(real.map(s => s.source_sha256)).size;
  const tags = new Set(real.flatMap(s => s.tags));
  const report = {
    version: 1, generated_at: new Date().toISOString(), samples,
    real_sample_count: count,
    sample_inventory_ready: count >= 10 && ['l_shape', 'angled_or_curved_wall', 'open_kitchen'].every(t => tags.has(t)),
    acceptance: 'pending_milestone_review',
    note: '来源与标签由清单维护人声明；此工具不认证来源。Node 耗时不代表真机性能。审计结果不自动批准 M1。',
  };
  fs.writeFileSync(path.join(outputDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}
if (require.main === module) {
  const [manifest, output = 'test-results/plan-editor-samples'] = process.argv.slice(2);
  if (!manifest) { console.error('用法：npm run audit:plan-samples -- <清单.json> [输出目录]'); process.exitCode = 1; }
  else {
    const report = run(path.resolve(manifest), path.resolve(output));
    console.log(JSON.stringify({ report: path.resolve(output, 'report.json'), samples: report.samples.length, failed: report.samples.filter(s => s.status === 'failed').length, real_samples: report.real_sample_count, sample_inventory_ready: report.sample_inventory_ready }));
    if (report.samples.some(s => s.status === 'failed')) process.exitCode = 1;
  }
}
module.exports = { run, snapshot };
