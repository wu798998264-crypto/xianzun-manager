'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const sync = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createLibraryActions} = require('../src/library-actions.cjs');

async function fixture(t,{noDrive=false}={}) {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'zhichuang-actions-'));
  const base=path.join(temp,'应用数据','素材库');
  const cfg={roots:[]}, dialogs=[], progress=[], saved=[], configured=[], refreshed=[], handlers=new Map();
  const dialog={showOpenDialog:async(owner,options)=>{
    dialogs.push({owner,options});
    return {filePaths:[],canceled:true};
  }};
  const hooks={
    commit:()=>saved.push(structuredClone(cfg.roots)),
    refresh:async dir=>refreshed.push(dir),
    checkDir:async dir=>assert.ok((await fs.lstat(dir)).isDirectory()),
    readClipboard:async()=>[],
    recycle:async()=>{throw Error('no trash available')},
    changed:()=>{},isShared:async()=>false
  };
  const actions=createLibraryActions({cfg,base:noDrive?'':base,dialog,
    recycle:dir=>hooks.recycle(dir),changed:value=>hooks.changed(value),isShared:dir=>hooks.isShared(dir),
    configure:()=>configured.push(structuredClone(cfg.roots)),
    commit:()=>hooks.commit(),refresh:dir=>hooks.refresh(dir),
    checkDir:dir=>hooks.checkDir(dir),readClipboard:(...args)=>hooks.readClipboard(...args)});
  actions.register((name,fn)=>handlers.set(name,fn));
  const owner=()=>{
    const win=new EventEmitter();
    win.isDestroyed=()=>false;
    win.webContents=Object.assign(new EventEmitter(),{send:(channel,message)=>progress.push({win,channel,message})});
    actions.attach(win);
    t.after(()=>actions.release(win));
    return win;
  };
  const win=owner();
  const invoke=(name,...args)=>handlers.get(name)(win,...args);
  const pick=(...paths)=>{
    dialog.showOpenDialog=async (sender,options)=>{
      dialogs.push({owner:sender,options});
      return {canceled:!paths.length,filePaths:paths};
    };
  };
  const put=async(name,data=name)=>{
    const file=path.join(temp,name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,data);
    return file;
  };
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  return {temp,base,cfg,dialog,dialogs,progress,saved,configured,refreshed,hooks,actions,
    owner,win,invoke,call:(sender,name,...args)=>handlers.get(name)(sender,...args),pick,put};
}

test('仅默认位置新建目录，手选空文件夹直接引用并允许别名，授权仅限选择它的窗口',async t=>{
  const {invoke,cfg,base,temp,owner,call,pick,saved,configured,dialogs,win}=await fixture(t);
  const root=await invoke('createLibrary','分镜');
  assert.deepEqual(root,{name:'分镜',path:path.join(base,'分镜'),managed:true,enabled:true});
  assert.deepEqual(await fs.readdir(root.path),[]);
  await assert.rejects(invoke('createLibrary','分镜'),/重叠/);
  const selected=path.join(temp,'另选位置');
  await fs.mkdir(selected);
  await assert.rejects(invoke('createLibrary','音效',selected),/选择位置/);
  assert.equal(await invoke('chooseLibraryBase'),'');
  pick(selected);
  assert.equal(await invoke('chooseLibraryBase'),selected);
  assert.equal(dialogs.at(-1).owner,win);
  assert.ok(dialogs.at(-1).options.properties.includes('openDirectory'));
  assert.ok(dialogs.at(-1).options.properties.includes('createDirectory'));
  await assert.rejects(call(owner(),'createLibrary','越权',selected),/选择位置/);
  await assert.rejects(invoke('createLibrary','../越界',selected));
  const second=await invoke('createLibrary','音效',selected);
  assert.deepEqual(second,{name:'音效',path:selected,managed:true,enabled:true,attached:true});
  assert.deepEqual(await fs.readdir(selected),[]);
  assert.deepEqual(cfg.roots,[root,second]);
  assert.deepEqual(saved,[[root],[root,second]]);
  assert.deepEqual(configured,saved);
  await assert.rejects(invoke('createLibrary','再次提交',selected),/选择位置/);
  pick(root.path);
  await invoke('chooseLibraryBase');
  assert.equal(await invoke('createLibrary','嵌套',root.path),root);
  assert.deepEqual(await fs.readdir(root.path),[]);
  await invoke('chooseLibraryBase');
  win.webContents.emit('did-start-loading');
  await assert.rejects(invoke('createLibrary','重载后',root.path),/选择位置/);
  assert.equal(cfg.roots.length,2);
});

