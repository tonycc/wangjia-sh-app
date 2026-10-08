import { expect, it } from "vitest";
// @ts-expect-error Node 验收工具不注入小程序生产类型。
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const source=readFileSync("scripts/benchmark-plan-layout.cjs","utf8");
function run(afterMs:number,strict=true){
  let tick=0,output="";
  // 单样本三轮交错：旧/新、新/旧、旧/新。耗时注入只用于验证 CLI 门禁，不用于性能证据。
  const durations=[10,afterMs,afterMs,10,10,afterMs],times=durations.flatMap(n=>[0,n]);
  const process={argv:["node","benchmark","manifest.json","baseline.json","report.json",...(strict?["--check"]:[])],exitCode:undefined as number|undefined};
  const core={importStructure:()=>({document:{}}),defaultLayout:()=>({document:{}}),diagnose:()=>({house:{passed:true},results:[]})};
  const fs={readFileSync:(file:string)=>JSON.stringify(file==="manifest.json"?{samples:[{id:"fixture",file:"sample.json"}]}:{}),mkdirSync:()=>{},writeFileSync:(_file:string,text:string)=>{output=text;}};
  const modules:Record<string,unknown>={"node:fs":fs,"node:path":require("node:path"),"node:perf_hooks":{performance:{now:()=>times[tick++]}},
    "./lib/plan-editor-benchmark-core.cjs":()=>core,
    "./lib/plan-editor-source-snapshot.cjs":{capture:()=>({}),read:()=>({sources:{},strictSources:true,provenance:{}}),sha:()=>"fixture-hash"},
    "./audit-plan-editor-samples.cjs":{snapshot:(value:unknown)=>value}};
  runInNewContext(source,{require:(id:string)=>{if(!(id in modules))throw new Error(id);return modules[id];},process,console:{log:()=>{}}});
  return {exitCode:process.exitCode,report:JSON.parse(output)};
}
it("严格命令在性能退化超过 20% 时保留报告并非零退出",()=>{
  const r=run(13);expect(r.exitCode).toBe(1);expect(r.report.within_20_percent).toBe(false);expect(r.report.ratio).toBe(1.3);
});
it("20% 边界仍通过，不把阈值偷偷收紧",()=>{
  const r=run(12);expect(r.exitCode??0).toBe(0);expect(r.report.within_20_percent).toBe(true);
});
it("未请求严格模式时保留历史报告命令行为",()=>{
  const r=run(13,false);expect(r.exitCode??0).toBe(0);expect(r.report.within_20_percent).toBe(false);
});
