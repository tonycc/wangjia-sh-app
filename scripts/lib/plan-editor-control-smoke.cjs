// 通过实际按钮事件验收；不依赖开发者工具不稳定的 Page.callMethod 代理。
module.exports = async function tapEditorControl(page, action) {
  if (action !== 'switchMode') throw new Error(`不支持的编辑器验收操作：${action}`);
  const field = 'mode';
  const before = await page.data(field);
  const expected = before === '2d' ? '3d' : '2d';
  const labels = [expected.toUpperCase()];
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
