'use strict';

// Exercise Chromium's actual editable/selection flags and an Electron Menu.
// Intercept popup and clipboard commands so no native menu reaches the
// desktop and no text is read from or written to the system clipboard.
const {Menu,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const {setTimeout:wait}=require('node:timers/promises');

module.exports=async function editMenuSmoke(wc){
  const js=expr=>wc.executeJavaScript(expr,true),debug=wc.debugger;
  const attached=debug.isAttached();
  const original=Menu.prototype.popup,backups=new Map();
  let latest,privateText='',copyCalls=0;
  // Copy and cut below use a private clipboard. Chromium would otherwise
  // derive canPaste from an unrelated (possibly empty) system clipboard.
  const privateClipboard=(_event,params)=>{
    if(params.isEditable)params.editFlags.canPaste=privateText.length>0;
  };
  const selection=()=>js("(()=>{const el=document.activeElement;return el.value.slice(el.selectionStart,el.selectionEnd)})()");
  const value=id=>js('document.getElementById('+JSON.stringify(id)+').value');
  const replace=(name,fn)=>{
    backups.set(name,Object.getOwnPropertyDescriptor(wc,name));
    Object.defineProperty(wc,name,{configurable:true,value:fn});
  };
  let pending=Promise.resolve();
  async function go(id,selector){
    const rect=await js('document.querySelector('+JSON.stringify(selector||'#'+id)+').getBoundingClientRect().toJSON()');
    assert.ok(rect.width>10&&rect.height>10,id+' should be visible');
    latest=null;
    const point={x:Math.round(rect.x+9),y:Math.round(rect.y+rect.height/2)};
    for(const type of ['mouseMoved','mousePressed','mouseReleased']){
      await debug.sendCommand('Input.dispatchMouseEvent',{type,...point,button:type==='mouseMoved'?'none':'right',
        buttons:type==='mousePressed'?2:0,clickCount:type==='mouseMoved'?0:1});
    }
    if(selector){await wait(120);return}
    for(let i=0;i<40&&!latest;i++)await wait(30);
    assert.ok(latest,'No native edit menu on '+id);
    assert.equal(latest.params.window,BrowserWindow.fromWebContents(wc));
    assert.deepEqual(latest.menu.items.filter(item=>item.type!=='separator').map(item=>item.label),
      ['撤销','重做','剪切','复制','粘贴','删除','全选']);
    assert.equal(await js('document.activeElement.id'),id);
  }
  const enabled=id=>latest.menu.getMenuItemById(id).enabled;
  const use=async id=>{
    assert.ok(enabled(id),'inactive '+id);
    latest.menu.getMenuItemById(id).click();
    latest.params.callback();
    await pending;await wait(85);
  };
  try{
    if(!attached)debug.attach('1.3');
    Menu.prototype.popup=function(params){latest={menu:this,params}};
    wc.prependListener('context-menu',privateClipboard);
    replace('copy',()=>{pending=selection().then(text=>{copyCalls++;privateText=text})});
    replace('cut',()=>{pending=selection().then(text=>{privateText=text;wc.delete()})});
    replace('paste',()=>{pending=wc.insertText(privateText)});
    await go('query');
    assert.ok(!enabled('cut')&&!enabled('copy')&&!enabled('paste'));
    latest.params.callback();
    await wc.insertText('我的');await wait(170);
    await js("document.getElementById('query').select()");
    await go('query');
    assert.equal(await selection(),'我的');
    assert.ok(enabled('cut')&&enabled('copy')&&enabled('delete'));
    await use('copy');assert.equal(copyCalls,1);assert.equal(privateText,'我的');
    await go('query');await use('cut');assert.equal(await value('query'),'');
    await go('query');assert.ok(enabled('paste')&&!enabled('cut')&&!enabled('copy'));
    await use('paste');assert.equal(await value('query'),'我的');
    await go('query');await use('selectAll');assert.equal(await selection(),'我的');
    await go('query');await use('delete');assert.equal(await value('query'),'');
    await go('query');await use('undo');assert.equal(await value('query'),'我的');
    await go('query');await use('redo');assert.equal(await value('query'),'');
    await wait(190);
    await go('folderQuery');latest.params.callback();
    await js("document.querySelector('.sideTop [data-op=manage]').click()");
    await go('siteUrl');latest.params.callback();
    await js("document.querySelector('#dialog .dFoot [data-op=cancel]').click()");
    await wait(120);
    await go('card','.tile .cover');
    assert.equal(latest,null);
    assert.ok(await js("!document.getElementById('popover').hidden&&!!document.querySelector('#popover [data-op=copy]')"));
    await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));document.getElementById('scroller').focus()");
    console.log('PASS native context menus: empty and selected search, 7 text actions, folder and URL, separate asset menu');
  }finally{
    wc.removeListener('context-menu',privateClipboard);
    Menu.prototype.popup=original;
    for(const [key,desc] of backups)if(desc)Object.defineProperty(wc,key,desc);else delete wc[key];
    if(!attached&&debug.isAttached())debug.detach();
  }
};
