type EnvConfig = {
  apiBaseUrl: string;
  // 非空时启用 dev-login 快捷登录（仅 develop 环境；后端在非 local 环境返回 404）
  devLoginOpenid: string;
  devLoginPhone: string;
  pollingIntervalMs: number;
  renderWaitBudgetMs: number;
  // wx.request / wx.downloadFile 超时;不设置时微信默认 60s,弱网下用户长时间无反馈
  requestTimeoutMs: number;
  subscribeMessageEnabled: boolean;
  subscribeMessageTemplateRenderDone: string;
};

// trial/release 共享线上配置,仅订阅消息开关等少量项有差异;差异在下方显式覆盖
const onlineBase: EnvConfig = {
  apiBaseUrl: "https://gzzyai.com",
  devLoginOpenid: "",
  devLoginPhone: "",
  pollingIntervalMs: 3000,
  renderWaitBudgetMs: 120000,
  requestTimeoutMs: 15000,
  subscribeMessageEnabled: false,
  subscribeMessageTemplateRenderDone: "",
};

const configs: Record<string, EnvConfig> = {
  develop: {
    ...onlineBase,
    apiBaseUrl: "http://127.0.0.1:8001",
    devLoginOpenid: "dev-test-user",
    devLoginPhone: "13800138000",
  },
  trial: onlineBase,
  release: {
    ...onlineBase,
    subscribeMessageEnabled: true,
  },
};

// 非小程序运行时(如 Vitest 的 Node 环境)没有 wx 全局,回退 develop 让纯函数可被单测直接引用
function resolveEnvVersion(): string {
  try {
    return wx.getAccountInfoSync().miniProgram.envVersion ?? "develop";
  } catch {
    return "develop";
  }
}

export const env: EnvConfig = configs[resolveEnvVersion()] ?? configs.develop;
