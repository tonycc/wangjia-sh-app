import { afterEach, expect, it } from "vitest";
// @ts-expect-error Node 验收工具不注入小程序生产类型。
import { createRequire } from "node:module";
// @ts-expect-error Node 验收工具不注入小程序生产类型。
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
// @ts-expect-error Node 验收工具不注入小程序生产类型。
import { tmpdir } from "node:os";
// @ts-expect-error Node 验收工具不注入小程序生产类型。
import { resolve } from "node:path";
const require = createRequire(import.meta.url);
const { run: audit } = require("../scripts/audit-plan-editor-samples.cjs");
const { run: quality, compareExpectations } = require("../scripts/report-plan-layout-quality.cjs");
const dirs:string[]=[];
afterEach(()=>{ for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true}); });
const actual=[{room_id:"r",grade:"完整",categories:{bed:1,wardrobe:1},reasons:[]}];
const sample={source_sha256:"source"};
const reviewed=()=>({expectation_review:"reviewed",expectations:{source_sha256:"source",rooms:JSON.parse(JSON.stringify(actual))}});
it("只有 reviewed 标记不能通过，必须有当前输入的逐房间期望",()=>{
  expect(compareExpectations(sample,{expectation_review:"reviewed"},actual)).not.toEqual([]);
  const entry=reviewed();entry.expectations.source_sha256="old-source";
  expect(compareExpectations(sample,entry,actual)).not.toEqual([]);
  expect(compareExpectations(sample,reviewed(),actual)).toEqual([]);
});
it.each(["grade","categories","reasons"])("%s 改变必须被期望比较发现",field=>{
  const entry=reviewed();entry.expectations.rooms[0][field]=field==="grade"?"减配":field==="categories"?{bed:1}:["家具缺失"];
  expect(compareExpectations(sample,entry,actual)).not.toEqual([]);
});
it("缺房间、重复房间、遗漏未知房间均不能通过",()=>{
  const entry=reviewed();entry.expectations.rooms.push(entry.expectations.rooms[0]);
  expect(compareExpectations(sample,entry,actual)).not.toEqual([]);
  expect(compareExpectations(sample,reviewed(),[...actual,{room_id:"unknown",grade:"未分级",categories:{},reasons:["请选择房间用途"]}])).not.toEqual([]);
});
function files() {
  const dir=mkdtempSync(resolve(tmpdir(),"plan-quality-gates-"));dirs.push(dir);
  const manifest=resolve(dir,"manifest.json"),output=resolve(dir,"out"),source=resolve("tests/fixtures/plan-editor-structure-sample.json");
  const entries={samples:[{id:"fixture",file:source,source_kind:"repository_fixture",tags:["regular"],tag_evidence:{regular:"合成数据不能当成真实标签"},expectation_review:"pending"}]};
  writeFileSync(manifest,JSON.stringify(entries));const report=audit(manifest,output),reportFile=resolve(output,"report.json");
  return {dir,manifest,output,entries,report,reportFile};
}
it("合成标签不补足真实样本，未标常规样本不凭全局比例宣布通过",()=>{
  const f=files(),r=quality(f.reportFile,f.manifest);
  expect(r.missing_real_tags).toContain("regular");expect(r.automated_gates_passed).toBe(false);
  expect(r.gates.reviewed_expectations).toBe(false);expect(r.regular_core_items.passed).toBe(false);
  expect(r.expectation_comparisons[0].errors).toContain("尚未完成独立期望复核");
});
it("普通平层只要求常见场景，扩展与范围外标签不阻塞但质量要求保持",()=>{
  const f=files(),r=quality(f.reportFile,f.manifest);
  expect(r.version).toBe(6);expect(r.sample_scope_policy).toBe("ordinary-flat-v1");
  for(const tag of ["multi_level","split_level","floor_hole","u_shape","no_solid_wall","angled_wall","curved_wall"])expect(r.missing_real_tags).not.toContain(tag);
  expect(r.missing_real_tags).toEqual(expect.arrayContaining(["regular","l_shape","concave","pillar","beam","bay_window","multiple_doors","narrow_room","source_defect"]));
  expect(r.gates.real_tag_coverage).toBe(false);
  expect(r.regular_core_items.threshold).toBe(.95);
});
it("报告漏样本或者含清单外样本，不能缩小分母后通过",()=>{
  const f=files();f.report.samples=[];writeFileSync(f.reportFile,JSON.stringify(f.report));
  const missing=quality(f.reportFile,f.manifest);expect(missing.execution_failures).toEqual(["fixture"]);
  expect(missing.gates.execution_and_inputs).toBe(false);
  f.report.samples=[{id:"extra",status:"failed"}];writeFileSync(f.reportFile,JSON.stringify(f.report));
  expect(quality(f.reportFile,f.manifest).inventory_errors).toContain("extra：审计报告含清单外样本");
});
it("修改文档、过时分级、失败样本标签不能沿用旧验收证据",()=>{
  const f=files();f.report.samples[0].source_kind="real_redacted";f.entries.samples[0].source_kind="real_redacted";
  writeFileSync(f.manifest,JSON.stringify(f.entries));
  f.report.samples[0].status="failed";writeFileSync(f.reportFile,JSON.stringify(f.report));
  expect(quality(f.reportFile,f.manifest).missing_real_tags).toContain("regular");
  f.report.samples[0].status="review_required";writeFileSync(f.reportFile,JSON.stringify(f.report));
  const file=resolve(f.output,"fixture.document.json"),d=JSON.parse(readFileSync(file,"utf8"));d.name="篡改后的报告";writeFileSync(file,JSON.stringify(d));
  expect(quality(f.reportFile,f.manifest).inventory_errors.some((e:string)=>e.includes("摘要"))).toBe(true);
});
it("清单源文件与报告摘要不一致时整套证据失效",()=>{
  const f=files();f.report.samples[0].source_sha256="old";writeFileSync(f.reportFile,JSON.stringify(f.report));
  expect(quality(f.reportFile,f.manifest).gates.execution_and_inputs).toBe(false);
});

