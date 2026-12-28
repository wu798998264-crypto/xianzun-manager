'use strict';

const fs = require('node:fs/promises');
const {constants, createReadStream} = require('node:fs');
const {pipeline} = require('node:stream/promises');
const {randomUUID} = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const windows = process.platform === 'win32';
const key = p => windows ? p.toLowerCase() : p;
const systemFolder = /^(?:\$RECYCLE\.BIN|System Volume Information|\.git|\.Trashes|\.Spotlight-V100)$/i;
const partialName = /^\.zhichuang-import-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.part$/i;
const linkUnavailable = new Set(['EPERM','EACCES','ENOTSUP','EOPNOTSUPP','EXDEV','ENOSYS','EINVAL','EMLINK']);

function defaultBase({executable = process.execPath, platform = process.platform,
  home = os.homedir(), drives = []} = {}) {
  if (platform !== 'win32') return home ? path.posix.join(home,'Pictures','至极管理器','素材库') : '';
  const win = path.win32;
  if (/^[d-z]:[\\/]/i.test(executable)) {
    // Keep managed data next to the installation, outside the uninstaller's tree.
    const appDir = win.dirname(win.resolve(executable));
    if (appDir !== win.parse(appDir).root) {
      const name = win.basename(appDir) === '至极管理器数据' ? '至极素材数据' : '至极管理器数据';
      return win.join(win.dirname(appDir),name,'素材库');
    }
  }
  const drive = drives.filter(d => /^[d-z]:[\\/]?$/i.test(d)).map(d => d[0].toUpperCase()).sort()[0];
  return drive ? win.join(drive+':\\','软件','至极管理器','素材库') : '';
}

function component(name, max = 255) {
  if (typeof name !== 'string' || !name || name.trim() !== name || name.length > max ||
      /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) ||
      /^(?:con|aux|prn|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$) *(?:\.|$)/i.test(name)) {
    throw Error('名称无效，请去掉路径、特殊符号、首尾空格或系统保留名称');
  }
  return name;
}

function absolute(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0') ||
      (windows && (!/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/?\.][^\\/]*[\\/][^\\/]+)/i.test(value) ||
        value.slice(2).includes(':')))) throw Error('请选择有效的完整本地路径');
  return path.resolve(value);
}

function failure(e) {
  return ({ENOENT:'文件或目录不存在',EACCES:'没有访问权限',EPERM:'没有权限或文件正在使用',
    ENOSPC:'磁盘空间不足',ENAMETOOLONG:'文件路径过长',EROFS:'目标磁盘为只读',
    EEXIST:'已存在同名文件或文件夹',ENOTDIR:'路径中的项目不是文件夹'})[e.code] || e.message;
}

// Check each parent before descending. Recursive mkdir on its own could write
// through a junction to a volume other than the one chosen by the user.
async function directory(value, create = false) {
  const dir = absolute(value), root = path.parse(dir).root;
  let current = root;
  for (const part of dir.slice(root.length).split(path.sep).filter(Boolean)) {
    if (windows) component(part);
    current = path.join(current,part);
    let stat;
    try { stat = await fs.lstat(current); }
    catch (e) {
      if (!create || e.code !== 'ENOENT') throw e;
      try { await fs.mkdir(current); } catch (err) { if (err.code !== 'EEXIST') throw err; }
      stat = await fs.lstat(current);
    }
    // macOS provides these system-owned root aliases for temporary/user data.
    if (process.platform === 'darwin' && ['/tmp','/var'].includes(current) && stat.isSymbolicLink()) continue;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('请选择真实文件夹，不能使用目录链接或联接');
  }
  return dir;
}

function folderName(name) {
  component(name,100);
  if (systemFolder.test(name)) throw Error('请勿使用系统目录名称');
  return name;
}

async function createManagedRoot(base, name, createParents = true) {
  folderName(name);
  try {
    const folder = path.join(await directory(base,createParents),name);
    // The final mkdir must fail on collision. Never adopt an existing directory.
    await fs.mkdir(folder);
    return {path:folder,name,enabled:true,managed:true};
  } catch (e) {
    const reason = e.code === 'EEXIST' ? '该位置已有同名文件夹或文件，请换一个素材库名称' : '无法新建素材库，'+failure(e);
    throw Object.assign(Error(reason),{code:e.code});
  }
}

function inside(parent, child) {
  const rel = path.relative(key(parent),key(child));
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+path.sep);
}

// A newly created branch in a legacy library belongs to the app. Its
// ancestors, siblings and the original library keep their previous rights.
function canManage(root, dir) {
  if (!root || root.enabled === false || !inside(root.path,dir)) return false;
  return root.managed === true || (Array.isArray(root.managedSubfolders) &&
    root.managedSubfolders.some(p => typeof p === 'string' && path.isAbsolute(p) &&
      inside(root.path,p) && !inside(p,root.path) && inside(p,dir)));
}

async function unique(dir, name, folder, write, signal) {
  const ext = folder ? '' : path.extname(name), stem = name.slice(0,name.length-ext.length);
  for (let n=1;;n++) {
    signal?.throwIfAborted();
    const suffix = n === 1 ? '' : ' ('+n+')';
    const max = 255-ext.length-suffix.length;
    if (max < 1) throw Error('文件名过长');
    const candidate = path.join(dir,stem.slice(0,max)+suffix+ext);
    try { await write(candidate); return candidate; }
    catch (e) {
      if (e.code !== 'EEXIST' && e.code !== 'EISDIR' &&
          !(e.code === 'EPERM' && await fs.lstat(candidate).then(()=>true,()=>false))) throw e;
    }
  }
}

