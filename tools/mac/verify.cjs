'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const pkg = require('../../package.json');
const { artifact } = require('../../src/mac-updates.cjs');
const root = path.resolve(__dirname,'../..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'xz-dmg-'));
const mount = path.join(temp,'mounted');
const bundle = path.join(temp,pkg.build.productName+'.app');
const dmg = path.join(root,'release',artifact);
const run = (cmd, args) => execFileSync(cmd,args,{encoding:'utf8',timeout:90000}).trim();
async function verify(){
  run('hdiutil',['verify','-quiet',dmg]);
  fs.mkdirSync(mount);
  run('hdiutil',['attach','-nobrowse','-readonly','-mountpoint',mount,dmg]);
  try{
    assert.equal(fs.readlinkSync(path.join(mount,'Applications')),'/Applications');
    run('ditto',[path.join(mount,path.basename(bundle)),bundle]);
  }finally{run('hdiutil',['detach',mount]);}
  const contents=path.join(bundle,'Contents'),res=path.join(contents,'Resources');
  const setting=key=>run('/usr/libexec/PlistBuddy',['-c','Print :'+key,path.join(contents,'Info.plist')]);
  assert.equal(setting('CFBundleShortVersionString'),pkg.version);
  assert.equal(setting('CFBundleIdentifier'),pkg.build.appId);
  const binary=path.join(contents,'MacOS',setting('CFBundleExecutable'));
  const media=path.join(res,'media','ffmpeg');
  run('codesign',['--verify','--deep','--strict','--verbose=2',bundle]);
  for(const file of [binary,media,path.join(res,'LibraryIndex'),path.join(res,'ClipboardBridge')]){
    // Apple and LLVM lipo accept different argument orders for -verify_arch.
    const arches=run('lipo',['-archs',file]).split(/\s+/).sort();
    assert.deepEqual(arches,['arm64','x86_64'],file);
    console.log('Verified',path.basename(file),arches.join(' + '));
    fs.accessSync(file,fs.constants.X_OK);
  }
  assert.ok(!fs.existsSync(path.join(res,'ClipboardBridge.exe')));
  const ffmpeg=run(media,['-version']).split('\n')[0];
  const library=path.join(temp,'测试目录');
  fs.mkdirSync(library);
  const file=path.join(library,'片头.wav');
  run(media,['-nostdin','-v','error','-f','lavfi','-i','anullsrc=r=16000:cl=mono','-t','1',file]);
  const records=run(path.join(res,'LibraryIndex'),[library,'png,wav,mp4']);
  assert.match(records,/^d\t0\t-1\t\nf\t0\t/);
  assert.equal(run(path.join(res,'LibraryIndex'),['--network-volume',file]).trim(),'other');
  assert.equal(execFileSync(path.join(res,'ClipboardBridge'),['--fixture-batch'],
    {encoding:'utf8',input:file,timeout:10000}),'verified');
  const profile=path.join(temp,'profile');fs.mkdirSync(profile);
  fs.writeFileSync(path.join(profile,'library.json'),JSON.stringify({
    prefs:{showTray:false,updateReminder:false,autoUpdate:false,nav:'top'},
    roots:[{name:'测试目录',path:library,enabled:true}]
  }));
  // The temporary loopback debugging endpoint exists only in this isolated
  // build test. Normal installations have no debug switches or open ports.
  const child=spawn(binary,['--user-data-dir='+profile,'--remote-debugging-port=0','--mute-audio'],{stdio:['ignore','ignore','pipe']});
  let err='';
  child.stderr.on('data',b=>{err=(err+String(b)).slice(-2000)});
  let socket;
  try{
    const portFile=path.join(profile,'DevToolsActivePort');
    for(let i=0;i<80&&!fs.existsSync(portFile)&&child.exitCode===null;i++)await wait(250);
    assert.ok(fs.existsSync(portFile),'application startup '+err);
    const port=Number(fs.readFileSync(portFile,'utf8').split('\n')[0]);
    assert.ok(port>0&&port<65536);
    let page;
    for(let i=0;i<50&&!page;i++){
      const pages=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());
      page=pages.find(p=>p.type==='page'&&p.url.includes('index.html'));
      if(!page)await wait(200);
    }
    assert.ok(page,'no main window '+err);
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject});
    let id=0;
    async function evaluate(expression){
      const seq=++id;
      const response=new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(Error('renderer did not respond')),6000);
        socket.onmessage=e=>{
          const v=JSON.parse(e.data);
          if(v.id===seq){clearTimeout(timeout);resolve(v.result?.result?.value)}
        };
      });
      socket.send(JSON.stringify({id:seq,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));
      return response;
    }
    let info;
    for(let i=0;i<60;i++){
      info=await evaluate("window.api?.state().then(s=>({v:s.version,os:s.platform,media:document.querySelectorAll('.tile').length,tray:s.prefs.showTray,errors:!document.getElementById('errorInfo').hidden}))");
      if(info?.media===1)break;
      await wait(200);
    }
    assert.deepEqual(info,{v:pkg.version,os:'darwin',media:1,tray:false,errors:false});
    const leftSidebar=await evaluate("window.api.state().then(s=>s.prefs.nav==='left'&&document.querySelector('#side').getBoundingClientRect().right<=document.querySelector('main').getBoundingClientRect().left+1)");
    assert.equal(leftSidebar,true,'upgrade from top bar to left sidebar');
    const skins=await evaluate('('+async function(){
      const snapshot=async()=>({
        selected:document.querySelector('#skinOptions input:checked').value,
        match:getComputedStyle(document.querySelector('#skinOptions input:checked + .skinPreview')).backgroundImage===
          getComputedStyle(document.querySelector('.tile .audioCover')).backgroundImage
      });
      document.querySelector('#titlebar [data-op=settings]').click();
      const first=await snapshot();
      document.querySelector('#skinOptions input[value=mint]').click();
      await window.api.pref('theme','dark');
      for(let i=0;i<40&&!document.querySelector('#skinOptions input[value=ice]');i++)await new Promise(r=>setTimeout(r,50));
      const night=await snapshot();
      document.querySelector('#skinOptions input[value=sunset]').click();
      const state=await window.api.state();
      const chosen=await snapshot();
      document.getElementById('dialog').close();
      return {first,night,chosen,saved:[state.prefs.lightAudioSkin,state.prefs.darkAudioSkin]};
    }.toString()+')()');
    assert.deepEqual(skins,{first:{selected:'original',match:true},night:{selected:'ice',match:true},chosen:{selected:'sunset',match:true},saved:['mint','sunset']});
    const about=await evaluate(`(async()=>{
      document.querySelector('#titlebar [data-op=settings]').click();
      document.querySelector('[data-page=about]').click();
      document.querySelector('.portrait').click();
      const portrait=document.querySelector('#portraitZoom[open] img');
      const images=[...document.querySelectorAll('.supportCode img'),portrait];
      await Promise.all(images.map(i=>i.decode()));
      document.querySelector('#portraitZoom button').click();
      document.getElementById('dialog').close();
      return {pixels:images.map(i=>i.naturalWidth),wechat:images[0].src.endsWith('/developer/wechat.png'),brand:document.querySelector('.brand img').getBoundingClientRect().x};
    })()`);
    assert.equal(about.pixels.length,2);
    assert.equal(about.pixels[0],327);
    assert.ok(about.pixels[1]>0 && about.wechat);
    assert.equal(about.brand,90);
    const childFolder=path.join(library,'子目录');
    fs.mkdirSync(childFolder);
    fs.writeFileSync(path.join(childFolder,'新增.wav'),fs.readFileSync(file));
    let count=0;
    for(let i=0;i<45&&count!==2;i++){await wait(200);count=await evaluate("document.querySelectorAll('.tile').length")}
    assert.equal(count,2,'packaged directory watcher');
    const folders=await evaluate('('+function(){
      const rows=()=>document.querySelectorAll('#folders [data-route]').length;
      const first=rows();
      document.querySelector('#folders .arrow').click();
      const opened=rows();
      document.querySelector('#folders .arrow').click();
      return {first,opened,closed:rows()};
    }.toString()+')()');
    assert.deepEqual(folders,{first:1,opened:2,closed:1});
    for(let i=0;i<60;i++)fs.copyFileSync(file,path.join(library,'测试'+i+'.wav'));
    for(let i=0;i<65&&count!==62;i++){await wait(200);count=await evaluate("document.querySelectorAll('.tile').length")}
    assert.equal(count,62,'packaged scrolling fixture');
    const positions=await evaluate('('+function(){
      const viewport=()=>document.getElementById('scroller');
      const old=viewport();
      old.scrollTop=943;
      const first=old.scrollTop;
      document.querySelector('#folders [data-route]').click();
      old.scrollBy(0,780);
      const start=viewport().scrollTop;
      viewport().scrollTop=411;
      const second=viewport().scrollTop;
      document.querySelector('[data-op=back]').click();
      const back=viewport().scrollTop;
      document.querySelector('[data-op=forward]').click();
      return {first,start,second,back,forward:viewport().scrollTop};
    }.toString()+')()');
    assert.ok(positions.first>positions.second&&positions.second>0);
    assert.equal(positions.start,0);
    assert.equal(positions.first,positions.back);
    assert.equal(positions.second,positions.forward);
    const speed=await evaluate('('+async function(){
      document.querySelector('#speedToggle').click();
      document.querySelector('[data-speed="1.5"]').click();
      for(let i=0;i<35;i++){
        const media=document.querySelector('.tile audio');
        if(media?.playbackRate===1.5){
          return {rate:(await window.api.state()).playback.rate,media:media.defaultPlaybackRate,
            closed:document.querySelector('#speedStrip').hidden};
        }
        await new Promise(r=>setTimeout(r,80));
      }
    }.toString()+')()');
    assert.deepEqual(speed,{rate:1.5,media:1.5,closed:true});
    console.log(JSON.stringify({verified:true,arch:process.arch,version:pkg.version,
      minimum:setting('LSMinimumSystemVersion'),ffmpeg,realLaunch:true,packagedWatch:true,leftSidebar,skins,about,positions,speed,folders}));
  }finally{
    socket?.close();
    if(child.exitCode===null)child.kill('SIGTERM');
  }
}
verify().catch(e=>{console.error(e);process.exitCode=1});
