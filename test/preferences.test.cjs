'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { normalizePreferences, setDesktopPreference, createLoginItem,
  restorePlacement, createWindowManager } = require('../src/window-manager.cjs');
const { createUpdatePolicy } = require('../src/update-policy.cjs');
const { createUpdates, releaseDetails } = require('../src/updates.cjs');

test('新装及旧版配置第一次打开统一使用左侧栏，保留外观、宽度和更新偏好', () => {
  assert.equal(normalizePreferences().nav,'left');
  for (const nav of [undefined, 'top', 'left', 'right', 'unknown']) {
    const old={nav,theme:'dark',leftWidth:287,autoUpdate:false,updateReminder:false};
    const p=normalizePreferences(old);
    assert.deepEqual([p.nav,p.theme,p.leftWidth,p.autoUpdate,p.updateReminder],['left','dark',287,false,false]);
    assert.equal(old.nav,nav);
    assert.equal(p.leftSidebarDefaultApplied,true);
  }
});

test('升级后手动更换位置会保留，重新启动和打开新窗口不再重置', () => {
  let p=normalizePreferences({nav:'right'});
  for (const nav of ['top','right','left','right']) {
    assert.equal(setDesktopPreference(p,'nav',nav),true);
    p=normalizePreferences(JSON.parse(JSON.stringify(p)));
    assert.equal(p.nav,nav);
    assert.deepEqual(normalizePreferences(p),p);
  }
  assert.throws(()=>setDesktopPreference(p,'nav','unknown'));
  assert.equal(p.nav,'right');
  assert.equal(normalizePreferences({...p,nav:'unknown'}).nav,'left');
});

test('浅色和深色各自记住音频皮肤，旧配置与无效值回到对应的默认款', () => {
  const p=normalizePreferences({theme:'dark'});
  assert.deepEqual([p.lightAudioSkin,p.darkAudioSkin],['original','ice']);
  for(const light of ['mint','peach','butter','original']){
    assert.ok(setDesktopPreference(p,'lightAudioSkin',light));
    for(const dark of ['ice','sky','twilight','sunset']){
      assert.ok(setDesktopPreference(p,'darkAudioSkin',dark));
      const next=normalizePreferences(JSON.parse(JSON.stringify(p)));
      assert.deepEqual([next.lightAudioSkin,next.darkAudioSkin],[light,dark]);
    }
  }
  assert.throws(()=>setDesktopPreference(p,'lightAudioSkin','sky'));
  assert.throws(()=>setDesktopPreference(p,'darkAudioSkin','mint'));
  const invalid=normalizePreferences({darkAudioSkin:'bad',lightAudioSkin:null});
  assert.deepEqual([invalid.lightAudioSkin,invalid.darkAudioSkin],['original','ice']);
});

test('升级保留旧版不检查更新的选择，全新安装可在关闭后快速唤回', () => {
  const prefs = normalizePreferences({});
  assert.equal(prefs.autoUpdate,false);
  assert.equal(prefs.updateReminder,true);
  assert.equal(prefs.rememberWindow,true);
  assert.equal(prefs.showLauncher,true);
  assert.equal(prefs.quickKey,'Control+Alt+Z');
  assert.equal(prefs.startMinimized,false);
  assert.equal(prefs.closeBehavior,'tray');
  assert.equal(prefs.showTray,true);
  const old = normalizePreferences({autoCheck:false,theme:'dark',size:3});
  assert.deepEqual([old.autoUpdate,old.updateReminder,old.theme,old.size],[false,false,'dark',3]);
  assert.ok(!('autoCheck' in old));
  assert.equal(normalizePreferences({showTray:false,closeBehavior:'tray'}).closeBehavior,'minimize');
  assert.throws(()=>setDesktopPreference(prefs,'autoUpdate','true'));
  assert.throws(()=>setDesktopPreference(prefs,'closeBehavior','invalid'));
});

test('旧版默认快捷键只迁移一次，自定义、手动清除和升级后重新选择 Alt+K 均会保留', () => {
  const legacy = {showLauncher:false,quickKey:'Alt+K'};
  const upgraded = normalizePreferences(legacy);
  assert.equal(upgraded.quickKey,'Control+Alt+Z');
  assert.equal(upgraded.quickKeyDefaultV2,true);
  assert.equal(upgraded.showLauncher,false);
  assert.equal(legacy.quickKey,'Alt+K');
  assert.equal(normalizePreferences({quickKey:'alt + k'}).quickKey,'Control+Alt+Z');
  assert.equal(normalizePreferences({quickKey:'Ctrl+Alt+J'}).quickKey,'Control+Alt+J');
  assert.equal(normalizePreferences({showLauncher:true,quickKey:''}).quickKey,'');
  const reselected=JSON.parse(JSON.stringify({...upgraded,quickKey:'Alt+K'}));
  assert.deepEqual(normalizePreferences(reselected),reselected);
});

