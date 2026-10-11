import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

const requiredAssets = [
  "miniprogram/assets/images/interior-modern.jpg",
  "miniprogram/assets/images/interior-natural.jpg",
  "miniprogram/assets/images/interior-urban.jpg",
  "miniprogram/assets/images/floorplan-a2.png",
  "miniprogram/assets/images/floorplan-b1.png",
  "miniprogram/assets/images/floorplan-c3.png",
  "miniprogram/assets/images/products/product-tile-marble.jpg",
  "miniprogram/assets/images/products/product-floor-oak.jpg",
  "miniprogram/assets/images/products/product-bath-shower.jpg",
  "miniprogram/assets/images/products/product-bath-toilet.jpg",
  "miniprogram/assets/images/products/product-wardrobe.jpg",
  "miniprogram/assets/images/products/product-door.jpg",
  "miniprogram/assets/images/products/product-water.jpg",
  "miniprogram/assets/images/products/product-hood.jpg",
];

const requiredGlobalClasses = [
  ".screen",
  ".soft-card",
  ".forest-button",
  ".muted-input",
  ".image-cover",
  ".floorplan-image",
];

const requiredPageSnippets = {
  "miniprogram/components/bottom-tab/index.wxml": [
    "设计",
    "供应链",
    "智能家居",
    "我的",
  ],
  "miniprogram/pages/supply-chain/index.wxml": [
    "供应链",
    "严选主材",
    "更多 ›",
  ],
  "miniprogram/pages/smart-home/index.wxml": [
    "智能家居",
    "已安装设备",
    "运行中",
    "快捷场景",
  ],
  "miniprogram/pages/product-detail/index.wxml": [
    "产品亮点",
    "服务保障",
    "咨询报价",
  ],
  "miniprogram/pages/lead-submit/index.wxml": [
    "为您提供更专业的设计建议",
    "请填写方便设计顾问联系的手机号码",
    "提交专属咨询",
    "我们将严格保护您的隐私信息",
  ],
  "miniprogram/pages/lead-success/index.wxml": [
    "咨询已提交",
    "我们已收到您的咨询",
    "预计联系时间",
    "返回首页",
  ],
  "miniprogram/components/login-sheet/index.wxml": [
    "微信登录",
    "《用户协议》",
    "《隐私政策》",
    'open-type="getPhoneNumber"',
    "handleToggleAgreed",
    "handleOpenAgreement",
    "handleOpenPrivacy",
  ],
  "miniprogram/pages/phone-bind/index.wxml": [
    "微信授权已成功",
    'open-type="getPhoneNumber"',
    "今日空间渲染额度",
    "{{quota.remaining}}/{{quota.daily_limit}}次",
    "确认并继续",
  ],
  "miniprogram/pages/profile/index.wxml": [
    "个人中心",
    "空间渲染额度",
    "{{remainingQuota}}",
    "{{dailyQuotaLimit}}",
    "我的设计方案",
    "我的收藏",
    "预约记录",
    "我的报价单",
  ],
  "miniprogram/pages/plan-search/index.wxml": [
    "定位当前城市",
    "筛选户型",
    "最新户型",
    "下一步",
  ],
  "miniprogram/pages/render-result/index.wxml": [
    "hero-wrap",
    "tag-row",
    "我的户型图",
    "room-strip",
  ],
  "miniprogram/pages/render-wait/index.wxml": [
    "正在为您生成理想的家",
    "正在解析户型",
    "正在生成效果图",
    "当前空间",
    "网络波动",
    "生成失败",
    "任务已过期",
    "任务中心查看",
    "继续等待",
  ],
  "miniprogram/pages/style-select/index.wxml": [
    "选择您喜欢的装修风格",
    "下一步：查看户型布局",
  ],
  "miniprogram/pages/task-list/index.wxml": [
    "任务中心",
    "全部",
    "进行中",
    "查看详情",
  ],
  "miniprogram/pages/task-detail/index.wxml": [
    "任务详情",
    "户型信息",
    "场景进度",
    "返回任务中心",
    "查看结果",
    "继续等待",
  ],
  "miniprogram/pages/user-agreement/index.wxml": [
    "用户协议",
    "平台服务说明",
    "用户授权说明",
  ],
  "miniprogram/pages/privacy-policy/index.wxml": [
    "隐私政策",
    "信息收集范围",
    "模糊位置使用说明",
    "用户权利说明",
  ],
};

