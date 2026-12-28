'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const {absolute, directory, folderName, failure, inside, createManagedRoot, canManage} = require('./managed-library.cjs');

const same = (a,b) => inside(a,b) && inside(b,a);
const overlap = (a,b) => inside(a,b) || inside(b,a);
const active = r => r.managed && r.enabled !== false;
const isRoot = (r,dir) => r.path === dir;
const changed = () => Error('文件夹已变化，请刷新素材库后重试');
const bin = process.platform === 'darwin' ? '废纸篓' : '回收站';

// Never treat a volume, the installation, the user's configuration, or an
// ancestor of those directories as a removable managed library.
function allowedLocation(dir,profile) {
  const root=path.parse(dir).root;
  const parts=dir.slice(root.length).split(path.sep).filter(Boolean);
  if (!parts.length) throw Error('请选择具体文件夹，不能使用整个磁盘或共享盘根目录');
  if (overlap(path.dirname(process.execPath),dir) || (profile && overlap(profile,dir)))
    throw Error('请将素材库放在程序安装目录和配置目录之外');
  if (parts.some(part=>/^(?:\$RECYCLE\.BIN|System Volume Information|\.git|\.Trashes|\.Spotlight-V100|\.fseventsd)$/i.test(part)) ||
      (process.platform==='win32' && /^(?:Windows|Program Files(?: \(x86\))?|ProgramData|Recovery|\$Windows\.~BT)$/i.test(parts[0])) ||
      (process.platform==='darwin' && /^(?:System|Applications|Library|bin|sbin|usr|etc|dev)$/.test(parts[0])))
    throw Error('不能选择系统或程序目录，请更换素材库存放位置');
}

async function physical(value) {
  await directory(value);
  return fs.realpath(value);
}
async function realOrAbsolute(value) {
  try { return await fs.realpath(value); } catch { return absolute(value); }
}
async function rejectOverlap(root,folder,registered=root.path) {
  const flags=root.enabled===false?['已停用']:[];
  try {
    const stat=await fs.lstat(root.path);
    if(!stat.isDirectory()||stat.isSymbolicLink())flags.push('原位置不是普通文件夹');
  } catch (e) {
    flags.push(['ENOENT','ENOTDIR'].includes(e.code)?'找不到原文件夹':'原文件夹暂时无法访问');
  }
  const name='「'+(root.name||path.basename(root.path))+'」'+(flags.length?'（'+flags.join('，')+'）':'');
  const relation=same(folder,registered)?'该位置已登记为素材库'+name+'。':
    inside(folder,registered)?'所选文件夹包含已登记的库路径'+name+'。':
    '所选位置在已登记的素材库'+name+'内。';
  const hint=same(folder,registered)?'请打开已有库，或为新库换一个名称。':
    inside(folder,registered)?'如需改用上级文件夹，请在「管理」中移除对应的库记录并保存，再重新添加。移除记录会保留磁盘文件。':
    '请从已有库进入子库，或选择这个库以外的位置。';
  throw Error('库路径重叠。'+relation+'\n已登记路径　'+root.path+'\n'+hint);
}
async function statIfPresent(value) {
  try { return await fs.lstat(value,{bigint:true}); }
  catch (error) { if(error.code!=='ENOENT') throw error; return null; }
}
function sameObject(before,after) {
  return !!before && !!after && before.ino===after.ino && before.dev===after.dev &&
    before.birthtimeNs===after.birthtimeNs && after.isDirectory() && !after.isSymbolicLink();
}
function updatePaths(paths,oldPath,nextPath) {
  return paths.flatMap(item=>{
    if(typeof item!=='string'||!path.isAbsolute(item)||!inside(oldPath,item))return [item];
    return nextPath?[path.join(nextPath,path.relative(oldPath,item))]:[];
  });
}

