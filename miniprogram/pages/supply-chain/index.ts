import {
  SUPPLY_CATEGORIES,
  groupSupplyProducts,
  type SupplyGroup,
} from "../../data/supply-products";

Page({
  data: {
    categories: SUPPLY_CATEGORIES,
    activeCategory: "all",
    groups: [] as SupplyGroup[],
    statusBarHeight: 44,
  },

  onLoad() {
    const { statusBarHeight } = wx.getWindowInfo();
    this.setData({ statusBarHeight });
    this.applyCategory("all");
  },

  onPullDownRefresh() {
    this.applyCategory(this.data.activeCategory);
    wx.stopPullDownRefresh();
  },

  handleCategoryTap(event: WechatMiniprogram.TouchEvent) {
    const key = String(event.currentTarget.dataset.key ?? "all");
    if (key !== this.data.activeCategory) {
      this.applyCategory(key);
    }
  },

  applyCategory(key: string) {
    this.setData({
      activeCategory: key,
      groups: groupSupplyProducts(key),
    });
  },

  handleProductTap(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id ?? "");
    if (id) {
      wx.navigateTo({ url: `/pages/product-detail/index?id=${encodeURIComponent(id)}` });
    }
  },
});
