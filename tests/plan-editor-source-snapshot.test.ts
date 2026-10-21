import { expect, it } from "vitest";
// @ts-expect-error Node 验收工具不注入小程序生产类型。
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { capture, read, sha } = require("../scripts/lib/plan-editor-source-snapshot.cjs");
const load = require("../scripts/lib/plan-editor-benchmark-core.cjs");
const source = require("./fixtures/plan-editor-structure-sample.json");
const { snapshot } = require("../scripts/audit-plan-editor-samples.cjs");
function reseal(value: ReturnType<typeof capture>) {
  value.source_sha256=sha(JSON.stringify(Object.keys(value.sources).sort().map(k=>[k,value.sources[k]])));
  return value;
}
it("完整快照独立导入、布置和诊断，包含几何库且不冒充 M1",()=>{
  const saved=capture(), baseline=read(saved), core=load(baseline.sources,baseline), current=load();
  expect(saved.purpose).toBe("m2_validation_reference");
  // CJS 将 polygon-clipping UMD 内嵌在 plan-editor/dist/cjs/vendor，不再单独打 npm 包路径。
  expect(Object.keys(saved.sources).some(k => k.includes("polygon-clipping"))).toBe(true);
  expect(Object.keys(saved.sources).some(k => k.startsWith("__npm__/@tonycc/plan-editor/"))).toBe(true);
  const input=snapshot(source), d=core.importStructure(input,"snapshot","snapshot").document;
  const actual=core.defaultLayout(d).document;
  expect(actual).toEqual(current.defaultLayout(d).document);
  expect(core.diagnose(actual)).toEqual(current.diagnose(actual));
  expect(baseline.provenance.self_contained).toBe(true);
});
it("删除依赖后即使重算摘要也不能静默读取当前工作区",()=>{
  const saved=capture();
  const missing=Object.keys(saved.sources).find(k => k.includes("@tonycc/plan-editor/dist/cjs/internal/layout.js"));
  expect(missing).toBeTruthy();
  delete saved.sources[missing!];
  const baseline=read(reseal(saved));
  expect(()=>load(baseline.sources,baseline)).toThrow(/缺少|找不到/);
});
it("代码被修改、版本不支持或工具链不同均拒绝比较",()=>{
  const saved=capture();saved.sources["pkg-design/lib/plan-editor/core/layout.ts"]+="\n// 修改";
  expect(()=>read(saved)).toThrow("摘要不一致");
  const version=capture();version.snapshot_version=2;
  expect(()=>read(version)).toThrow("版本或用途");
  const toolchain=capture();toolchain.typescript_version="0.0.0";
  expect(()=>read(toolchain)).toThrow("工具链不一致");
});
it("保留旧局部对照入口，但明确它不具备完整历史源码证明",()=>{
  const legacy=read({});expect(legacy.strictSources).toBe(false);
  expect(legacy.provenance).toMatchObject({kind:"legacy_partial_m2",self_contained:false});
});
it("摘要不能使越界路径变成合法源码依赖",()=>{
  const saved=capture();saved.sources["../outside.ts"]="";
  expect(()=>read(reseal(saved))).toThrow("内容");
});
