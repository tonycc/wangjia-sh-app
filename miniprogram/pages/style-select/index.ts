import type { FloorPlanSearchResult, QuotaSummary, StyleTemplate } from "../../services/api";
import {
  getErrorMessage,
  getSelectedPlan,
  getTodayQuota,
  listStyleTemplates,
  saveSelectedStyleTemplate,
} from "../../services/api";

type StyleView = StyleTemplate & {
  badge: string;
  imageUrl: string;
};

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

function toStyleView(style: StyleTemplate): StyleView {
  const presentation = STYLE_PRESENTATION[style.code] ?? {
    badge: "",
    fallbackImageUrl: "/assets/images/interior-modern.jpg",
  };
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

Page({
  data: {
    errorMessage: "",
    loading: false,
    plan: null as FloorPlanSearchResult | null,
    quota: null as QuotaSummary | null,
    selectedStyleId: "",
    styles: [] as StyleView[],
  },

  async onLoad() {
    await this.loadStyleData();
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
    });

    try {
      const [styles, quota] = await Promise.all([listStyleTemplates(), getTodayQuota()]);
      // 公开列表仅返回可展示风格，无需再按 enabled 过滤
      const styleViews = styles.map(toStyleView);

      this.setData({
        quota,
        selectedStyleId: styleViews[0]?.id ?? "",
        styles: styleViews,
      });
    } catch (error) {
      this.setData({
        errorMessage: getErrorMessage(error, "风格模板加载失败"),
      });
    } finally {
      this.setData({ loading: false });
    }
  },

  handleSelectStyle(event: WechatMiniprogram.TouchEvent) {
    this.setData({
      selectedStyleId: String(event.currentTarget.dataset.styleId ?? ""),
    });
  },

  handleConfirmStyle() {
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
    wx.navigateTo({ url: "/pkg-design/layout-confirm/index" });
  },
});
