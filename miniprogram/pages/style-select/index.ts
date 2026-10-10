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
      const selectedStyleId = styleViews[0]?.id ?? "";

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
    if (this.data.fromEditor) {
      wx.showToast({ title: "风格已保存", icon: "success" });
      return;
    }
    this.navigationPending = true;
    this.setData({ errorMessage: "", navigating: true });
    wx.navigateTo({
      url: "/pkg-design/plan-editor/index",
      fail: () => {
        this.navigationPending = false;
        if (!this.pageAlive) {
          return;
        }
        this.setData({
          errorMessage: "户型布局页面打开失败，请重试",
          navigating: false,
        });
      },
    });
  },
});