test('升级只启用一次布局记忆，保留关闭行为，之后记住仅快捷键或仅悬浮按钮的选择', () => {
  const p = normalizePreferences({rememberWindow:false,closeBehavior:'exit',theme:'dark',size:5,leftWidth:308});
  assert.deepEqual([p.rememberWindow,p.closeBehavior,p.theme,p.size,p.leftWidth],[true,'exit','dark',5,308]);
  assert.ok(setDesktopPreference(p,'showLauncher',false));
  assert.ok(setDesktopPreference(p,'rememberWindow',false));
  assert.throws(()=>setDesktopPreference(p,'showLauncher','false'));
  assert.deepEqual(normalizePreferences(p),p);
  assert.equal(normalizePreferences({...p,quickKey:''}).quickKey,'Control+Alt+Z');
  assert.equal(normalizePreferences({...p,quickKey:'Ctrl+shift+3'}).quickKey,'Control+Shift+3');
  assert.equal(normalizePreferences({...p,quickKey:'bad'}).quickKey,'Control+Alt+Z');
  assert.equal(normalizePreferences({...p,showLauncher:true,quickKey:''}).quickKey,'');
});

test('开机自启动只在明确切换时写入，核验 Windows 实际状态，开发环境不修改启动项', () => {
  const writes = [];
  const exe = 'C:\\Program Files\\示例\\Manager.exe';
  let on = false, disabled = false;
  const app = {isPackaged:true,
    getLoginItemSettings:o=>{
      assert.equal(o.path,exe);
      assert.deepEqual(o.args,[]);
      return {openAtLogin:on,executableWillLaunchAtLogin:on&&!disabled};
    },
    setLoginItemSettings:o=>{on=o.openAtLogin;writes.push(o)}
  };
  const login = createLoginItem(app,exe,'win32');
  assert.deepEqual(login.read(),{supported:true,enabled:false});
  assert.equal(writes.length,0);
  assert.equal(login.write(true).enabled,true);
  assert.equal(login.write(false).enabled,false);
  assert.deepEqual(writes.map(o=>o.openAtLogin),[true,false]);
  assert.ok(writes.every(o=>o.path===exe&&o.enabled===o.openAtLogin));
  assert.throws(()=>login.write(1));
  disabled = true;
  assert.throws(()=>login.write(true),/未生效/);
  const dev = createLoginItem({...app,isPackaged:false},exe,'win32');
  assert.deepEqual(dev.read(),{supported:false,enabled:false});
  assert.throws(()=>dev.write(true));
  assert.equal(writes.length,3);
});

test('恢复多显示器窗口位置与大小，屏幕拔除、坐标异常、窗口过大均可回退', () => {
  const main = {workArea:{x:0,y:0,width:1600,height:900}};
  const aux = {workArea:{x:-1920,y:0,width:1920,height:1080}};
  const pos = {x:-1810,y:45,width:1220,height:635};
  assert.deepEqual(restorePlacement(pos,[main,aux]),pos);
  assert.equal(restorePlacement(pos,[main]),null);
  assert.equal(restorePlacement({...pos,x:NaN},[main]),null);
  assert.deepEqual(restorePlacement({x:30,y:-32,width:2500,height:1500},[main]),main.workArea);
  assert.deepEqual(restorePlacement({x:1590,y:890,width:50,height:50},[main]),{x:700,y:330,width:900,height:570});
});

test('断开副屏后保留正常窗口大小并回到主屏，恢复置顶和最大化，按设置停止保存', () => {
  const app=new EventEmitter(), windows=new Set(), events=[];
  const primary={workArea:{x:0,y:32,width:1600,height:960}};
  const saved={x:-1610,y:50,width:1100,height:640,pinned:true,maximized:true};
  const cfg={prefs:normalizePreferences({showTray:false}),windowPlacement:saved};
  const manager=createWindowManager({app,windows,cfg,
    screen:{getPrimaryDisplay:()=>primary,getAllDisplays:()=>[primary]},
    save:()=>events.push('save'),notify:assert.fail});
  const restored={x:250,y:192,width:1100,height:640};
  assert.deepEqual(manager.options(true),restored);
  assert.deepEqual(manager.options(false),{});
  const w=Object.assign(new EventEmitter(),{
    isDestroyed:()=>false,isMinimized:()=>false,isFullScreen:()=>false,isMaximized:()=>true,
    getNormalBounds:()=>restored,isAlwaysOnTop:()=>true,setAlwaysOnTop:v=>events.push('pin '+v),
    maximize:()=>events.push('maximize'),show:()=>events.push('show')
  });
  windows.add(w);manager.attach(w,true);w.emit('ready-to-show');
  assert.deepEqual(events,['pin true','maximize','show']);
  w.emit('blur');w.emit('hide');
  assert.deepEqual(cfg.windowPlacement,{...restored,maximized:true,pinned:true});
  assert.equal(events.filter(e=>e==='save').length,1);
  setDesktopPreference(cfg.prefs,'rememberWindow',false);
  manager.changed('rememberWindow');w.emit('blur');app.emit('before-quit');
  assert.equal(cfg.windowPlacement,undefined);
  app.emit('will-quit');
});