function createLibraryFolders({cfg,base,dialog,commit,configure,refresh,openView,checkDir,profile,recycle,isShared,
  changed:announce=()=>{},notice=()=>{},choices}) {
  async function verifyRoot(folder,except) {
    allowedLocation(folder,profile);
    const conflict=cfg.roots.find(r=>r!==except && overlap(r.path,folder));
    if(conflict)await rejectOverlap(conflict,folder);
  }
  // Compare real paths as well as picker strings. On Windows the same location
  // can be spelled using both the long folder name and its 8.3 alias.
  async function verifyPhysical(folder,except) {
    const real=await physical(folder);
    allowedLocation(real,profile);
    for (const r of cfg.roots) if (r!==except) {
      const registered=await realOrAbsolute(r.path);
      if(overlap(registered,real))await rejectOverlap(r,real,registered);
    }
  }
  function replaceRoot(before,after) {
    if (!before) cfg.roots=[...cfg.roots,after];
    else if (!after) cfg.roots=cfg.roots.filter(r=>r!==before);
    else cfg.roots=cfg.roots.map(r=>r===before?after:r);
  }
  function rebaseBranch(root,dir,next) {
    if (root.managed || !root.managedSubfolders?.includes(dir)) return;
    replaceRoot(root,{...root,managedSubfolders:updatePaths(root.managedSubfolders,dir,next)});
  }
  function snapshot() { return {roots:cfg.roots,stars:cfg.stars,recent:cfg.recent}; }
  function persist(before) {
    try {commit();}
    catch {
      Object.assign(cfg,before);
      throw Error('无法保存素材库配置，请检查用户目录的写入权限');
    }
  }
  async function index(root,change) {
    // Every open window receives the path change before the new index, so it
    // can rebase navigation and selection instead of falling back to All.
    if (change) announce(change);
    try { if(root)await refresh(root);else await configure(); }
    catch {notice('文件操作已完成，刷新列表失败。请按 F5 重新读取。');}
  }
  // Keep the actual picker grant in the main process. A renderer can change
  // the display name, but cannot redirect the selection to a different folder.
  async function pickDirectory(owner,options) {
    const session=choices.get(owner)||{};
    choices.set(owner,session);
    const result=await dialog.showOpenDialog(owner,options);
    if(result.canceled||!result.filePaths[0]||owner.isDestroyed()||choices.get(owner)!==session)return null;
    const dir=absolute(result.filePaths[0]);
    allowedLocation(dir,profile);
    const real=await physical(dir);
    allowedLocation(real,profile);
    const stat=await statIfPresent(dir);
    if(!stat?.isDirectory()||stat.isSymbolicLink())throw changed();
    if(owner.isDestroyed()||choices.get(owner)!==session)return null;
    return {dir,real,stat,session};
  }
  async function chooseLibraryBase(owner) {
    const choice=await pickDirectory(owner,{title:'选择要直接引用的文件夹',
      properties:['openDirectory','createDirectory'],buttonLabel:'选择此文件夹'});
    if(!choice)return '';
    choice.session.selected=choice;
    return base&&same(choice.dir,base)?base:choice.dir;
  }
  async function createLibrary(owner,name='',location=base) {
    if (!location || (location!==base && choices.get(owner)?.selected?.dir!==location))
      throw Error('请通过“选择位置”指定素材库文件夹');
    if(location!==base){
      const choice=choices.get(owner).selected;
      if(typeof name!=='string')throw Error('素材库名称无效');
      const alias=name.trim();
      const root=await attachDirectory(owner,choice,alias&&alias!==path.basename(location)?folderName(alias):'');
      if(root&&choice.session.selected===choice)delete choice.session.selected;
      return root;
    }
    if(typeof name!=='string'||!name.trim())throw Error('请填写素材库名称');
    const dir=path.join(absolute(location),folderName(name));
    await verifyRoot(dir);
    const root=await createManagedRoot(location,name);
    const before=snapshot();
    try {
      await verifyPhysical(root.path);
      if(owner.isDestroyed())throw Error('窗口已关闭');
      replaceRoot(null,root);
      persist(before);
    } catch (error) {
      // Non-recursive removal only. Concurrently added files must survive.
      await fs.rmdir(root.path).catch(()=>{});
      throw error;
    }
    await index();
    return root;
  }
  async function ensureLibrary(owner) {
    const current=cfg.roots.find(active);
    if(current)return current;
    async function chooseDestination(error) {
      const chosen=await chooseLibraryBase(owner);
      if(!chosen||owner.isDestroyed())return null;
      if(chosen===base)throw error;
      const selected=await createLibrary(owner,'',chosen);
      if(selected&&!cfg.roots.some(r=>canManage(r,selected.path)))throw Error('所选目录只读，请选择可写的素材库');
      return selected;
    }
    if(!base||cfg.roots.some(r=>inside(r.path,base)))return chooseDestination(Error('请选择其他素材库文件夹'));
    for(let n=1;;n++){
      const name='我的素材库'+(n===1?'':' ('+n+')');
      if(cfg.roots.some(r=>overlap(r.path,path.join(base,name))))continue;
      try {return await createLibrary(owner,name);}
      catch (error) {
        if(error.code==='EEXIST')continue;
        if(['EACCES','EPERM','ENOSPC','EROFS','ENOENT'].includes(error.code))return chooseDestination(error);
        throw error;
      }
    }
  }
  async function openLibrary(owner) {
    const choice=await pickDirectory(owner,{title:'选择已有文件夹作为素材库',
      properties:['openDirectory'],buttonLabel:'作为素材库打开'});
    return choice?attachDirectory(owner,choice,''):null;
  }
  async function attachDirectory(owner,choice,alias) {
    const {dir,real,stat,session}=choice;
    async function verifySelection(){
      if(!sameObject(stat,await statIfPresent(dir))||!same(real,await physical(dir)))throw changed();
      if(owner.isDestroyed()||choices.get(owner)!==session)throw changed();
    }
    await verifySelection();
    const existing=cfg.roots.find(r=>same(r.path,dir)||same(r.path,real));
    // When the picker points into a registered library, reveal the actual
    // subfolder rather than making a duplicate root or nesting an empty one.
    if(!existing){
      let parent=cfg.roots.filter(r=>r.enabled&&inside(r.path,dir)).sort((a,b)=>b.path.length-a.path.length)[0];
      if(parent){
        const base=await physical(parent.path);
        if(!inside(base,real))throw changed();
        const selected=path.join(parent.path,path.relative(base,real));
        await verifySelection();
        if(!canManage(parent,selected)&&!parent.showAllFiles&&!parent.showFilesIn?.includes(selected)){
          // A picker selection permits viewing other file types at that
          // location, without granting edits to any original files.
          const before=snapshot();
          const updated={...parent,showFilesIn:[...(parent.showFilesIn||[]),selected]};
          replaceRoot(parent,updated);
          persist(before);
          parent=updated;
        }
        if(openView)await openView(parent,selected);
        else await index(parent.path);
        return {path:selected,name:path.basename(selected),root:parent.path,parent:path.dirname(selected)};
      }
    }
    await verifyRoot(dir,existing);
    await verifyPhysical(dir,existing);
    await verifySelection();
    const show=async root=>{
      if(openView)await openView(root);
      else await index(existing&&(existing.enabled||!existing.managed)?root.path:null);
      return root;
    };
    if(existing&&!existing.managed){
      // Only the explicit folder picker plus confirmation may make a legacy
      // reference writable. An upgrade, rescan or state edit cannot do this.
      const answer=await dialog.showMessageBox(owner,{type:'question',title:'使用已有文件夹',
        message:'如何打开旧库「'+existing.name+'」？',
        detail:dir+'\n\n「在原位置管理」允许导入、改名和删除，操作会影响原件。「仅查看」会显示全部文件，并禁止改名或删除旧库原件。',
        buttons:['取消','在原位置管理','仅查看'],defaultId:0,cancelId:0,noLink:true});
      if(![1,2].includes(answer.response)||owner.isDestroyed())return null;
      await verifySelection();
      const root=answer.response===2?{...existing,enabled:true,showAllFiles:true}:
        {...existing,managed:true,enabled:true,attached:true};
      if(alias)root.name=alias;
      delete root.showFilesIn;
      if(root.managed){delete root.managedSubfolders;delete root.showAllFiles;}
      const before=snapshot();
      replaceRoot(existing,root);
      persist(before);
      return show(root);
    }
    const name=existing&&!existing.attached?existing.name:alias||existing?.name||path.basename(dir);
    if(existing?.enabled&&existing.name===name)return show(existing);
    const root=existing?{...existing,name,enabled:true}:
      {path:dir,name,enabled:true,managed:true,attached:true};
    const before=snapshot();
    replaceRoot(existing,root);
    persist(before);
    return show(root);
  }
  // On legacy folders the sole extra operation is an exclusive mkdir. It
  // cannot adopt or change anything that was already in the folder.
  async function target(dir,allowAlias=false,createChild=false) {
    if(absolute(dir)!==dir)throw changed();
    const root=cfg.roots.find(r=>isRoot(r,dir)) || cfg.roots.filter(r=>r.enabled!==false&&inside(r.path,dir))
      .sort((a,b)=>b.path.length-a.path.length)[0];
    if(!root)throw Error('请选择已启用的素材库或子库');
    const atRoot=isRoot(root,dir);
    if(atRoot&&allowAlias&&(root.attached||!root.managed))return {root,atRoot,alias:true,parent:''};
    if(root.enabled===false||(!createChild&&!canManage(root,dir)))throw Error('素材库已停用或只读，请先启用可写的素材库');
    await checkDir(dir,{createChild});
    const real=await physical(dir);
    allowedLocation(real,profile);
    if(!inside(await fs.realpath(root.path),real))throw changed();
    const stat=await fs.lstat(dir,{bigint:true});
    if(!stat.isDirectory()||stat.isSymbolicLink())throw changed();
    return {root,atRoot,parent:atRoot?'':path.dirname(dir),stat};
  }
  async function createSubLibrary(owner,dir,name) {
    folderName(name);
    const {root}=await target(dir,false,true);
    if(owner.isDestroyed())throw Error('窗口已关闭');
    const sub=await createManagedRoot(dir,name,false);
    if(!canManage(root,dir)){
      const before=snapshot();
      try {
        const branches=[...(root.managedSubfolders||[]).filter(p=>!inside(sub.path,p)),sub.path];
        replaceRoot(root,{...root,managedSubfolders:branches});
        persist(before);
      } catch(error) {
        // Do not remove a directory that has already received files.
        await fs.rmdir(sub.path).catch(()=>{});
        throw error;
      }
    }
    await index(root.path);
    return {path:sub.path,root:root.path,name,parent:dir};
  }
  async function renameLibrary(owner,dir,name) {
    folderName(name);
    const {root,atRoot,alias,parent,stat}=await target(dir,true);
    const next=alias?dir:path.join(path.dirname(dir),name);
    const change={oldPath:dir,path:next,name,parent,root:atRoot?next:root.path};
    if(!alias&&dir!==next){
      if(atRoot)await verifyRoot(next,root);
      const other=await statIfPresent(next);
      if(other&&(!sameObject(stat,other)||!same(dir,next)))throw Error('该位置已有同名文件或文件夹');
      if(owner.isDestroyed()||!sameObject(stat,(await target(dir)).stat))throw changed();
      try{await fs.rename(dir,next);}
      catch(e){throw Error('无法重命名，'+failure(e));}
    }
    const before=snapshot();
    if(atRoot)replaceRoot(root,{...root,name,path:next});
    else if(dir!==next)rebaseBranch(root,dir,next);
    if(dir!==next)for(const k of ['stars','recent'])if(Array.isArray(cfg[k]))cfg[k]=updatePaths(cfg[k],dir,next);
    try {persist(before);}
    catch(error){
      if(dir!==next){
        try{
          if(!sameObject(stat,await statIfPresent(next))||(!same(dir,next)&&await statIfPresent(dir)))throw changed();
          await fs.rename(next,dir);
        }catch{throw Error('保存配置失败，文件夹已改名为 '+next+'。请重新打开该目录。');}
      }
      throw error;
    }
    await index(atRoot?null:root.path,change);
    return change;
  }
  async function deleteLibrary(owner,dir) {
    const {root,atRoot,parent,alias,stat}=await target(dir,true);
    const cancelled={deleted:false};
    if(owner.isDestroyed())return cancelled;
    const answer=await dialog.showMessageBox(owner,{type:'warning',defaultId:0,cancelId:0,noLink:true,
      title:alias?'移除素材库记录':'删除'+(atRoot?'素材库':'子库'),
      message:alias?'移除「'+root.name+'」的素材库记录？':'将「'+(atRoot?root.name:path.basename(dir))+'」和其中的全部文件、子库移到'+bin+'？',
      detail:dir+'\n\n'+(alias?'只从至极列表中移除，磁盘上的文件夹和文件都会保留。':
        '该文件夹中的所有内容都会一起移走，包括未显示的文件。使用这些文件的项目可能需要重新链接。'),
      buttons:['取消',alias?'移除记录':'移到'+bin]});
    if(answer.response!==1||owner.isDestroyed())return cancelled;
    if(!alias&&await isShared?.(dir))
      throw Error('共享盘无法保证文件夹可从'+bin+'恢复，已取消删除。');
    const current=await target(dir,true);
    if(current.root!==root||current.alias!==alias||(!alias&&!sameObject(stat,current.stat)))throw changed();
    if(!alias){
      if(owner.isDestroyed())return cancelled;
      try{await recycle(dir);}
      catch{throw Error('无法将文件夹移到'+bin+'。请检查文件占用和磁盘权限，至极不会永久删除文件夹。');}
    }
    const before=snapshot();
    if(atRoot)replaceRoot(root,null);
    else rebaseBranch(root,dir,null);
    if(!alias)for(const k of ['stars','recent'])if(Array.isArray(cfg[k]))cfg[k]=updatePaths(cfg[k],dir,null);
    const result={deleted:true,detached:!!alias,path:dir,oldPath:dir,parent};
    if(alias)persist(before);
    else{
      try{commit();}
      catch{notice('文件夹已移到'+bin+'，配置保存失败。请检查用户目录的写入权限。');}
    }
    await index(atRoot?null:root.path,result);
    return result;
  }
  return {chooseLibraryBase,createLibrary,ensureLibrary,openLibrary,createSubLibrary,renameLibrary,deleteLibrary};
}
module.exports={createLibraryFolders,updatePaths};
