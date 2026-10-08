import { afterEach, expect, it } from "vitest";
// @ts-expect-error 验收工具测试在 Node 运行；生产小程序不注入 Node 类型。
import { createRequire } from "node:module";
// @ts-expect-error 验收工具测试在 Node 运行；生产小程序不注入 Node 类型。
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
// @ts-expect-error 验收工具测试在 Node 运行；生产小程序不注入 Node 类型。
import { tmpdir } from "node:os";
// @ts-expect-error 验收工具测试在 Node 运行；生产小程序不注入 Node 类型。
import { resolve } from "node:path";
const require = createRequire(import.meta.url);
const { run } = require("../scripts/audit-plan-editor-samples.cjs");
const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function audit(samples: unknown[]) {
  const dir = mkdtempSync(resolve(tmpdir(), "plan-sample-audit-")); directories.push(dir);
  const file = resolve(dir, "manifest.json");
  writeFileSync(file, JSON.stringify({ samples }));
  return run(file, resolve(dir, "result"));
}
const source = resolve("tests/fixtures/plan-editor-structure-sample.json");
it("重复真实样本不凑成十套，问题不会被标成验收通过", () => {
  const report = audit(Array.from({ length: 10 }, (_, i) => ({ id: `sample-${i}`, file: source, source_kind: "real_redacted", tags: ["l_shape", "angled_or_curved_wall", "open_kitchen"] })));
  expect(report.real_sample_count).toBe(1);
  expect(report.sample_inventory_ready).toBe(false);
  expect(report.acceptance).toBe("pending_milestone_review");
  expect(report.samples[0]).toMatchObject({ status: "review_required", deterministic: true });
  expect(report.samples[0].counts.structuralElements).toBe(3);
  expect(report.samples[0].issues.some((v: { code: string }) => v.code === "room_unmatched")).toBe(true);
});
it("缺失文件记为失败，仓库与合成样本不计真实数量", () => {
  const report = audit([
    { id: "fixture", file: source, source_kind: "repository_fixture" },
    { id: "synthetic", file: source, source_kind: "synthetic" },
    { id: "missing", file: source + ".missing", source_kind: "real_redacted" },
  ]);
  expect(report.real_sample_count).toBe(0);
  expect(report.samples[2].status).toBe("failed");
});
it("拒绝重复 ID 与越界输出路径", () => {
  const sample = { id: "same", file: source, source_kind: "repository_fixture" };
  expect(() => audit([sample, sample])).toThrow("ID");
  expect(() => audit([{ ...sample, id: "../outside" }])).toThrow("ID");
});

it("真实浅门厅分别记录空户型与布置后的通路，不能把运行通过当成质量通过",()=>{
  const report=audit([{id:"vestibule",file:resolve("tests/fixtures/plan-editor-real/kujiale-08bc5d98f112.json"),source_kind:"real_redacted"}]);
  expect(report.samples[0].unfurnished.house.passed).toBe(true);
  expect(report.samples[0].house.passed).toBe(true);
  expect(report.samples[0].unfurnished.groups.every((g:{layoutPassed:boolean})=>g.layoutPassed)).toBe(true);
  expect(report.acceptance).toBe("pending_milestone_review");
  expect(report.samples[0].room_layouts.some((r:{grade:string})=>r.grade==="减配")).toBe(true);
});
