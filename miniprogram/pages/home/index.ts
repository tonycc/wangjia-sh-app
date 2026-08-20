import { SHOWCASE_CASES } from "../../data/showcase-cases";
import { getSession } from "../../services/session";

type PendingAction = "" | "floorplan" | "measure";

Page({
  data: {
    cases: SHOWCASE_CASES,
    heroCover: "/assets/images/interior-modern.jpg",
    pendingAction: "" as PendingAction,
    showLoginSheet: false,
    statusBarHeight: 44,
    navBarHeight: 44,
    navPaddingRight: 96,
    services: [
      { key: "floorplan", title: "户型图", sub: "选择户型", icon: "house" },
      { key: "measure", title: "免费量房", sub: "预约上门", icon: "pin" },
      { key: "checklist", title: "装修清单", sub: "主材严选", icon: "list" },
      { key: "smart", title: "智能家居", sub: "全屋智控", icon: "smart" },
    ],
  },

  onLoad() {
    const { statusBarHeight, windowWidth } = wx.getWindowInfo();
    const menu = wx.getMenuButtonBoundingClientRect();
    const gap = menu.top - statusBarHeight;
    this.setData({
      statusBarHeight,
      navBarHeight: menu.height + gap * 2,
      navPaddingRight: windowWidth - menu.left + 8,
    });
  },

  startDesignFlow() {
    if (getSession()) {
      wx.reLaunch({ url: "/pages/plan-search/index" });
      return;
    }

    this.setData({ pendingAction: "floorplan", showLoginSheet: true });
  },

  handleGenerate() {
    this.startDesignFlow();
  },

  handleBellTap() {
    wx.showToast({ title: "暂无新消息", icon: "none" });
  },

  handleLoginSuccess() {
    const pendingAction = this.data.pendingAction;
    this.setData({ pendingAction: "", showLoginSheet: false });
    if (pendingAction === "measure") {
      wx.navigateTo({ url: "/pages/lead-submit/index" });
      return;
    }
    wx.reLaunch({ url: "/pages/plan-search/index" });
  },

  handleLoginClose() {
    this.setData({ pendingAction: "", showLoginSheet: false });
  },

  handleActionTap(event: WechatMiniprogram.TouchEvent) {
    const key = String(event.currentTarget.dataset.key ?? "");

    switch (key) {
      case "floorplan":
        this.startDesignFlow();
        break;
      case "measure":
        if (!getSession()) {
          this.setData({ pendingAction: "measure", showLoginSheet: true });
          return;
        }
        wx.navigateTo({ url: "/pages/lead-submit/index" });
        break;
      case "checklist":
        wx.reLaunch({ url: "/pages/supply-chain/index" });
        break;
      case "smart":
        wx.reLaunch({ url: "/pages/smart-home/index" });
        break;
      default:
        wx.showToast({ title: "功能开发中", icon: "none" });
    }
  },

  handleViewMore() {
    wx.showToast({ title: "更多案例即将上线", icon: "none" });
  },

  handleCaseTap(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id ?? "");
    if (id) {
      wx.navigateTo({ url: `/pages/case-detail/index?id=${encodeURIComponent(id)}` });
    }
  },
});
