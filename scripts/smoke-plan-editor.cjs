const tapEditorControl = require('./lib/plan-editor-control-smoke.cjs');
// 微信开发者工具运行态检查；不会登录、修改方案或发送发布请求。
const fs = require('node:fs');
const path = require('node:path');
const smokeToken = require('node:crypto').randomUUID();
const clearTemporaryEditor = require('./lib/plan-editor-smoke-cleanup.cjs');
const MiniProgram = require('miniprogram-automator/out/MiniProgram').default;
// 固定 SDK 的诊断连接用于保留 SDKVersion 缺失的原始原因，不跳过版本校验。
const Connection = require('miniprogram-automator/out/Connection').default;
const synthetic = process.argv.includes("--synthetic");
const editingEnabled = process.argv.includes("--editing");
const instancesEnabled = process.argv.includes("--instances");
if (instancesEnabled && !synthetic) throw new Error("--instances 仅允许 --synthetic 临时样本");
if (editingEnabled && !synthetic) throw new Error("--editing 仅允许 --synthetic 临时样本");
const performanceEnabled = process.argv.includes("--performance");
const sampleFlag = process.argv.find(v => v.startsWith("--sample="));
const sample = sampleFlag ? JSON.parse(fs.readFileSync(path.resolve(sampleFlag.slice(9)), "utf8")) : null;
if (sampleFlag && synthetic) throw new Error("--sample 与 --synthetic 不能同时使用");
if (performanceEnabled && !synthetic && !sample) throw new Error("性能采样只允许临时样本，避免改变已有方案视角");
const temporarySample = synthetic || !!sample;
const args = process.argv.slice(2).filter(v => v !== "--synthetic" && v !== "--performance" && v !== "--editing" && v !== "--instances" && !v.startsWith("--sample="));
const endpoint = args[0] ?? 'ws://127.0.0.1:9420';
const output = path.resolve(args[1] ?? 'test-results/plan-editor-devtools');
const report = { version: 1, generated_at: new Date().toISOString(), status: 'blocked', stages: [] };
let connection, app, originalMode, initialData, syntheticAttached = false, navigated = false;
fs.mkdirSync(output, { recursive: true });
const persist = () => fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
// 当前开发者工具的整页截图可能超时；直接导出实际画布像素供人工核验。
async function captureCanvas(mode) {
  const dataUrl = await app.evaluate(mode => {
    const p = getCurrentPages().slice(-1)[0];
    if (mode === '3d') p.three.draw();
    const canvas = mode === '3d' ? p.three.renderer.domElement : p.ctx.canvas;
    if (!canvas || typeof canvas.toDataURL !== 'function') throw new Error('画布不支持导出 PNG');
    return canvas.toDataURL('image/png');
  }, mode);
  if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error('画布未返回 PNG');
  fs.writeFileSync(path.join(output, `editor-${mode}.png`), Buffer.from(dataUrl.split(',')[1], 'base64'));
  report.stages.push(`canvas_${mode}_captured`);
}
async function measure(mode) {
  const values = [];
  for (let i = 0; i < 16; i++) {
    const elapsed = await app.evaluate(mode => {
      const p = getCurrentPages().slice(-1)[0], perf = wx.getPerformance();
      const start = perf.now();
      if (mode === '3d') p.three.orbit(1, 0);
      else p.redraw();
      return perf.now() - start;
    }, mode);
    if (i >= 6) values.push(elapsed);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const sorted = values.sort((a,b) => a-b);
  report.performance ??= {};
  report.performance[mode] = { cpu_render_submission_ms: { count: sorted.length, p50: sorted[5], p95: sorted[9], max: sorted[9] } };
}
const watchdog = setTimeout(() => {
  report.error = '自动化操作超过 90 秒；请检查模拟器、基础库与编译错误。';
  persist(); app?.disconnect(); connection?.dispose(); process.exit(1);
}, 90000);
(async () => {
  connection = await Connection.create(endpoint);
  const send=connection.send.bind(connection);
  connection.send=async(method,args)=>{try{return await send(method,args);}catch(error){report.failed_method??=method;throw error;}};
  const info = await connection.send('Tool.getInfo');
  report.tool = { version: info.version, SDKVersion: info.SDKVersion ?? null };
  report.stages.push('automation_port_connected');
  if (!info.SDKVersion) throw new Error('开发者工具未返回 SDKVersion，尚不能确认小程序已编译运行；请检查模拟器与基础库加载状态。');
  // 沿用诊断连接并执行 SDK 原有版本校验，避免关闭后立即重连导致工具超时。
  app = new MiniProgram(connection);
  await app.checkVersion();
  report.stages.push("runtime_version_checked");
  connection = null;
  const errors = [];
  app.on('exception', event => errors.push(String(event.message ?? event.exception?.text ?? '小程序运行异常')));
  let page = await app.currentPage();
  report.stages.push("current_page_received");
  if (temporarySample) {
    if (page?.path === 'pages/home/index') {
      let navigationTimer;
      try {
        // 导航回调可能丢失；限时等待后仍必须核对实际页面及下方空文档保护。
        page = await Promise.race([app.navigateTo('/pkg-design/plan-editor/index?planId='),
          new Promise((_, reject) => { navigationTimer = setTimeout(() => reject(new Error('navigation_response_wait_elapsed')), 5000); })]);
      }
      catch(error) {
        // 部分开发者工具在跳转已完成后漏回导航响应；只读确认目标页，随后仍执行空文档保护。
        if(error.message!=='navigation_response_wait_elapsed'&&!String(error.message).includes('timeout waiting for automator response'))throw error;
        const arrived=await app.currentPage();
        if(arrived?.path!=='pkg-design/plan-editor/index')throw error;
        page=arrived;
        report.navigation_recovery={error:error.message,verified_page:page.path};
        report.stages.push('navigation_timeout_arrived_verified');
      }
      finally { clearTimeout(navigationTimer); }
      navigated = true;
    }
    if (page?.path !== 'pkg-design/plan-editor/index') throw new Error('样本冒烟仅可从首页或空编辑器开始，避免影响已打开方案。');
    await page.waitFor(300);
    initialData = await app.evaluate(() => getCurrentPages().slice(-1)[0].data);
    const attached = await app.evaluate((snapshot, token) => {
      const p = getCurrentPages().slice(-1)[0];
      if (p.planId || p.store || p.localPlan) return false;
      const { emptyDocument } = require('pkg-design/lib/plan-editor/core/model.js');
      const { defaultLayout } = require('pkg-design/lib/plan-editor/core/layout.js');
      const { EditorStore } = require('pkg-design/lib/plan-editor/core/store.js');
      const { regions } = require('pkg-design/lib/plan-editor/core/projection.js');
      let d = emptyDocument('synthetic-runtime-only', '00000000-0000-4000-8000-000000000001', '合成冒烟（不保存）');
      const points = [[0, 0], [6000, 0], [6000, 6000], [0, 6000]];
      points.forEach(([x, y], i) => {
        d.nodes['n' + i] = { x, y };
        d.walls['w' + i] = { a: 'n' + i, b: 'n' + (i + 1) % 4, thickness: 200, bottom: 0, top: 2800, structure: 'unknown' };
      });
      d.rooms.r = { type: 'bedroom', name: '合成卧室', floorMaterialId: 'floor-wood-1', floorElevation: 0, ceilingHeight: 2800, anchor: { x: 3000, y: 3000 } };
      d.openings.d = { wallId: 'w0', offset: 1000, width: 900, sill: 0, head: 2100, kind: 'swing_door', hinge: 'start', swingSide: 'left' };
      d.openings.w = { wallId: 'w2', offset: 3000, width: 1600, sill: 900, head: 2200, kind: 'window' };
      if (snapshot) {
        if(snapshot.schemaVersion===1&&snapshot.nodes&&snapshot.walls&&snapshot.rooms){
          d=JSON.parse(JSON.stringify(snapshot));
          d.source.kujialePlanId='redacted-sample-runtime-only';
        }else{
          const { importStructure } = require('pkg-design/lib/plan-editor/core/import.js');
          d = importStructure(snapshot.structure_snapshot??snapshot, 'redacted-sample-runtime-only', '脱敏户型样本').document;
        }
        // 始终从结构生成，不能把夹具或本机旧家具当成优化后的结果。
        d.furniture={};
      }
      const generated=defaultLayout(d);
      const { layoutDiagnostics }=require('pkg-design/lib/plan-editor/core/layout-diagnostics.js');
      const diagnostic=layoutDiagnostics(generated.document);
      if(generated.results.some(r=>r.grade!==diagnostic.results.find(v=>v.roomId===r.roomId)?.grade))throw new Error('新生成与重载诊断分级不一致');
      p.store = new EditorStore(generated.document, () => p.redraw());
      p.__planEditorSmokeToken = token;
      p.roomRegions = regions(p.store.document);
      p.setData({ loading: false, error: '', status: '样本冒烟，不保存', readonly: false }, () => p.createCanvas());
      return {fresh:true,rooms:generated.results,house:generated.house,diagnostics:diagnostic.results};
    }, sample, smokeToken);
    if (!attached) throw new Error('当前编辑器已有方案，拒绝覆盖；请先退出到首页。');
    syntheticAttached = true;
    report.freshGeneration=attached;
    report.sample = sample ? 'provided_redacted_runtime_only' : 'synthetic_runtime_only';
    for (let i = 0; i < 20; i++) {
      if (await app.evaluate(() => { const p = getCurrentPages().slice(-1)[0]; return !!p.ctx && !!p.viewport; })) break;
      await page.waitFor(100);
    }
  }
  report.page = page?.path ?? null;
  if (page?.path !== 'pkg-design/plan-editor/index') throw new Error('请在独立工作区打开待验收户型编辑器，再运行本命令；工具不自动选择真实用户方案。');
  const state = await page.data();
  if (state.loading || state.error) throw new Error('编辑器尚未加载完成或显示错误，请先检查页面提示。');
  const canvas = await app.evaluate(() => {
    const page = getCurrentPages().slice(-1)[0];
    const { analyzeCirculation } = require('pkg-design/lib/plan-editor/core/circulation.js');
    return { house: page.store ? analyzeCirculation(page.store.document).house : null, ready: !!page.ctx && !!page.viewport, roomCount: Object.keys(page.store?.document.rooms ?? {}).length, furnitureCount: Object.keys(page.store?.document.furniture ?? {}).length };
  });
  report.canvas2d = canvas;
  if (!canvas.ready || !canvas.roomCount) throw new Error('2D 画布或房间未就绪');
  report.stages.push('editor_2d_ready');
  originalMode = state.mode;
  if (state.mode !== '3d') await tapEditorControl(page, 'switchMode');
  for(let i=0;i<80;i++){if(!await page.data('transitioning'))break;await page.waitFor(100);}
  const projection = await app.evaluate(() => {
    const page = getCurrentPages().slice(-1)[0];
    return { ready: !!page.three, mode: page.data.mode, error: page.data.error || null };
  });
  report.projection = projection;
  if (!projection.ready || projection.mode !== '3d' || projection.error) throw new Error('3D 投影初始化失败');
  report.stages.push('editor_3d_ready');
  if (temporarySample) {
    const edited = await app.evaluate(() => {
      const p = getCurrentPages().slice(-1)[0], id = Object.keys(p.store.document.furniture)[0];
      if (!id) return false;
      const before = JSON.stringify(p.store.document), item = p.store.document.furniture[id];
      const previousMesh = p.three.entities.get(id)?.group;
      const batches=()=>JSON.stringify([...p.three.instances.batches.values()].map(b=>b.poseKey));
      const previousInstances=batches();
      p.store.move(id, item.x + 100, item.y + 100);
      const moved = p.store.document.furniture[id].x === item.x + 100 && (previousMesh !== p.three.entities.get(id)?.group || previousInstances !== batches());
      p.undo();
      const undone = JSON.stringify(p.store.document) === before;
      p.redo();
      const redone = p.store.document.furniture[id].x === item.x + 100;
      p.undo();
      return moved && undone && redone && !p.localPlan;
    });
    if (!edited) throw new Error('样本编辑、3D 重投影或撤销重做检查失败');
    report.stages.push(sample ? 'sample_move_3d_undo_redo_passed' : 'synthetic_move_3d_undo_redo_passed');
  }
  if (performanceEnabled) await measure('3d');
  await captureCanvas('3d');
  await tapEditorControl(page, 'switchMode');
  for(let i=0;i<80;i++){if(!await page.data('transitioning'))break;await page.waitFor(100);}
  if (performanceEnabled) await measure('2d');
  await captureCanvas('2d');
  if (temporarySample) {
    const diagnostic = await app.evaluate(() => {
      const p = getCurrentPages().slice(-1)[0], id = Object.keys(p.store.document.furniture)[0];
      if (!id || p.localPlan) return false;
      const item = p.store.document.furniture[id], before = JSON.stringify(p.store.document), issues = JSON.stringify(p.data.issues);
      p.store.move(id, item.x + 100000, item.y + 100000);
      const changed = JSON.stringify(p.data.issues) !== issues && p.problemIds.has(id);
      p.undo();
      return changed && JSON.stringify(p.data.issues) === issues && JSON.stringify(p.store.document) === before;
    });
    if (!diagnostic) throw new Error('编辑后问题提示或撤销后的分级恢复检查失败');
    report.stages.push('dynamic_diagnostics_undo_restored');
  }
  if (editingEnabled) {
    await require("./lib/plan-editor-editing-smoke.cjs")(app, page, report, captureCanvas);
    await require("./lib/plan-editor-room-smoke.cjs")(app, page, report, captureCanvas);
  }
  if (instancesEnabled) {
    if(await page.data('mode')!=='3d')await tapEditorControl(page, 'switchMode');
    for(let i=0;i<80;i++){if(!await page.data('transitioning'))break;await page.waitFor(100);}
    if(await page.data('transitioning')||await page.data('mode')!=='3d')throw new Error('实例验收需要完整 3D 视角');
    await require("./lib/plan-editor-instancing-smoke.cjs")(app, report, output);
    await require("./lib/plan-editor-candidate-smoke.cjs")(app, report);
  }
  if (errors.length) throw new Error(`检测到 ${errors.length} 条小程序运行异常`);
  report.status = sample ? 'provided_sample_simulator_smoke_passed' : synthetic ? 'synthetic_simulator_smoke_passed' : 'simulator_smoke_passed';
  if (performanceEnabled) report.performance_note = '开发者工具真实画布：6轮预热、10轮测量；自动化端间隔50ms触发2D页面重绘/3D相机交互，记录CPU提交耗时；不代表GPU完成耗时或真机FPS。后台模拟器定时器受限，不报告帧率。';
  if (editingEnabled) report.editing_note = '真实微信移动、旋转、替换、撤销及漫游处理，合成数据且不保存；不等于 M2 全量功能、布局质量或真机验收。';
  report.note = '只证明当前模拟器的 2D/3D 初始化；不等于保存联调、10 套样本或真机帧率验收。';
})().catch(error => {
  report.error = error.message;
  process.exitCode = 1;
}).finally(async () => {
  if (app && originalMode) {
    try { const page = await app.currentPage(); if (page?.path === 'pkg-design/plan-editor/index' && await page.data('mode') !== originalMode) await tapEditorControl(page, 'switchMode'); } catch { /* 页面退出时不再恢复视角。 */ }
  }
  if (app && syntheticAttached) {
    try {
      // 先释放本次临时文档，再尝试退出。导航失败不能留下下次无法覆盖的测试实例。
      report.cleanup = await app.evaluate(clearTemporaryEditor, smokeToken, initialData);
      if (!report.cleanup.cleared) throw new Error(report.cleanup.reason);
      if (navigated) {
        let timer;
        try {
          await Promise.race([app.navigateBack(), new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('cleanup_navigation_wait_elapsed')), 3000);
          })]);
        } catch (error) { report.cleanup.navigation_error = error.message; }
        finally { clearTimeout(timer); }
      }
      // 导航回调不可靠，实际页面必须已离开编辑器，或确实恢复成无方案的空编辑器。
      const page = await app.currentPage();
      report.cleanup.page = page?.path ?? null;
      report.cleanup.verified = !!page && (page.path !== 'pkg-design/plan-editor/index' || await app.evaluate(() => {
        const p = getCurrentPages().slice(-1)[0]; return !p.planId && !p.localPlan && !p.store && !p.__planEditorSmokeToken;
      }));
      if (!report.cleanup.verified) throw new Error('未能确认临时文档已清理');
    } catch (error) {
      report.runtime_status = report.status;
      report.status = 'cleanup_failed';
      report.error = `临时样本清理失败：${error.message}`;
      process.exitCode = 1;
    }
  }
  persist();
  console.log(JSON.stringify({ status: report.status, report: path.join(output, 'report.json'), error: report.error }));
  app?.disconnect(); connection?.dispose(); clearTimeout(watchdog);
});
