// 此函数由 automator 序列化至小程序运行；只能释放本次创建且从未保存的临时文档。
module.exports = function clearTemporaryEditor(token, initialData) {
  const p = getCurrentPages().slice(-1)[0];
  if (!p || p.route !== 'pkg-design/plan-editor/index' || p.__planEditorSmokeToken !== token
    || p.planId || p.localPlan || !['synthetic-runtime-only', 'redacted-sample-runtime-only'].includes(p.store?.document.source.kujialePlanId))
    return { cleared: false, reason: '页面或临时样本身份不匹配，保留当前方案' };
  p.stopTransition(); p.stopJoystick(); clearTimeout(p.timer);
  p.three?.dispose();
  if (p.ctx) p.ctx.clearRect(0, 0, p.ctx.canvas.width, p.ctx.canvas.height);
  p.three = null; p.ctx = null; p.background = undefined; p.viewport = null;
  p.store = null; p.roomRegions = null; p.validatedDocument = null; p.preview = null;
  p.drag = null; p.guides = []; p.problemIds = new Set(); p.panelKey = ''; p.importIssues = [];
  p.setData(initialData);
  delete p.__planEditorSmokeToken;
  return { cleared: true };
};
