'use strict';
const {app, BrowserWindow, nativeImage, clipboard, dialog, shell, ipcMain, globalShortcut, protocol, session, Menu}=require('electron');
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {createLibrary}=require('./library.cjs'),{createMedia}=require('./media.cjs'),{createClipboard}=require('./clipboard.cjs'),{createUpdates}=require('./updates.cjs');
const {autoUpdater}=require('electron-updater');
const repo=require('./release.json').repo;
protocol.registerSchemesAsPrivileged([{scheme:'asset',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
app.setAppUserModelId('com.wu798998264.xianzunmanager');
const indexFile=path.join(__dirname,'ui','index.html'), validPage=pathToFileURL(indexFile).href;
const home=app.getPath('userData'),file=path.join(home,'library.json');
const {IMAGE_EXTENSIONS,AUDIO_EXTENSIONS,VIDEO_EXTENSIONS,ALL_EXTENSIONS}=require('./formats.cjs');
const formats={asset:[...IMAGE_EXTENSIONS],audio:[...AUDIO_EXTENSIONS],video:[...VIDEO_EXTENSIONS]};
const filters=[{name:'图片、音频和视频',extensions:[...ALL_EXTENSIONS]},...['图片','音频','视频'].map((name,i)=>({name,extensions:Object.values(formats)[i]}))];
const previewIcon=path.join(__dirname,'ui','icon.png'), lib=createLibrary(home);
const wins=new Set(),chosen=new Set(),drops=new Set(),timers=new Map();
let cfg={roots:[],stars:[],recent:[],prefs:{},links:[]}, data={items:[],folders:[],errors:[]}, fileMap=new Map(), paths=new Set(), dirs=new Set(), updates, bridge, media, currentScan, globalKey=false, quitting=false;
try {cfg={...cfg,...JSON.parse(fs.readFileSync(file,'utf8'))}}catch{}
for(const n of ['roots','stars','recent','links'])if(!Array.isArray(cfg[n]))cfg[n]=[];
if(typeof cfg.prefs!=='object'||!cfg.prefs)cfg.prefs={};
const save=()=>{fs.mkdirSync(home,{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify(cfg,null,2));fs.renameSync(file+'.tmp',file)};
const appState=()=>({...cfg,formats,version:app.getVersion(),repo,globalKey,update:updates.getState()});
const send=(name,payload,except)=>{for(const w of wins)if(w!==except&&!w.isDestroyed())w.webContents.send(name,payload)};
function windowFor(e){let w=BrowserWindow.fromWebContents(e.sender);if(!wins.has(w)||e.senderFrame?.url!==validPage)throw Error('未知的窗口');return w}
function caption(){const dark=cfg.prefs.theme==='dark';return {color:dark?'#1c1d21':'#f8f9fb',symbolColor:dark?'#eff1f5':'#20242c',height:50}}
function newWindow(){
 const w=new BrowserWindow({width:1400,height:900,minWidth:900,minHeight:570,closable:true,minimizable:true,maximizable:true,frame:true,titleBarStyle:'hidden',titleBarOverlay:caption(),backgroundColor:caption().color,show:false,title:'仙尊管理器',icon:previewIcon,autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,webviewTag:false}});
 wins.add(w);w.webContents.setWindowOpenHandler(()=>({action:'deny'}));w.webContents.on('will-navigate',e=>e.preventDefault());
 w.once('ready-to-show',()=>w.show());w.on('closed',()=>wins.delete(w));w.loadFile(indexFile);return w;
}
function active(){return BrowserWindow.getFocusedWindow()||[...wins][0]}
function show(w){if(w.isMinimized())w.restore();w.show();w.focus()}
function requireItem(p){const it=fileMap.get(p);if(!it)throw Error('素材已变化，请刷新素材库');return it}
function fileAllowed(p){if(!paths.has(p))throw Error('仅能操作已索引的素材');return p}
function availableDir(d){if(!dirs.has(d))throw Error('请先选择可写入的本地素材库');return d}
async function checkDir(d){
 availableDir(d);
 const root=data.folders.find(folder=>folder.path===d)?.root;
 if(!root)throw Error('请刷新目录');
 // A short Windows path (e.g. ADMINI~1) may legitimately resolve to a
 // different string. Inspect every directory under the selected root instead.
 for(let part=d;;part=path.dirname(part)){
  const st=await fs.promises.lstat(part);
  if(!st.isDirectory()||st.isSymbolicLink())throw Error('目录已变为链接，请刷新');
  if(part===root)break;
  if(path.dirname(part)===part)throw Error('目录不在当前素材库中');
 }
 return d
}
function commit(){save();send('state',appState())}
function watchRoots(){
 const current=new Set(cfg.roots.filter(r=>r.enabled).map(r=>r.path));
 for(const [p,w] of timers)if(!current.has(p)){w.close();timers.delete(p)}
 for(const p of current)if(!timers.has(p))try{
  const canonical=fs.realpathSync.native(p);
  const w=fs.watch(canonical,{recursive:true,persistent:false},()=>{clearTimeout(w.delay);w.delay=setTimeout(()=>{if(!quitting)send('external-change')},1000)});
  w.on('error',()=>{w.close();timers.delete(p)});timers.set(p,w)
 }catch{}
}
async function scan(){
 if(currentScan)return currentScan;
 const records=cfg.roots.filter(r=>r.enabled);
 currentScan=(async()=>{const next=await lib.scan(records);fileMap=new Map(next.items.map(r=>[r.path,r]));paths=new Set(next.items.flatMap(r=>[r.path,r.preview]).filter(Boolean));dirs=new Set(next.folders.map(r=>r.path));data=next;watchRoots();return data})();
 try{return await currentScan}finally{currentScan=null}
}
async function rescan(){if(currentScan)await currentScan;const result=await scan();send('indexed',result);return result}
function chooseOpts(props,title,filters){return {title,properties:props,...(filters?{filters}:{})}}
function bind(channel,fn){ipcMain.handle(channel,async(e,...args)=>{const w=windowFor(e);return fn(w,...args)})}
function setRoots(roots){
 if(!Array.isArray(roots))throw Error('素材库格式有误');
 const known=new Set([...cfg.roots.map(r=>r.path),...chosen]);const seen=new Set();
 const next=roots.map(r=>{if(!known.has(r.path)||seen.has(r.path.toLowerCase()))throw Error('目录未授权或已添加');seen.add(r.path.toLowerCase());return {path:r.path,name:String(r.name||path.basename(r.path)||r.path).trim().slice(0,100),enabled:r.enabled!==false}});
 cfg.roots=next;commit();return rescan();
}
function validLink(p){const u=new URL(p);if(!['https:','http:'].includes(u.protocol)||u.username||u.password)throw Error('请填写有效的网站地址');return u.href}
function remember(p){
 if(cfg.recent[0]===p)return;
 cfg.recent=[p,...cfg.recent.filter(x=>x!==p)].slice(0,300);commit();
}
function register(){
 bind('state',()=>appState());bind('scan',()=>scan());
 bind('command',async(w,key)=>{
  
  if(key==='pin'){w.setAlwaysOnTop(!w.isAlwaysOnTop());return w.isAlwaysOnTop()}
  if(key==='new')newWindow();
  if(key==='clear-cache')return media.clear();
  if(key==='github')return shell.openExternal('https://github.com/'+repo+'/releases');
  if(key==='check')return updates.check();if(key==='download')return updates.download();if(key==='install')return updates.install();
 });
 bind('pickRoots',async w=>{const r=await dialog.showOpenDialog(w,chooseOpts(['openDirectory','multiSelections'],'添加素材库'));return r.filePaths.map(p=>{chosen.add(p);return {path:p,name:path.basename(p)||p,enabled:true}})});
 bind('setRoots',(_,roots)=>setRoots(roots));
 bind('drop',async(_,files)=>{const added=[],pending=[];for(const p of files.slice(0,1000)){if(!path.isAbsolute(p))continue;let st=await fs.promises.lstat(p).catch(()=>null);if(!st||st.isSymbolicLink())continue;
 if(st.isDirectory()){chosen.add(p);added.push({path:p,name:path.basename(p)||p,enabled:true})}
 else if(st.isFile()){drops.add(p);pending.push(p)}}return {added,pending}});
 bind('import',async(w,dir,list)=>{await checkDir(dir);let files;if(list?.length)files=list.filter(p=>drops.has(p));
 else files=(await dialog.showOpenDialog(w,chooseOpts(['openFile','multiSelections'],'选择要复制到素材库的文件',filters))).filePaths;
 const r=await lib.importFiles(files,dir);for(const p of files)drops.delete(p);if(r.imported.length)await rescan();return r});
 bind('paste',async(w,dir)=>{await checkDir(dir);let list=await bridge.readFiles();
 if(!list.length){
  const img=clipboard.readImage();
  if(!img.isEmpty()){const to=path.join(dir,'粘贴图片-'+new Date().toISOString().replace(/[:.]/g,'-')+'.png');await fs.promises.writeFile(to,img.toPNG(),{flag:'wx'});await rescan();return {imported:[to],errors:[]}}
  list=clipboard.readText().split(/\r?\n/).map(v=>v.trim().replace(/^"|"$/g,'')).filter(p=>/^[A-Za-z]:[\\/]/.test(p));
 }
 if(!list.length)throw Error('请复制图片或本地文件路径。也可以把文件拖入窗口。');
 const ok=await dialog.showMessageBox(w,{type:'question',message:'把 '+list.length+' 个文件复制到此目录？',detail:dir+'\n\n'+list.slice(0,5).join('\n'),buttons:['取消','复制'],defaultId:1,cancelId:0});
 if(ok.response!==1)return {imported:[],errors:[]};const result=await lib.importFiles(list,dir);await rescan();return result});
 bind('pref',(_,key,val)=>{if(!['theme','nav','size','bg','audio','gif','autoCheck','sort','scope','fit','leftWidth'].includes(key)||!['string','number','boolean'].includes(typeof val))throw Error('不支持的设置');cfg.prefs[key]=val;if(key==='theme')for(const w of wins)w.setTitleBarOverlay(caption());commit()});
 bind('link',(_,op,arg)=>{if(op==='add'){const url=validLink(arg.url);if(!cfg.links.some(l=>l.url===url))cfg.links.push({url,name:String(arg.name||new URL(url).hostname).slice(0,60)})}
 else if(op==='open'&&cfg.links.some(l=>l.url===arg))return shell.openExternal(validLink(arg));else if(op==='remove')cfg.links=cfg.links.filter(l=>l.url!==arg);commit()});
 bind('record',(_,action,p)=>{if(action==='fav'){requireItem(p);cfg.stars=cfg.stars.includes(p)?cfg.stars.filter(x=>x!==p):[p,...cfg.stars]}else if(action==='clear-stars')cfg.stars=[];else if(action==='clear-recent')cfg.recent=[];commit();return appState()});
 bind('file',async(_,action,p)=>{fileAllowed(p);
 if(action==='copy'){const result=await bridge.copy(p);remember(p);return result}
 if(action==='path'){clipboard.writeText(p);return p}
 if(action==='played'){remember(p);return}
 if(action==='locate'){shell.showItemInFolder(p);return}
 if(action==='open'){const it=requireItem(p);const err=await shell.openPath(it.path);if(err)throw Error(err);remember(p)}});
 bind('folder',(_,dir)=>{if(!dirs.has(dir))throw Error('请刷新目录');return shell.openPath(dir)});
 ipcMain.on('drag',(e,p)=>{try{windowFor(e);fileAllowed(p);e.sender.startDrag({file:p,icon:nativeImage.createFromPath(previewIcon).resize({width:48,height:48})})}catch{e.sender.send('notice','无法拖出文件，请先刷新目录')}});
 bind('rename',async(_,p,name)=>{const it=requireItem(p);await checkDir(it.dir);const out=await lib.rename(it,name);
 for(const k of ['stars','recent'])cfg[k]=cfg[k].map(x=>x===p?out.path:x);commit();await rescan();return out});
 bind('trash',async(w,p)=>{const it=requireItem(p);await checkDir(it.dir);
 const res=await dialog.showMessageBox(w,{type:'warning',title:'移到回收站',message:'将以下文件移到系统回收站？',detail:it.path,buttons:['取消','移到回收站'],defaultId:0,cancelId:0});
 if(res.response!==1)return false;
 try{await shell.trashItem(p);cfg.stars=cfg.stars.filter(x=>x!==p);cfg.recent=cfg.recent.filter(x=>x!==p);commit()}finally{await rescan()}return true});
}
if(!app.requestSingleInstanceLock())app.quit();
else{
 app.on('second-instance',()=>{const w=active();if(w)show(w)});
 app.whenReady().then(()=>{
 Menu.setApplicationMenu(null);session.defaultSession.setPermissionRequestHandler((_c,_p,cb)=>cb(false));
 const ffmpegPath=app.isPackaged?path.join(process.resourcesPath,'media','ffmpeg.exe'):require('ffmpeg-static');
 media=createMedia({cacheDir:path.join(home,'thumbnails'),nativeImage,ffmpegPath});
 bridge=createClipboard({imageProvider:p=>media.clipboardPng(p),helperPath:app.isPackaged?path.join(process.resourcesPath,'ClipboardBridge.exe'):path.resolve(__dirname,'../build/ClipboardBridge.exe')});
 updates=createUpdates({app,autoUpdater,repo,notify:s=>send('update',s)});
 protocol.handle('asset',async req=>{const url=new URL(req.url),p=url.searchParams.get('path');
 if(url.hostname!=='local'||url.pathname!=='/media'||!paths.has(p))return new Response('',{status:403});
 return media.handle(p,url.searchParams.get('mode')||'original',req)});
 register();globalKey=globalShortcut.register('Alt+K',()=>{let w=active();if(!w)return;if(w.isFocused()&&w.isVisible())w.hide();else show(w)});
 newWindow();
 const auto=()=>{if(app.isPackaged&&cfg.prefs.autoCheck!==false)updates.check().catch(()=>{})};setTimeout(auto,14000).unref();setInterval(auto,6*60*60*1000).unref()
 });
 app.on('window-all-closed',()=>app.quit());app.on('will-quit',()=>{quitting=true;media?.dispose();for(const w of timers.values())w.close();globalShortcut.unregisterAll()})
}
