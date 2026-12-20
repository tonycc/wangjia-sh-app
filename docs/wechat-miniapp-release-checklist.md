# 微信端发布检查手册

户型编辑器重构与方案出图已随 [v0.10.0](release-records/2026-12-20-v0.10.0.md) 正式发布。M1–M4 与布局优化的逐日验证记录已删除（2026-10-12），需要时查 Git 历史；真机性能与部署后联验见本手册 §6–§9。

## 1. 适用范围

本手册覆盖:

- 真实微信登录与手机号授权。
- 受保护页面、协议同意和底部导航。
- 户型搜索与导入、空间确认、本机方案编辑（2D/3D）、风格选择、结果页逐房间出图、任务中心恢复。
- 独立咨询提交和咨询成功页。
- 案例详情页分享（当前唯一的分享入口）。
- C 端隐私与敏感信息检查。

## 2. 前置条件

本机需要安装:

- Node.js 和 npm。
- 微信开发者工具。
- 仓库内已提交的契约包归档文件 `vendor/tonycc-api-client-*.tgz`（默认随仓库提供）。

跨仓依赖：

- 平台后端来自独立仓库 `wangjia-sh`，按其 `apps/api/.env.example` 配置本地
  `apps/api/.env`；真实微信能力只写入平台后端的本地环境变量或微信开发者工具私有配置。
- 本地联调方式见 [本地开发说明](local-development.md)。

不得提交:

- 微信 AppSecret。
- 数据库密码、对象存储密钥、AI 供应商密钥。
- 真实用户手机号、openid 或 session token。
- npm Token（`.npmrc` 只保留环境变量引用，不写明文）。

## 3. 本地服务启动

小程序本身不需要本地服务；需要联调后端时，在平台仓库 `wangjia-sh` 的本地 clone
根目录启动依赖和服务:

```sh
npm run start:local
```

确认:

- API: `http://127.0.0.1:8001`
- API 文档: `http://127.0.0.1:8001/docs`
- 管理端: `http://localhost:5173/`

健康检查:

```sh
curl http://127.0.0.1:8001/healthz
```

如需停止 Docker 依赖（在平台仓库 clone 中执行）:

```sh
docker compose -f infra/docker/docker-compose.local.yml down
```

## 4. 小程序开发者工具

用微信开发者工具打开本仓库根目录。

首次打开（或每次全新 clone / 升级 `@tonycc/plan-editor`）后：先执行
**工具 → 构建 npm**，再 `npm run prepare:wechat-npm`（顺序不能反：prepare
会同步已内嵌 clipping 的 plan-editor，并删掉缺 `splaytree` 的
`polygon-clipping`）。

本地联调时:

- 开启不校验合法域名、web-view、TLS 版本以及 HTTPS 证书。
- API 地址使用 `http://127.0.0.1:8001`（`miniprogram/config/env.ts` 的 develop 配置）。
- 确认 `project.private.config.json` 只保留在本地，不提交（已被 `.gitignore` 忽略）。
- 上传前执行 `npm run prepare:wechat-npm`。threejs、户型库与家具图标都在 `pkg-design` 分包，主包需小于 1.5MB，单文件需小于 2MB。
- 图片须小于 200KB。threejs 已放到 `devDependencies`，不要用「构建 npm」把它打进主包；若本地仍有 `miniprogram_npm/threejs-miniprogram`，prepare 脚本会删掉。prepare 会同步 `miniprogram_npm/@tonycc/plan-editor`（≥0.2.1 内嵌 clipping）。
- 效果图结果页视角缩略图的家具模型由 `/api/v1/plan-furniture-models` 按所选风格下发对象存储短时签名 URL：发布前确认设计模型存储桶的下载域名已加入小程序后台的 request 与 downloadFile 合法域名；未配置时缩略图只显示参数化家具，不报错。

## 5. 自动验证

发布前必须在本仓库根目录执行:

