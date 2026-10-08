// 由官方自动化 evaluate 在微信运行时执行；所有依赖必须在函数内部加载。
module.exports = function restartPhase({ config, phase }) {
  const page = getCurrentPages().slice(-1)[0];
  if (page?.route !== 'pkg-design/plan-editor/index' || page.store || page.sync || page.planId) return false;
  const state = getApp().__planRestartPhase = { running: true, phase, status: 'running' };
  const { emptyDocument, clone } = require('services/plan-document/model.js');
  const { PlanSync } = require('services/plan-document/sync.js');
  const { planCache, uuid } = require('services/plan-document/cloud.js');
  const owner = config.owner + '-restart-smoke';
  const storage = planCache(owner, config.plan_id);
  const check = (value, message) => { if (!value) throw new Error(message); };
  const request = (method, route, data) => new Promise((resolve, reject) => {
    wx.request({ url: config.base_url + route, method, data, timeout: 8000,
      header: { Authorization: 'Bearer ' + config.token, 'content-type': 'application/json' },
      success: r => r.statusCode < 400 ? resolve(r.data) : reject({ statusCode: r.statusCode, detail: r.data?.detail }),
      fail: e => reject(new Error(e.errMsg)),
    });
  });
  const ports = { uuid, save: cache => storage.save(cache), remove: () => storage.remove(),
    get: () => request('GET', '/api/v1/floorplans/' + config.plan_id + '/plan-document'),
    put: (id, body) => request('PUT', '/api/v1/plan-documents/' + id, body),
    delete: id => request('DELETE', '/api/v1/plan-documents/' + id),
  };
  const canonical = value => JSON.stringify(value, function (key, v) {
    if (v && typeof v === 'object' && !Array.isArray(v)) return Object.keys(v).sort().reduce((o, k) => { o[k] = v[k]; return o; }, {});
    return v;
  });
  const loseResponse = () => {
    const put = ports.put;
    ports.put = async (id, body) => { await put(id, body); throw new Error('测试注入：服务端成功后丢失响应'); };
  };
  (async () => {
    let sync;
    try {
      if (phase === 'prepare_conflict') {
        check(storage.read() === null, '测试缓存已存在，请重新启动隔离服务');
        const doc = emptyDocument(config.plan_id, config.snapshot_id, '首次上传');
        doc.nodes.a = { x: 0, y: 0 }; doc.nodes.b = { x: 6000, y: 0 };
        doc.walls.w = { a: 'a', b: 'b', thickness: 200, bottom: 0, top: 2800, structure: 'unknown' };
        sync = new PlanSync(PlanSync.fresh(doc, uuid()), ports);
        loseResponse(); await sync.flush();
        check(sync.cache.status === 'offline' && !!sync.cache.inFlight, '响应丢失后未落盘在途请求');
        const local = clone(sync.cache.document); local.name = '重启前尚未上传的编辑'; sync.edit(local);
        const remote = await ports.get(); remote.document.name = '另一客户端的较新版本';
        await request('PUT', '/api/v1/plan-documents/' + remote.id, { plan_id: config.plan_id, document: remote.document, base_revision: 1, upload_id: uuid() });
        getApp().__planRestartSentinel = config.owner;
        state.status = 'prepared';
      } else if (phase === 'recover_conflict') {
        check(getApp().__planRestartSentinel === undefined, '旧运行时内存仍存在，不能判为重启');
        const cached = storage.read();
        check(cached?.inFlight && cached.localSeq === 2 && cached.document.name === '重启前尚未上传的编辑', '重启后未读到完整文件缓存');
        const uploadId = cached.inFlight.request.upload_id;
        const writes = [], put = ports.put;
        ports.put = async (id, body) => { writes.push({ uploadId: body.upload_id, revision: body.base_revision }); return put(id, body); };
        sync = new PlanSync(cached, ports); await sync.resume();
        check(writes.length === 1 && writes[0].uploadId === uploadId && writes[0].revision === 0, '重启未复用原上传身份或跳过重放');
        check(sync.cache.status === 'conflict' && sync.cache.revision === 1, '重放错误采用 current_revision 越过冲突');
        check(sync.cache.document.name === '重启前尚未上传的编辑', '本机未上传编辑丢失');
        const remote = await ports.get();
        check(remote.revision === 2 && remote.document.name === '另一客户端的较新版本', '重启自动覆盖了远端');
        await sync.useCloud();
        check(canonical(sync.cache.document) === canonical(remote.document), '显式采用云端后的文档不一致');
        check(canonical(storage.read().document) === canonical(remote.document), '恢复后的完整缓存不一致');
        state.status = 'recovered_conflict'; state.memory_reset = true; state.replayed_requests = writes.length;
      } else if (phase === 'prepare_deleted') {
        sync = new PlanSync(storage.read(), ports);
        const doc = clone(sync.cache.document); doc.name = '成功后被删除的上传'; sync.edit(doc);
        loseResponse(); await sync.flush();
        check(sync.cache.status === 'offline' && !!storage.read().inFlight, '删除测试未保留在途上传');
        await ports.delete(sync.cache.id);
        getApp().__planRestartSentinel = config.owner;
        state.status = 'prepared';
      } else if (phase === 'recover_deleted') {
        check(getApp().__planRestartSentinel === undefined, '旧运行时内存仍存在');
        const cached = storage.read(); check(!!cached?.inFlight, '重启后在途缓存丢失');
        let code; const put = ports.put;
        ports.put = async (id, body) => { try { return await put(id, body); } catch (e) { code = e.statusCode; throw e; } };
        sync = new PlanSync(cached, ports); await sync.resume();
        check(code === 410 && sync.cache.status === 'deleted', '删除后的重启重放未命中墓碑');
        let readCode; try { await ports.get(); } catch (e) { readCode = e.statusCode; }
        check(readCode === 404, '重启复活了已删除方案');
        state.status = 'recovered_deleted'; state.memory_reset = true; state.replay_status = code;
      } else if (phase === 'cleanup') {
        storage.remove();
        const fs = wx.getFileSystemManager(), dir = wx.env.USER_DATA_PATH + '/plan-cache/system_default/' + encodeURIComponent(owner);
        let exists = true; try { fs.accessSync(dir); } catch { exists = false; }
        if (exists) fs.rmdirSync(dir, true);
        delete getApp().__planRestartSentinel;
        state.status = 'cleaned';
      } else throw new Error('未知联调阶段');
    } catch (e) { state.status = 'failed'; state.error = e.message ?? JSON.stringify(e); }
    finally { sync?.detach(); state.running = false; }
  })();
  return true;
};
