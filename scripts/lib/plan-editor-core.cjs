// 仅供 Node 验收工具使用；通过项目固定的 TypeScript 依赖加载实际内核。
// 布局算法唯一源为 @tonycc/plan-editor（vendor tarball）。
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '../../miniprogram');
const previous = require.extensions['.ts'];
require.extensions['.ts'] = (module, filename) => {
  if (!filename.startsWith(root + path.sep)) {
    if (previous) return previous(module, filename);
    throw new Error('验收工具仅允许加载本仓小程序 TypeScript 源码');
  }
  const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  });
  module._compile(result.outputText, filename);
};
try {
  module.exports = {
    ...require('../../miniprogram/pkg-design/lib/plan-editor/core/room-requirements.ts'),
    ...require('../../miniprogram/pkg-design/lib/plan-editor/core/import.ts'),
    ...require('../../miniprogram/pkg-design/lib/plan-editor/core/circulation.ts'),
    ...require('../../miniprogram/pkg-design/lib/plan-editor/core/layout.ts'),
    ...require('../../miniprogram/pkg-design/lib/plan-editor/core/projection.ts'),
    ...require('../../miniprogram/pkg-design/lib/plan-editor/core/rules.ts'),
  };
} finally {
  if (previous) require.extensions['.ts'] = previous;
  else delete require.extensions['.ts'];
}
