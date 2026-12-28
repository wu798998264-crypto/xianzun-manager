'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {attachEditMenu,hasEditMenu}=require('../src/edit-menu.cjs');

function fixture(){
  const wc=new EventEmitter(),win={webContents:wc},actions=[],menus=[];
  let url='file:///app.html',closed=0,destroyed=false;
  wc.isDestroyed=()=>destroyed;wc.getURL=()=>url;
  for(const action of ['cut','copy','paste','delete','selectAll','undo','redo'])wc[action]=()=>actions.push(action);
  const Menu={buildFromTemplate:items=>({popup:options=>menus.push({items,options})})};
  attachEditMenu(win,Menu,url,()=>closed++);
  const request=(editable,editFlags={})=>{
    let handled=false;
    wc.emit('context-menu',{preventDefault:()=>{handled=true}},{x:45,y:18,isEditable:editable,editFlags,menuSourceType:'mouse'});
    return handled;
  };
  return {win,request,actions,menus,closed:()=>closed,navigate:()=>{url='file:///other.html'},destroy:()=>{destroyed=true}};
}

test('右键菜单只处理应用页面中的可编辑文字，不拦截素材和空白区域',()=>{
  const f=fixture();
  assert.equal(f.request(false),false);
  f.navigate();
  assert.equal(f.request(true,{canPaste:true}),false);
  assert.ok(!hasEditMenu(f.win));assert.deepEqual(f.menus,[]);
});
test('空搜索框仅启用可用的编辑项，关闭菜单后可继续显示更新公告',()=>{
  const f=fixture();
  assert.ok(f.request(true,{canPaste:true}));
  const {items,options}=f.menus[0];
  assert.equal(options.window,f.win);assert.equal(options.x,45);assert.equal(options.y,18);
  assert.equal(hasEditMenu(f.win),true);
  assert.deepEqual(items.filter(item=>item.enabled).map(item=>item.label),['粘贴']);
  for(const item of items)item.click?.();
  assert.deepEqual(f.actions,['paste']);
  options.callback();
  assert.equal(hasEditMenu(f.win),false);assert.equal(f.closed(),1);
});
test('选中文字时剪切、复制、粘贴等命令发至原窗口，关闭或离开页面后不再执行',()=>{
  for(const action of ['destroy','navigate']){
    const f=fixture();
    f.request(true,{canCut:true,canCopy:true,canPaste:true,canSelectAll:true,canDelete:true,canUndo:true,canRedo:true});
    const buttons=f.menus[0].items.filter(item=>item.enabled);
    for(const item of buttons)item.click();
    assert.deepEqual(f.actions,['undo','redo','cut','copy','paste','delete','selectAll']);
    f[action]();for(const item of buttons)item.click();
    assert.equal(f.actions.length,7);
  }
});
