'use strict';
const {BrowserWindow,clipboard}=require('electron');
const assert=require('node:assert/strict');
const {setTimeout:wait}=require('node:timers/promises');

module.exports=async function checkWindow(wc){
  const owner=BrowserWindow.fromWebContents(wc);
  const js=s=>wc.executeJavaScript(s,true);
  assert.equal(await js("document.querySelectorAll('#foldWindow,[data-op=fold-window]').length"),0);
  assert.equal(await js("api.state().then(s=>s.prefs.showLauncher)"),false);
  async function until(test,label){
    for(let n=0;n<180;n++){if(await test())return;await wait(50)}
    throw Error('Timeout: '+label);
  }
  // Exercise the real preload and main-process command. Never touch a user's clipboard.
  let copied='';
  const original=clipboard.writeText;
  clipboard.writeText=text=>{copied=text};
  try{
    await js("document.querySelector('#titlebar [data-op=settings]').click();document.querySelector('[data-page=about]').click();document.querySelector('.contact').click()");
    await until(()=>copied===require('../src/developer.json').wechat,'copy contact');
    await js("document.querySelector('.portrait').click()");
    assert.ok(await js("document.querySelector('#portraitZoom img').decode().then(()=>document.querySelector('#portraitZoom img').naturalWidth > 0)"));
    await js("document.querySelector('#portraitZoom button').click()");
    assert.equal(await js("document.querySelectorAll('#dialog .supportCode').length"),1);
    for(const code of ['wechat']){
      await js("document.querySelector('.supportCode."+code+"').click()");
      await js("document.querySelector('#supportZoom img').decode()");
      assert.ok(await js("document.querySelector('#supportZoom[open] img').src.endsWith('/"+code+".png')"));
      await js("document.querySelector('#supportZoom .icon').click()");
    }
    await js("document.querySelector('#dialog').close()");
  }finally{clipboard.writeText=original}

  // This fixture has the launcher disabled. Settings remain in the main
  // window and must not leave any second floating surface running.
  await js("document.querySelector('#titlebar [data-op=settings]').click();document.querySelector('[data-page=window]').click()");
  assert.equal(await js("document.querySelectorAll('#dialog #pref-showLauncher').length"),1);
  assert.equal(await js("document.querySelector('#pref-showLauncher').checked"),false);
  assert.ok(await js("!!document.querySelector('#pref-quickKey')"));
  await js("document.querySelector('#dialog').close()");
  assert.deepEqual(BrowserWindow.getAllWindows().map(w=>w.id),[owner.id]);
  console.log('PASS main window only with launcher disabled, launcher and keyboard controls available');
};
