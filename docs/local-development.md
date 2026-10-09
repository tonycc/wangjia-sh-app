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

## 微信开发者工具配置

- `project.config.json`：已提交，包含 AppID 与编译设置。
- `project.private.config.json`：仅本地，已被 `.gitignore` 忽略，不得提交。
- 保持“启动代码自动热重载”关闭；该模式在页面切换或重新编译并发时可能销毁旧
  WebView，随后触发 `routeDone with a webviewId ... is not found`。修改代码后使用开发者
  工具的“编译”按钮刷新页面。
- 上传私钥、AppSecret 等发布凭据只保存在发布管理员本机或受保护 CI Secret 中。
- **每次全新 clone 后首次打开项目，必须执行“工具 → 构建 npm”**：3D 空间预览组件
  依赖 `threejs-miniprogram`，未构建 npm 时空间预览画布会空白（页面其他区域正常）。


## M3 旧链路清理（2026-10-08）

开发入口统一为 `pkg-design/plan-editor/index`；原户型确认、布局确认与渲染空间页面及其组件已删除。风格选择进入编辑器，历史渲染结果保留查看与失败重试，取消“重新生成”的旧页面跳转。没有恢复改墙、导出、我的方案或手动测量。

本地契约包精确升级为 `vendor/tonycc-api-client-0.22.0.tgz`，匹配平台 M3。该版本移除旧布局、prepare、预览产物和建单合同；请勿搭配旧客户端发布。旧缓存键不再读取，云端方案文档不受影响。微信开发者工具重新编译前需执行 `npm ci`、`npm run prepare:wechat-npm`。发布、主数据库迁移与 M4 真机验收尚未执行。