```sh
npm ci
npm run validate:project
npm run validate:ui
npm run typecheck
npm run lint
npm test
npm run check:ai-render-retired-paths
git diff --check
```

通过标准:

- 所有命令通过。
- 工作区没有除本地微信开发者工具配置外的未确认改动。
- C 端页面不暴露接口路径、内部标识、真实密钥或固定测试手机号。

## 6. 本地主链路验收

微信登录、手机号授权、渲染队列、AI 供应商和对象存储均走真实依赖路径。

验收步骤:

1. 打开登录页，确认品牌首页可见；勾选用户协议与隐私政策。
2. 点击微信快捷登录，使用微信手机号授权完成绑定。
3. 进入户型搜索页（plan-search），筛选并选择一个户型。
4. 进入户型确认页（pkg-design/plan-confirm），确认空间名称与用途。
5. 进入编辑器（pkg-design/plan-editor）：确认自动布置合理；移动、旋转、替换家具后退出再进入，方案从本机恢复。
6. 选择风格（style-select），进入结果页（render-result）。
7. 结果页每个房间显示视角缩略图；左下角「换个角度」可切换候选视角。
8. 选择房间提交出图，确认消耗额度；生成中显示进度，完成后显示效果图；切换房间不影响其它房间进度。
9. 失败房间可免费重试；已出图房间「重新生成」需确认扣额。
10. 退出结果页再进入，各房间最新任务恢复。
11. 从首页进入案例详情页（case-detail），点击分享，确认分享路径固定为首页。
12. 从首页「免费量房」进入独立咨询页并提交，确认不要求存在渲染任务；进入咨询成功页并返回首页。
13. 进入任务中心和任务详情，确认可查看历史任务。

通过标准:

- 任一步骤失败都应记录页面、操作和错误信息。
- 方案只保存在本机，断网时可打开并编辑已有方案。
- 分享路径不携带任务、用户或接口标识。

## 7. 微信能力验收

1. 确认小程序 AppID 为目标测试 AppID。
2. 平台后端 `apps/api/.env` 配置真实微信 AppID 与 AppSecret。
3. 点击微信快捷登录，确认 `wx.login` 能换取系统 session。
4. 点击微信手机号授权，确认手机号可绑定后进入首页。

## 8. 真机与性能验收

- 中端安卓、低端安卓、iPhone 11 各至少一台：编辑器打开、2D 拖动、3D 漫游、2D/3D 切换流畅，指标见平台仓库户型编辑器重构设计 §13.3。
- 结果页逐房间出图、轮询与图片加载正常。
- 仅首页、供应链、智能家居、我的四个 tab 落地页展示底部导航。

## 9. 异常态验收

- 出图失败、超时或同一房间已有进行中任务时有明确文案和下一步动作。
- 部分房间成功时可查看已完成图片；图片加载失败有提示。
- 网络失败时保留刷新入口；额度不足时提示。
- 独立咨询页不展示户型、风格或任务摘要。
- 不出现接口路径、内部 ID、openid 或 session token。

## 10. 隐私与敏感信息检查

人工检查登录、手机号绑定、户型搜索、户型确认、编辑器、风格选择、结果页、咨询提交与成功、任务中心与任务详情、我的、用户协议与隐私政策页。

通过标准:

- 不展示内部任务 ID、openid、session token、AppSecret、真实密钥或供应商内部信息、固定测试手机号。
- 分享路径固定为首页，不携带内部标识。
- 户型搜索页仅申请模糊位置权限，拒绝授权后仍可手动选城；小程序后台已开通 `getFuzzyLocation`，隐私保护指引与 `app.json.requiredPrivateInfos` 声明一致。

## 11. 验收结论记录

```text
验收日期:
验收人:
环境: Local / Production
API 地址:
小程序 AppID 后四位:
自动验证结果:
主链路结果:
真机与性能结果:
异常态结果:
分享结果:
独立咨询提交结果:
隐私检查结果:
结论: 通过 / 不通过
遗留问题:
截图或录屏位置:
```
