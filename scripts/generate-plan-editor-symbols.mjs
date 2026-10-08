// 固定 SVG 是符号唯一来源；构建时提取矢量图元，运行时不生成家具 SVG。
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
const source=resolve("miniprogram/pkg-design/assets/furniture-cad");
const output={};
for(const file of readdirSync(source).filter(f=>f.endsWith(".svg")).sort()){
  const svg=readFileSync(resolve(source,file),"utf8");
  const view=svg.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
  const styles={};
  for(const [,name,body] of svg.matchAll(/\.([\w-]+)\{([^}]+)\}/g))styles[name]=Object.fromEntries(body.split(";").map(p=>p.split(":")));
  const shapes=[...svg.matchAll(/<(rect|line|circle|ellipse|path|polygon|polyline)\b([^>]*)\/?\s*>/g)].map(([,kind,attrs])=>({kind,attrs:Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]))}));
  for(const shape of shapes)if(shape.kind==="path"&&/[^MLCQZmlcqz0-9.,\s-]/.test(shape.attrs.d))throw new Error(`未支持的 SVG 路径指令: ${file}`);
  output[file.slice(0,-4)]={view,styles,shapes};
}
writeFileSync("miniprogram/pkg-design/lib/plan-editor/view2d/symbols.ts","// 由固定 SVG 构建生成，请运行 npm run generate:plan-symbols。\nexport default "+JSON.stringify(output)+";\n");
console.log(`已从固定 SVG 提取 ${Object.keys(output).length} 个矢量符号`);
