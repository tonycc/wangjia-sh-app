import { afterEach, describe, expect, it, vi } from "vitest";

type PageDefinition = Record<string, any>;

async function setup() {
  let page!: PageDefinition;
  vi.stubGlobal("Page", (definition: PageDefinition) => { page = definition; });
  const navigateTo = vi.fn();
  vi.stubGlobal("wx", {
    navigateTo,
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
  });
  await import("../miniprogram/pages/plan-search/index");
  const api = await import("../miniprogram/services/api");
  const save = vi.spyOn(api, "saveSelectedPlan").mockImplementation(() => {});
  page.data = { ...page.data, displayPlans: [{ plan_id: "plan-1" }], selectedPlanKey: "plan-1" };
  page.setData = vi.fn((patch) => Object.assign(page.data, patch));
  page.onShow();
  return { page, navigateTo, save };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("选择户型页跳转保护", () => {
  it("连续点击只跳转一次，返回后可以再次进入", async () => {
    const { page, navigateTo, save } = await setup();
    page.handleNext();
    page.handleNext();
    expect(navigateTo).toHaveBeenCalledTimes(1);
    expect(navigateTo.mock.calls[0][0].url).toBe("/pkg-design/plan-confirm/index");
    expect(save).toHaveBeenCalledTimes(1);
    expect(page.data.navigating).toBe(true);
    page.onShow();
    expect(page.data.navigating).toBe(false);
    page.handleNext();
    expect(navigateTo).toHaveBeenCalledTimes(2);
  });

  it("跳转失败提示错误并允许重试", async () => {
    const { page, navigateTo } = await setup();
    page.handleNext();
    navigateTo.mock.calls[0][0].fail({ errMsg: "navigateTo:fail" });
    expect(page.data.navigating).toBe(false);
    expect(page.data.errorMessage).toContain("请重试");
    page.handleNext();
    expect(navigateTo).toHaveBeenCalledTimes(2);
    expect(page.data.errorMessage).toBe("");
  });

  it("同步保存异常不会锁死按钮", async () => {
    const { page, save, navigateTo } = await setup();
    save.mockImplementationOnce(() => { throw new Error("保存失败"); });
    page.handleNext();
    expect(page.data.navigating).toBe(false);
    expect(navigateTo).not.toHaveBeenCalled();
    page.handleNext();
    expect(navigateTo).toHaveBeenCalledTimes(1);
  });

  it("页面卸载后的失败回调不会更新页面", async () => {
    const { page, navigateTo } = await setup();
    page.handleNext();
    page.onUnload();
    page.setData.mockClear();
    navigateTo.mock.calls[0][0].fail({ errMsg: "navigateTo:fail" });
    page.handleNext();
    expect(page.setData).not.toHaveBeenCalled();
    expect(navigateTo).toHaveBeenCalledTimes(1);
  });
});