test('非默认位置直接引用音乐目录，留空使用目录名，选中子库和已命名的旧记录不重复建库',async t=>{
  const {invoke,put,pick,cfg,temp}=await fixture(t);
  const folder=path.join(temp,'音乐'),child=path.join(folder,'第一辑');
  const top=await put('音乐/曲目.wav','音频'),nested=await put('音乐/第一辑/原版.mp3','音频');
  pick(folder);
  const selected=await invoke('chooseLibraryBase');
  assert.deepEqual(cfg.roots,[]);
  const result=await invoke('createLibrary','  ',selected);
  assert.deepEqual(result,{name:'音乐',path:folder,managed:true,enabled:true,attached:true});
  assert.equal(sync.existsSync(path.join(folder,'音乐')),false);
  const listing=await require('../src/library.cjs').createLibrary().scan(cfg.roots);
  assert.deepEqual(listing.items.map(f=>f.path).sort(),[top,nested].sort());
  assert.equal(listing.items.filter(f=>f.dir===folder).length,1);
  await invoke('renameLibrary',folder,'配乐精选');
  for(const name of ['','音乐']){
    assert.equal((await invoke('createLibrary',name,await invoke('chooseLibraryBase'))).name,'配乐精选');
  }
  assert.equal((await invoke('createLibrary','原声配乐',await invoke('chooseLibraryBase'))).name,'原声配乐');
  pick(child);
  assert.equal((await invoke('createLibrary','子库显示',await invoke('chooseLibraryBase'))).path,child);
  assert.equal(cfg.roots.length,1);
  assert.deepEqual(await fs.readdir(child),['原版.mp3']);
  assert.equal(await fs.readFile(top,'utf8'),'音频');
  assert.equal(await fs.readFile(nested,'utf8'),'音频');
});

test('父目录与缺失的库记录重叠时指出具体库和路径，不改动任何记录或原件',async t=>{
  const {invoke,pick,cfg,put,saved}=await fixture(t);
  const file=await put('示例作品/封面.png','原件'),parent=path.dirname(file);
  const old={path:path.join(parent,'11'),name:'分镜',enabled:true,managed:true};
  cfg.roots.push(old);
  pick(parent);
  const selected=await invoke('chooseLibraryBase');
  await assert.rejects(invoke('createLibrary','',selected),err=>{
    assert.match(err.message,/包含.*「分镜」.*找不到原文件夹/);
    assert.ok(err.message.includes(old.path));assert.match(err.message,/移除记录会保留磁盘文件/);return true;
  });
  assert.deepEqual(cfg.roots,[old]);assert.deepEqual(saved,[]);
  assert.equal(await fs.readFile(file,'utf8'),'原件');
  assert.deepEqual(await fs.readdir(parent),['封面.png']);
  old.enabled=false;
  await assert.rejects(invoke('createLibrary','',selected),/已停用，找不到原文件夹/);
  cfg.roots=[];
  const attached=await invoke('createLibrary','',selected);
  assert.equal(attached.path,parent);assert.equal(attached.name,'示例作品');
  assert.equal(attached.attached,true);assert.deepEqual(await fs.readdir(parent),['封面.png']);
});

test('手动选择默认目录沿用新建模式，取消重选保留之前选择，新选择会撤销旧授权',async t=>{
  const {invoke,pick,cfg,temp,base}=await fixture(t);
  const other=path.join(temp,'其他');
  await fs.mkdir(base,{recursive:true});await fs.mkdir(other);
  pick(other);
  assert.equal(await invoke('chooseLibraryBase'),other);
  pick();
  assert.equal(await invoke('chooseLibraryBase'),'');
  assert.equal((await invoke('createLibrary','',other)).path,other);
  pick(other);await invoke('chooseLibraryBase');
  pick(base);
  assert.equal(await invoke('chooseLibraryBase'),base);
  await assert.rejects(invoke('createLibrary','未授权',other),/选择位置/);
  await assert.rejects(invoke('createLibrary','',base),/填写/);
  const own=await invoke('createLibrary','启程',base);
  assert.equal(own.path,path.join(base,'启程'));
  assert.ok(!own.attached);
  assert.deepEqual(cfg.roots.map(r=>r.path),[other,own.path]);
});

