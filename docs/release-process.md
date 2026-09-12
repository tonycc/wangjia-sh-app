# 发布流程与版本约定

本文档固化微信小程序（本仓库）的版本号、tag、提交 SHA、契约包版本与发布记录
规则。发布动作（体验版/正式版）仅由发布管理员执行。

相关文档：

- [文档索引](README.md)
- [微信端发布检查手册](wechat-miniapp-release-checklist.md)
- [发布记录目录](release-records/README.md)

## 角色

| 角色 | 职责 | 当前担任者 |
| --- | --- | --- |
| 开发 | 特性分支开发、提 PR | 仓库成员 |
| 发布管理员 | 打 tag、微信开发者工具上传、体验版设置、正式版提交审核与发布 | 仓库所有者 |
| 审批 | 正式发布前的记录复核（单人期由发布管理员自查并留痕） | 仓库所有者 |

微信公众平台侧角色（项目成员、体验成员、发布操作）与仓库角色分开管理；
小程序 AppSecret、上传私钥只保存在发布管理员本机，不进入任何仓库或 CI。

## 版本号与 tag

- 小程序版本号维护在根 `package.json` 的 `version` 字段，遵循 semver。
- 每次上传微信开发者工具前递增版本号，并在提交中说明变更内容。
- 上传体验版或正式版后，在对应提交打 tag：`v<version>`（例如 `v0.2.0`）。
- tag 与发布记录一一对应；不得删除或移动已发布的 tag。

## 每次发布必须记录的可追溯信息

- 小程序版本号与 git tag。
- 提交 SHA（`git rev-parse HEAD`）。
- 契约包版本（`package.json` 中 `@tonycc/api-client` 的精确版本）。
- 微信侧版本：开发者工具上传版本号、体验版/审核/发布状态与时间。
- 验收结论（按 `docs/wechat-miniapp-release-checklist.md` 第 11 节模板）。

## 发布记录模板

每次体验版/正式版发布，在 `docs/release-records/` 新建
`YYYY-MM-DD-v<version>.md`，也可先参考 [发布记录目录](release-records/README.md)
中的最近样例。内容：

```text
发布日期:
发布类型: 体验版 / 正式版
小程序版本号:
git tag:
提交 SHA:
契约包版本 (@tonycc/api-client):
微信开发者工具上传版本号:
微信侧状态: 已上传 / 已设体验版 / 已提交审核 / 已发布
验收结论:（checklist 第 11 节结果摘要）
回退方式:（上一可用 tag 与微信后台回退操作）
遗留问题:
记录人:
```

## 回退约定

- 代码回退：基于上一可用 tag 修复或 revert，不使用 force push。
- 微信侧回退：正式版异常时在微信公众平台回退到上一版本；体验版直接重传上一 tag。
- 契约包回退：将 `@tonycc/api-client` pin 回上一不可变版本并全量验证。

发布前的自动验证、人工验收和结果留痕口径，以
[微信端发布检查手册](wechat-miniapp-release-checklist.md) 与
[发布记录目录](release-records/README.md) 为准。
