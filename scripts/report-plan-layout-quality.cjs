// 质量门禁逐房间核对独立期望；运行成功和 reviewed 标记都不能代替布局验收。
const fs = require('node:fs'), path = require('node:path'), { createHash } = require('node:crypto');
const core = require('./lib/plan-editor-core.cjs');
// 普通平层必需覆盖；异形专项仅保留扩展回归，不作为本轮退出前置。
const tags = ['regular','l_shape','concave','pillar','beam','bay_window','full_height_window','multiple_doors','tiny_room','large_open_space','narrow_room','unknown_room','source_defect'];
const QUOTA_NOTE = '已达到本房间搜索配额，保留当前方案';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sorted = values => [...values].sort();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function inside(point, polygon) {
  return polygon.some(rings => {
    const hit = ring => {
      let yes = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i], b = ring[j];
        if ((a[1] > point.y) !== (b[1] > point.y) && point.x < (b[0] - a[0]) * (point.y - a[1]) / (b[1] - a[1]) + a[0]) yes = !yes;
      }
      return yes;
    };
    return hit(rings[0]) && !rings.slice(1).some(hit);
  });
}
function counts(items) {
  return Object.fromEntries([...new Set(items.map(f => f.categoryId))].sort().map(c => [c, items.filter(f => f.categoryId === c).length]));
}
function compareExpectations(sample, entry, actual) {
  const errors = [], expected = entry.expectations;
  if (entry.expectation_review !== 'reviewed') return ['尚未完成独立期望复核'];
  if (!expected || expected.source_sha256 !== sample.source_sha256 || !Array.isArray(expected.rooms) || !expected.rooms.length)
    return ['缺少绑定当前输入摘要的逐房间期望'];
  const ids = expected.rooms.map(r => r.room_id);
  if (new Set(ids).size !== ids.length || !same(sorted(ids), sorted(actual.map(r => r.room_id)))) errors.push('期望房间集合与导入房间不一致');
  for (const room of expected.rooms) {
    const found = actual.find(r => r.room_id === room.room_id);
    if (!found) continue;
    if (room.grade !== found.grade) errors.push(`${room.room_id}：分级与期望不一致`);
    const categories = room.categories;
    if (!categories || Array.isArray(categories) || typeof categories !== 'object' || Object.values(categories).some(n => !Number.isInteger(n) || n <= 0)
      || !same(Object.entries(categories).sort(), Object.entries(found.categories).sort())) errors.push(`${room.room_id}：家具类别或数量与期望不一致`);
    if (!Array.isArray(room.reasons) || room.reasons.some(r => typeof r !== 'string') || !same(sorted(room.reasons), sorted(found.reasons))) errors.push(`${room.room_id}：诊断原因与期望不一致`);
  }
  return errors;
}
function run(reportFile, manifestFile, outputFile) {
  const report = JSON.parse(fs.readFileSync(reportFile)), manifest = JSON.parse(fs.readFileSync(manifestFile));
  if (!Array.isArray(manifest.samples) || !manifest.samples.length || !Array.isArray(report.samples)) throw new Error('样本清单或审计报告格式错误');
  const manifestIds = manifest.samples.map(s => s.id), reportIds = report.samples.map(s => s.id);
  if (new Set(manifestIds).size !== manifestIds.length || new Set(reportIds).size !== reportIds.length) throw new Error('样本 ID 重复');
  const inventoryErrors = reportIds.filter(id => !manifestIds.includes(id)).map(id => `${id}：审计报告含清单外样本`);
  const actualTags = new Set(), realHashes = new Set(), failures = [], missing = [], omissions = [], grades = {}, comparisons = [], invariantFailures = [], attachments = [];
  let expected = 0, placed = 0, preferredExpected = 0, preferredPlaced = 0;
  const regular = { samples: [], expected: 0, placed: 0, all_complete: true, all_acceptable: true };
  for (const entry of manifest.samples) {
    const sample = report.samples.find(s => s.id === entry.id);
    if (!sample || sample.status === 'failed') { failures.push(entry.id); continue; }
    try {
      const source = JSON.parse(fs.readFileSync(path.resolve(path.dirname(manifestFile), entry.file)));
      if (hash(source) !== sample.source_sha256 || sample.source_kind !== entry.source_kind) throw new Error('审计输入或来源与当前清单不一致');
      const d = JSON.parse(fs.readFileSync(path.join(path.dirname(reportFile), sample.id + '.document.json')));
      if (hash(d) !== sample.document_sha256) throw new Error('布局文档摘要与审计记录不一致');
      const regenerated = core.defaultLayout(d), rs = core.regions(d), actual = [];
      // 用当前内核重新诊断既有文档；不能沿用过时报告中的成功分级。
      if (!same(d, regenerated.document)) throw new Error('原样重载改变了文档');
      // 搜索配额提示只在生成时出现，重载诊断不会重跑搜索，比较时排除。
      const diagnosis = list => list.map(r => [r.roomId, r.grade, sorted(r.reasons.filter(x => x !== QUOTA_NOTE))]);
      if (!same(diagnosis(sample.room_layouts), diagnosis(regenerated.results))) throw new Error('当前诊断与审计记录不一致');
      if (!sample.deterministic || !same(sample.house, regenerated.house)) throw new Error('确定性或整户通行记录不一致');
      const placement = core.placementProblems(d, rs);
      if (placement.length) invariantFailures.push({ sample: entry.id, problems: placement });
      const isRegular = (entry.tags ?? []).includes('regular');
      if (isRegular) { regular.samples.push(entry.id); if (placement.length || !regenerated.house.passed) regular.all_acceptable = false; }
      // 期望只核对地面家具；自动墙饰以其为锚点，不影响分级。
      for (const r of rs) {
        const result = regenerated.results.find(v => v.roomId === r.id), items = Object.values(d.furniture).filter(f => !core.isWallMounted(f) && inside(f,r.polygon));
        actual.push({ room_id:r.id, grade:result?.grade ?? '未分级', categories:counts(items), reasons:result?.reasons ?? (r.parentRoomId ? ['附属飘窗区域，默认留空'] : ['请选择房间用途']) });
        if (r.parentRoomId) attachments.push({ sample:entry.id,room:r.id,parent_room:r.parentRoomId,type:r.room.type });
        if (isRegular && !r.parentRoomId) {
          if (result?.grade !== '完整') regular.all_complete = false;
          if (!result || !['完整','减配'].includes(result.grade) || !result.circulation.passed) regular.all_acceptable = false;
        }
        if (!result) continue;
        grades[result.grade] = (grades[result.grade] ?? 0) + 1;
        const requirements = core.roomRequirements(d,r,items);
        for (const category of requirements.preferred) { preferredExpected++; if (items.some(f => f.categoryId === category)) preferredPlaced++; }
        for (const category of requirements.omitted) omissions.push({ sample:entry.id,room:r.id,category });
        for (const category of requirements.required) {
          expected++; if (isRegular) regular.expected++;
          if (items.some(f => f.categoryId === category)) { placed++; if (isRegular) regular.placed++; }
          else missing.push({ sample:entry.id,room:r.id,category });
        }
        if (result.grade !== '需调整' && !result.circulation.passed) invariantFailures.push({sample:entry.id,room:r.id,problem:'成功分级但通路不通过'});
      }
      const errors = compareExpectations(sample,entry,actual);
      comparisons.push({sample:entry.id,matched:!errors.length,errors});
      if (entry.source_kind === 'real_redacted') {
        realHashes.add(sample.source_sha256);
        // 标签必须有来源说明；失败样本与仅写在清单里的标签不贡献覆盖率。
        for (const tag of entry.tags ?? []) {
          const evidence = typeof entry.tag_evidence === 'string' ? entry.tag_evidence : entry.tag_evidence?.[tag];
          if (typeof evidence === 'string' && evidence.trim()) actualTags.add(tag);
        }
      }
    } catch (error) { failures.push(entry.id); inventoryErrors.push(`${entry.id}：${error.message}`); }
  }
  const missingTags = tags.filter(t => !actualTags.has(t));
  const unmatched = manifest.samples.filter(s => !comparisons.some(c => c.sample === s.id && c.matched)).map(s => s.id);
  const regularRate = regular.expected ? regular.placed / regular.expected : null;
  const gates = {
    execution_and_inputs: !failures.length && !inventoryErrors.length,
    geometry_and_circulation: !invariantFailures.length,
    real_sample_count: realHashes.size >= 10,
    real_tag_coverage: !missingTags.length,
    reviewed_expectations: !unmatched.length,
    regular_quality: regular.samples.length > 0 && regularRate >= .95 && regular.all_acceptable,
  };
  const result = { version:6, sample_scope_policy:'ordinary-flat-v1', regular_quality_policy:'standard-reduction-v1', requirement_policy:'compact-bathroom-v1', preferred_items:{expected:preferredExpected,placed:preferredPlaced,rate:preferredExpected?preferredPlaced/preferredExpected:0}, allowed_omissions:omissions,
    grade_counts:grades, auxiliary_regions:attachments, core_items:{expected,placed,rate:expected?placed/expected:0,scope:'全部样本描述统计，不替代常规户型门禁'},
    regular_core_items:{...regular,rate:regularRate,threshold:.95,passed:gates.regular_quality}, missing_core:missing,
    house_passed:report.samples.filter(s => !failures.includes(s.id) && s.house?.passed).length,total_samples:manifest.samples.length,
    missing_real_tags:missingTags,unreviewed_expectations:unmatched,expectation_comparisons:comparisons,execution_failures:failures,inventory_errors:inventoryErrors,invariant_failures:invariantFailures,
    gates,automated_gates_passed:Object.values(gates).every(Boolean),acceptance:'not_accepted',
    note:'期望必须独立复核并绑定源输入摘要；本工具不从生成结果写回期望。自动检查不代替图面、微信运行时、性能对照或阶段评审。' };
  if (outputFile) fs.writeFileSync(outputFile,JSON.stringify(result,null,2)+'\n');
  return result;
}
if (require.main === module) {
  const [report,manifest,output,...flags] = process.argv.slice(2);
  if (!output) throw new Error('用法：node scripts/report-plan-layout-quality.cjs <审计报告> <样本清单> <输出.json> [--check]');
  const result = run(report,manifest,output);
  console.log(JSON.stringify({output,grades:result.grade_counts,core:result.core_items,gates:result.gates}));
  if (flags.includes('--check') && !result.automated_gates_passed) process.exitCode = 1;
}
module.exports = { run, compareExpectations };