test('手选后删除、重建、换成联接或重新加载窗口不会授予对替换目录的访问',async t=>{
  const {invoke,pick,put,cfg,temp,dialog,win}=await fixture(t);
  const dir=path.join(temp,'被选中'),away=path.join(temp,'原有目录');
  await put('被选中/文件.txt','原件');
  pick(dir);
  await invoke('chooseLibraryBase');
  await fs.rename(dir,away);
  await assert.rejects(invoke('createLibrary','',dir),/变化/);
  assert.equal(sync.existsSync(dir),false);
  await fs.mkdir(dir);
  await assert.rejects(invoke('createLibrary','',dir),/变化/);
  await invoke('chooseLibraryBase');
  await fs.rmdir(dir);
  await fs.symlink(away,dir,process.platform==='win32'?'junction':'dir');
  await assert.rejects(invoke('createLibrary','',dir),/变化|链接|联接/);
  await assert.rejects(invoke('chooseLibraryBase'),/链接|联接/);
  await fs.unlink(dir);
  dialog.showOpenDialog=async()=>{
    win.webContents.emit('did-start-loading');
    return {canceled:false,filePaths:[away]};
  };
  assert.equal(await invoke('chooseLibraryBase'),'');
  await assert.rejects(invoke('createLibrary','',away),/选择位置/);
  assert.deepEqual(cfg.roots,[]);
  assert.equal(await fs.readFile(path.join(away,'文件.txt'),'utf8'),'原件');
});

test('手选目录的别名和权限仅在旧库确认后提交，保存失败保护原目录',async t=>{
  const {invoke,pick,put,cfg,dialog,hooks}=await fixture(t);
  const original=await put('旧库/声音.wav','原件'),dir=path.dirname(original);
  const legacy={path:dir,name:'已有库名',managed:false,enabled:false};
  cfg.roots.push(legacy);pick(dir);
  const selected=await invoke('chooseLibraryBase');
  dialog.showMessageBox=async()=>({response:0});
  assert.equal(await invoke('createLibrary','新别名',selected),null);
  assert.deepEqual(cfg.roots,[legacy]);
  dialog.showMessageBox=async()=>({response:1});
  hooks.commit=()=>{throw Error('full')};
  await assert.rejects(invoke('createLibrary','新别名',selected),/保存/);
  assert.deepEqual(cfg.roots,[legacy]);
  hooks.commit=()=>{};
  assert.deepEqual(await invoke('createLibrary','新别名',selected),
    {path:dir,name:'新别名',managed:true,enabled:true,attached:true});
  assert.deepEqual(await fs.readdir(dir),['声音.wav']);
  assert.equal(await fs.readFile(original,'utf8'),'原件');
});

test('配置写入失败只清理本次创建的空目录，已存在的资料和并发写入的文件留在原处',async t=>{
  const {invoke,cfg,base,hooks,configured}=await fixture(t);
  const root=await invoke('createLibrary','旧库');
  await fs.writeFile(path.join(root.path,'已有.txt'),'原件');
  const previous=cfg.roots;
  hooks.commit=()=>{throw Error('storage full')};
  await assert.rejects(invoke('createLibrary','空目录'),/保存/);
  assert.equal(cfg.roots,previous);
  assert.deepEqual(await fs.readdir(base),['旧库']);
  hooks.commit=()=>{
    sync.writeFileSync(path.join(cfg.roots.at(-1).path,'刚写入.txt'),'保留');
    throw Error('configuration unavailable');
  };
  await assert.rejects(invoke('createLibrary','并发写入'),/保存/);
  assert.equal(cfg.roots,previous);
  assert.deepEqual(configured,[[root]]);
  assert.equal(await fs.readFile(path.join(base,'并发写入','刚写入.txt'),'utf8'),'保留');
  assert.equal(await fs.readFile(path.join(root.path,'已有.txt'),'utf8'),'原件');
});

test('将多个文件夹及全部子目录复制到现有库，允许空文件夹和非媒体文件，刷新仅限目标库',async t=>{
  const {temp,invoke,cfg,pick,put,dialogs,win,progress,refreshed,actions}=await fixture(t);
  const root=await invoke('createLibrary','素材');
  const dest=path.join(root.path,'本周');
  await fs.mkdir(dest);
  const file=await put('图片/头像/自绘.png','图像');
  await put('图片/说明.txt','文字');
  await put('音乐/鼓点.wav','节拍');
  await put('音乐/工程/原始工程.aep','工程');
  await fs.mkdir(path.join(temp,'图片','空文件夹'));
  pick(path.join(temp,'图片'),path.join(temp,'音乐'));
  const result=await invoke('import',dest,[],'folder');
  assert.deepEqual(result.errors,[]);
  assert.equal(result.imported.length,4);
  assert.equal(result.folders,5);
  assert.deepEqual(result.topFolders,[path.join(dest,'图片'),path.join(dest,'音乐')]);
  assert.deepEqual(dialogs[0].options.properties,['openDirectory','multiSelections']);
  assert.deepEqual(cfg.roots,[root]);
  assert.deepEqual(refreshed,[root.path]);
  assert.ok(progress.length && progress.every(p=>p.win===win && p.channel==='import-progress'));
  assert.equal(progress.at(-1).message.files,4);
  assert.equal(actions.busy,false);
  assert.deepEqual(await fs.readdir(path.join(dest,'图片','空文件夹')),[]);
  assert.equal(await fs.readFile(path.join(dest,'音乐','工程','原始工程.aep'),'utf8'),'工程');
  await fs.writeFile(file,'已修改');
  assert.equal(await fs.readFile(path.join(dest,'图片','头像','自绘.png'),'utf8'),'图像');
  pick();
  assert.equal((await invoke('import',dest,[],'files')).cancelled,true);
  assert.equal(dialogs.at(-1).options.properties[0],'openFile');
  assert.deepEqual(refreshed,[root.path]);
});