const forbiddenVisibleSnippets = [
  "酷家乐",
  "AppKey",
  "接口状态",
  "任务 ID",
  "planId",
  "/api/",
  "openid",
  "session_token",
  "AppSecret",
  "真实密钥",
  "13800000000",
];

const visiblePageFiles = Object.keys(requiredPageSnippets);
const coreScriptFiles = [
  "miniprogram/components/login-sheet/index.ts",
  "miniprogram/pages/phone-bind/index.ts",
  "miniprogram/pages/plan-search/index.ts",
  "miniprogram/pages/style-select/index.ts",
  "miniprogram/pages/render-wait/index.ts",
  "miniprogram/pages/render-result/index.ts",
  "miniprogram/pages/lead-submit/index.ts",
  "miniprogram/pages/lead-success/index.ts",
  "miniprogram/pages/task-list/index.ts",
  "miniprogram/pages/task-detail/index.ts",
  "miniprogram/pages/profile/index.ts",
  "miniprogram/services/subscribe-message.ts",
];
const failures = [];

function readText(relativePath) {
  return readFileSync(join(root, relativePath), "utf8");
}

for (const asset of requiredAssets) {
  if (!existsSync(join(root, asset))) {
    failures.push(`缺少素材: ${asset}`);
  }
}

const globalStyles = readText("miniprogram/app.wxss");
for (const className of requiredGlobalClasses) {
  if (!globalStyles.includes(className)) {
    failures.push(`全局样式缺少 ${className}`);
  }
}

for (const [file, snippets] of Object.entries(requiredPageSnippets)) {
  if (!existsSync(join(root, file))) {
    failures.push(`缺少页面文件: ${file}`);
    continue;
  }

  const source = readText(file);
  for (const snippet of snippets) {
    if (!source.includes(snippet)) {
      failures.push(`${file} 缺少关键文案: ${snippet}`);
    }
  }
}

const planSearchMarkup = readText("miniprogram/pages/plan-search/index.wxml");
const planSearchStyles = readText("miniprogram/pages/plan-search/index.wxss");
const planSearchScript = readText("miniprogram/pages/plan-search/index.ts");
for (const snippet of [
  "search-shell",
  "search-icon",
  "plan-grid",
  "plan-image-shell",
  "plan-selected-badge",
  "最新户型",
  "历史查询",
]) {
  if (!planSearchMarkup.includes(snippet)) {
    failures.push(`选择户型页缺少参考图双列结构: ${snippet}`);
  }
}
for (const snippet of [
  'mode="multiSelector"',
  'range="{{areaPickerRange}}"',
  'value="{{areaPickerValue}}"',
  'bindcolumnchange="handleAreaColumnChange"',
  'bindchange="handleAreaChange"',
  "{{cityNames[selectedCityIndex] || '城市'}}",
]) {
  if (!planSearchMarkup.includes(snippet)) {
    failures.push(`选择户型页缺少省市联动选择器: ${snippet}`);
  }
}
for (const snippet of [
  "areaPickerRange",
  "areaPickerValue",
  "handleAreaColumnChange",
  "handleAreaChange",
  "getFuzzyLocation",
  "findNearestCatalogCity",
  "handleLocateCurrentCity",
  "getSelectedPlanHistory",
  "displayPlans",
]) {
  if (!planSearchScript.includes(snippet)) {
    failures.push(`选择户型页脚本缺少省市联动逻辑: ${snippet}`);
  }
}
if (planSearchScript.includes("saveRecentFloorplans(results)")) {
  failures.push("选择户型页历史记录只能保存用户点击下一步确认的户型，不能保存整个搜索结果集");
}
for (const snippet of [
  'bindchange="handleProvinceChange"',
  'bindchange="handleCityChange"',
]) {
  if (planSearchMarkup.includes(snippet)) {
    failures.push(`选择户型页不应继续使用独立省市选择器: ${snippet}`);
  }
}
for (const snippet of [
  "grid-template-columns: repeat(2, minmax(0, 1fr));",
  ".search-shell",
  ".plan-image-shell",
  ".plan-selected-badge",
]) {
  if (!planSearchStyles.includes(snippet)) {
    failures.push(`选择户型页缺少参考图双列样式: ${snippet}`);
  }
}

const renderResultWxmlPath = "miniprogram/pages/render-result/index.wxml";
if (existsSync(join(root, renderResultWxmlPath))) {
  const renderResultWxml = readText(renderResultWxmlPath);
  if (renderResultWxml.includes("action-icon-list") || renderResultWxml.includes("handleOpenTaskCenter")) {
    failures.push("渲染结果页底部快捷操作不应保留重复的任务按钮，避免右侧露出半个按钮");
  }
}

