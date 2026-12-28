'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);

// UNC addresses are unambiguous. A drive letter or /Volumes alone does not
// tell us whether the file is on a server, a local disk or a USB device.
async function onShare(file, helper, platform = process.platform, execute = run) {
  let target;
  if (platform === 'win32') {
    if (/^\\\\[^\\?.][^\\]*\\[^\\]+\\/.test(file)) return true;
    if (/^\\\\\?\\UNC\\[^\\]+\\[^\\]+\\/i.test(file)) return true;
    if (!/^[a-z]:\\/i.test(file)) return false;
    target = path.win32.parse(file).root;
  } else if (platform === 'darwin' && file.startsWith('/')) {
    target = file;
  } else return false;
  try {
    const { stdout } = await execute(helper, ['--network-volume', target],
      { windowsHide: true, timeout: 5000, maxBuffer: 128, encoding: 'utf8' });
    return stdout.trim() === 'remote';
  } catch { return false; }
}

const changed = () => Error('文件已变化或不再属于当前素材库。请刷新后重新选择。');
function readableError(err, fallback) {
  switch (err?.code) {
    case 'ENOENT': case 'ENOTDIR': return changed();
    case 'EBUSY': case 'ETXTBSY': return Error('文件正在使用，请关闭其他预览或编辑窗口后重试。');
    case 'EPERM': case 'EACCES': return Error('系统拒绝了操作，请检查文件是否只读、正在使用或缺少删除权限。');
    case 'EROFS': return Error('文件所在位置为只读，无法删除。');
    case 'ETIMEDOUT': case 'EIO': case 'ENETUNREACH': case 'ECONNRESET':
      return Error('无法确认文件状态，请检查网络并刷新素材库。');
    default: return Error(fallback);
  }
}

function createRemoval({ lookup, checkDir, confirm, recycle, isShared, prepare, finish, recycleOnly = () => false,
    mac = process.platform === 'darwin', io = fs }) {
  const pending = new Set();
  const bin = mac ? '废纸篓' : '回收站';
  const label = '移到' + bin;
  const warning = { type: 'warning', defaultId: 0, cancelId: 0, noLink: true };
  async function inspect(original, previous) {
    const { path: file, dir, root, size, mtime } = original;
    const relative = path.relative(root, file);
    if (!path.isAbsolute(file) || !path.isAbsolute(root) || path.dirname(file) !== dir ||
        !relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw changed();
    await checkDir(dir);
    const stat = await io.lstat(file, { bigint: true }).catch(e => { throw readableError(e, '无法核对文件，请刷新后重试。'); });
    const current = lookup(file);
    if (!current || current.path !== file || current.dir !== dir || current.root !== root ||
        current.size !== size || current.mtime !== mtime || stat.isSymbolicLink() || !stat.isFile() ||
        Number(stat.size) !== size || Math.abs(Number(stat.mtimeMs) - mtime) > 1) throw changed();
    // Check identity again after each asynchronous dialog. Another computer
    // can replace a file with a new one of the same name while we wait.
    if (previous && ['dev','ino','size','mtimeNs','birthtimeNs'].some(k => previous[k] !== stat[k])) throw changed();
    return stat;
  }
  return async function remove(owner, file) {
    if (typeof file !== 'string' || !file) throw changed();
    const item = lookup(file);
    if (!item || item.path !== file) throw changed();
    if (pending.has(file)) return false;
    pending.add(file);
    let prepared = false, result = 'cancelled';
    try {
      const first = await inspect(item);
      const ask = async options => {
        if (owner.isDestroyed()) return false;
        const choice = await confirm(owner, { ...warning, ...options });
        return choice.response === 1 && !owner.isDestroyed();
      };
      const legacy = recycleOnly(item);
      if (!await ask({ title: label, message: legacy ? '将旧库中的原文件' + label + '？' : '将以下文件' + label + '？',
        detail: legacy ? file + '\n\n这会移走磁盘上的原件，正在使用它的项目可能需要重新链接。' : file,
        buttons: ['取消',label] })) return false;
      if (legacy && await isShared(file)) throw Error('共享盘无法保证原文件能移到' + bin + '，已取消删除。');
      if (owner.isDestroyed()) return false;
      prepared = true;
      await prepare(file);
      await inspect(item, first);
      if (owner.isDestroyed()) return false;
      try {
        await recycle(file);
        result = 'recycled';
      } catch (error) {
        if (legacy || !await isShared(file)) throw readableError(error, '未能移到' + bin + '。请检查文件占用、权限和磁盘状态。');
        await inspect(item, first);
        if (!await ask({
          title: '共享盘无法回收',
          message: '要永久删除共享盘上的「' + path.basename(file) + '」吗？',
          detail: '这次未能移到' + bin + '。永久删除会影响所有共享用户，无法通过本机' + bin + '恢复。\n\n' + file,
          buttons: ['取消','永久删除此文件'],
        })) return false;
        // No "always allow" flag, no renderer-provided force switch and no
        // recursive deletion. Recheck both the mount and the single file.
        if (!await isShared(file)) throw changed();
        await inspect(item, first);
        if (owner.isDestroyed()) return false;
        try { await io.unlink(file); }
        catch (e) { throw readableError(e, '共享盘删除失败，请检查连接、文件占用和删除权限。'); }
        result = 'deleted';
      }
      return true;
    } finally {
      try { if (prepared) await finish(item, result); }
      finally { pending.delete(file); }
    }
  };
}

module.exports = { createRemoval, onShare, readableError };