test('拖入的无路径聊天图片与文件夹可一起导入，令牌仅适用于原窗口且只能使用一次',async t=>{
  const {owner,win,call,invoke,temp,put,actions}=await fixture(t);
  const other=owner();
  const root=await invoke('createLibrary','项目');
  const png=await fs.readFile(path.join(__dirname,'../src/ui/icon.png'));
  await put('拖入/字幕.srt','caption');
  const payload={paths:[path.join(temp,'拖入')],images:[{name:'聊天图片.tmp',bytes:new Uint8Array(png)}]};
  const batch=await invoke('drop',payload);
  assert.deepEqual(batch.errors,[]);
  assert.equal(batch.count,2);
  assert.equal(batch.pending.length,1);
  assert.ok(!JSON.stringify(batch).includes(temp));
  await assert.rejects(call(other,'import',root.path,batch.pending,'drop'),/失效/);
  await assert.rejects(invoke('import',root.path,[...batch.pending,'伪造'],'drop'),/失效/);
  const result=await invoke('import',root.path,batch.pending,'drop');
  assert.equal(result.imported.length,2);
  assert.deepEqual(await fs.readFile(path.join(root.path,'聊天图片.png')),png);
  assert.equal(await fs.readFile(path.join(root.path,'拖入','字幕.srt'),'utf8'),'caption');
  await assert.rejects(invoke('import',root.path,batch.pending,'drop'),/失效/);
  const expired=await invoke('drop',payload), latest=await invoke('drop',payload);
  await assert.rejects(invoke('import',root.path,expired.pending,'drop'),/失效/);
  win.webContents.emit('render-process-gone');
  await assert.rejects(invoke('import',root.path,latest.pending,'drop'),/失效/);
  assert.equal(actions.busy,false);
});

test('旧版库只能作为已授权的来源，未启用、越界或已变更的目标均不能写入',async t=>{
  const {cfg,invoke,put,temp,dialogs,dialog,actions}=await fixture(t);
  const root=await invoke('createLibrary','新库');
  const old=path.join(temp,'旧目录');
  const file=await put('旧目录/说明.md','原件');
  cfg.roots.push({path:old,enabled:true,name:'旧目录'});
  for (const dir of [old,temp,root.path+'-其他',path.join(root.path,'..','外部'),'相对路径']) {
    await assert.rejects(invoke('import',dir,[],'files'),/目标|新建|旧版/);
  }
  await assert.rejects(invoke('import',root.path,[file],'files'),/选择器/);
  await assert.rejects(invoke('import',root.path,[temp],'legacy'),/旧版/);
  root.enabled=false;
  await assert.rejects(invoke('paste',root.path),/启用/);
  root.enabled=true;
  assert.equal(dialogs.length,0);
  dialog.showOpenDialog=async()=>{root.enabled=false;return {filePaths:[file],canceled:false}};
  await assert.rejects(invoke('import',root.path,[],'files'),/已停用/);
  assert.equal(actions.busy,false);
  assert.deepEqual(await fs.readdir(root.path),[]);
  root.enabled=true;
  const copied=await invoke('import',root.path,[old],'legacy');
  assert.deepEqual(copied.imported,[path.join(root.path,'旧目录','说明.md')]);
  assert.equal(await fs.readFile(file,'utf8'),'原件');
});

test('同一窗口内导入互斥，取消和关闭会结束等待，已落盘的副本不会因刷新失败丢失',async t=>{
  const {invoke,win,actions,dialog,hooks,put,pick}=await fixture(t);
  const root=await invoke('createLibrary','测试');
  const file=await put('资料/字幕.txt','caption');
  for (const action of ['cancel','reload']) {
    let resolve;
    const opened=new Promise(loaded=>{dialog.showOpenDialog=()=>new Promise(done=>{resolve=done;loaded()})});
    const pending=invoke('import',root.path,[],'files');
    await opened;
    assert.equal(actions.busy,true);
    await assert.rejects(invoke('paste',root.path),/已有导入任务/);
    if(action==='cancel')assert.equal(await invoke('cancelImport'),true);
    else win.webContents.emit('did-start-loading');
    resolve({filePaths:[file],canceled:false});
    assert.equal((await pending).cancelled,true);
    assert.equal(actions.busy,false);
    assert.deepEqual(await fs.readdir(root.path),[]);
  }
  hooks.refresh=async()=>{throw Error('index unavailable')};
  pick(file);
  const result=await invoke('import',root.path,[],'files');
  assert.equal(result.imported.length,1);
  assert.match(result.errors[0],/刷新/);
  assert.equal(await fs.readFile(result.imported[0],'utf8'),'caption');
  assert.equal(await invoke('cancelImport'),false);
});