const renderModelScript = readText("miniprogram/models/render.ts");
const renderResultD4Script = readText("miniprogram/pages/render-result/index.ts");
const renderWaitD4Script = readText("miniprogram/pages/render-wait/index.ts");
const taskDetailD4Script = readText("miniprogram/pages/task-detail/index.ts");
for (const snippet of [
  "getSelectedSceneAsset",
  "getSelectedRenderAssets",
  'asset.status === "selected"',
  "input_",
  "capability_",
  "provider_",
  "quality_",
  "asset_",
  "storage_",
  "database_",
  "deadline_",
  "system_automatic_recovery_exhausted",
]) {
  if (!renderModelScript.includes(snippet)) {
    failures.push(`渲染共享模型缺少 D4 selected-only 或稳定失败分类: ${snippet}`);
  }
}
// RENDER-DOC：方案模式在结果页逐房间生成并就地重试失败房间（2026-10-11 确认），
// 因此允许 retryRenderScene / createPlanRenderJob；旧整户建单接口仍禁止。
for (const forbidden of [
  "displayable[0]",
  "createRenderJob(",
  "failure_summary",
  "failure_reason",
]) {
  if (renderResultD4Script.includes(forbidden)) {
    failures.push(`渲染结果页不得回退旧资产、直接发起任务或展示自由失败文本: ${forbidden}`);
  }
}
if (renderWaitD4Script.includes("failure_summary") || taskDetailD4Script.includes("failure_reason")) {
  failures.push("等待页和任务详情不得直接展示后端自由失败文本");
}

for (const file of visiblePageFiles) {
  if (!existsSync(join(root, file))) {
    continue;
  }

  const source = readText(file);
  if (source.includes("screen-header") || source.includes("screen-title")) {
    failures.push(`${file} 不应包含内容区重复页面标题`);
  }
  for (const snippet of forbiddenVisibleSnippets) {
    if (source.includes(snippet)) {
      failures.push(`${file} 包含 C 端禁止外露文案: ${snippet}`);
    }
  }
}

for (const file of coreScriptFiles) {
  if (!existsSync(join(root, file))) {
    continue;
  }

  const source = readText(file);
  for (const snippet of forbiddenVisibleSnippets) {
    if (source.includes(snippet)) {
      failures.push(`${file} 包含 C 端禁止外露片段: ${snippet}`);
    }
  }
}

const loginSheetScript = readText("miniprogram/components/login-sheet/index.ts");
const loginSheetMarkup = readText("miniprogram/components/login-sheet/index.wxml");
for (const snippet of ["wx.login", "wechatLogin", "bindWechatPhone"]) {
  if (!loginSheetScript.includes(snippet)) {
    failures.push(`登录组件脚本缺少真实微信登录链路: ${snippet}`);
  }
}
for (const snippet of ["agreed", "handleToggleAgreed", "handleOpenAgreement", "handleOpenPrivacy"]) {
  if (!loginSheetScript.includes(snippet)) {
    failures.push(`登录组件脚本缺少登录前同意状态: ${snippet}`);
  }
}
if (!loginSheetMarkup.includes('disabled="{{loading || !agreed}}"')) {
  failures.push("登录组件未同意协议时必须禁用登录按钮");
}

const appJson = readText("miniprogram/app.json");
for (const page of ["pages/user-agreement/index", "pages/privacy-policy/index"]) {
  if (!appJson.includes(page)) {
    failures.push(`app.json 缺少协议页面注册: ${page}`);
  }
}
if (appJson.includes('"tabBar"')) {
  failures.push("app.json 不应使用原生 tabBar，请使用全页面 bottom-tab 组件");
}
if (!appJson.includes('"bottom-tab"')) {
  failures.push("app.json 缺少 bottom-tab 全局组件注册");
}

for (const file of [
  "miniprogram/pages/home/index.wxml",
  "miniprogram/pages/supply-chain/index.wxml",
  "miniprogram/pages/smart-home/index.wxml",
  "miniprogram/pages/profile/index.wxml",
]) {
  if (!existsSync(join(root, file))) {
    failures.push(`缺少 tab 落地页文件: ${file}`);
    continue;
  }

  if (!readText(file).includes("<bottom-tab")) {
    failures.push(`${file} 缺少全页面底部导航组件`);
  }
}

