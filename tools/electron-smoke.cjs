'use strict';

// Run via npm run test:electron. Everything lives in a unique QA directory.
// No desktop input, OS clipboard, system recycle bin or user library is used.
const { app, dialog, globalShortcut, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { strict: assert } = require('node:assert');
const { setTimeout: wait } = require('node:timers/promises');
const { execFileSync } = require('node:child_process');
const pkg = require('../package.json');
const base = path.resolve(__dirname, '..', 'qa-output');
fs.mkdirSync(base, { recursive: true });
const home = fs.mkdtempSync(path.join(base, 'electron-'));
const root = path.join(home, '音乐');
const cache = path.join(home, 'profile');
const archived = path.join(home, 'removed');
for (const folder of [root, cache, archived]) fs.mkdirSync(folder);
// Also confine any automatic library creation to this isolated run.
require('../src/library-actions.cjs').storageBase=()=>path.join(home,'素材库');
app.setPath('userData', cache);
app.setPath('sessionData', cache);
app.setVersion(pkg.version);
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const state = {
  prefs:{ nav:'right', autoCheck:false, showTray:false, showLauncher:false, closeBehavior:'exit' }, stars:[], recent:[], links:[],
  roots:[{name:'音乐',path:root,enabled:true,managed:true}],
};
fs.writeFileSync(path.join(cache,'library.json'), JSON.stringify(state));
function silentAudio() {
  const n = 8000 * 20;
  const b = Buffer.alloc(44 + n, 128);
  b.write('RIFF'); b.writeUInt32LE(n + 36, 4);
  b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28);
  b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
}
const wav = silentAudio();
const track = n => path.join(root, String(n).padStart(4, '0') + ' 测试.wav');
for (let i = 1; i <= 549; i++) fs.writeFileSync(track(i), wav);
const img = path.join(root, '图像.png');
const movie = path.join(root, '片段.mp4');
fs.copyFileSync(path.join(__dirname,'../src/ui/icon.png'), img);
execFileSync(require('ffmpeg-static'), [
  '-nostdin','-v','error','-f','lavfi','-i','color=c=blue:s=320x180:r=12:d=12',
  '-f','lavfi','-i','anullsrc=channel_layout=mono:sample_rate=22050',
  '-shortest','-c:v','libx264','-preset','ultrafast','-c:a','aac',movie,
], {windowsHide:true, timeout:15000});
const drags = [], errors = [];
globalShortcut.register = () => false;
dialog.showMessageBox = async (_w, options) => {
  assert.equal(options.title,'移到回收站');
  assert.equal(path.dirname(options.detail),root);
  return {response:1};
};
shell.trashItem = async file => {
  assert.equal(path.dirname(file),root);
  await fs.promises.rename(file, path.join(archived, path.basename(file)));
};
const closed = setTimeout(()=>{console.error('Electron test timed out');app.exit(2)},165000);
app.once('browser-window-created', (_e, win)=>{
  win.show = () => {};
  const wc=win.webContents;
  wc.setBackgroundThrottling(false);
  wc.setFrameRate(60);
  wc.setAudioMuted(true);
  wc.on('console-message',event=>{if(event.level==='error')console.error(event.message.slice(0,250))});
  // Exercise the real preload and IPC through to the Electron drag boundary.
  // Never initiate a drag on the desktop running the tests.
  wc.startDrag = payload => drags.push(payload.files || [payload.file]);
  wc.on('render-process-gone',(_e,details)=>errors.push(details.reason));
  wc.once('did-finish-load',async()=>{
    try {
      assert.equal(win.isVisible(),false);
      await checks(wc);
      assert.deepEqual(errors,[]);
      console.log('PASS Electron',process.versions.electron,'Chromium',process.versions.chrome);
      clearTimeout(closed);
      app.exit(0);
    }catch(e){
      console.error(e.stack||e);
      app.exit(1);
    }
  });
});

