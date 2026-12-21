const tapEditorControl = require('./plan-editor-control-smoke.cjs');
// 实际微信控件验收，仅在脚本创建的临时合成方案运行，不创建持久化方案。
module.exports=async(app,page,report,captureCanvas)=>{
  const check=(value,message)=>{if(!value)throw new Error(message);};
  const until=async predicate=>{for(let i=0;i<80;i++){if(await predicate())return;await page.waitFor(100);}throw new Error('微信控件事件未完成');};
  const ready=()=>until(async()=>!await page.data('transitioning'));
  await ready();
  const before=await app.evaluate(()=>{const p=getCurrentPages().slice(-1)[0];const id=Object.keys(p.store.document.furniture).find(k=>p.store.document.furniture[k].categoryId==='bed');p.store.selected=id;p.redraw();return {id,document:JSON.stringify(p.store.document),item:p.store.document.furniture[id]};});
  check(before.id,'合成方案没有床');
  await until(async()=>!!await page.$('.furniture-panel'));
  const buttons=await page.$$('button'),texts=await Promise.all(buttons.map(b=>b.text()));
  check(!texts.some(t=>['测量','添加家具','复制','锁定','删除家具','应用尺寸'].includes(t.trim())),'仍显示已取消的家具操作');
  const rotation=buttons[texts.findIndex(t=>t.trim()==='旋转 90°')];check(rotation,'没有旋转入口');await rotation.tap();
  await until(()=>app.evaluate(({id,angle})=>getCurrentPages().slice(-1)[0].store.document.furniture[id].rotation===angle,{id:before.id,angle:(before.item.rotation+90)%360}));
  report.stages.push('rotation_control_passed');
  await (await page.$('.furniture-panel picker')).trigger('change',{value:'1'});
  await until(()=>app.evaluate(id=>getCurrentPages().slice(-1)[0].store.document.furniture[id].presetId==='bed-2',before.id));
  report.stages.push('preset_control_passed');
  const edited=await app.evaluate(id=>{const p=getCurrentPages().slice(-1)[0],f=p.store.document.furniture[id],v=p.viewport;const pixel=(x,y)=>({x:(x-v.x)*v.scale+v.width/2,y:(y-v.y)*v.scale+v.height/2});p.touchStart({touches:[pixel(f.x,f.y)]});p.touchMove({touches:[pixel(f.x+500,f.y+200)]});p.touchEnd();const after=JSON.stringify(p.store.document);p.undo();const undo=JSON.stringify(p.store.document)!==after;p.redo();return {item:p.store.document.furniture[id],undo,redo:JSON.stringify(p.store.document)===after,localPlan:!!p.localPlan};},before.id);
  check(edited.undo&&edited.redo&&!edited.localPlan,'拖动或撤销重做失败');check(edited.item.width===before.item.width&&edited.item.depth===before.item.depth,'操作意外修改了尺寸');
  await captureCanvas('2d');await tapEditorControl(page, 'switchMode');await ready();
  check(await page.data('mode')==='3d','未进入 3D');
  await captureCanvas('3d');
  await tapEditorControl(page, 'switchMode');await ready();
  await app.evaluate(()=>{const p=getCurrentPages().slice(-1)[0];p.undo();p.undo();p.undo();});
  check(await app.evaluate(text=>JSON.stringify(getCurrentPages().slice(-1)[0].store.document)===text,before.document),'三个编辑命令未精确撤销');
  report.editing={move:true,rotate:true,replace:true,size_preserved:true,undo_redo:true,cancelled_controls_absent:true};
  report.stages.push('m2_move_replace_rotate_passed');
};
