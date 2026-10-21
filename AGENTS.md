# 仓库指南（Agent 执行约束）

本文件是 `wangjia-sh-app` 小程序独立仓库的入口说明与 agent 开发执行约束。

## 项目结构

- `miniprogram/`：小程序源码，页面由 `.json`、`.wxml`、`.wxss`、`.ts` 配套维护。
- `tests/`：Vitest 单元测试，与源码能力一一对应。
- `scripts/`：配置与契约校验脚本，不得引入对平台仓库的相对路径引用。
- `docs/`：发布手册、本地开发说明与发布记录。

## 常用命令

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run validate:project
npm run validate:ui
npm run check:ai-render-retired-paths
npm run preview:furniture
```

修改小程序代码后至少运行 `typecheck`、`lint`、`test`；涉及页面结构、配置或
资源时追加 `validate:project` 与 `validate:ui`。

户型导入、自动布局与二维家具符号的唯一实现源是 `@tonycc/plan-editor`（`vendor/tonycc-plan-editor-*.tgz`）。
小程序 `core/*` / `view2d/furniture-shapes.ts` 仅为薄 re-export；升级布局算法时换 tarball 版本并 `npm install`。
二维符号按真实尺寸（毫米）现算，黑白 CAD 线稿风格。修改包内符号后运行 `npm run preview:furniture`，
在浏览器打开生成的 `test-results/furniture-preview.html` 检查全部类别与尺寸档。

户型编辑器的 3D 视图只画参数化家具，不加载真实模型。效果图结果页的视角缩略图在
已选风格且已登录时调用 `/api/v1/plan-furniture-models`，按所选风格换取与出图绑定
一致的家具模型（`preview_lod2` GLB），由 `view3d/furniture-models.ts` 合批请求、按
内容哈希缓存，`view3d/glb.ts` 解析，截图前最多等待 8 秒；无合格资产或加载失败的
家具保持参数化外形。签名 URL 短时有效，不得持久化。

## 硬约束

- 本仓库不得引用平台仓库（`wangjia-sh`）的相对路径源码；API 类型只能通过
  `@tonycc/api-client` 精确版本包导入，且只用 `import type`。布局算法只能通过
  `@tonycc/plan-editor` 精确版本 tarball 导入，不得再维护本地算法副本。
- 不得提交任何密钥：微信 AppSecret、上传私钥、npm Token、对象存储密钥、
  真实用户手机号/openid/session token。`.npmrc` 只允许环境变量占位。
- `project.private.config.json` 仅本地使用，已被忽略，不得提交。
- 契约破坏性变更（删字段、改字段名/类型、枚举增删、状态语义变化）必须与
  平台侧兼容策略对齐，不允许小程序与后端同时发布破坏性变更。
- AI 渲染旧链（liblib、refiner、PBR 生产链、shadow 渲染链等）已退役；静态
  扫描配置在 `scripts/ai-render-retired-path-allowlist.json`，新增例外必须
  写明理由，不得扩大词表绕过检查。

## 文档语言

所有文档、注释、说明文字使用中文；代码标识符、命令、路径、协议名与第三方
专有名词可保留英文。
