import type { FloorPlanSearchResult, QuotaSummary, StyleTemplate } from "../../services/api";
import {
  getErrorMessage,
  getSelectedPlan,
  getSelectedStyleTemplate,
  getTodayQuota,
  listStyleTemplates,
  saveSelectedStyleTemplate,
} from "../../services/api";

type StyleView = StyleTemplate & {
  badge: string;
  imageUrl: string;
};

const DEFAULT_PLAN_THUMBNAIL = "/assets/images/floorplan-a2.png";

const STYLE_PRESENTATION: Record<string, { badge: string; fallbackImageUrl: string }> = {
  light_luxury: {
    badge: "",
    fallbackImageUrl: "/assets/images/interior-urban.jpg",
  },
  modern_minimal: {
    badge: "推荐",
    fallbackImageUrl: "/assets/images/interior-modern.jpg",
  },
  warm_wood: {
    badge: "",
    fallbackImageUrl: "/assets/images/interior-natural.jpg",
  },
};

function presentationOf(code: string) {
  return STYLE_PRESENTATION[code] ?? {
    badge: "",
    fallbackImageUrl: "/assets/images/interior-modern.jpg",
  };
}

function toStyleView(style: StyleTemplate): StyleView {
  const presentation = presentationOf(style.code);
  const coverUrl = style.cover_image_url?.startsWith("http")
    ? style.cover_image_url
    : null;

  return {
    ...style,
    badge: presentation.badge,
    // 全局封面优先；缺封面时回退本地示意图
    imageUrl: coverUrl ?? presentation.fallbackImageUrl,
  };
}

function resolvePlanThumbnail(plan: FloorPlanSearchResult): string {
  return plan.thumbnail_url?.startsWith("http") ? plan.thumbnail_url : DEFAULT_PLAN_THUMBNAIL;
}

function findStyleById(styles: StyleView[], styleId: string): StyleView | null {
  return styles.find((style) => style.id === styleId) ?? null;
}

Page({
  data: {
    fromEditor: false,
    errorMessage: "",
    loading: false,
    navigating: false,
    plan: null as FloorPlanSearchResult | null,
    planThumbnail: DEFAULT_PLAN_THUMBNAIL,
    quota: null as QuotaSummary | null,
    selectedStyleId: "",
    selectedStyle: null as StyleView | null,
    styles: [] as StyleView[],
  },

  navigationPending: false,
  pageAlive: false,

  async onLoad(options: Record<string, string | undefined> = {}) {
    this.pageAlive = true;
    this.setData({ fromEditor: options.fromEditor === "1" });
    await this.loadStyleData();
  },

  onShow() {
    this.pageAlive = true;
    this.navigationPending = false;
    // navigateTo 成功后本页会保留在页面栈中，返回时才释放导航锁。
    if (this.data.navigating) {
      this.setData({ navigating: false });
    }
  },

  onUnload() {
    this.pageAlive = false;
    this.navigationPending = false;
  },

  async onPullDownRefresh() {
    try {
      await this.loadStyleData();
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  async loadStyleData() {
    const plan = getSelectedPlan();

    if (!plan) {
      this.setData({ errorMessage: "请先选择户型" });
      return;
    }

    this.setData({
      errorMessage: "",
      loading: true,
      plan,
      planThumbnail: resolvePlanThumbnail(plan),
    });

    try {
      const [styles, quota] = await Promise.all([listStyleTemplates(), getTodayQuota()]);
      const styleViews = styles.map(toStyleView);
      // 返回本页时沿用上次确认的风格；该风格已下架时回到第一个。
      const savedStyleId = getSelectedStyleTemplate()?.id ?? "";
      const selectedStyleId = styleViews.some((style) => style.id === savedStyleId)
        ? savedStyleId
        : styleViews[0]?.id ?? "";

      this.setData({
        quota,
        selectedStyleId,
        selectedStyle: findStyleById(styleViews, selectedStyleId),
        styles: styleViews,
      });
    } catch (error) {
      this.setData({
        errorMessage: getErrorMessage(error, "风格模板加载失败"),
        selectedStyleId: "",
        selectedStyle: null,
        styles: [],
      });
    } finally {
      this.setData({ loading: false });
    }
  },

  // 封面签名过期或对象不可读时改用本地示意图，避免整张卡片空白。
  handleCoverError(event: WechatMiniprogram.BaseEvent) {
    const styleId = String(event.currentTarget.dataset.styleId ?? "");
    const styles = this.data.styles.map((style) => style.id === styleId
      ? { ...style, imageUrl: presentationOf(style.code).fallbackImageUrl }
      : style);
    if (styles.every((style, index) => style.imageUrl === this.data.styles[index].imageUrl)) {
      return;
    }
    this.setData({ styles, selectedStyle: findStyleById(styles, this.data.selectedStyleId) });
  },

  handleSelectStyle(event: WechatMiniprogram.TouchEvent) {
    const selectedStyleId = String(event.currentTarget.dataset.styleId ?? "");
    this.setData({
      selectedStyleId,
      selectedStyle: findStyleById(this.data.styles, selectedStyleId),
    });
  },

  handleConfirmStyle() {
    if (this.data.loading || this.navigationPending) {
      return;
    }

    const plan = this.data.plan;
    const styleTemplateId = this.data.selectedStyleId;

    if (!plan || !styleTemplateId) {
      this.setData({ errorMessage: "请选择户型和风格" });
      return;
    }

    const selectedStyle = this.data.styles.find((style) => style.id === styleTemplateId);

    if (!selectedStyle) {
      this.setData({ errorMessage: "请选择装修风格" });
      return;
    }

    saveSelectedStyleTemplate(selectedStyle);
    // 从编辑器进入：确认风格后进入渲染页，按房间逐个生成效果图。
    const target = this.data.fromEditor
      ? { url: "/pages/render-result/index?mode=plan", failText: "渲染页面打开失败，请重试" }
      : { url: "/pkg-design/plan-editor/index", failText: "户型布局页面打开失败，请重试" };
    this.navigationPending = true;
    this.setData({ errorMessage: "", navigating: true });
    wx.navigateTo({
      url: target.url,
      fail: () => {
        this.navigationPending = false;
        if (!this.pageAlive) {
          return;
        }
        this.setData({
          errorMessage: target.failText,
          navigating: false,
        });
      },
    });
  },
});
