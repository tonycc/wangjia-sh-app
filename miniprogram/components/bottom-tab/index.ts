type TabKey = "design" | "supply" | "smart" | "profile";

const TAB_URLS: Record<TabKey, string> = {
  design: "/pages/home/index",
  supply: "/pages/supply-chain/index",
  smart: "/pages/smart-home/index",
  profile: "/pages/profile/index",
};

// 落地页路径 -> tab 归属，组件按当前页面路径自动推断激活项
const PAGE_TAB_MAP: Record<string, TabKey> = {
  "pages/home/index": "design",
  "pages/supply-chain/index": "supply",
  "pages/smart-home/index": "smart",
  "pages/profile/index": "profile",
};

Component({
  properties: {
    active: {
      type: String,
      value: "",
    },
  },

  data: {
    currentTab: "design" as TabKey,
  },

  lifetimes: {
    attached() {
      this.resolveActive();
    },
  },

  pageLifetimes: {
    show() {
      this.resolveActive();
    },
  },

  methods: {
    resolveActive() {
      const pages = getCurrentPages();
      const route = pages.length > 0 ? pages[pages.length - 1].route : "";
      const inferred = PAGE_TAB_MAP[route] ?? "design";
      this.setData({ currentTab: inferred });
    },

    handleTap(event: WechatMiniprogram.TouchEvent) {
      const key = String(event.currentTarget.dataset.key ?? "design") as TabKey;

      if (key === this.data.currentTab) {
        return;
      }

      wx.reLaunch({ url: TAB_URLS[key] });
    },
  },
});
