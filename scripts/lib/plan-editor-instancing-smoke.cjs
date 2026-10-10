// 实际微信 WebGL 验收：临时场景分步比对实例化与普通网格，避免一次读回巨量像素。
const fs=require('node:fs'),path=require('node:path');
module.exports=async(app,report,output)=>{
  try{
    report.instancing=await app.evaluate(()=>{
      const p=getCurrentPages().slice(-1)[0];
      if(!p.store||p.planId||p.localPlan||!p.three)throw new Error('实例验收仅允许脚本临时方案');
      const three=p.three;
      p.instanceProof={document:p.store.document,selected:p.store.selected,visible:three.visible,supported:three.instances.supported};
      if(!three.instances.supported)throw new Error('当前微信 WebGL 不支持实例化扩展');
      const doc=JSON.parse(JSON.stringify(p.store.document));doc.furniture={};
      Object.values(doc.rooms).forEach(r=>{r.floorElevation=200;});
      [[1600,1700,0],[4300,1700,90],[1600,4300,180],[4300,4300,270]].forEach(([x,y,rotation],i)=>{
        doc.furniture['instance-'+i]={categoryId:'bed',presetId:'bed-1',x,y,rotation,width:1500,depth:2000,height:900,origin:'auto',locked:false};
      });
      p.instanceProof.temporary=doc;three.setVisible(true);three.update(doc,null);three.group.visible=false;three.draw();
      const batches=[...three.instances.batches.values()];
      return {batches:batches.length,instanceCounts:batches.flatMap(b=>b.group.children.map(m=>m.geometry.maxInstancedCount)),instancedCalls:three.renderer.info.render.calls};
    });
    report.stages.push('gpu_instancing_drawn');
    const capture=async name=>{
      const data=await app.evaluate(()=>{const t=getCurrentPages().slice(-1)[0].three;t.draw();return t.renderer.domElement.toDataURL('image/png');});
      if(!data.startsWith('data:image/png;base64,'))throw new Error('实例验收画布导出失败');
      fs.writeFileSync(path.join(output,name+'.png'),Buffer.from(data.split(',')[1],'base64'));return data;
    };
    const instanced=await capture('instanced-furniture');
    const ordinary=await app.evaluate(()=>{
      const p=getCurrentPages().slice(-1)[0],t=p.three;t.instances.dispose();t.instances.supported=false;t.update(p.instanceProof.temporary,null);t.draw();
      return {ordinaryCalls:t.renderer.info.render.calls,glError:t.renderer.getContext().getError(),documentUnchanged:JSON.stringify(p.store.document)===JSON.stringify(p.instanceProof.document)};
    });
    Object.assign(report.instancing,ordinary);report.stages.push('gpu_ordinary_drawn');
    report.instancing.identicalCanvas=instanced===await capture('ordinary-furniture');
    const s=report.instancing;
    if(s.batches!==1||!s.instanceCounts.every(n=>n===4)||s.glError!==0||!s.documentUnchanged||s.instancedCalls>=s.ordinaryCalls)throw new Error('实例化 GPU 绘制批次验证失败');
    if(!s.identicalCanvas)throw new Error('实例化与普通网格画布存在差异，请检查留存图像');
    report.stages.push('gpu_instancing_canvas_and_draw_calls_passed');
  }finally{
    await app.evaluate(()=>{const p=getCurrentPages().slice(-1)[0],v=p.instanceProof;if(!v)return;p.three.instances.supported=v.supported;p.three.update(v.document,v.selected);p.three.group.visible=true;p.three.setVisible(v.visible);p.three.draw();delete p.instanceProof;});
  }
};
