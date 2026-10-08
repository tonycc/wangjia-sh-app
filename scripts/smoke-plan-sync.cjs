// 实际微信文件系统 + wx.request + PlanSync；只连接隔离联调服务，不使用用户登录态。
const fs = require('node:fs');
const path = require('node:path');
const automator = require('miniprogram-automator');
const manifestFile = process.argv[2];
if (!manifestFile) throw new Error('请指定隔离联调服务生成的临时 manifest');
const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const url = new URL(manifest.base_url);
if (manifest.kind !== 'isolated_plan_document_smoke_v1' || url.hostname !== '127.0.0.1' || url.protocol !== 'http:') throw new Error('仅允许本地隔离联调服务');
const endpoint = process.argv[3] ?? 'ws://127.0.0.1:9420';
const output = path.resolve(process.argv[4] ?? 'test-results/plan-sync-devtools');
const report = { version: 1, status: 'blocked', generated_at: new Date().toISOString(), stages: [] };
fs.mkdirSync(output, { recursive: true });
let app, navigated = false;
const timer = setTimeout(() => { report.error = '同步联调超过 60 秒'; finish(); process.exit(1); }, 60000);
function finish() {
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  app?.disconnect(); clearTimeout(timer);
}
(async () => {
  app = await automator.connect({ wsEndpoint: endpoint });
  let page = await app.currentPage();
  if (page?.path === 'pages/home/index') {
    page = await app.navigateTo('/pkg-design/plan-editor/index?planId=');
    navigated = true;
    await page.waitFor(300);
  }
  if (page?.path !== 'pkg-design/plan-editor/index') throw new Error('请先打开无户型的空编辑器，以加载设计分包');
  const started = await app.evaluate(config => {
    const page = getCurrentPages().slice(-1)[0];
    if (page.store || page.sync || page.planId || getApp().__planSyncSmoke?.running) return false;
    const state = getApp().__planSyncSmoke = { running: true, stages: [], status: 'running' };
    const { emptyDocument, clone } = require('services/plan-document/model.js');
    const { PlanSync } = require('services/plan-document/sync.js');
    const { planCache, uuid } = require('services/plan-document/cloud.js');
    const { defaultLayout } = require('pkg-design/lib/plan-editor/core/layout.js');
    const owners = [config.owner + '-smoke-a', config.owner + '-smoke-b'];
    const stores = owners.map(owner => planCache(owner, config.plan_id));
    const clients = [];
    const check = (value, message) => { if (!value) throw new Error(message); };
    const request = (method, route, data) => new Promise((resolve, reject) => {
      wx.request({ url: config.base_url + route, method, data,
        header: { Authorization: 'Bearer ' + config.token, 'content-type': 'application/json' },
        success: r => r.statusCode < 400 ? resolve(r.data) : reject({ statusCode: r.statusCode, detail: r.data?.detail }),
        fail: e => reject(new Error(e.errMsg)),
      });
    });
    const ports = stores.map(storage => ({ uuid, save: c => storage.save(c), remove: () => storage.remove(),
      get: () => request('GET', '/api/v1/floorplans/' + config.plan_id + '/plan-document'),
      put: (id, body) => request('PUT', '/api/v1/plan-documents/' + id, body),
      delete: id => request('DELETE', '/api/v1/plan-documents/' + id),
    }));
    // 自动化 evaluate 不等待 Promise；运行状态由外部有界轮询读取。
    (async () => {
      try {
        const d = emptyDocument(config.plan_id, config.snapshot_id, '微信合成保存联调');
        const points = [[0, 0], [6000, 0], [6000, 6000], [0, 6000]];
        points.forEach(([x, y], i) => {
          d.nodes['n' + i] = { x, y };
          d.walls['w' + i] = { a: 'n' + i, b: 'n' + (i + 1) % 4, thickness: 200, bottom: 0, top: 2800, structure: 'unknown' };
        });
        d.rooms.r = { type: 'bedroom', name: '合成卧室', floorMaterialId: 'floor-wood-1', floorElevation: 0, ceilingHeight: 2800, anchor: { x: 3000, y: 3000 } };
        const doc = defaultLayout(d).document;
        const neverCreated = uuid();
        await ports[0].delete(neverCreated);
        const lateCreate = new PlanSync(PlanSync.fresh(doc, neverCreated), ports[0]);
        clients.push(lateCreate);
        await lateCreate.flush();
        check(lateCreate.cache.status === 'deleted', '无来源墓碑未拒绝本用户合法迟到创建');
        state.stages.push('source_less_tombstone_rejects_late_create_410');
        let a = new PlanSync(PlanSync.fresh(doc, uuid()), ports[0]);
        let b = new PlanSync(PlanSync.fresh(doc, uuid()), ports[1]);
        clients.push(a, b);
        await Promise.all([a.flush(), b.flush()]);
        if (a.cache.status === 'competition') {
          [a, b] = [b, a];
          [ports[0], ports[1]] = [ports[1], ports[0]];
          [stores[0], stores[1]] = [stores[1], stores[0]];
        }
        check(a.cache.status === 'synced' && b.cache.status === 'competition', '并发创建必须恰有一个成功和一个竞争');
        state.stages.push('concurrent_create_single_winner');
        const remote = await ports[0].get();
        // 服务端补齐可选 null 字段，比较规范化后的文档并保留实际尺寸。
        check(remote.document.furniture['auto-r-0'].width === doc.furniture['auto-r-0'].width, '家具规格保存发生变化');
        check(stores[0].read().revision === 1, '微信缓存重读版本错误');
        state.stages.push('create_http_and_wx_cache');
        check(b.cache.status === 'competition', '未识别创建竞争');
        await b.useCloud(); check(b.cache.id === a.cache.id, '未切换到云端实例');
        state.stages.push('creation_competition');
        const move = clone(a.cache.document); move.furniture['auto-r-0'].x += 100;
        a.edit(move); await a.flush(); check(a.cache.revision === 2, '移动后保存失败');
        const stale = clone(b.cache.document); stale.name = '客户端 B 的旧版本编辑';
        b.edit(stale); await b.flush(); check(b.cache.status === 'conflict', '未识别修订冲突');
        await b.useCloud(); check(b.cache.document.furniture['auto-r-0'].x === move.furniture['auto-r-0'].x, '云端移动位置不一致');
        state.stages.push('revision_conflict_and_use_cloud');
        const lost = clone(a.cache.document); lost.name = '响应丢失后恢复';
        a.edit(lost);
        let drop = true;
        const originalPut = ports[0].put;
        ports[0].put = async (id, body) => { const result = await originalPut(id, body); if (drop) { drop = false; throw new Error('测试注入：服务端成功后丢失响应'); } return result; };
        await a.flush(); check(a.cache.status === 'offline' && !!a.cache.inFlight, '在途请求未保留');
        const persisted = stores[0].read(), oldId = persisted.id, oldWrite = clone(persisted.inFlight.request);
        a = new PlanSync(persisted, ports[0]); clients.push(a);
        await a.resume(); check(a.cache.status === 'synced' && a.cache.revision === 3, '缓存重建后幂等恢复失败');
        check(!stores[0].read().inFlight, '重放确认后未清除在途请求');
        state.stages.push('lost_response_cache_reopen_replay');
        await b.resume(); await b.delete(); check(b.cache.status === 'deleted' && stores[1].read() === null, '删除或缓存清除失败');
        const late = clone(a.cache.document); late.name = '删除后的迟到修改';
        a.edit(late); await a.flush(); check(a.cache.status === 'deleted', '旧客户端未收到墓碑');
        let code; try { await ports[0].put(oldId, oldWrite); } catch (e) { code = e.statusCode; }
        check(code === 410, '旧上传重放绕过墓碑');
        await a.saveAsNew(); check(a.cache.status === 'synced' && a.cache.id !== oldId, '删除后另存失败');
        code = undefined; try { await ports[0].put(oldId, oldWrite); } catch (e) { code = e.statusCode; }
        check(code === 410, '新建后旧实例请求未被拒绝');
        state.stages.push('delete_recreate_late_replay_410');
        state.status = 'isolated_wechat_http_sync_passed';
      } catch (e) {
        state.status = 'failed'; state.error = e.message ?? JSON.stringify(e);
      } finally {
        for (const client of clients) client.detach();
        const fileSystem = wx.getFileSystemManager();
        try {
          for (let i = 0; i < stores.length; i++) {
            stores[i].remove();
            const dir = wx.env.USER_DATA_PATH + '/plan-cache/system_default/' + encodeURIComponent(owners[i]);
            try { fileSystem.accessSync(dir); } catch { continue; }
            fileSystem.rmdirSync(dir, true);
          }
          state.cache_cleanup = 'passed';
        } catch (e) { state.cache_cleanup = 'failed'; state.status = 'failed'; state.error = e.message; }
        state.running = false;
      }
    })();
    return true;
  }, manifest);
  if (!started) throw new Error('编辑器已有方案或测试运行中，拒绝干扰');
  for (let i = 0; i < 100; i++) {
    const result = await app.evaluate(() => getApp().__planSyncSmoke);
    if (!result.running) { Object.assign(report, result); break; }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  if (report.status !== 'isolated_wechat_http_sync_passed') throw new Error(report.error ?? '运行时检查未完成');
  report.note = '真实微信 wx.request/文件系统与后端文档路由；合成数据、临时 SQLite、替代鉴权、同一模拟器内两个逻辑客户端，不等同真实登录、进程重启、双真机或真实户型验收。';
})().catch(error => { report.error = error.message; process.exitCode = 1; }).finally(async () => {
  if (app && navigated) { try { await app.navigateBack(); } catch { /* 不持有用户方案。 */ } }
  finish();
  console.log(JSON.stringify({ status: report.status, stages: report.stages, error: report.error, report: path.join(output, 'report.json') }));
});
