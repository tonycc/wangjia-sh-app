// 生成二维家具符号预览页：用小程序真实绘制代码（view2d/symbol.ts）在浏览器 Canvas 上绘制全部类别与标准档。
// 输出单个自包含 HTML（test-results 已忽略，不提交），直接用浏览器打开即可，无需起服务。
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";

const root = resolve("miniprogram");
const output = resolve("test-results/furniture-preview.html");
const modules = new Map();
function visit(file) {
  const key = relative(root, file);
  if (modules.has(key)) return key;
  if (!file.startsWith(root + "/")) throw new Error(`依赖超出小程序目录: ${file}`);
  const js = ts.transpileModule(readFileSync(file, "utf8"), { fileName: file,
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const deps = {};
  modules.set(key, { js, deps });
  for (const [, id] of js.matchAll(/\brequire\(["']([^"']+)["']\)/g)) {
    if (!id.startsWith(".")) throw new Error(`预览不支持外部依赖: ${id}`);
    const base = resolve(dirname(file), id), dep = [base + ".ts", base + ".js", base].find(existsSync);
    if (!dep) throw new Error(`无法解析依赖: ${id}`);
    deps[id] = visit(dep);
  }
  return key;
}
const entries = { symbol: visit(resolve(root, "pkg-design/lib/plan-editor/view2d/symbol.ts")),
  catalog: visit(resolve(root, "pkg-design/lib/plan-editor/core/catalog.ts")) };
const bundle = [...modules].map(([key, { js, deps }]) =>
  `${JSON.stringify(key)}:[function(module,exports,require){${js}\n},${JSON.stringify(deps)}]`).join(",\n");

const html = `<!doctype html><meta charset="utf-8"><title>二维家具符号预览</title>
<body style="margin:0;background:#f5f5f4;font:13px 'PingFang SC','Microsoft YaHei',sans-serif;color:#333">
<canvas id="c"></canvas>
<script>
const M={${bundle}},C={};
function load(key){if(!C[key]){const [fn,deps]=M[key],m={exports:{}};C[key]=m;fn(m,m.exports,id=>load(deps[id]));}return C[key].exports;}
const {drawFurniture}=load(${JSON.stringify(entries.symbol)}),catalog=load(${JSON.stringify(entries.catalog)}).default;
// 大图为放大查看比例（大件按格子缩小），小图为整屋视图比例，用于检查细线是否发虚。
const BIG=0.08,SMALL=0.034,DPR=window.devicePixelRatio||2,CELL=230,LABEL=120,AREA=CELL-90;
const rows=Object.entries(catalog.categories).map(([id,spec])=>[id,spec.label,spec.sizes.map(s=>({categoryId:id,width:s[0],depth:s[1],height:s[2]}))]);
rows.splice(rows.findIndex(r=>r[0]==="shower")+1,0,["shower","开放式淋浴区",[{categoryId:"shower",presetId:"shower-open-1",width:900,depth:900,height:2100}]]);
const cols=Math.max(...rows.map(r=>r[2].length)),W=LABEL+CELL*cols,H=56+CELL*rows.length;
const cv=document.getElementById("c");cv.width=W*DPR;cv.height=H*DPR;cv.style.width=W+"px";cv.style.height=H+"px";
const ctx=cv.getContext("2d");ctx.scale(DPR,DPR);ctx.fillStyle="#f5f5f4";ctx.fillRect(0,0,W,H);
ctx.fillStyle="#333";ctx.font="600 14px sans-serif";
ctx.fillText("二维家具符号预览：大图至多 "+BIG+" px/mm，右下小图为整屋视图 "+SMALL+" px/mm；与编辑器一致，Y 轴向上、背侧（靠墙）朝下",12,30);
rows.forEach(([id,label,items],row)=>{
  const y0=48+row*CELL;ctx.fillStyle="#333";ctx.font="600 14px sans-serif";ctx.fillText(label,12,y0+CELL/2-6);
  ctx.fillStyle="#999";ctx.font="11px sans-serif";ctx.fillText(id,12,y0+CELL/2+12);
  items.forEach((f,col)=>{
    const x0=LABEL+col*CELL;ctx.fillStyle="#fffaf5";ctx.fillRect(x0+4,y0+4,CELL-8,CELL-8);
    const big=Math.min(BIG,AREA/Math.max(f.width,f.depth));
    for(const [scale,cx,cy] of [[big,x0+14+AREA/2,y0+12+AREA/2],[SMALL,x0+CELL-12-f.width*SMALL/2,y0+CELL-12-f.depth*SMALL/2]]){
      ctx.save();ctx.translate(cx,cy);ctx.scale(scale,-scale);drawFurniture(ctx,{x:0,y:0,rotation:0,...f},scale);ctx.restore();
    }
    ctx.fillStyle="#666";ctx.font="12px sans-serif";ctx.fillText(f.width+"×"+f.depth,x0+10,y0+CELL-14);
  });
});
</script>`;
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, html);
console.log(`已生成二维家具符号预览（打包 ${modules.size} 个模块）：${relative(process.cwd(), output)}`);
