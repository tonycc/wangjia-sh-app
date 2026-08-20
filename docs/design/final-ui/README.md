# C 端小程序最终 UI 设计稿

本目录沉淀 C 端微信小程序高保真 UI 设计稿。页面清单以 `miniprogram/app.json`
注册表为准。

> 自 2026-08-11（WX-REPO-001 任务 6）起，本目录为设计稿唯一维护入口；平台仓库
> `wangjia-sh` 的同名目录仅保留历史语义。
>
> 注意：当前 PNG 设计稿仅覆盖早期页面，不包含 floorplan-confirm、layout-confirm、
> render-space 等现行主链路页面，**仅作历史视觉风格参考**；交互流程与页面结构以
> 发布手册和当前页面代码为准。

## 当前基准

- 底部四 Tab 设计稿（设计 / 供应链 / 智能家居 / 我的）: [tab-redesign-v2.png](tab-redesign-v2.png)
- 设计稿（历史视觉风格参考）: [wechat-miniapp-final-ui.png](wechat-miniapp-final-ui.png)

## 底部 Tab 信息架构

- 四个落地页 tab：`设计`（首页重构）、`供应链`、`智能家居`（均为本地静态内容列表）、`我的`。
- 任务中心（task-list）不再是 tab 落地页，入口并入「我的 · 我的设计方案」，
  通过 `wx.navigateTo` 进入。
- 流程页（plan-search / floorplan-confirm / style-select / layout-confirm /
  render-wait / lead-submit / lead-success）不再展示底部 tab，减少漏斗跳出。
- 底部导航继续使用自定义 `bottom-tab` 组件（不使用原生 tabBar）；tab 激活态
  由组件按当前页面路径自动推断，页面侧不再传 `active`。
- 图标规范：22px 线稿双态，默认 `#B3AA9D`，激活 `#D06E44`，设计稿第 5 屏为
  完整 tab 栏规范。

## 页面流程

```text
登录首页 -> 绑定手机号 -> 户型搜索（plan-search）-> 户型确认（floorplan-confirm）
-> 风格选择（style-select）-> 布局确认（layout-confirm）
-> 逐空间渲染（render-space，页内出图）-> 提交咨询 -> 咨询成功
```

渲染等待页（render-wait）与渲染结果页（render-result）已退出主流程，
仍服务任务中心恢复、任务详情与重新生成入口。

## 关键约束

- 平台仓库的静态 HTML 原型（`docs/product/prototypes/html/`）已不再维护。
- 小程序页面不得展示第三方户型库品牌名、Logo、密钥、接口路径、`AppKey`、`planId` 或技术状态文案。
- 页面落地时必须保持设计稿中的手机页面比例和图片比例，不得横向压缩或拉伸。