async function checks(wc){
  const js=(body)=>wc.executeJavaScript(body,true);
  const until=async (expr,ms=28000)=>{
    const deadline=Date.now()+ms;
    while(Date.now()<deadline){if(await js('Boolean('+expr+')'))return;await wait(60)}
    throw Error('Timed out: '+expr+' '+JSON.stringify(await js("({focus:document.visibilityState,n:document.querySelectorAll('.tile').length,audio:document.querySelectorAll('.tile audio').length,types:document.querySelector('#types')?.innerText,kind:document.querySelector('#types .selected')?.dataset.kind,toast:document.querySelector('#toast')?.textContent})")));
  };
  const count=n=>"parseInt(document.querySelector('#total').textContent)==="+n;
  const audioAt=i=>"document.querySelector('.tile[data-index=\""+i+"\"] audio')";
  await until(count(551));
  assert.equal(await js('document.title'),'至极管理器');
  assert.equal(app.getName(),'至极管理器');
  assert.equal(app.getPath('userData'),cache);
  assert.ok(await js("document.querySelector('#grid.virtual')!==null&&document.querySelectorAll('.tile').length<100"));
  assert.equal(await js("window.api.state().then(s=>s.repo)"),pkg.build.publish[0].owner+'/'+pkg.build.publish[0].repo);
  assert.equal(await js("api.state().then(s=>s.prefs.nav)"),'left');
  assert.ok(await js("document.getElementById('side').getBoundingClientRect().right<=document.querySelector('main').getBoundingClientRect().left+1"));
  console.log('PASS upgrade from right sidebar to left');
  await require('./edit-menu-smoke.cjs')(wc);
  await js("document.querySelector('[data-kind=audio]').click()");
  await until(count(549));
  await until("document.querySelector('.tile audio')?.duration===20");
  const debug=wc.debugger;
  debug.attach('1.3');
  try{
    const mouse=(type,x,y,down=false)=>debug.sendCommand('Input.dispatchMouseEvent',{
      type, x, y, button:type==='mouseMoved'&&!down?'none':'left',
      buttons:down?1:0,clickCount:type==='mouseMoved'?0:1,
    });
    const gesture=async (x,y,x2,y2)=>{
      await mouse('mouseMoved',x,y);
      await mouse('mousePressed',x,y,true);
      for(let i=1;i<=8;i++)await mouse('mouseMoved',x+(x2-x)*i/8,y+(y2-y)*i/8,true);
      await mouse('mouseReleased',x2,y2);
      await wait(50);
    };
    async function nativeBox(selector,part,retries=0){
      const {root}=await debug.sendCommand('DOM.getDocument',{depth:0});
      const {nodeId}=await debug.sendCommand('DOM.querySelector',{nodeId:root.nodeId,selector});
      const {node}=await debug.sendCommand('DOM.describeNode',{nodeId,depth:-1,pierce:true});
      const walk=async n=>{
        if(n.attributes?.includes('-webkit-media-controls-'+part)){
          try{
            const {model}=await debug.sendCommand('DOM.getBoxModel',{backendNodeId:n.backendNodeId});
            const [left,top,right,,,bottom]=model.border;
            if(right-left>5&&bottom>top)return {left,top,right,y:(bottom+top)/2};
          }catch{}
        }
        for(const child of [...(n.children||[]),...(n.shadowRoots||[])]){
          const found=await walk(child);if(found)return found;
        }
      };
      const box=await walk(node);
      if(!box&&retries>0){await wait(240);return nativeBox(selector,part,retries-1)}
      if(!box)console.error('Control geometry',selector,part,await js("JSON.stringify([...document.querySelectorAll(':hover')].map(n=>n.nodeName))"),JSON.stringify(node).match(/-[-a-z]*controls-[-\w]+/g)?.slice(0,60));
      assert.ok(box,selector+' has no visible native '+part);
      return box;
    }
    async function sliders(selector){
      const el='document.querySelector('+JSON.stringify(selector)+')';
      await js(el+'.pause()');
      const bounds=await js(el+'.getBoundingClientRect().toJSON()');
      await mouse('mouseMoved',bounds.x+bounds.width/3,bounds.bottom-15);
      await wait(300);
      const timeline=await nativeBox(selector,'timeline',10);
      await gesture(timeline.left+6,timeline.y,timeline.left+(timeline.right-timeline.left)*.75,timeline.y);
      const time=await js(el+'.currentTime');
      assert.ok(time>1,selector+' seek did not change currentTime');
      const mute=await nativeBox(selector,'mute-button',10);
      await mouse('mouseMoved',mute.left+4,mute.y);
      await wait(90);
      await mouse('mouseMoved',(mute.left+mute.right)/2,mute.y);
      await wait(740);
      const volume=await nativeBox(selector,'volume-slider',10);
      await gesture(volume.right-6,volume.y,volume.left+10,volume.y);
      const gain=await js(el+'.volume');
      assert.ok(gain<0.8,selector+' native volume did not change: '+gain);
      await gesture(volume.left+12,volume.y,volume.left-65,volume.y-90);
      assert.equal(drags.length,0,'dragging a native control triggered an export');
      console.log('PASS native seek + volume + out-of-bounds',selector,JSON.stringify({time,gain,drags:drags.length}));
    }
    await sliders('.tile audio');
    assert.deepEqual(await js("window.api.state().then(s=>s.playback)"),{rate:1,chosen:false,overrides:[]});
    await js("document.querySelector('#speedToggle').click();document.querySelector('[data-speed=\"2\"]').click()");
    await until(audioAt(0)+".playbackRate===2&&"+audioAt(1)+".defaultPlaybackRate===2");
    await js(audioAt(0)+".playbackRate=1.25");
    await until(audioAt(0)+".defaultPlaybackRate===1.25");
    assert.deepEqual(await js("window.api.state().then(s=>s.playback)"),{rate:2,chosen:true,overrides:[[track(1),1.25]]});
    await js("document.querySelector('[data-kind=video]').click();document.querySelector('.play-video').click()");
    await until("document.querySelector('#stage video')?.readyState>=2");
    assert.equal(await js("document.querySelector('#stage video').playbackRate"),2);
    await wait(200);
    await sliders('#stage video');
    const checkExport=require('./drag-smoke.cjs');
    await checkExport({wc,drags,media:'#stage video',handle:'#viewer .viewerDrag',file:movie,gesture});
    drags.length=0;
    await js("document.querySelector('#viewer').close()");
    await wait(120);
    await js("document.querySelector('[data-kind=audio]').click()");
    await until(count(549));
    await until(audioAt(0)+"?.playbackRate===1.25&&"+audioAt(1)+"?.playbackRate===2");
    console.log('PASS global 2x, independent 1.25x, re-mounted audio and video preview');
    await checkExport({wc,drags,media:'.tile audio',handle:'.tile .cover .fileHandle',file:track(1),gesture});
    await checkExport({wc,drags,media:'.tile audio',handle:'.tile .tileInfo .fileHandle',file:track(1),gesture});
    drags.length=0;
    await js("document.querySelector('#scroller').scrollTop=17500");
    await wait(180);
    const top=()=>js("document.querySelector('#scroller').scrollTop");
    assert.ok((await top())>17000);
    const onScreen=async()=>js("(()=>{const s=document.querySelector('#scroller').getBoundingClientRect();return Number([...document.querySelectorAll('.tile')].find(t=>{const b=t.getBoundingClientRect();return b.top>s.top && b.bottom<s.bottom})?.dataset.index)})()");
    await until("[...document.querySelectorAll('.tile')].some(el=>+el.dataset.index>180)");
    const hit=await onScreen();
    assert.ok(hit>180);
    await until(audioAt(hit));
    assert.ok(await js("document.querySelectorAll('.tile audio').length<80"));
    await js(audioAt(hit)+".play()");
    await until("document.querySelector('.tile.playing')");
    await js("window.api.trash("+JSON.stringify(track(hit+1))+")");
    await until(count(548));
    assert.equal(await top(),17500);
    const mouseAt=await js("document.querySelector('#scroller').getBoundingClientRect().toJSON()");
    await debug.sendCommand('Input.dispatchMouseEvent',{type:'mouseWheel',x:mouseAt.x+50,y:mouseAt.y+80,deltaX:0,deltaY:1020});
    await until("document.querySelector('#scroller').scrollTop>18300");
    await wait(200);
    const before=await top(),second=await onScreen();
    assert.ok(second>hit);
    await until(audioAt(second));
    await js("window.qaAudio="+audioAt(second)+";window.qaAudio.play()");
    await until("qaAudio.currentTime>0.05");
    await wait(1600);
    assert.equal(await top(),before);
    assert.ok(await js('qaAudio.isConnected&&!qaAudio.paused&&qaAudio.currentTime>1'));
    fs.writeFileSync(track(700),wav);
    await until(count(549));
    assert.equal(await top(),before);
    assert.ok(await js('qaAudio.isConnected&&!qaAudio.paused'));
    await js('window.refreshLibrary()');
    assert.equal(await top(),before);
    assert.ok(await js('qaAudio.isConnected&&!qaAudio.paused'));
    console.log('PASS recycle simulation, real wheel, playback, fs.watch, insert & refresh',JSON.stringify({before,after:await top(),seconds:await js('qaAudio.currentTime')}));
    await js("document.querySelector('#startBatch').click();document.querySelector('#selectVisible').click()");
    assert.equal(await js("document.querySelector('#batchCount').innerText"),'已选 549 项');
    assert.equal(await js("document.querySelectorAll('.tile:not(.picked)').length"),0);
    await require('./window-smoke.cjs')(wc);
    assert.equal(await top(),before);
    assert.equal(await js("document.querySelector('#batchCount').innerText"),'已选 549 项');
    assert.ok(await js('qaAudio.isConnected&&!qaAudio.paused'));
    const selected=await js("(()=>{const b=document.querySelector('#batchHandle').getBoundingClientRect();return [b.x+10,b.y+15]})()");
    await gesture(...selected,selected[0]+42,selected[1]+15);
    await until("document.querySelector('#batchCount').innerText==='已选 549 项'");
    assert.equal(drags.length,1);
    assert.equal(drags[0].length,549);
    assert.ok(!drags[0].includes(track(hit+1))&&drags[0].includes(track(700)));
    const pausedAt=await js('qaAudio.currentTime');
    assert.ok(await js('qaAudio.paused && qaAudio.currentTime>0 && !qaAudio.closest(".playing")'));
    await wait(180);
    assert.equal(await js('qaAudio.currentTime'),pausedAt);
    await js('qaAudio.play()');
    await until('qaAudio.currentTime>'+pausedAt);
    console.log('PASS 549 selected originals in one Electron startDrag invocation');
    // Remove the playing file while it is off screen. All WAV fixtures
    // have identical content, so the next file must not inherit its state.
    const oldPath=await js("new URL(qaAudio.src).searchParams.get('path')");
    const oldIndex=await js("Number(qaAudio.closest('.tile').dataset.index)");
    assert.equal(path.dirname(oldPath),root);
    await js("qaAudio.volume=0.25;document.querySelector('#scroller').scrollTop=0");
    await until("!qaAudio.closest('.audioCover').classList.contains('nearby')");
    await js("window.api.trash("+JSON.stringify(oldPath)+")");
    await until("!qaAudio.isConnected && "+count(548));
    assert.equal(await js("document.querySelector('#batchCount').innerText"),'已选 548 项');
    await js("document.querySelector('#scroller').scrollTop="+before);
    const successor=audioAt(oldIndex);
    await until(successor+"?.readyState>=1");
    assert.ok(await js(successor+".currentTime===0 && "+successor+".volume===1 && "+successor+".paused"));
    console.log('PASS offscreen deletion keeps successor playback state independent');
    await js("document.querySelector('#clearSelection').click();document.querySelector('[data-kind=all]').click()");
    await until(count(550));
    await js("document.querySelector('#types [data-kind=audio]').click()");
    assert.equal(await top(),before,'切回音频应恢复原来的位置');
    await js("document.querySelector('#scroller').scrollTop=0");
    await until("document.querySelector('.tile[data-index=\"0\"]')");
    const order=await js("(()=>{const types=['asset','audio','video'];for(const t of types){document.querySelector('#types [data-kind='+t+']').click();document.querySelector('.tile[data-type='+t+'] .pick').click()}document.querySelector('#types [data-kind=all]').click();return document.querySelector('#batchCount').innerText})()");
    assert.equal(order,'已选 3 项');
    const mixed=await js("(()=>{const b=document.querySelector('#batchHandle').getBoundingClientRect();return [b.x+b.width/2,b.y+15]})()");
    await gesture(...mixed,mixed[0]+75,mixed[1]+15);
    await wait(150);
    assert.equal(drags.length,2);
    assert.deepEqual(drags[1],[img,track(1),movie]);
    fs.renameSync(movie,path.join(archived,'video.mp4'));
    await until(count(549));
    assert.equal(await js("document.querySelector('#batchCount').innerText"),'已选 2 项');
    console.log('PASS mixed original paths, invalidation after external removal');
    await js("document.querySelector('[data-op=end-batch]').click();document.querySelector('#scroller').scrollTop=7890");
    const allTop=await top();
    assert.ok(allTop>7000);
    await js("document.querySelector('#folders [data-folder] .label').click()");
    assert.equal(await top(),0);
    await js("document.querySelector('#scroller').scrollTop=4321");
    const folderTop=await top();
    await js("document.querySelector('[data-op=back]').click()");
    assert.equal(await top(),allTop);
    await js("document.querySelector('[data-op=forward]').click()");
    await wait(150);
    assert.equal(await top(),folderTop);
    console.log('PASS Electron independent all / folder positions, back and forward',allTop,folderTop);
    // Switch during a native wheel gesture. Chromium can commit its final
    // displacement after the new page has already been mounted.
    await debug.sendCommand('Input.dispatchMouseEvent',{type:'mouseWheel',x:mouseAt.x+50,y:mouseAt.y+80,deltaX:0,deltaY:950});
    const departed=await js("(()=>{const old=document.getElementById('scroller'),y=old.scrollTop;document.querySelector('[data-op=back]').click();old.scrollBy(0,950);return y})()");
    await js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    assert.equal(await top(),allTop,'a late wheel event must not scroll the destination');
    await js("document.querySelector('[data-op=forward]').click()");
    assert.equal(await top(),departed,'restore the position actually visible on departure');
    console.log('PASS pending wheel isolated from the next page',departed,allTop);
    await js("document.querySelector('[data-kind=audio]').click();document.querySelector('#scroller').scrollTop=0");
    await until(audioAt(0)+"?.playbackRate===1.25&&"+audioAt(1)+"?.playbackRate===2");
    const created=new Promise(resolve=>app.once('browser-window-created',(_event,win)=>{
      win.show=()=>{};
      win.webContents.setBackgroundThrottling(false);
      win.webContents.setAudioMuted(true);
      win.webContents.once('did-finish-load',()=>resolve(win));
    }));
    await js("window.api.command('new')");
    const other=await created, secondJs=expression=>other.webContents.executeJavaScript(expression,true);
    assert.deepEqual(await secondJs("window.api.state().then(s=>s.playback)"),{rate:2,chosen:true,overrides:[[track(1),1.25]]});
    await secondJs("window.api.playback(1.5)");
    await until(audioAt(0)+".playbackRate===1.25&&"+audioAt(1)+".playbackRate===1.5");
    await secondJs("window.api.playback(null,"+JSON.stringify(track(1))+")");
    await until(audioAt(0)+".playbackRate===1.5");
    const otherDrags=[];
    other.webContents.startDrag=d=>otherDrags.push(d.file);
    await js(audioAt(0)+".play()");
    await until(audioAt(0)+".currentTime>0.08");
    await secondJs("document.querySelector('[data-kind=audio]').click(); document.querySelector('.tile .fileHandle').dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true}))");
    await until(audioAt(0)+".paused");
    assert.deepEqual(otherDrags,[track(1)]);
    const held=await js(audioAt(0)+'.currentTime');
    await wait(120);
    assert.equal(await js(audioAt(0)+'.currentTime'),held);
    console.log('PASS dragging the same original in another window pauses without rewinding');
    other.destroy();
    console.log('PASS cross-window playback snapshot, live changes and reset to global');
    const files=fs.readdirSync(root);
    await js("document.querySelector('.sideTop [data-op=manage]').click();document.querySelector('#removeEnabled').click()");
    assert.equal(await js("window.api.state().then(s=>s.roots.length)"),1);
    await js("document.querySelector('[data-op=save-roots]').click()");
    await until(count(0)+"&&!document.querySelector('#dialog').open");
    const stored=JSON.parse(fs.readFileSync(path.join(cache,'library.json'),'utf8'));
    assert.deepEqual(stored.roots,[]);
    assert.ok(!('playback' in stored)&&!('playback' in stored.prefs));
    assert.deepEqual(fs.readdirSync(root),files);
    assert.deepEqual(fs.readFileSync(track(1)),wav);
    console.log('PASS clear library records, empty index, all fixture files intact, no playback persistence');
    await require('./mac/transfer-smoke.cjs')(home);
  }finally{if(debug.isAttached())debug.detach()}
}
require('../src/main.cjs');