test('首次拖入自动新建唯一默认库，避开用户已有同名文件夹，并发窗口只建一次',async t=>{
  const {invoke,call,cfg,base,dialogs,owner,pick,put}=await fixture(t);
  const original=await put('应用数据/素材库/我的素材库/已有.txt','保留');
  const photo=await put('聊天图片/照片.jpg','image');
  const batch=await invoke('drop',{paths:[photo]});
  const [mine,other]=await Promise.all([invoke('ensureLibrary'),call(owner(),'ensureLibrary')]);
  assert.equal(mine.path,path.join(base,'我的素材库 (2)'));
  assert.deepEqual(mine,other);
  assert.equal((await invoke('ensureLibrary')).path,mine.path);
  assert.deepEqual(cfg.roots,[mine]);
  assert.equal(dialogs.length,0);
  const imported=await invoke('import',mine.path,batch.pending,'drop');
  assert.deepEqual(imported.imported,[path.join(mine.path,'照片.jpg')]);
  assert.deepEqual(imported.topFolders,[]);
  assert.equal(await fs.readFile(original,'utf8'),'保留');
  pick(path.dirname(photo));
  const first=await invoke('import',mine.path,[],'folder');
  const second=await invoke('import',mine.path,[],'folder');
  assert.deepEqual(first.topFolders,[path.join(mine.path,'聊天图片')]);
  assert.deepEqual(second.topFolders,[path.join(mine.path,'聊天图片 (2)')]);
});

test('无默认非系统盘时直接使用所选文件夹，取消不产生目录',async t=>{
  const {invoke,pick,base,cfg}=await fixture(t,{noDrive:true});
  assert.equal(await invoke('ensureLibrary'),null);
  assert.equal(cfg.roots.length,0);
  assert.equal(sync.existsSync(base),false);
  await fs.mkdir(base,{recursive:true});
  pick(base);
  const created=await invoke('ensureLibrary');
  assert.deepEqual(created,{path:base,name:path.basename(base),attached:true,managed:true,enabled:true});
  assert.deepEqual(await fs.readdir(base),[]);
});

test('直接选择已有目录展示现有文件，根改显示名或移除都不会移动磁盘文件',async t=>{
  const {invoke,pick,put,cfg,dialog,hooks,refreshed}=await fixture(t);
  assert.equal(await invoke('openLibrary'),null);
  const file=await put('现有文件夹/已有.txt','original');
  const folder=path.dirname(file);
  pick(folder);
  const root=await invoke('openLibrary');
  assert.deepEqual(root,{path:folder,name:'现有文件夹',managed:true,attached:true,enabled:true});
  const data=await require('../src/library.cjs').createLibrary().scan(cfg.roots);
  assert.deepEqual(data.items.map(r=>r.path),[file]);
  assert.equal((await invoke('openLibrary')).path,folder);
  assert.equal(cfg.roots.length,1);
  assert.deepEqual(refreshed,[folder]);
  root.enabled=false;
  assert.equal((await invoke('openLibrary')).enabled,true);
  const renamed=await invoke('renameLibrary',folder,'项目资料');
  assert.equal(renamed.path,folder);
  assert.equal(cfg.roots[0].name,'项目资料');
  assert.ok(cfg.roots[0].attached);
  let asked=false;
  dialog.showMessageBox=async(_w,o)=>{asked=true;assert.match(o.detail,/保留/);return {response:1}};
  hooks.recycle=()=>assert.fail('不能回收已有目录');
  const removed=await invoke('deleteLibrary',folder);
  assert.ok(removed.deleted&&removed.detached&&asked);
  assert.equal(cfg.roots.length,0);
  assert.equal(await fs.readFile(file,'utf8'),'original');
});

