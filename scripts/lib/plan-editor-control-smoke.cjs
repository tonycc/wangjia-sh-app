// 通过实际按钮事件验收；不依赖开发者工具不稳定的 Page.callMethod 代理。
module.exports = async function tapEditorControl(page, action) {
  if (!['switchMode','toggleWalk'].includes(action)) throw new Error(`不支持的编辑器验收操作：${action}`);
  const field = action === 'switchMode' ? 'mode' : 'walking';
  const before = await page.data(field);
  const expected = action === 'switchMode' ? (before === '2d' ? '3d' : '2d') : !before;
  const labels=action==='switchMode'?[expected.toUpperCase()]:[expected?'进入漫游':'返回鸟瞰'];
  const buttons = await page.$$('button');
  const texts = await Promise.all(buttons.map(button => button.text()));
  const matches = buttons.filter((_, i) => labels.includes(texts[i].trim()));
  if (matches.length !== 1) throw new Error(`编辑器按钮必须唯一：${action}，实际 ${matches.length} 个`);
  await matches[0].tap();
  // tap 回调只确认事件已投递；等待异步处理和过渡真正完成。
  for (let i = 0; i < 100; i++) {
    if (await page.data(field) === expected && !await page.data('transitioning')) return;
    await page.waitFor(100);
  }
  throw new Error(`编辑器按钮未完成状态切换：${action}`);
};
