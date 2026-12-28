'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {defaultBase, importInto, canManage} = require('./managed-library.cjs');
const {createLibraryFolders} = require('./library-folders.cjs');
const {decodeDrop} = require('./chat-drop.cjs');

const empty = () => ({imported:[],errors:[],folders:0,topFolders:[],skipped:0});
function storageBase(helper) {
  let drives = [];
  if (process.platform === 'win32' && fs.existsSync(helper)) {
    try {
      drives = execFileSync(helper,['--fixed-drives'],{encoding:'utf8',windowsHide:true,timeout:3000})
        .trim().split(/\r?\n/);
    } catch { /* The user can still select an existing folder directly. */ }
  }
  return defaultBase({drives});
}

// Each window can grant access only through a native folder picker or a drop.
// The renderer receives a short-lived handle, never a reusable list of source paths.
function createLibraryActions(options) {
  const {cfg,dialog,refresh,checkDir,readClipboard} = options;
  const choices = new WeakMap(), batches = new Map(), jobs = new Map();
  let editing=false, filesBusy=0, creatingDefault;
  const validTarget = dir => cfg.roots.find(r => canManage(r,dir));
  function discard(owner,tokens) {
    const batch = batches.get(owner);
    if (!batch || (tokens && !tokens.includes(batch.id))) return;
    clearTimeout(batch.expiry);
    batches.delete(owner);
  }
  function release(owner) {
    discard(owner);
    choices.delete(owner);
    jobs.get(owner)?.abort();
  }
  function attach(owner) {
    owner.once('closed',()=>release(owner));
    owner.webContents.on('render-process-gone',()=>release(owner));
    owner.webContents.on('did-start-loading',()=>release(owner));
  }
  const folders=createLibraryFolders({...options,choices});
  // Files may be imported in different windows at the same time. A directory
  // rename or removal must not race those writes or another window's dialog.
  async function edit(fn,args) {
    if(editing||filesBusy||jobs.size)throw Error('正在导入或修改素材库，请稍后再试');
    editing=true;
    try{return await fn(...args);}
    finally{editing=false;}
  }
  async function changeFile(fn) {
    if(editing)throw Error('正在修改素材库，请稍后再试');
    filesBusy++;
    try{return await fn();}
    finally{filesBusy--;}
  }
  async function drop(owner,payload) {
    if(editing)throw Error('正在修改素材库，请稍后再试');
    if (jobs.has(owner)) throw Error('正在导入，请等本次导入结束');
    const controller = new AbortController();
    jobs.set(owner,controller);
    try {
      const {sources,errors} = await decodeDrop(payload,{signal:controller.signal});
      if (owner.isDestroyed() || controller.signal.aborted) return {pending:[],errors:[]};
      if (!sources.length) return {pending:[],errors};
      discard(owner);
      const id = randomUUID();
      const expiry = setTimeout(()=>discard(owner,[id]),10*60*1000);
      expiry.unref();
      batches.set(owner,{id,sources,expiry});
      return {pending:[id],errors,count:sources.length};
    } finally { jobs.delete(owner); }
  }
  async function run(owner,dir,getSources) {
    if(editing)throw Error('正在修改素材库，请稍后再试');
    if (jobs.has(owner)) throw Error('此窗口已有导入任务，请稍后再试');
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw Error('请选择导入目标');
    const root = validTarget(dir);
    if (!root) throw Error('请选择已启用的可写素材库。旧版目录不支持直接导入，可先新建子库。');
    const controller = new AbortController();
    jobs.set(owner,controller);
    try {
      await checkDir(dir);
      const sources = await getSources();
      if (!sources.length || controller.signal.aborted) return {...empty(),cancelled:true};
      if (validTarget(dir)?.path !== root.path) throw Error('目标素材库已停用或移除');
      await checkDir(dir);
      const result = await importInto(dir,sources,{
        signal:controller.signal,
        onProgress:stats=>{if(!owner.isDestroyed())owner.webContents.send('import-progress',stats)}
      });
      if (result.imported.length || result.folders) {
        try { await refresh(root.path); }
        catch { result.errors.push('文件已复制，刷新列表失败。请按 F5 重新读取。'); }
      }
      return result;
    } finally { jobs.delete(owner); }
  }
  async function importLibrary(owner,dir,list,mode='files') {
    return run(owner,dir,async()=>{
      if (mode==='drop') {
        const batch = batches.get(owner);
        if (!batch || !Array.isArray(list) || list.length!==1 || list[0]!==batch.id)
          throw Error('拖入的内容已失效，请重新拖入');
        discard(owner);
        return batch.sources;
      }
      if (mode==='legacy') {
        if (!Array.isArray(list) || list.length!==1 || !cfg.roots.some(r=>r.managed!==true && r.path===list[0]))
          throw Error('旧版素材库已移除，请重新选择来源');
        return list;
      }
      if (list?.length || !['folder','files'].includes(mode)) throw Error('请使用文件选择器或直接拖入素材');
      const folder = mode==='folder';
      const result = await dialog.showOpenDialog(owner,{
        title:folder?'导入文件夹及全部子目录':'导入文件',
        properties:[folder?'openDirectory':'openFile','multiSelections'],
        ...(folder?{}:{filters:[{name:'所有文件',extensions:['*']}]})
      });
      return result.canceled?[]:result.filePaths;
    });
  }
  function register(bind) {
    bind('chooseLibraryBase',folders.chooseLibraryBase);
    for(const name of ['createLibrary','openLibrary','createSubLibrary','renameLibrary','deleteLibrary'])
      bind(name,(...args)=>edit(folders[name],args));
    bind('ensureLibrary',owner=>{
      if(!creatingDefault)creatingDefault=edit(folders.ensureLibrary,[owner]).finally(()=>{creatingDefault=null;});
      return creatingDefault;
    });
    bind('drop',drop);
    bind('import',importLibrary);
    bind('paste',(owner,dir)=>run(owner,dir,()=>readClipboard(owner,dir)));
    bind('cancelImport',owner=>{const job=jobs.get(owner);job?.abort();return !!job});
  }
  return {register,attach,discard,release,changeFile,get busy(){return editing||!!filesBusy||jobs.size>0}};
}
module.exports = {createLibraryActions,storageBase};