test('任意层级子库可新建或改名，父库改名更新后代收藏、历史及索引且不影响相似前缀',async t=>{
  const {invoke,cfg,hooks,base}=await fixture(t);
  const root=await invoke('createLibrary','作品');
  let parent=root.path;
  for(const name of ['第一季','第01集','人设图','主角','造型','细节']){
    const sub=await invoke('createSubLibrary',parent,name);
    assert.deepEqual(sub,{path:path.join(parent,name),root:root.path,parent,name});
    parent=sub.path;
  }
  await assert.rejects(invoke('createSubLibrary',root.path,'第一季'),/同名/);
  const file=path.join(parent,'图.jpg');
  await fs.writeFile(file,'原件');
  const sibling=path.join(root.path,'第一季备份','其他.png');
  cfg.stars=[file,sibling];cfg.recent=[sibling,file];
  const history=[];
  hooks.changed=event=>history.push(['change',event.oldPath,event.path]);
  hooks.refresh=async p=>history.push(['index',p]);
  const first=path.join(root.path,'第一季'),second=path.join(root.path,'第二季');
  const renamed=await invoke('renameLibrary',first,'第二季');
  assert.equal(renamed.path,second);
  assert.deepEqual(history,[['change',first,second],['index',root.path]]);
  const movedFile=file.replace('第一季','第二季');
  assert.deepEqual(cfg.stars,[movedFile,sibling]);
  assert.deepEqual(cfg.recent,[sibling,movedFile]);
  assert.equal(await fs.readFile(movedFile,'utf8'),'原件');
  const changed=await invoke('renameLibrary',root.path,'新作品');
  assert.equal(changed.path,path.join(base,'新作品'));
  assert.equal(cfg.roots[0].path,changed.path);
  assert.equal(cfg.roots[0].name,'新作品');
  assert.equal(await fs.readFile(cfg.stars[0],'utf8'),'原件');
  assert.deepEqual(cfg.recent,[cfg.stars[1],cfg.stars[0]]);
  assert.equal(sync.existsSync(root.path),false);
});

test('重新选择旧版目录需明确确认才可直接使用，取消时完整保留只读状态',async t=>{
  const {invoke,put,pick,cfg,dialog,refreshed}=await fixture(t);
  const file=await put('现有旧库/大纲.txt','原始内容'),dir=path.dirname(file);
  const legacy={path:dir,name:'旧名',enabled:false,managed:false};
  cfg.roots.push(legacy);
  pick(dir);
  let confirm=false;
  dialog.showMessageBox=async(_owner,options)=>{
    assert.equal(options.defaultId,0);assert.equal(options.cancelId,0);
    assert.ok(options.detail.includes(dir));assert.match(options.detail,/原件/);
    return {response:confirm?1:0};
  };
  assert.equal(await invoke('openLibrary'),null);assert.deepEqual(cfg.roots,[legacy]);
  confirm=true;
  const opened=await invoke('openLibrary');
  assert.deepEqual(opened,{path:dir,name:'旧名',managed:true,attached:true,enabled:true});
  assert.deepEqual(cfg.roots,[opened]);assert.deepEqual(refreshed,[dir]);
  assert.equal(await fs.readFile(file,'utf8'),'原始内容');
});

test('选择旧目录仅查看时完整显示文件，保持原件保护，选中已有子目录直接进入',async t=>{
  const {invoke,put,pick,cfg,dialog}=await fixture(t);
  const file=await put('已有目录/项目文件/大纲.txt','原件');
  const dir=path.dirname(file),parent=path.dirname(dir);
  cfg.roots.push({path:parent,enabled:true,managed:false,name:'目录'});
  pick(parent);
  dialog.showMessageBox=async()=>({response:2});
  const opened=await invoke('openLibrary');
  assert.ok(opened.showAllFiles&&!opened.managed);
  const data=await require('../src/library.cjs').createLibrary().scan(cfg.roots);
  assert.deepEqual(data.items.map(r=>r.path),[file]);
  pick(dir);
  assert.equal((await invoke('openLibrary')).path,dir);
  assert.equal(cfg.roots.length,1);
  await assert.rejects(invoke('deleteLibrary',dir),/只读/);
});

test('旧库新建子库保存失败不遗留空文件夹，子库改名和回收后不再授权旧路径',async t=>{
  const {invoke,put,hooks,cfg,dialog,temp}=await fixture(t);
  const dir=path.dirname(await put('旧库/封面.png'));
  cfg.roots.push({path:dir,enabled:true,managed:false,name:'旧库'});
  const commit=hooks.commit;
  hooks.commit=()=>{throw Error('full')};
  await assert.rejects(invoke('createSubLibrary',dir,'第一集'),/保存/);
  assert.deepEqual(await fs.readdir(dir),['封面.png']);
  hooks.commit=commit;
  const branch=await invoke('createSubLibrary',dir,'第一集');
  const moved=await invoke('renameLibrary',branch.path,'第二集');
  assert.deepEqual(cfg.roots[0].managedSubfolders,[moved.path]);
  await fs.mkdir(branch.path);
  await assert.rejects(invoke('renameLibrary',branch.path,'第三集'),/只读/);
  dialog.showMessageBox=async()=>({response:1});
  hooks.recycle=dir=>fs.rename(dir,path.join(temp,'回收站'));
  await invoke('deleteLibrary',moved.path);
  await fs.mkdir(moved.path);
  await assert.rejects(invoke('deleteLibrary',moved.path),/只读/);
  assert.deepEqual(cfg.roots[0].managedSubfolders,[]);
});