// 流程页与任务页不再展示底部 tab，避免跳出设计漏斗；此处防止回归
for (const file of [
  "miniprogram/pages/plan-search/index.wxml",
  "miniprogram/pages/style-select/index.wxml",
  "miniprogram/pages/render-wait/index.wxml",
  "miniprogram/pages/lead-submit/index.wxml",
  "miniprogram/pages/lead-success/index.wxml",
  "miniprogram/pages/task-list/index.wxml",
  "miniprogram/pages/task-detail/index.wxml",
]) {
  if (!existsSync(join(root, file))) {
    continue;
  }

  if (readText(file).includes("<bottom-tab")) {
    failures.push(`${file} 不应保留底部导航组件（非 tab 落地页）`);
  }
}

for (const page of [
  "miniprogram/pages/plan-search",
  "miniprogram/pages/style-select",
  "miniprogram/pages/render-wait",
  "miniprogram/pages/render-result",
  "miniprogram/pages/task-list",
  "miniprogram/pages/task-detail",
  "miniprogram/pages/profile",
]) {
  const configPath = `${page}/index.json`;
  const scriptPath = `${page}/index.ts`;

  if (!existsSync(join(root, configPath)) || !existsSync(join(root, scriptPath))) {
    continue;
  }

  const pageConfig = readText(configPath);
  const pageScript = readText(scriptPath);

  if (!pageConfig.includes('"enablePullDownRefresh": true')) {
    failures.push(`${page} 必须开启下拉刷新配置`);
  }
  if (!pageScript.includes("onPullDownRefresh")) {
    failures.push(`${page} 必须实现下拉刷新生命周期`);
  }
  if (!pageScript.includes("wx.stopPullDownRefresh")) {
    failures.push(`${page} 下拉刷新结束后必须停止系统刷新动画`);
  }
}

// 供应链 / 智能家居 tab 内容来自本地静态数据，锁定数据契约避免运营位被清空
const supplyDataScript = readText("miniprogram/data/supply-products.ts");
for (const snippet of ["全部", "瓷砖地板", "卫浴洁具", "家具定制", "厨电净水"]) {
  if (!supplyDataScript.includes(snippet)) {
    failures.push(`供应链数据缺少分类: ${snippet}`);
  }
}
const smartHomeDataScript = readText("miniprogram/data/smart-home.ts");
for (const snippet of ["我的家", "回家", "离家布防", "观影", "睡眠"]) {
  if (!smartHomeDataScript.includes(snippet)) {
    failures.push(`智能家居数据缺少场景: ${snippet}`);
  }
}

const phoneBindMarkup = readText("miniprogram/pages/phone-bind/index.wxml");
const phoneBindScript = readText("miniprogram/pages/phone-bind/index.ts");
if (!phoneBindMarkup.includes('bindgetphonenumber="handleGetPhoneNumber"')) {
  failures.push("手机号绑定页缺少微信手机号授权事件绑定");
}
if (!phoneBindScript.includes("bindWechatPhone")) {
  failures.push("手机号绑定页脚本缺少微信手机号授权绑定接口调用");
}

const leadSubmitScript = readText("miniprogram/pages/lead-submit/index.ts");
if (leadSubmitScript.includes("13800000000")) {
  failures.push("咨询提交页脚本不应默认使用固定测试手机号");
}
for (const snippet of ["getLatestRenderJob", "getSelectedPlan", "jobId", "暂时无法找到渲染任务"]) {
  if (leadSubmitScript.includes(snippet)) {
    failures.push(`独立咨询提交页脚本不应依赖渲染上下文: ${snippet}`);
  }
}

