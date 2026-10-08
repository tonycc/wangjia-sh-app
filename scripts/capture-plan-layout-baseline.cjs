// 本命令只冻结当前 M2 源码，不证明或重建 M1 最终基线。
const fs = require('node:fs'), path = require('node:path');
const { capture } = require('./lib/plan-editor-source-snapshot.cjs');
const output = process.argv[2];
if (!output) throw new Error('用法：node scripts/capture-plan-layout-baseline.cjs <新快照.json>');
const value = capture();
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ purpose: value.purpose, source_sha256: value.source_sha256, files: Object.keys(value.sources).length }));