test('已启用的旧库和已有子目录可直接新建子库，原有目录仍禁止改名和整夹删除',async t=>{
  const {invoke,put,cfg,refreshed,hooks,dialog}=await fixture(t);
  const original=await put('旧素材/第一集/原图.jpg','原件');
  const existing=path.dirname(original),legacy=path.dirname(existing);
  cfg.roots.push({path:legacy,name:'旧素材',enabled:true,managed:false});
  cfg.stars=[original];cfg.recent=[original];
  const created=await invoke('createSubLibrary',legacy,'第二集');
  const inside=await invoke('createSubLibrary',existing,'人设图');
  const nested=await invoke('createSubLibrary',inside.path,'主角');
  assert.equal(created.path,path.join(legacy,'第二集'));
  assert.equal(inside.path,path.join(existing,'人设图'));
  assert.equal(nested.path,path.join(inside.path,'主角'));
  assert.deepEqual(await fs.readdir(nested.path),[]);
  assert.ok(refreshed.includes(legacy));
  await assert.rejects(invoke('createSubLibrary',legacy,'第一集'),/同名/);
  await assert.rejects(invoke('createSubLibrary',existing,'原图.jpg'),/同名/);
  await assert.rejects(invoke('renameLibrary',existing,'换名'),/只读|启用|旧版|保护/);
  dialog.showMessageBox=hooks.recycle=()=>assert.fail('旧目录不应进入回收流程');
  await assert.rejects(invoke('deleteLibrary',existing),/只读|启用|旧版|保护/);
  for(const dir of [legacy,existing])await assert.rejects(invoke('paste',dir),/旧版|只读|启用/);
  assert.equal(cfg.roots.find(r=>r.path===legacy).managed,false);
  assert.deepEqual(cfg.stars,[original]);assert.deepEqual(cfg.recent,[original]);
  assert.equal(await fs.readFile(original,'utf8'),'原件');
});

test('旧库建子库拒绝停用、越界、相似前缀和通过联接跳转的目标',async t=>{
  const {invoke,put,cfg,hooks,temp}=await fixture(t);
  const oldChild=path.dirname(await put('旧库/原目录/图.png'));
  const legacy=path.dirname(oldChild),other=path.dirname(await put('旧库备份/图.png'));
  const root={path:legacy,name:'旧库',enabled:false,managed:false};
  cfg.roots.push(root);
  for(const dir of [legacy,oldChild])await assert.rejects(invoke('createSubLibrary',dir,'停用时创建'),/停用|启用|选择/);
  root.enabled=true;
  await assert.rejects(invoke('createSubLibrary',legacy,'../越界'),/名称/);
  for(const dir of [temp,other,oldChild+path.sep+'..'+path.sep+'..']){
    await assert.rejects(invoke('createSubLibrary',dir,'越界'));
  }
  const link=path.join(legacy,'外部联接');
  await fs.symlink(other,link,process.platform==='win32'?'junction':'dir');
  hooks.checkDir=async p=>p; // A stale index may still consider the replaced path valid.
  await assert.rejects(invoke('createSubLibrary',link,'越界'),/链接|联接|变化/);
  await fs.unlink(link);
  assert.deepEqual(await fs.readdir(legacy),['原目录']);
  assert.deepEqual(await fs.readdir(oldChild),['图.png']);
  assert.deepEqual(await fs.readdir(other),['图.png']);
  assert.equal(sync.existsSync(path.join(temp,'越界')),false);
});

test('未授权、系统位置、越界、联接和已知库交叠的请求不会写入',async t=>{
  const {invoke,put,pick,cfg,temp,dialog,hooks}=await fixture(t);
  const root=await invoke('createLibrary','工程');
  const legacy=path.dirname(await put('旧库/文档.txt','old'));
  cfg.roots.push({path:legacy,name:'旧库',enabled:true,managed:false});
  await assert.rejects(invoke('createSubLibrary',root.path,'../越界'),/名称/);
  await assert.rejects(invoke('renameLibrary',root.path,'..'),/名称/);
  await assert.rejects(invoke('deleteLibrary',temp),/选择/);
  for(const input of [path.parse(temp).root,path.dirname(process.execPath),temp]){
    pick(input);await assert.rejects(invoke('openLibrary'),/磁盘|安装目录|只读|重叠/);
  }
  const linked=path.join(root.path,'联接');
  await fs.symlink(legacy,linked,process.platform==='win32'?'junction':'dir');
  // Even a stale index that still accepts this path must not authorize a junction.
  hooks.checkDir=async p=>p;
  await assert.rejects(invoke('createSubLibrary',linked,'错误'),/链接|联接/);
  await assert.rejects(invoke('renameLibrary',linked,'错误'),/链接|联接/);
  await assert.rejects(invoke('deleteLibrary',linked),/链接|联接/);
  assert.deepEqual(await fs.readdir(legacy),['文档.txt']);
  await fs.unlink(linked);
  dialog.showMessageBox=async()=>({response:1});
  assert.ok((await invoke('deleteLibrary',legacy)).detached);
  assert.equal(await fs.readFile(path.join(legacy,'文档.txt'),'utf8'),'old');
});

