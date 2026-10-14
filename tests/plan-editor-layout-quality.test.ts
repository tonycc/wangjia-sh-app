import { expect, it } from "vitest";
import type { Document } from "../miniprogram/pkg-design/lib/plan-editor/core/model";
import { defaultLayout } from "../miniprogram/pkg-design/lib/plan-editor/core/layout";
import { layoutQuality } from "../miniprogram/pkg-design/lib/plan-editor/core/layout-quality";
const { readFileSync } = require("node:fs") as { readFileSync: (file: string, encoding: string) => string };
// 对比样本对照行业参考布局的质量指标，口径见《户型布局优化报告》验收标准。
const metrics = () => layoutQuality(defaultLayout(JSON.parse(readFileSync("tests/fixtures/plan-editor-functional-comparison.json", "utf8")) as Document).document);
const find = (list: ReturnType<typeof metrics>, key: string, room?: string) => list.filter(m => m.key === key && (!room || m.room === room));
it("客厅：茶几距沙发 350–450 mm，电视柜与沙发中轴对齐、观看距离 1.8–3.6 m，入户门旁有鞋柜", () => {
  const list = metrics();
  expect(find(list, "coffee-gap")[0]).toMatchObject({ passed: true });
  expect(find(list, "tv-axis")[0]).toMatchObject({ passed: true });
  // 观看距离仅作诊断，不参与方案排序；对比样本沙发正面到电视柜约 2.3 m。
  expect(find(list, "tv-distance")[0]).toMatchObject({ passed: true });
  expect(find(list, "entry-storage")[0]).toMatchObject({ passed: true });
});
it("厨房：主副台面合计不少于 3600 mm，冰箱贴着台面而不是孤立在门口", () => {
  const list = metrics();
  expect(find(list, "counter-length")[0].value).toBeGreaterThanOrEqual(3600);
  expect(find(list, "fridge-in-run")[0]).toMatchObject({ passed: true });
});
it("卧室：床头靠墙，大中卧室按床头墙容量配床头柜，衣柜所在墙面利用率除门间通路受限的卧室外不低于 80%", () => {
  const list = metrics();
  expect(find(list, "bed-centered").every(m => m.passed)).toBe(true);
  expect(find(list, "wardrobe-coverage").filter(m => !m.passed)).toHaveLength(1);
  // 7.4 m² 小卧室按标准朝向摆床后床头墙放不下床头柜（朝向优先于床头柜）；
  // 11.3 m² 卧室按 600 mm 门间通路把衣柜放到门侧墙，墙面利用率低于 80%。其余指标达标。
  const failed = list.filter(m => !m.passed).map(m => m.key).sort();
  expect(failed).toEqual(["nightstands", "wardrobe-coverage"]);
});
