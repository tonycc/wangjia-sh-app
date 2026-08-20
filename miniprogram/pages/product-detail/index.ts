import { findSupplyProduct, type SupplyProduct } from "../../data/supply-products";
import { getSession } from "../../services/session";

Page({
  data: {
    product: null as SupplyProduct | null,
    showLoginSheet: false,
    statusBarHeight: 44,
  },

  onLoad(query: Record<string, string | undefined>) {
    const { statusBarHeight } = wx.getWindowInfo();
    const id = typeof query.id === "string" ? query.id : "";
    const product = id ? findSupplyProduct(id) ?? null : null;
    this.setData({ statusBarHeight, product });

    if (product) {
      wx.setNavigationBarTitle({ title: product.name });
    }
  },

  handleBack() {
    wx.navigateBack({
      fail: () => wx.reLaunch({ url: "/pages/supply-chain/index" }),
    });
  },

  goConsult() {
    wx.navigateTo({ url: "/pages/lead-submit/index" });
  },

  handleConsult() {
    if (getSession()) {
      this.goConsult();
      return;
    }
    this.setData({ showLoginSheet: true });
  },

  handleLoginSuccess() {
    this.setData({ showLoginSheet: false });
    this.goConsult();
  },

  handleLoginClose() {
    this.setData({ showLoginSheet: false });
  },
});