async function importInto(dest, sources, {onProgress,signal} = {}) {
  const result = {imported:[],errors:[],folders:0,topFolders:[],skipped:0};
  let bytes = 0, last = -Infinity, current = '';
  function report(force = false) {
    if (!onProgress || (!force && Date.now()-last < 120)) return;
    last = Date.now();
    onProgress({files:result.imported.length,folders:result.folders,bytes,current});
  }
  function issue(name, e) {
    result.skipped++;
    result.errors.push((name ? name+'：' : '')+failure(e));
  }
  async function writeFile(file, dir, name, size, data, expected) {
    if (!data && size < 8*1024*1024) {
      return unique(dir,name,false,target=>fs.copyFile(file,target,constants.COPYFILE_EXCL),signal);
    }
    // Never stream a partial video into the visible library. The staging file
    // is on the target volume so link() can commit it without overwriting or
    // copying the data again. Other volumes can use an exclusive file copy.
    const partial = path.join(dir,'.zhichuang-import-'+randomUUID()+'.part');
    const out = await fs.open(partial,'wx');
    const start = bytes;
    let original;
    async function ownPartial() {
      const stat = await fs.lstat(partial,{bigint:true});
      return original && stat.isFile() && stat.ino===original.ino && stat.dev===original.dev ? stat : null;
    }
    try {
      original = await out.stat({bigint:true});
      if (data) await out.writeFile(data,{signal});
      else {
        const stream = createReadStream(file,{highWaterMark:1024*1024});
        stream.on('data',chunk=>{bytes+=chunk.length;report();});
        await pipeline(stream,out.createWriteStream(),{signal});
      }
      await out.close();
      signal?.throwIfAborted();
      const staged = await ownPartial();
      if (!staged || key(await fs.realpath(dir)) !== key(expected)) throw Error('目标目录已变化，请重新选择');
      if (Number(staged.size)!==size) throw Error('源文件大小已变化，请重新导入');
      return await unique(dir,name,false,async target=>{
        try { await fs.link(partial,target); }
        catch (e) {
          if (!linkUnavailable.has(e.code)) throw e;
          signal?.throwIfAborted();
          await fs.copyFile(partial,target,constants.COPYFILE_EXCL);
        }
      },signal);
    } finally {
      bytes = start;
      await out.close().catch(()=>{});
      if (await ownPartial().catch(()=>null)) await fs.unlink(partial).catch(()=>{});
    }
  }

  try {
    signal?.throwIfAborted();
    dest = await directory(dest);
    const anchor = await fs.realpath(dest);
    if (!Array.isArray(sources)) throw Error('请选择文件或文件夹');
    const seen = new Set();
    const queue = sources.map(source=>({source,to:dest}));
    for (let i=0;i<queue.length;i++) {
      signal?.throwIfAborted();
      const {source,to,parent} = queue[i];
      queue[i] = null;
      current = typeof source === 'string' ? source : String(source?.name || '');
      report();
      try {
        // Revalidate the actual destination before each write, including
        // subdirectories created earlier in this batch.
        const expected = path.join(anchor,path.relative(dest,to));
        if (key(await fs.realpath(to)) !== key(expected) || (await fs.lstat(to)).isSymbolicLink()) {
          throw Error('目标目录已变化，请重新选择');
        }
        let name, file, data, size;
        if (typeof source === 'string') {
          file = absolute(source);
          if (file === path.parse(file).root) throw Error('不能导入整个磁盘，请选择具体文件夹');
          name = path.basename(file);
          if (windows) component(name);
          if (!parent) await directory(path.dirname(file));
          const stat = await fs.lstat(file);
          if (stat.isSymbolicLink() || !(stat.isFile() || stat.isDirectory())) { result.skipped++; continue; }
          if (stat.isFile() && partialName.test(name)) { result.skipped++; continue; }
          const real = await fs.realpath(file);
          if (parent && key(path.dirname(real)) !== key(parent)) throw Error('来源目录已变化，请重新选择');
          if (inside(anchor,real) || (stat.isDirectory() && inside(real,anchor))) {
            throw Error('来源与目标目录重叠，请选择素材库外的文件或文件夹');
          }
          // Deduplicate selections only. An explicitly selected child must
          // still appear inside a second, complete copy of its parent tree.
          if (!parent) {
            if (seen.has(key(real))) { result.skipped++; continue; }
            seen.add(key(real));
          }
          if (stat.isDirectory()) {
            if (systemFolder.test(name) || windows && path.dirname(file)===path.parse(file).root &&
                /^(?:Windows|Program Files(?: \(x86\))?|ProgramData|Recovery|\$Windows\.~BT)$/i.test(name)) {
              result.skipped++; continue;
            }
            const entries = await fs.readdir(file,{withFileTypes:true});
            const out = await unique(to,name,true,p=>fs.mkdir(p),signal);
            result.folders++;
            if (!parent) result.topFolders.push(out);
            for (const child of entries) {
              if (child.isSymbolicLink() || (!child.isDirectory() && !child.isFile())) { result.skipped++; continue; }
              queue.push({source:path.join(file,child.name),to:out,parent:real});
            }
            continue;
          }
          size = stat.size;
        } else {
          name = component(source?.name);
          data = source?.bytes;
          if (!(data instanceof Uint8Array) || !data.length) throw Error('图片内容为空或无法读取');
          size = data.length;
        }
        const target = await writeFile(file,to,name,size,data,expected);
        result.imported.push(target);
        bytes += size;
      } catch (e) {
        if (signal?.aborted) throw e;
        issue(current,e);
      }
    }
  } catch (e) {
    if (signal?.aborted) result.cancelled = true;
    else issue('',e);
  }
  report(true);
  return result;
}

module.exports = {defaultBase,createManagedRoot,importInto,isImportTemp:name=>partialName.test(name),
  folderName,directory,failure,inside,absolute,canManage};