function realQuality(id:string, omitWardrobe=false) {
  const dir=mkdtempSync(resolve(tmpdir(),"plan-quality-reduction-"));dirs.push(dir);
  const manifest=resolve(dir,"manifest.json"),output=resolve(dir,"out");
  // 仅验证常规质量子门禁；不把测试中的分类声明当成真实类型验收证据。
  writeFileSync(manifest,JSON.stringify({samples:[{id,file:resolve(`tests/fixtures/plan-editor-real/${id}.json`),source_kind:"real_redacted",tags:["regular"],expectation_review:"pending"}]}));
  const report=audit(manifest,output);
  if(omitWardrobe){
    // 模拟保存的局部缺件方案；同步生成当前诊断和摘要，不能靠篡改旧报告制造通过或失败。
    const file=resolve(output,id+".document.json"),d=JSON.parse(readFileSync(file,"utf8"));
    for(const [key,f] of Object.entries(d.furniture))if(key.startsWith("auto-room-127-")&&(f as {categoryId:string}).categoryId==="wardrobe")delete d.furniture[key];
    // 算法现在可能补出淋浴；边界测试将一个阳台改为无必需家具的过道，固定为 19 项需求。
    // 只改变本测试副本，不改真实样本、产品门禁或评分规则。
    const utility=Object.values(d.rooms as Record<string,{type:string;name:string}>).find(r=>r.type==="balcony")!;
    utility.type="hallway";utility.name="阈值回归过道";
    const restored=require("../scripts/lib/plan-editor-core.cjs").defaultLayout(d);
    writeFileSync(file,JSON.stringify(d));const entry=report.samples[0];
    entry.document_sha256=require("node:crypto").createHash("sha256").update(JSON.stringify(d)).digest("hex");
    entry.room_layouts=restored.results;entry.house=restored.house;writeFileSync(resolve(output,"report.json"),JSON.stringify(report));
  }
  return quality(resolve(output,"report.json"),manifest);
}
it("标准小档且核心齐全、几何通行合格时常规质量子门禁通过",()=>{
  const r=realQuality("kujiale-a467a1fe08fe");
  expect(r.regular_quality_policy).toBe("standard-reduction-v1");
  expect(r.regular_core_items.all_complete).toBe(false);
  expect(r.regular_core_items.all_acceptable).toBe(true);
  expect(r.regular_core_items.rate).toBe(1);expect(r.regular_core_items.threshold).toBe(.95);
  expect(r.gates.regular_quality).toBe(true);
  expect(r.gates.reviewed_expectations).toBe(false);expect(r.automated_gates_passed).toBe(false);
});
it("合理减配不豁免核心缺失，94.74% 不能向上取整成 95%",()=>{
  const r=realQuality("kujiale-250c13a82903",true);
  expect(r.regular_core_items.rate).toBe(18/19);
  expect(r.regular_core_items.threshold).toBe(.95);
  expect(r.regular_core_items.all_acceptable).toBe(false);expect(r.gates.regular_quality).toBe(false);
  expect(r.missing_core).toContainEqual({sample:"kujiale-250c13a82903",room:"room-127",category:"wardrobe"});
});
it("核心齐全但通路失败仍不能作为常规合格减配",()=>{
  const r=realQuality("kujiale-f356182aa45c");
  expect(r.regular_core_items.rate).toBe(1);
  expect(r.regular_core_items.all_acceptable).toBe(false);expect(r.gates.regular_quality).toBe(false);
});

it("用途未知的普通区域仍不能被合理减配规则跳过",()=>{
  const r=realQuality("kujiale-d961ad38fe0d");
  expect(r.regular_core_items.rate).toBe(1);
  expect(r.regular_core_items.all_acceptable).toBe(false);expect(r.gates.regular_quality).toBe(false);
});