test('重命名不覆盖已有同名目录，配置写入失败回退物理改名和记录',async t=>{
  const {invoke,hooks,cfg,base}=await fixture(t);
  const root=await invoke('createLibrary','原名称');
  const file=path.join(root.path,'原始.txt');
  await fs.writeFile(file,'old');
  await fs.mkdir(path.join(base,'目标'));
  await assert.rejects(invoke('renameLibrary',root.path,'目标'),/同名/);
  assert.deepEqual(await fs.readdir(path.join(base,'目标')),[]);
  cfg.stars=[file];cfg.recent=[];
  hooks.commit=()=>{throw Error('模拟磁盘已满')};
  await assert.rejects(invoke('renameLibrary',root.path,'新名称'),/保存/);
  assert.deepEqual(cfg.stars,[file]);
  assert.deepEqual(cfg.roots,[root]);
  assert.equal(await fs.readFile(file,'utf8'),'old');
  assert.equal(sync.existsSync(path.join(base,'新名称')),false);
});

test('删除须明确确认且只能回收，取消和回收失败都保留内容，成功才清除对应路径',async t=>{
  const {invoke,dialog,hooks,cfg,temp}=await fixture(t);
  const root=await invoke('createLibrary','测试工程');
  const sub=await invoke('createSubLibrary',root.path,'临时子库');
  const file=path.join(sub.path,'内容.txt');
  await fs.writeFile(file,'保留');
  cfg.stars=[file];cfg.recent=[file];
  let reply=0;
  dialog.showMessageBox=async(_w,o)=>{
    assert.equal(o.cancelId,0);assert.equal(o.defaultId,0);
    assert.match(o.detail,/测试工程/);assert.match(o.buttons[1],/回收站|废纸篓/);
    return {response:reply};
  };
  assert.deepEqual(await invoke('deleteLibrary',sub.path),{deleted:false});
  reply=1;
  hooks.isShared=async()=>true;
  await assert.rejects(invoke('deleteLibrary',sub.path),/共享盘/);
  hooks.isShared=async()=>false;
  await assert.rejects(invoke('deleteLibrary',sub.path),/不会永久删除/);
  assert.equal(await fs.readFile(file,'utf8'),'保留');
  assert.deepEqual(cfg.stars,[file]);
  hooks.recycle=async dir=>fs.rename(dir,path.join(temp,'回收-'+path.basename(dir)));
  const deleted=await invoke('deleteLibrary',sub.path);
  assert.ok(deleted.deleted&&!deleted.detached);
  assert.equal(deleted.parent,root.path);
  assert.deepEqual(cfg.stars,[]);assert.deepEqual(cfg.recent,[]);
  assert.equal(await fs.readFile(path.join(temp,'回收-临时子库','内容.txt'),'utf8'),'保留');
  assert.deepEqual(cfg.roots,[root]);
  assert.ok((await invoke('deleteLibrary',root.path)).deleted);
  assert.deepEqual(cfg.roots,[]);
});

test('目录操作与导入和文件修改互斥，确认期间被替换的目录不能删除',async t=>{
  const {invoke,dialog,actions,owner,call,cfg,temp,hooks}=await fixture(t);
  const root=await invoke('createLibrary','作品');
  const other=owner();
  let release,signal;
  const shown=new Promise(resolve=>{signal=resolve});
  dialog.showMessageBox=()=>new Promise(resolve=>{release=resolve;signal()});
  const deletion=invoke('deleteLibrary',root.path);
  await shown;
  assert.ok(actions.busy);
  await assert.rejects(call(other,'paste',root.path),/修改素材库/);
  await assert.rejects(call(other,'renameLibrary',root.path,'名称'),/修改素材库/);
  await assert.rejects(actions.changeFile(async()=>{}),/修改素材库/);
  hooks.recycle=()=>assert.fail('目录被替换后不应回收');
  await fs.rename(root.path,path.join(temp,'移走的目录'));
  await fs.mkdir(root.path);
  release({response:1});
  await assert.rejects(deletion,/变化/);
  assert.equal(actions.busy,false);
  assert.deepEqual(cfg.roots,[root]);
  assert.ok((await fs.lstat(root.path)).isDirectory());
});
