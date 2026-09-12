# wangjia-sh-app

AI 装修渲染平台 C 端微信小程序的唯一源码仓库。本仓库与平台仓库 `wangjia-sh`
分离，独立管理源码权限、分支保护、发布凭据与发布节奏。

平台仓库中的旧小程序目录已下线；迁移背景见
[docs/archive/migration/authority-switch-announcement.md](docs/archive/migration/authority-switch-announcement.md)。

## 仓库结构

- `miniprogram/`：小程序源码（页面、组件、服务、资源）。
- `tests/`：Vitest 单元测试。
- `scripts/`：项目配置校验、UI 契约校验、AI 旧路径静态扫描等。
- `docs/`：开发、发布、设计与历史归档文档；总索引见 `docs/README.md`。
- `project.config.json`：微信开发者工具项目配置（可提交）。
- `project.private.config.json`：本地私有配置（不提交）。

## 快速开始

```sh
npm ci
npm run typecheck && npm run lint && npm test && npm run check:ai-render-retired-paths
```

默认安装使用仓库内的契约包归档文件，无需额外拉取平台源码。

详见 [文档索引](docs/README.md)、[本地开发说明](docs/local-development.md)、
[发布检查手册](docs/wechat-miniapp-release-checklist.md) 与
[发布流程与版本约定](docs/release-process.md)。

## 关键约定

- API 契约类型来自仓库内固定版本的 `@tonycc/api-client` tgz 包，
  仅 `import type` 使用；升级契约版本即更新 `vendor/` 包文件、`package.json`
  并全量验证。
- 小程序通过 `miniprogram/config/env.ts` 的 API 地址访问平台后端，
  不依赖平台仓库源码。
- 分支与发布治理（约定式保护，团队扩张时升级为技术强制）：`main` 为受保护分支，
  禁直推，CI 全绿才能合并；发布 tag（`v*`）仅发布管理员创建。
- 任何密钥、上传私钥、AppSecret 不得提交；Secret 仅在受保护 CI 环境或
  发布管理员本机持有。
