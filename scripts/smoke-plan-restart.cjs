// 关闭/重开本任务项目，验证微信运行时内存已清空后从文件缓存恢复。
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const automator = require('miniprogram-automator');
const runtimePhase = require('./lib/plan-sync-restart-runtime.cjs');
const execute = promisify(execFile);
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const url = new URL(config.base_url);
if (config.kind !== 'isolated_plan_document_smoke_v1' || url.hostname !== '127.0.0.1' || url.protocol !== 'http:') throw new Error('只允许隔离的回环联调服务');
const root = path.resolve(__dirname, '..');
const cli = process.env.WECHAT_DEVTOOLS_CLI ?? '/Applications/wechatwebdevtools.app/Contents/MacOS/cli';
const port = 9420, wsEndpoint = `ws://127.0.0.1:${port}`;
const output = path.resolve(process.argv[3] ?? 'test-results/plan-restart-devtools');
const report = { version: 1, status: 'blocked', generated_at: new Date().toISOString(), stages: [] };
let app;
fs.mkdirSync(output, { recursive: true });
const persist = () => fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function connect() {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    try { app = await automator.connect({ wsEndpoint }); return; }
    catch { app?.disconnect(); app = null; await pause(1000); }
  }
  throw new Error('重开项目后模拟器未能启动');
}
async function currentPage() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try { const page = await app.currentPage(); if (page) return page; }
    catch (e) { if (!String(e.message).includes('rawPath') && !String(e.message).includes('timeout')) throw e; }
    await pause(500);
  }
  throw new Error('模拟器启动后页面未就绪');
}
async function blankEditor() {
  let page = await currentPage();
  if (page?.path === 'pages/home/index') {
    try { page = await app.navigateTo('/pkg-design/plan-editor/index?planId='); }
    catch (error) { page = await currentPage(); if (page?.path !== 'pkg-design/plan-editor/index') throw error; }
  }
  if (page?.path !== 'pkg-design/plan-editor/index') throw new Error('仅允许从首页或空编辑器运行，拒绝关闭已有方案');
  const empty = await app.evaluate(() => { const p = getCurrentPages().slice(-1)[0]; return !p.planId && !p.store && !p.sync; });
  if (!empty) throw new Error('编辑器已有方案，拒绝关闭');
}
async function phase(name, expected) {
  const started = await app.evaluate(runtimePhase, { config, phase: name });
  if (!started) throw new Error('当前页面不是空编辑器');
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const state = await app.evaluate(() => getApp().__planRestartPhase);
    if (!state.running) {
      report.stages.push(state); persist();
      if (state.status !== expected) throw new Error(state.error ?? `阶段 ${name} 失败`);
      return;
    }
    await pause(300);
  }
  throw new Error(`阶段 ${name} 超时`);
}
async function restart() {
  await blankEditor();
  app.disconnect(); app = null;
  await execute(cli, ['close', '--project', root], { timeout: 20000 });
  await execute(cli, ['auto', '--project', root, '--auto-port', String(port), '--trust-project'], { timeout: 30000 });
  await connect(); await blankEditor();
}
(async () => {
  await connect(); await blankEditor();
  await phase('prepare_conflict', 'prepared');
  await restart();
  await phase('recover_conflict', 'recovered_conflict');
  await phase('prepare_deleted', 'prepared');
  await restart();
  await phase('recover_deleted', 'recovered_deleted');
  report.status = 'isolated_wechat_runtime_restart_passed';
  report.note = '两次关闭/重开指定调试项目，确认 App 内存标记消失并读取微信文件缓存；不是手机微信进程重启，不覆盖真实登录、双真机或真实户型验收。';
})().catch(error => { report.error = error.message; process.exitCode = 1; }).finally(async () => {
  if (app) {
    try { await phase('cleanup', 'cleaned'); report.cache_cleanup = 'passed'; }
    catch (e) { report.cache_cleanup = 'failed'; report.status = 'blocked'; report.cleanup_error = e.message; process.exitCode = 1; }
  } else report.cache_cleanup = 'pending_reconnect';
  persist(); app?.disconnect();
  console.log(JSON.stringify({ status: report.status, error: report.error, cache_cleanup: report.cache_cleanup, report: path.join(output, 'report.json') }));
});