const styleSelectScript = readText("miniprogram/pages/style-select/index.ts");
const styleSelectMarkup = readText("miniprogram/pages/style-select/index.wxml");
for (const snippet of ["displayName", "displayDescription"]) {
  if (styleSelectScript.includes(snippet) || styleSelectMarkup.includes(snippet)) {
    failures.push(`风格选择页不得用本地展示字段覆盖管理端模板字段: ${snippet}`);
  }
}
for (const snippet of ["{{item.name}}", "{{item.description}}"]) {
  if (!styleSelectMarkup.includes(snippet)) {
    failures.push(`风格选择页必须直接展示管理端模板字段: ${snippet}`);
  }
}
for (const snippet of ["navigationPending", "navigating: true", "fail: () =>"]) {
  if (!styleSelectScript.includes(snippet)) {
    failures.push(`风格选择页缺少防重复路由契约: ${snippet}`);
  }
}
if (!styleSelectMarkup.includes('disabled="{{!selectedStyleId || loading || navigating}}"')) {
  failures.push("风格选择页跳转期间必须禁用下一步按钮");
}
const miniappApiScript = readText("miniprogram/services/api.ts");
const renderWaitMarkup = readText("miniprogram/pages/render-wait/index.wxml");
const renderWaitScript = readText("miniprogram/pages/render-wait/index.ts");
const renderWaitStyle = readText("miniprogram/pages/render-wait/index.wxss");
for (const fileName of ["bed.svg", "kids-bed.svg"]) {
  const source = readText(`miniprogram/pkg-design/assets/furniture-cad/${fileName}`);
  if (!/<rect class="accent"[^>]* y="0"/.test(source)) {
    failures.push(`床头端必须从 CAD 图标边界起画，避免视觉悬空: ${fileName}`);
  }
}
const sofaCad = readText("miniprogram/pkg-design/assets/furniture-cad/sofa.svg");
if (!/<rect class="outline"[^>]* y="0"/.test(sofaCad)) {
  failures.push("沙发后沿必须从 CAD 图标边界起画，避免贴墙后仍有视觉空隙");
}
const diningTableCad = readText("miniprogram/pkg-design/assets/furniture-cad/dining-table.svg");
if (!diningTableCad.includes('viewBox="0 0 400 240"')) {
  failures.push("独立餐桌 CAD 必须使用桌体占地比例");
}
if (diningTableCad.includes('id="dining-chairs"')) {
  failures.push("独立餐桌 CAD 不得重复包含餐椅");
}
const diningSetCad = readText("miniprogram/pkg-design/assets/furniture-cad/dining-set.svg");
if (!diningSetCad.includes('viewBox="0 0 400 300"')) {
  failures.push("餐桌椅组合 CAD 必须使用四人桌椅整组比例");
}
if (!diningSetCad.includes('id="dining-chairs"')) {
  failures.push("餐桌椅组合 CAD 必须包含桌体与四把独立餐椅");
}
for (const snippet of ["saveSelectedStyleTemplate",]) {
  if (!styleSelectScript.includes(snippet)) {
    failures.push(`风格选择页必须保存风格并进入布局确认页: ${snippet}`);
  }
}
if (styleSelectScript.includes("createRenderJob")) {
  failures.push("风格选择页不应直接创建渲染任务，应先进入户型布局确认页");
}
for (const snippet of [
  "getWaitStatusTitle",
  "getWaitStatusDetail",
  "getStageProgressStyle",
  "progressStatusText",
  "stageProgressStyle",
  "renderedSceneCountText",
]) {
  if (!renderWaitScript.includes(snippet)) {
    failures.push(`生成中页必须用状态和阶段进度替代百分比: ${snippet}`);
  }
}
for (const snippet of [
  "hero-title-row",
  "title-spark",
  "status-orbit",
  "orbit-point",
  "status-orb",
  "status-icon",
  "status-title",
  "orb-divider",
  "status-subtitle",
  "stage-flow",
  "stage-progress-track",
  "stage-progress-fill",
  "stage-steps",
  "stage-step",
  "stage-node",
  "stage-check",
  "status-card",
  "status-card-icon",
  "stage-summary",
  "wait-refresh-button",
]) {
  if (!renderWaitMarkup.includes(snippet) && !renderWaitStyle.includes(snippet)) {
    failures.push(`生成中页缺少无百分比进度 UI: ${snippet}`);
  }
}
const renderWaitStyleBlocks = [
  {
    selector: ".wait-page",
    snippets: [
      "padding: 70rpx 0 calc(66rpx + env(safe-area-inset-bottom));",
      "background: radial-gradient(circle at 50% 18%, rgba(245, 232, 206, 0.82) 0%, rgba(251, 250, 247, 0) 43%), linear-gradient(180deg, #fbfaf7 0%, #f1f0e8 100%);",
    ],
  },
  {
    selector: ".wait-title",
    snippets: [
      "font-family: \"Songti SC\", \"STSong\", serif;",
      "font-size: 46rpx;",
      "color: #403C38;",
    ],
  },
  {
    selector: ".status-orbit",
    snippets: [
      "width: 460rpx;",
      "height: 460rpx;",
      "margin: 48rpx auto 0;",
    ],
  },
  {
    selector: ".status-orb",
    snippets: [
      "width: 356rpx;",
      "height: 356rpx;",
      "border-radius: 50%;",
    ],
  },
  {
    selector: ".stage-flow",
    snippets: [
      "width: 616rpx;",
      "margin: 48rpx auto 0;",
    ],
  },
  {
    selector: ".status-card",
    snippets: [
      "width: calc(100vw - 112rpx);",
      "min-height: 168rpx;",
      "margin: 56rpx auto 0;",
    ],
  },
  {
    selector: ".wait-refresh-button",
    snippets: [
      "width: 510rpx;",
      "height: 72rpx;",
      "margin: 46rpx auto 0;",
    ],
  },
];
for (const { selector, snippets } of renderWaitStyleBlocks) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const styleMatch = renderWaitStyle.match(new RegExp(`${escapedSelector}\\s*\\{[\\s\\S]*?\\n\\}`));
  if (!styleMatch) {
    failures.push(`生成中页缺少目标效果图样式块: ${selector}`);
    continue;
  }

  for (const snippet of snippets) {
    if (!styleMatch[0].includes(snippet)) {
      failures.push(`生成中页 ${selector} 与效果图比例不一致: ${snippet}`);
    }
  }
}
for (const snippet of [
  "progressPercent",
  "progressPercentVisible",
  "progressPrimaryText",
  "progress-number",
  "progress-ring",
  "{{progressPercent}}",
  "getProgressPrimaryText",
  "isProgressPercentVisible",
  "getRenderJobStatusText",
  "stage-item",
  "stage-status",
  "排队中",
]) {
  if (
    renderWaitMarkup.includes(snippet) ||
    renderWaitScript.includes(snippet) ||
    renderWaitStyle.includes(snippet)
  ) {
    failures.push(`生成中页不应显示百分比或排队状态旧 UI: ${snippet}`);
  }
}
for (const snippet of ['return "客厅";', 'currentSpace: "客厅"']) {
  if (renderWaitScript.includes(snippet)) {
    failures.push(`生成中页不应把未知渲染空间默认成客厅: ${snippet}`);
  }
}
const apiServiceScript = readText("miniprogram/services/api.ts");
for (const snippet of [
  "今日免费生成次数已用完，请明天再试。",
  "服务暂时不可用，请稍后再试。",
]) {
  if (!apiServiceScript.includes(snippet)) {
    failures.push(`小程序 API 错误提示缺少用户友好文案: ${snippet}`);
  }
}
if (apiServiceScript.includes("接口请求失败（")) {
  failures.push("小程序 API 错误提示不应直接展示状态码式系统错误");
}
const subscribeMessageScriptPath = "miniprogram/services/subscribe-message.ts";
if (!existsSync(join(root, subscribeMessageScriptPath))) {
  failures.push("小程序缺少订阅消息授权封装");
} else {
  const subscribeMessageScript = readText(subscribeMessageScriptPath);
  if (!subscribeMessageScript.includes("wx.requestSubscribeMessage")) {
    failures.push("订阅消息授权封装缺少 wx.requestSubscribeMessage");
  }
}
// 渲染结果页的分享按钮与底部导航已在 3675f7c 有意移除；
// 若未来恢复 onShareAppMessage，仍然约束分享路径与敏感信息。
const renderResultScript = readText("miniprogram/pages/render-result/index.ts");
const shareFunctionMatch = renderResultScript.match(/onShareAppMessage\(\)[\s\S]*?return\s*\{[\s\S]*?\};/);
if (shareFunctionMatch) {
  if (!shareFunctionMatch[0].includes('path: "/pages/plan-search/index"')) {
    failures.push("渲染结果页分享路径必须固定为首页");
  }
  for (const snippet of ["jobId", "user_id", "openid", "session_token"]) {
    if (shareFunctionMatch[0].includes(snippet)) {
      failures.push(`渲染结果页分享函数不应包含敏感路径或身份片段: ${snippet}`);
    }
  }
}
const subscribeMessageScript = existsSync(join(root, subscribeMessageScriptPath))
  ? readText(subscribeMessageScriptPath)
  : "";
if (
  subscribeMessageScript &&
  (!subscribeMessageScript.includes("complete()") ||
    subscribeMessageScript.includes("reject("))
) {
  failures.push("订阅消息授权封装必须使用 complete() 容错且不向业务流程抛出拒绝");
}

if (failures.length > 0) {
  console.error("小程序 UI 契约验证失败:");
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

console.log("小程序 UI 契约验证通过");
