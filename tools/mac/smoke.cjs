'use strict';

// Real Electron window, native scan helper, file URL pasteboard and media
// decoder. Fixtures use a private pasteboard and a temporary library only.
const { app, dialog, globalShortcut, shell } = require('electron');
const { strict: assert } = require('node:assert');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const fs = require('node:fs'), path = require('node:path');
const base = path.resolve(__dirname,'../..');
const home = fs.mkdtempSync(path.join(base,'build','mac-qa-'));
const root = path.join(home,'素材'), profile = path.join(home,'profile');
for (const dir of [root,profile]) fs.mkdirSync(dir);
app.setPath('userData',profile);
app.setPath('sessionData',profile);
app.setVersion(require('../../package.json').version);
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required');
globalShortcut.register=()=>false;
dialog.showMessageBox=async()=>({response:0});
shell.trashItem=async()=>assert.fail('unexpected trash operation');
const data={prefs:{nav:'left',showTray:false,updateReminder:false,theme:'dark',showLauncher:false},roots:[{path:root,name:'媒体',enabled:true,managed:true}]};
fs.writeFileSync(path.join(profile,'library.json'),JSON.stringify(data));
const picture=path.join(root,'樱花 🌸.png'),audio=path.join(root,'01 旋律.wav'),video=path.join(root,'02 短片.mp4');
fs.copyFileSync(path.join(base,'src/ui/icon.png'),picture);
const ffmpeg=require('ffmpeg-static');
execFileSync(ffmpeg,['-nostdin','-loglevel','error','-f','lavfi','-i','anullsrc=r=16000:cl=mono','-t','12',audio]);
execFileSync(ffmpeg,['-nostdin','-loglevel','error','-f','lavfi','-i','color=c=blue:s=192x108:r=8:d=12','-c:v','libx264','-pix_fmt','yuv420p',video]);
const files=[picture,audio,video];
const bridge=path.join(base,'build','ClipboardBridge');
const output=execFileSync(bridge,['--fixture-batch'],{input:files.join('\0'),encoding:'utf8',timeout:12000});
assert.equal(output,'verified');
const timer=setTimeout(()=>{console.error('Mac smoke timeout');app.exit(2)},75000);
app.once('browser-window-created',(_event,w)=>{
  w.show=()=>{};
  const wc=w.webContents,drags=[];
  wc.setAudioMuted(true);wc.setBackgroundThrottling(false);
  wc.startDrag=payload=>drags.push(payload.files||[payload.file]);
  wc.on('console-message',e=>{if(e.level==='error')console.log(e.message.slice(0,150))});
  const js=s=>wc.executeJavaScript(s,true);
  async function until(s) {
    const end=Date.now()+14000;
    while(Date.now()<end){if(await js('Boolean('+s+')'))return;await wait(80)}
    throw Error('timeout '+s+' '+await js("document.querySelector('#toast').textContent+' / '+document.querySelector('#total').textContent"));
  }
  wc.once('did-finish-load',async()=>{
    try{
      await until("document.querySelectorAll('.tile').length===3");
      assert.ok(await js("document.documentElement.classList.contains('mac')"));
      await require('../edit-menu-smoke.cjs')(wc);
      await until("document.querySelector('.tile[data-type=asset] img')?.naturalWidth>0");
      await until("document.querySelector('.tile[data-type=video] img')?.naturalWidth>0");
      const checkExport=require('../drag-smoke.cjs');
      await checkExport({wc,drags,media:'.tile audio',handle:'.audioCover .fileHandle',file:audio});
      await js("document.querySelector('.play-video').click()");
      await checkExport({wc,drags,media:'#stage video',handle:'#viewer .viewerDrag',file:video});
      await js("document.querySelector('#viewer').close()");
      await until("!document.querySelector('#stage video')");
      drags.length=0;
      await js("document.querySelector('.tile audio').play()");
      await until("document.querySelector('.tile audio').currentTime>0");
      await js("document.querySelector('#startBatch').click();document.querySelector('#selectVisible').click();document.querySelector('#batchHandle').dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true}))");
      assert.ok(await js("document.querySelector('.tile audio').paused && document.querySelector('.tile audio').currentTime>0"));
      await wait(200);
      assert.equal(drags.length,1);
      assert.deepEqual(drags[0].map(p=>p.normalize()).sort(),files.map(p=>p.normalize()).sort());
      await js("document.querySelector('[data-op=end-batch]').click();document.querySelector('#titlebar [data-op=settings]').click();document.querySelector('[data-page=window]').click()");
      assert.ok(await js("document.getElementById('dialog').innerText.includes('程序坞')"));
      await js("document.getElementById('dialog').close()");
      await require('../window-smoke.cjs')(wc);
      fs.copyFileSync(picture,path.join(root,'新增.png'));
      await until("document.querySelectorAll('.tile').length===4");
      await require('./transfer-smoke.cjs')(home);
      console.log('PASS macOS',process.arch,'Electron',process.versions.electron,
        'native private pasteboard, scan, image, audio, video thumbnail, multi-file drag, preferences, watch');
      clearTimeout(timer);app.exit(0);
    }catch(e){console.error(e);app.exit(1)}
  });
});
require('../../src/main.cjs');