test('关闭到托盘、恢复窗口、启动最小化和退出安装互不冲突', () => {
  const app = new EventEmitter(), windows = new Set();
  const cfg = {prefs:normalizePreferences({rememberWindow:true,showTray:false,startMinimized:true})};
  const events = [];
  let tray, installing = false;
  class Tray extends EventEmitter {
    constructor(){super();tray=this}
    setToolTip(){}
    setContextMenu(list){this.menu=list}
    destroy(){events.push('destroy')}
  }
  const w = Object.assign(new EventEmitter(),{
    isDestroyed:()=>false, isVisible:()=>false, isFullScreen:()=>false, isMinimized:()=>false, isMaximized:()=>false,
    getNormalBounds:()=>({x:26,y:35,width:1000,height:600}),showInactive:()=>events.push('inactive'),
    minimize:()=>events.push('minimize'),hide:()=>events.push('hide'),show:()=>events.push('show')
  });
  windows.add(w);
  const manager = createWindowManager({app,windows,cfg,Tray,active:()=>w,show:win=>win.show(),create:assert.fail,
    screen:{getAllDisplays:()=>[{workArea:{x:0,y:0,width:1800,height:1100}}]},
    Menu:{buildFromTemplate:x=>x},nativeImage:{createFromPath:()=>({resize:()=>1})},
    notify:assert.fail,installing:()=>installing,save:()=>events.push('save')});
  manager.attach(w,true);w.emit('ready-to-show');
  assert.deepEqual(events,['inactive','minimize']);
  const pref=(k,v)=>{setDesktopPreference(cfg.prefs,k,v);manager.changed(k)};
  pref('closeBehavior','tray');
  assert.equal(cfg.prefs.showTray,true);
  const request = ()=>{let prevented=false;w.emit('close',{preventDefault:()=>{prevented=true}});return prevented};
  assert.equal(request(),true);
  assert.equal(events.at(-1),'hide');
  assert.deepEqual(manager.options(true),w.getNormalBounds());
  tray.emit('click');
  assert.equal(events.at(-1),'show');
  assert.equal(request(),true);
  pref('showTray',false);
  assert.equal(cfg.prefs.closeBehavior,'minimize');
  assert.deepEqual(events.slice(-3),['hide','show','destroy'],'关闭托盘前应恢复隐藏的窗口');
  assert.equal(request(),true);
  assert.equal(events.at(-1),'minimize');
  pref('rememberWindow',false);
  assert.equal(cfg.windowPlacement,undefined);
  installing=true;
  assert.equal(request(),false);
  installing=false;
  app.emit('before-quit');
  assert.equal(request(),false);
  w.emit('closed');app.emit('will-quit');
  assert.equal(windows.size,0);
});

function updatesFixture(autoUpdate=false,updateReminder=true){
  const api = new EventEmitter(),events=[],calls=[];
  const cfg = {prefs:{autoUpdate,updateReminder}};
  let version='2.0.0';
  api.checkForUpdates=async()=>{
    calls.push('check');
    return {isUpdateAvailable:true,updateInfo:{version,releaseNotes:'- 新版界面\n- 目录扫描'}};
  };
  api.downloadUpdate=async()=>{
    calls.push('download');
    api.emit('update-downloaded',{version});
    return ['sample.exe'];
  };
  api.quitAndInstall=(...args)=>{calls.push(['install',...args])};
  const updates = createUpdates({app:{isPackaged:true,getVersion:()=> '1.0.0'},autoUpdater:api,
    silent:()=>cfg.prefs.autoUpdate,notify:s=>events.push(s)});
  const policy = createUpdatePolicy({updates,cfg});
  return {updates,policy,cfg,calls,events,api,set:v=>{version=v}};
}

