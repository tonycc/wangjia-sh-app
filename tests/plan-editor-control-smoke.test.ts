import { describe, expect, it, vi } from "vitest";
const tapEditorControl = require("../scripts/lib/plan-editor-control-smoke.cjs");
function page(labels = ["2D", "3D"], responsive = true) {
  const state: Record<string, unknown> = { mode: "2d", walking: false, transitioning: false };
  const buttons = labels.map(text => ({ text: async () => text, tap: vi.fn(async () => {}) }));
  let ticks = 0;
  return { state, buttons, $$: async () => buttons, data: async (key: string) => state[key],
    waitFor: vi.fn(async () => {
      if (!responsive) return;
      ticks++;
      // 事件下一拍才到达，动画再下一拍结束；不能把 tap 返回当成转换完成。
      if (ticks === 1) Object.assign(state, { mode: state.mode === "2d" ? "3d" : "2d", walking: true, transitioning: true });
      if (ticks === 2) state.transitioning = false;
    }) };
}
describe("微信真实控件验收等待", () => {
  it("等按钮事件与动画完成后才确认 2D/3D 转换", async () => {
    const p = page(); await tapEditorControl(p, "switchMode");
    expect(p.buttons[1].tap).toHaveBeenCalledOnce();
    expect(p.buttons[0].tap).not.toHaveBeenCalled();
    expect(p.waitFor).toHaveBeenCalledTimes(2);
    expect(p.state).toMatchObject({ mode: "3d", transitioning: false });
  });
  it("从 3D 点击 2D 标签返回", async () => {
    const p=page();p.state.mode="3d";
    await tapEditorControl(p,"switchMode");
    expect(p.buttons[0].tap).toHaveBeenCalledOnce();
    expect(p.buttons[1].tap).not.toHaveBeenCalled();
    expect(p.state.mode).toBe("2d");
  });
  it("漫游按 walking 状态确认，不误用 3D 模式作为成功", async () => {
    const p = page(["进入漫游"]); p.state.mode = "3d";
    await tapEditorControl(p, "toggleWalk");
    expect(p.waitFor).toHaveBeenCalledTimes(2);
    expect(p.state.walking).toBe(true);
  });
  it.each([[], ["3D", "3D"]])("按钮缺失或重复时不点击", async (...labels) => {
    const p = page(labels as string[]);
    await expect(tapEditorControl(p, "switchMode")).rejects.toThrow("按钮必须唯一");
    for (const b of p.buttons) expect(b.tap).not.toHaveBeenCalled();
  });
  it("事件无响应时明确失败，不返回通过", async () => {
    const p = page(["3D"], false);
    await expect(tapEditorControl(p, "switchMode")).rejects.toThrow("未完成状态切换");
    expect(p.waitFor).toHaveBeenCalledTimes(100);
  });
});
