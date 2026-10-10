const tapEditorControl = require('./plan-editor-control-smoke.cjs');
// 补齐普通平层的房间名称、换地面与撤销闭环；仅供未保存临时样本。
module.exports=async(app,page,report,captureCanvas)=>{
  const check=(value,message)=>{if(!value)throw new Error(message);};
  const until=async predicate=>{for(let i=0;i<80;i++){if(await predicate())return;await page.waitFor(100);}throw new Error('房间控件事件未完成');};
  const before=await app.evaluate(()=>{
    const p=getCurrentPages().slice(-1)[0];
    if(!p.store||p.planId||p.localPlan||!p.__planEditorSmokeToken)throw new Error('房间验收仅允许脚本临时方案');
    return JSON.stringify(p.store.document);
  });
  await (await page.$('[data-tool="room"]')).tap();
  await until(async()=>!!await page.$('.room-panel'));
  const selection=await app.evaluate(()=>{const p=getCurrentPages().slice(-1)[0];return{id:p.data.roomId,index:(p.data.floorIndex+1)%p.data.floorMaterials.length,materials:p.data.floorMaterials};});
  check(selection.id,'房间面板没有自动选中房间');
  const target=selection.materials[selection.index];
  await (await page.$('.room-panel input[data-field="roomName"]')).trigger('input',{value:'平层验收房间'});
  await (await page.$('.room-panel picker[data-field="floorIndex"]')).trigger('change',{value:String(selection.index)});
  const buttons=await page.$$('.room-panel button'),texts=await Promise.all(buttons.map(b=>b.text()));
  const apply=buttons[texts.findIndex(t=>t.trim()==='应用属性')];check(apply,'没有房间属性应用入口');await apply.tap();
  await until(()=>app.evaluate(({id,material})=>{const p=getCurrentPages().slice(-1)[0],r=p.store.document.rooms[id];return r.name==='平层验收房间'&&r.floorMaterialId===material;},{id:selection.id,material:target.id}));
  const changed=await app.evaluate(({id,before})=>{
    const p=getCurrentPages().slice(-1)[0],d=p.store.document,old=JSON.parse(before),r=d.rooms[id];
    const expected={...old,rooms:{...old.rooms,[id]:{...old.rooms[id],name:'平层验收房间',floorMaterialId:r.floorMaterialId}}};
    return{only_requested_fields:JSON.stringify(expected)===JSON.stringify(d),document:JSON.stringify(d)};
  },{id:selection.id,before});
  check(changed.only_requested_fields,'换地面或名称编辑改动了家具或几何');
  await captureCanvas('2d');await tapEditorControl(page, 'switchMode');
  await until(async()=>await page.data('mode')==='3d'&&!await page.data('transitioning'));
  check(await app.evaluate(color=>{const p=getCurrentPages().slice(-1)[0];return p.three.group.children.some(m=>m.material?.map&&m.material.color?.getHex()===color);},target.color3d),'3D 地面材质没有同步');
  await captureCanvas('3d');await tapEditorControl(page, 'switchMode');
  await until(async()=>await page.data('mode')==='2d'&&!await page.data('transitioning'));
  const history=await app.evaluate(({before,changed,id,original})=>{
    const p=getCurrentPages().slice(-1)[0];p.undo();
    const undo=JSON.stringify(p.store.document)===before&&p.data.roomName===original.name&&p.data.floorMaterials[p.data.floorIndex].id===original.floorMaterialId;
    p.redo();const redo=JSON.stringify(p.store.document)===changed&&p.data.roomName==='平层验收房间';
    p.undo();return{undo,redo,restored:JSON.stringify(p.store.document)===before};
  },{before,changed:changed.document,id:selection.id,original:JSON.parse(before).rooms[selection.id]});
  check(history.undo&&history.redo&&history.restored,'房间编辑撤销重做或面板恢复失败');
  await (await page.$('[data-tool="furniture"]')).tap();
  report.room_editing={name:true,floor_material:true,geometry_and_furniture_preserved:true,material_synced_3d:true,...history};
  report.stages.push('room_name_floor_3d_undo_redo_passed');
};