test('四种更新组合独立生效，静默模式只在用户选择重启后调用安装程序',async()=>{
  for(const auto of [false,true])for(const remind of [true,false]){
    const {updates,policy,calls,api}=updatesFixture(auto,remind);
    const s=await policy.check();
    assert.deepEqual(calls,auto?['check','download']:remind?['check']:[]);
    assert.equal(s.status,auto?'ready':remind?'available':'idle');
    assert.equal(policy.claim(s.version,s.status),remind);
    assert.equal(policy.claim(s.version,s.status),false);
    assert.equal(api.autoInstallOnAppQuit,false);
    assert.equal(api.autoDownload,false);
    if(!auto&&!remind)assert.equal((await policy.check(true)).status,'available');
    if(auto){
      await updates.install();
      await updates.install();
      assert.deepEqual(calls.at(-1),['install',true,true]);
      assert.equal(calls.length,3);
    }
  }
});

test('公告每个版本每次运行只弹一次，关闭和跳过不写入配置，重启可再次显示',async()=>{
  const {policy,cfg,updates,set}=updatesFixture();
  const s=await policy.check();
  assert.equal(policy.claim('2.0.1',s.status),false);
  assert.equal(policy.claim(s.version,s.status),true);
  policy.release(s.version,s.status);
  assert.equal(policy.claim(s.version,s.status),true);
  assert.ok(policy.dismiss('later',s.version));
  await policy.check();
  assert.equal(policy.claim(s.version,s.status),false);
  const next = createUpdatePolicy({updates,cfg});
  assert.equal(next.claim(s.version,s.status),true);
  assert.ok(policy.dismiss('skip',s.version));
  assert.equal(updates.getState().status,'idle');
  assert.equal((await policy.check()).status,'idle');
  assert.deepEqual(cfg,{prefs:{autoUpdate:false,updateReminder:true}});
  assert.equal((await policy.check(true)).status,'available');
  assert.equal(cfg.skippedUpdate,undefined);
  assert.ok(policy.dismiss('skip',s.version));
  set('2.0.1');
  assert.equal((await policy.check()).status,'available');
  assert.equal(policy.claim('2.0.1','available'),true);
  const fresh=createUpdatePolicy({updates,cfg});
  set('2.0.0');
  await fresh.check();
  assert.equal(fresh.claim(s.version,s.status),true);
});

test('升级时清除旧的跳过记录，后台下载与下载完成共用一次提示',async()=>{
  const {cfg,api,updates}=updatesFixture(true,true);
  cfg.skippedUpdate='2.0.0';cfg.remindLater={version:'2.0.0',until:Date.now()+86400000};
  const policy=createUpdatePolicy({updates,cfg});
  assert.ok(!('skippedUpdate' in cfg)&&!('remindLater' in cfg));
  let finish;
  api.downloadUpdate=()=>new Promise(resolve=>{finish=resolve});
  const task=policy.check();
  await new Promise(setImmediate);
  assert.equal(updates.getState().status,'downloading');
  assert.equal(policy.claim('2.0.0','downloading'),true);
  finish(['test.exe']);
  assert.equal((await task).status,'ready');
  assert.equal(policy.claim('2.0.0','ready'),false);
  assert.equal(createUpdatePolicy({updates,cfg}).claim('2.0.0','ready'),true);
});

test('关闭后台下载会阻止尚在检查中的版本自动下载',async()=>{
  const {policy,api,cfg,calls}=updatesFixture(true,true);
  let resolve;
  api.checkForUpdates=()=>new Promise(done=>{resolve=done});
  const task=policy.check();
  await Promise.resolve();
  cfg.prefs.autoUpdate=false;
  resolve({isUpdateAvailable:true,updateInfo:{version:'2.0.0'}});
  assert.equal((await task).status,'available');
  assert.equal(calls.length,0);
  cfg.prefs.autoUpdate=true;
  assert.equal((await policy.changed('autoUpdate')).status,'ready');
  assert.deepEqual(calls,['download']);
});

test('更新说明只保留有界的纯文本、日期和包体大小',()=>{
  const details = releaseDetails({releaseNotes:'<h2>更新</h2><ul><li>优化 <b>大文件夹</b></li>'+
    '<li>删除重复入口</li><li>删除重复入口</li><script>alert(1)</script></ul>',
    files:[{size:123}],releaseDate:'2026-01-23T11:00:00Z'},'2.0.0');
  assert.deepEqual(details,{changes:['优化 大文件夹','删除重复入口'],size:123,date:'2026-01-23'});
  const more = releaseDetails({releaseNotes:Array.from({length:20},(_,i)=>'- '+i+' '+'字'.repeat(500)).join('\n')},'2.0.0');
  assert.equal(more.changes.length,8);
  assert.ok(more.changes.every(s=>s.length<=260));
});
