'use strict';
const {app, BrowserWindow, nativeImage, clipboard, dialog, shell, ipcMain, globalShortcut, protocol, session, Menu, Tray, screen, net}=require('electron');
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {createLibrary}=require('./library.cjs'),{createMedia}=require('./media.cjs'),{createClipboard}=require('./clipboard.cjs'),{createUpdates}=require('./updates.cjs');
const mac=process.platform==='darwin';
const helperPath=name=>path.join(app.isPackaged?process.resourcesPath:path.resolve(__dirname,'../build'),name+(mac?'':'.exe'));
const {createWindowManager,createLoginItem,setDesktopPreference,normalizePreferences}=require('./window-manager.cjs');
const {createUpdatePolicy}=require('./update-policy.cjs');
const {createPlaybackSession}=require('./playback-session.cjs');
const {attachEditMenu,hasEditMenu}=require('./edit-menu.cjs');
const {createLauncher}=require('./launcher.cjs');
const {createQuickAccess}=require('./quick-access.cjs');
const {createQuickKey,DEFAULT_QUICK_KEY}=require('./quick-key.cjs');
const {createCatalog}=require('./catalog.cjs');
const {createLibraryActions,storageBase}=require('./library-actions.cjs');
const {directory,canManage}=require('./managed-library.cjs');
const {updatePaths}=require('./library-folders.cjs');
const {createRemoval,onShare,readableError}=require('./removal.cjs');
const {Worker}=require('node:worker_threads');
const repo=require('./release.json').repo;
const developer=require('./developer.json');
protocol.registerSchemesAsPrivileged([{scheme:'asset',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
// Keep the install GUID and npm name stable across Windows upgrades.
if(!mac)app.setAppUserModelId('com.wu798998264.xianzunmanager');
const indexFile=path.join(__dirname,'ui','index.html'), validPage=pathToFileURL(indexFile).href;
const home=app.getPath('userData'),file=path.join(home,'library.json');
// Keep the existing profile when presenting the new product name.
app.setName('至极管理器');
app.setPath('userData',home);
const {IMAGE_EXTENSIONS,AUDIO_EXTENSIONS,VIDEO_EXTENSIONS}=require('./formats.cjs');
const formats={asset:[...IMAGE_EXTENSIONS],audio:[...AUDIO_EXTENSIONS],video:[...VIDEO_EXTENSIONS]};
const libraryBase=storageBase(helperPath('LibraryIndex'));
const previewIcon=path.join(__dirname,'ui','icon.png'), lib=createLibrary(home);
const wins=new Set();
let cfg={roots:[],stars:[],recent:[],prefs:{},links:[]}, data={items:[],folders:[],errors:[]}, fileMap=new Map(), dirs=new Set(), updates, bridge, media, watcher, quick, keys, quitting=false;
try {cfg={...cfg,...JSON.parse(fs.readFileSync(file,'utf8'))}}catch{}
for(const n of ['roots','stars','recent','links'])if(!Array.isArray(cfg[n]))cfg[n]=[];
cfg.roots=cfg.roots.filter(r=>r&&typeof r.path==='string'&&path.isAbsolute(r.path)).map(r=>({
 ...r,path:path.resolve(r.path),managed:r.managed===true,
 // Keep legacy references for explicit activation or transfer. Do not
 // rescan arbitrary old folders automatically on the first managed launch.
 enabled:(r.managed===true || cfg.managedLibraries===true) && ![false,0,'false','0'].includes(r.enabled)
}));
cfg.managedLibraries=true;
cfg.prefs=normalizePreferences(cfg.prefs);
let desktop,policy,loginItem,loginStatus;
const save=()=>{fs.mkdirSync(home,{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify(cfg,null,2));fs.renameSync(file+'.tmp',file)};
const appState=()=>({...cfg,libraryBase,formats,platform:process.platform,version:app.getVersion(),repo,developer,defaultQuickKey:DEFAULT_QUICK_KEY,globalKey:keys.available,loginStatus,update:updates.getState()});
const send=(name,payload,except)=>{for(const w of wins)if(w!==except&&!w.isDestroyed())w.webContents.send(name,payload)};
const playback=createPlaybackSession(p=>fileMap.get(p),change=>send('playback',change));
function windowFor(e){let w=BrowserWindow.fromWebContents(e.sender);if(!wins.has(w)||e.senderFrame?.url!==validPage)throw Error('未知的窗口');return w}
function caption(){const dark=cfg.prefs.theme==='dark';return {color:dark?'#1c1d21':'#f8f9fb',symbolColor:dark?'#eff1f5':'#20242c',height:50}}
function newWindow(startup=false){
 const platformBar=mac?{trafficLightPosition:{x:16,y:18}}:{titleBarOverlay:caption()};
 const w=new BrowserWindow({width:1400,height:900,...desktop.options(startup),minWidth:900,minHeight:570,closable:true,minimizable:true,maximizable:true,frame:true,titleBarStyle:'hidden',...platformBar,backgroundColor:caption().color,show:false,title:'至极管理器',icon:previewIcon,autoHideMenuBar:!mac,webPreferences:{preload:path.join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,webviewTag:false}});
 wins.add(w);w.webContents.setWindowOpenHandler(()=>({action:'deny'}));w.webContents.on('will-navigate',e=>e.preventDefault());
 // A check may finish before the first window becomes visible, or while it
 // is in the tray. Re-offer the current state without polling the network.
 const offer=()=>{if(!w.isDestroyed()&&!w.webContents.isLoadingMainFrame())w.webContents.send('update',updates.getState())};
 for(const event of ['show','restore','focus'])w.on(event,offer);
 attachEditMenu(w,Menu,validPage,offer);
 desktop.attach(w,startup);quick.attach(w);libraries.attach(w);w.loadFile(indexFile);return w;
}
function active(){return quick?.active()}
function show(w){
 if(w.isMinimized())w.restore();
 // Preserve the live view and its layout. Reposition only when the display
 // holding the title bar has gone away while the window was hidden.
 if(!w.isMaximized()&&!w.isFullScreen()){
  const b=w.getBounds();
  const visible=screen.getAllDisplays().some(({workArea:a})=>
   b.y>=a.y-10&&b.y+28<a.y+a.height&&b.x+80<a.x+a.width&&b.x+b.width>a.x+80);
  if(!visible){
   const a=screen.getPrimaryDisplay().workArea;
   const width=Math.min(b.width,a.width),height=Math.min(b.height,a.height);
   w.setBounds({x:a.x+Math.floor((a.width-width)/2),y:a.y+Math.floor((a.height-height)/2),width,height});
  }
 }
 w.show();w.focus()
}
function requireItem(p){const it=fileMap.get(p);if(!it)throw Error('素材已变化，请刷新素材库');return it}
function fileAllowed(p){if(!fileMap.has(p))throw Error('仅能操作已索引的素材');return p}
function originals(input){
 const list=Array.isArray(input)?input:[input];
 if(!list.length||list.length>fileMap.size)throw Error('请重新选择素材或刷新素材库');
 const unique=new Set();
 for(const p of list){
  // Resolve each member against the current index. Never export an arbitrary
  // renderer path, a converted preview or a partial batch on validation error.
  const item=requireItem(p);
  if(unique.has(item.path))throw Error('选中的素材有重复，请重新选择');
  unique.add(item.path);
 }
 return [...unique]
}
async function checkDir(d,{createChild=false,readOnly=false}={}){
 const root=cfg.roots.find(r=>r.path===d&&r.enabled)?.path ||
   data.folders.find(folder=>folder.path===d)?.root;
 const source=cfg.roots.find(r=>r.path===root&&r.enabled);
 if(!source||(!createChild&&!readOnly&&!canManage(source,d)))throw Error('请先选择已启用的可写素材库。旧版目录不支持直接导入或改名。');
 const rel=path.relative(root,d);
 if(path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep))throw Error('目录不在当前素材库中');
 // Check the entire chain, including parents above an attached root.
 return directory(d)
}
function commit(){save();send('state',appState())}
function watchRoots(roots){
 if(!roots.length&&!watcher)return;
 if(!watcher){
  try{
   const worker=watcher=new Worker(path.join(__dirname,'watch-roots.cjs'));
   worker.on('message',p=>catalog.changed(p,()=>cfg.roots));
   worker.on('error',()=>{if(watcher===worker)watcher=null});
   worker.unref();
  }catch{return}
 }
 watcher.postMessage(roots)
}
function publish(next,options){
 data=next;fileMap=new Map();dirs=new Set();
 for(const r of data.items)fileMap.set(r.path,r);
 for(const f of data.folders)dirs.add(f.path);
 lib.adopt(data.items);
 send('indexed',{...data,...options})
}
const catalog=createCatalog({
 helper:helperPath('LibraryIndex'),
 watch:watchRoots,publish,progress:s=>send('scan-progress',s),failure:()=>send('notice','扫描未完成，请检查目录后刷新')
});
function rescan(dir){
 const root=cfg.roots.find(r=>r.path===dir)?.path||data.folders.find(f=>f.path===dir)?.root;
 return catalog.scan(cfg.roots,{replace:true,refresh:root?new Set([root]):undefined})
}
const removalRoot=item=>cfg.roots.find(root=>root.enabled&&root.path===item.root);
const removeFile=createRemoval({
 lookup:file=>{
  const item=fileMap.get(file);
  const root=item&&removalRoot(item);
  // Only an explicit "仅查看" choice marks all original files in a legacy
  // root as view-only. Its new, managed branches retain their own rights.
  return root&&(canManage(root,item.dir)||(!root.managed&&root.showAllFiles!==true))?item:null
 },
 recycleOnly:item=>!canManage(removalRoot(item),item.dir),
 checkDir:dir=>checkDir(dir,{readOnly:true}).catch(e=>{if(e.code)throw readableError(e,'无法读取文件夹，请检查共享盘连接。');throw e}),
 confirm:(owner,options)=>dialog.showMessageBox(owner,options),
 recycle:file=>shell.trashItem(file),
 isShared:file=>onShare(file,helperPath('LibraryIndex')),
 prepare:file=>{
  send('removal',{file,stage:'prepare'});
  return media.suspend(file)
 },
 finish:(item,stage)=>{
  const file=item.path;
  media.resume(file);
  send('removal',{file,stage});
  if(stage==='cancelled')return;
  playback.forget(file);
  cfg.stars=cfg.stars.filter(x=>x!==file);
  cfg.recent=cfg.recent.filter(x=>x!==file);
  try{commit()}catch{send('notice','文件已移除，保存收藏和最近记录失败。')}
  // Reflect success immediately, then reconcile with the server in the
  // background. A late scan failure must not invite a second deletion.
  catalog.forget(file);
  rescan(item.dir).catch(()=>{})
 }
});
async function readClipboard(w,dir){
 let list=await bridge.readFiles();
 if(!list.length){
  const img=clipboard.readImage();
  if(!img.isEmpty())return [{name:'粘贴图片-'+new Date().toISOString().replace(/[:.]/g,'-')+'.png',bytes:img.toPNG()}];
  list=clipboard.readText().split(/\r?\n/).map(v=>v.trim().replace(/^"|"$/g,'')).filter(p=>mac?/^\/[^/]/.test(p):/^[A-Za-z]:[\\/]/.test(p));
 }
 if(!list.length)throw Error('请复制图片、文件或文件夹，也可以直接拖入窗口。');
 const ok=await dialog.showMessageBox(w,{type:'question',message:'将 '+list.length+' 项复制到素材库？',
  detail:dir+'\n文件夹内的所有子目录和文件都将一并导入。\n\n'+list.slice(0,5).join('\n'),
  buttons:['取消','复制'],defaultId:1,cancelId:0});
 return ok.response===1?list:[];
}
const libraries=createLibraryActions({cfg,base:libraryBase,dialog,commit,checkDir,readClipboard,
 openView:async (root,dir=root.path)=>{
  const source=dir===root.path?root:{path:dir,name:path.basename(dir),showAllFiles:true};
  const listing=await createLibrary().scan([source],{shallow:true});
  if(!listing.folders.length)throw Error(listing.errors[0]||'无法读取所选目录，请检查目录权限');
  if(dir!==root.path){
   listing.folders[0].parent=path.dirname(dir);
   for(const item of listing.items)item.root=root.path;
   for(const folder of listing.folders)folder.root=root.path;
  }
  catalog.openFolder(cfg.roots,root,listing)
 },
 profile:app.isPackaged?home:null,recycle:dir=>shell.trashItem(dir),notice:message=>send('notice',message),
 isShared:dir=>onShare(dir,helperPath('LibraryIndex')),
 changed:change=>{
  const {oldPath,path:next,deleted}=change;
  for(const [file] of playback.snapshot().overrides){
   const [updated]=updatePaths([file],oldPath,deleted?null:next);
   if(!updated)playback.forget(file);else if(updated!==file)playback.rename(file,updated);
  }
  send('library-change',change)
 },
 configure:()=>catalog.configure(cfg.roots,true),refresh:rescan});
function bind(channel,fn){ipcMain.handle(channel,async(e,...args)=>{const w=windowFor(e);return fn(w,...args)})}
function setRoots(roots,background){
 if(!Array.isArray(roots))throw Error('素材库格式有误');
 if(libraries.busy)throw Error('正在导入或修改素材库，请稍后再试');
 const known=new Map(cfg.roots.map(r=>[r.path,r]));const seen=new Set();
 const next=roots.map(r=>{
  if(!known.has(r.path)||!path.isAbsolute(r.path))throw Error('目录未授权或已添加');
  const dir=path.resolve(r.path),id=dir.toLowerCase();
  if(seen.has(id))throw Error('目录未授权或已添加');
  seen.add(id);
  // Security-sensitive flags are inherited only from the main process.
  return {...known.get(r.path),path:dir,name:String(r.name||path.basename(dir)||dir).trim().slice(0,100),enabled:r.enabled!==false}
 });
 const before=cfg.roots;
 cfg.roots=next;
 try{commit()}catch(err){cfg.roots=before;throw err}
 return catalog.configure(next,background);
}
function validLink(p){const u=new URL(p);if(!['https:','http:'].includes(u.protocol)||u.username||u.password)throw Error('请填写有效的网站地址');return u.href}
function remember(p){
 if(cfg.recent[0]===p)return;
 cfg.recent=[p,...cfg.recent.filter(x=>x!==p)].slice(0,300);commit();
}
function rememberBatch(files){
 const selected=new Set(files);
 cfg.recent=[...files,...cfg.recent.filter(p=>!selected.has(p))].slice(0,300);
 commit()
}
function register(){
 libraries.register(bind);
 bind('state',w=>({...appState(),pinned:w.isAlwaysOnTop(),playback:playback.snapshot()}));
 bind('playback',(_,rate,file)=>playback.set(rate,file));
 bind('scan',async(w,opts)=>{
  if(opts?.initial&&catalog.loaded&&!catalog.current)return data;
  if(opts?.events&&catalog.current)w.webContents.send('scan-progress',{running:true,id:catalog.current.id});
  const next=await catalog.scan(cfg.roots,{force:opts?.force===true});
  // Renderers subscribing to the index event should never receive the same
  // large array a second time as the IPC return value.
  return opts?.events?null:next
 });
 bind('stopScan',()=>catalog.cancel());
 bind('command',async(w,key,value,status)=>{
  if(key==='discard-drop'){if(Array.isArray(value))libraries.discard(w,value);return}
  
  if(key==='pin'){w.setAlwaysOnTop(!w.isAlwaysOnTop());desktop.capture(w);return w.isAlwaysOnTop()}
  if(key==='quick-record'){
   const available=keys.available;
   keys.suspend(w,value);
   if(keys.available!==available)send('state',appState());
   return true;
  }
  if(key==='new')newWindow();
  if(key==='clear-cache')return media.clear();
  if(key==='github')return shell.openExternal('https://github.com/'+repo+'/releases');
  if(key==='check')return policy.check(true);
  if(key==='download')return updates.download();
  if(key==='install')return updates.install();
  if(key==='claim-update'){
   if(hasEditMenu(w))return false;
   const candidates=[...wins].filter(v=>!v.isDestroyed()&&v.isVisible()&&!v.isMinimized());
   return (candidates.find(v=>v.isFocused())||candidates[0])===w&&policy.claim(value,status)
  }
  if(key==='seen-update')return policy.markSeen(value,status);
  if(key==='release-claim')return policy.release(value,status);
  if(key==='skip'||key==='later')return policy.dismiss(key,value);
  if(key==='login-status')return loginStatus=loginItem.read();
  if(key==='copy-wechat'){clipboard.writeText(developer.wechat);return true}
  if(key==='quit-app')app.quit();
 });
 bind('setRoots',(_,roots,opts)=>setRoots(roots,opts?.background===true));
 bind('pref',(w,key,val)=>{
  if(key==='startAtLogin'){
   loginStatus=loginItem.write(val);send('state',appState());return loginStatus;
  }
  if(key==='quickKey'||key==='showLauncher'){
   const previous=cfg.prefs[key];
   if(key==='showLauncher'&&val===false&&!keys.registered)throw Error('请先设置可用的快捷键，再关闭悬浮按钮');
   if(key==='quickKey'&&val===''&&!cfg.prefs.showLauncher)throw Error('请先开启悬浮按钮，再清除快捷键');
   try{
    if(key==='quickKey')cfg.prefs.quickKey=keys.set(val,w);
    else setDesktopPreference(cfg.prefs,key,val);
    save();
   }catch(err){
    if(key==='quickKey'&&keys.key!==previous){
     try{keys.set(previous,w)}catch{keys.set('',w);keys.start(previous)}
    }
    cfg.prefs[key]=previous;
    send('state',appState());
    throw err;
   }
   if(key==='showLauncher')quick.sync();
   send('state',appState());
   return;
  }
  if(setDesktopPreference(cfg.prefs,key,val))desktop.changed(key);
  else {
   if(!['theme','size','bg','audio','gif','sort','scope','fit','leftWidth'].includes(key)||!['string','number','boolean'].includes(typeof val))throw Error('不支持的设置');
   cfg.prefs[key]=val;
  }
  if(key==='theme'&&!mac)for(const w of wins)w.setTitleBarOverlay(caption());
  commit();
  if(key==='autoUpdate'||key==='updateReminder')policy.changed(key)?.catch(()=>{});
 });
 bind('link',(_,op,arg)=>{if(op==='add'){const url=validLink(arg.url);if(!cfg.links.some(l=>l.url===url))cfg.links.push({url,name:String(arg.name||new URL(url).hostname).slice(0,60)})}
 else if(op==='open'&&cfg.links.some(l=>l.url===arg))return shell.openExternal(validLink(arg));else if(op==='remove')cfg.links=cfg.links.filter(l=>l.url!==arg);commit()});
 bind('record',(_,action,p)=>{if(action==='fav'){requireItem(p);cfg.stars=cfg.stars.includes(p)?cfg.stars.filter(x=>x!==p):[p,...cfg.stars]}else if(action==='clear-stars')cfg.stars=[];else if(action==='clear-recent')cfg.recent=[];commit();return appState()});
 bind('file',async(w,action,p)=>{
 if(action==='copy-many'){
  const files=originals(p);
  const result=await bridge.copyMany(files);
  rememberBatch(files);
  return result
 }
 fileAllowed(p);
 if(action==='copy'){const result=await bridge.copy(p);remember(p);return result}
 if(action==='path'){clipboard.writeText(p);return p}
 if(action==='played'){remember(p);return}
 if(action==='locate'){shell.showItemInFolder(p);return}
 if(action==='open'){
  const it=requireItem(p);
  if(it.type==='file'){
   const answer=await dialog.showMessageBox(w,{type:'warning',title:'打开文件',message:'用系统默认应用打开此文件？',
    detail:it.path+'\n请确认文件来源可信，程序或脚本可能在打开时运行。',buttons:['取消','打开文件'],defaultId:0,cancelId:0});
   if(answer.response!==1||w.isDestroyed())return;
   await checkDir(it.dir,{readOnly:true});
   const stat=await fs.promises.lstat(it.path);
   if(!stat.isFile()||stat.isSymbolicLink()||!fileMap.has(it.path))throw Error('文件已变化，请刷新素材库');
  }
  const err=await shell.openPath(it.path);if(err)throw Error(err);remember(p)
 }});
 bind('folder',(_,dir)=>{if(!dirs.has(dir))throw Error('请刷新目录');return shell.openPath(dir)});
 ipcMain.on('drag',(e,input)=>{
  let owner,started=false;
  try{
   owner=windowFor(e);
   const files=originals(input);
   const icon=nativeImage.createFromPath(previewIcon).resize({width:48,height:48});
   if(wins.size>1)send('export-start',files,owner);
   e.sender.startDrag(files.length===1?{file:files[0],icon}:{file:files[0],files,icon});
   started=true
  }catch{if(owner&&!owner.isDestroyed())e.sender.send('notice','无法拖出选中的文件，请刷新素材库后重试')}
  finally{
   // Windows returns when its native drag loop ends. macOS begins an
   // asynchronous session, so the renderer also tracks the next gesture.
   if(owner&&!owner.isDestroyed()&&(!mac||!started))e.sender.send('export-end')
  }
 });
 bind('rename',(_,p,name)=>libraries.changeFile(async()=>{const it=requireItem(p);await checkDir(it.dir);const out=await lib.rename(it,name);
 playback.rename(p,out.path);
 for(const k of ['stars','recent'])cfg[k]=cfg[k].map(x=>x===p?out.path:x);commit();await rescan(it.dir);return out}));
 bind('trash',(owner,file)=>libraries.changeFile(()=>removeFile(owner,file)));
}
if(!app.requestSingleInstanceLock())app.quit();
else{
 app.on('second-instance',()=>{const w=active();if(w)show(w)});
 app.whenReady().then(()=>{
 Menu.setApplicationMenu(mac?Menu.buildFromTemplate([
  {label:'至极管理器',submenu:[{role:'about',label:'关于至极管理器'},{type:'separator'},{role:'hide',label:'隐藏至极管理器'},{role:'quit',label:'退出至极管理器'}]},
  {label:'文件',submenu:[{label:'新建窗口',accelerator:'Cmd+N',click:()=>newWindow()},{role:'close',label:'关闭窗口'}]},
  {label:'编辑',submenu:[{role:'undo',label:'撤销'},{role:'redo',label:'重做'},{type:'separator'},
   ...[['cut','剪切'],['copy','复制'],['paste','粘贴'],['selectAll','全选']].map(([role,label])=>({role,label,registerAccelerator:false}))]},
  {label:'窗口',submenu:[{role:'minimize',label:'最小化'},{role:'zoom',label:'缩放'},{role:'front',label:'全部移到前面'}]}
 ]):null);session.defaultSession.setPermissionRequestHandler((_c,_p,cb)=>cb(false));
 const ffmpegPath=app.isPackaged?path.join(process.resourcesPath,'media',mac?'ffmpeg':'ffmpeg.exe'):require('ffmpeg-static');
 media=createMedia({cacheDir:path.join(home,'thumbnails'),nativeImage,ffmpegPath});
 bridge=createClipboard({imageProvider:p=>media.clipboardPng(p),helperPath:helperPath('ClipboardBridge'),allowFile:p=>fileMap.get(p)?.type==='file'});
 const autoUpdater=mac?require('./mac-updates.cjs').macProvider({app,repo,shell,downloadFetch:(url,opts)=>net.fetch(url,opts)}):require('electron-updater').autoUpdater;
 updates=createUpdates({app,autoUpdater,repo,notify:s=>send('update',s),silent:()=>cfg.prefs.autoUpdate});
 policy=createUpdatePolicy({updates,cfg});
 loginItem=createLoginItem(app);loginStatus=loginItem.read();
 desktop=createWindowManager({app,screen,Tray,Menu,nativeImage,icon:previewIcon,cfg,save,windows:wins,
   active,show,create:newWindow,notify:t=>send('notice',t),installing:updates.isInstalling});
 protocol.handle('asset',async req=>{const url=new URL(req.url),p=url.searchParams.get('path');
 if(url.hostname!=='local'||url.pathname!=='/media'||!fileMap.has(p)||fileMap.get(p).type==='file')return new Response('',{status:403});
 return media.handle(p,url.searchParams.get('mode')||'original',req)});
 const launcher=createLauncher({app,screen,BrowserWindow,ipcMain,icon:previewIcon,cfg,save,
   open:()=>quick.open(),notify:t=>send('notice',t)});
 quick=createQuickAccess({app,windows:wins,focused:()=>BrowserWindow.getFocusedWindow(),launcher,
   prefs:cfg.prefs,show,capture:desktop.capture});
 keys=createQuickKey({globalShortcut,toggle:quick.toggle,onResume:()=>send('state',appState())});
 keys.start(cfg.prefs.quickKey);
 register();
 desktop.updateTray();newWindow(true);
 if(mac)app.on('activate',()=>{const w=active();if(w)show(w);else newWindow()});
 const auto=async(retry=false)=>{
  if(!app.isPackaged||quitting)return;
  const result=await policy.check().catch(()=>null);
  // A login launch may precede network access. Only retry a failed check,
  // never a user-initiated download, skip or installation.
  if(retry&&result?.status==='error'&&result.version===app.getVersion()){
   setTimeout(()=>{if(updates.getState().status==='error')auto()},30000).unref()
  }
 };
 auto(true);setInterval(auto,6*60*60*1000).unref()
 });
 app.on('window-all-closed',()=>app.quit());app.on('will-quit',()=>{quitting=true;quick?.dispose();keys?.dispose();catalog.close();watcher?.terminate();media?.dispose()})
}
