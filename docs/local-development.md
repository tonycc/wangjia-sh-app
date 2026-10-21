# 本地开发说明

本仓库（`wangjia-sh-app`）是微信小程序的独立仓库，不依赖平台仓库的父目录、
根 `node_modules` 或相对路径源码。与平台后端的联调通过 API 地址解耦。

## 首次安装

```sh
npm ci
```

默认安装直接使用仓库 `vendor/` 目录中的本地契约包归档文件
`tonycc-api-client-*.tgz`，无需额外配置包仓库凭据。

## 日常验证

```sh
npm run typecheck          # TypeScript 类型检查
npm run lint               # ESLint
npm test                   # Vitest 单元测试
npm run validate:project   # 小程序项目配置校验
npm run validate:ui        # UI 契约校验
npm run check:ai-render-retired-paths  # AI 旧路径/敏感信息静态扫描
```

## 与平台后端联调

小程序只通过 `miniprogram/config/env.ts` 中的 API 地址访问平台服务：

| 环境 | API 地址 | 说明 |
| --- | --- | --- |
| develop | `http://127.0.0.1:8001` | 本地后端 |
| trial | `https://gzzyai.com` | 体验版 |
| release | `https://gzzyai.com` | 正式版 |

本地联调步骤：

1. 在另一个目录 clone 平台仓库 `wangjia-sh`，按其 `apps/api/.env.example`
   配置 `apps/api/.env`，然后在平台仓库根目录执行 `npm run start:local`。
2. 确认 `curl http://127.0.0.1:8001/healthz` 正常。
3. 用微信开发者工具打开本仓库，开启“不校验合法域名”，使用 develop 环境联调。

小程序侧不需要平台仓库的写权限，也不需要启动管理端。

## API 契约升级

- 契约类型来自 `@tonycc/api-client` 的仓库内 tgz 包（精确版本 pin）。
- 后端契约更新后，将新的 tgz 包放入 `vendor/`，再同步修改 `package.json`
  中的精确版本路径并重新 `npm install`。
- 升级契约版本后必须执行全量验证命令；破坏性契约变更遵循平台侧的兼容策略，
  不允许小程序与后端同时发布破坏性变更。

## 布局包升级

- 布局算法与 2D 家具符号来自 `@tonycc/plan-editor` 的仓库内 tgz 包（精确版本 pin）。
- 平台仓更新包后，执行 `npm --workspace packages/plan-editor run pack:vendor`，将
  `tonycc-plan-editor-<version>.tgz` 放入本仓 `vendor/`，同步修改 `package.json` 并 `npm install`。
- 升级后至少跑 `npm test`、`npm run check:plan-performance`；涉及编辑器交互时再跑 smoke。

## 微信开发者工具配置

- `project.config.json`：已提交，包含 AppID 与编译设置。
- `project.private.config.json`：仅本地，已被 `.gitignore` 忽略，不得提交。
- 保持“启动代码自动热重载”关闭；该模式在页面切换或重新编译并发时可能销毁旧
  WebView，随后触发 `routeDone with a webviewId ... is not found`。修改代码后使用开发者
  工具的“编译”按钮刷新页面。
- 上传私钥、AppSecret 等发布凭据只保存在发布管理员本机或受保护 CI Secret 中。
- **每次全新 clone 或升级 `@tonycc/plan-editor` 后**：`npm install` → 开发者工具
  「工具 → 构建 npm」→ 再 `npm run prepare:wechat-npm`。prepare 会同步
  `miniprogram_npm/@tonycc/plan-editor`（CJS 已内嵌 polygon-clipping），并删掉
  微信误打的缺 `splaytree` 的 `polygon-clipping`。若先构建 npm 再未跑 prepare，
  户型确认页会报模块未定义或 `splaytree` 缺失。
- threejs 由 prepare 脚本放到设计分包 vendor，不要把它构建进主包 npm。

## 当前开发入口

户型确认 `pkg-design/plan-confirm/index`，编辑器 `pkg-design/plan-editor/index`，方案只保存在本机；选择风格后进入结果页 `pages/render-result/index` 逐房间出图。契约包为 `vendor/` 下精确版本的 tgz，升级时同步更新 `package.json` 并全量验证；微信开发者工具重新编译前执行 `npm run prepare:wechat-npm`。
