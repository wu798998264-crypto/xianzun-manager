'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { ALL_EXTENSIONS, extOf, classify } = require('./formats.cjs');
// Reserved only for incomplete imports. Keep users' ordinary .part files visible.
const { isImportTemp, canManage } = require('./managed-library.cjs');
const order = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
const msg = error => error.code === 'ENOENT' ? '文件或目录不存在'
  : error.code === 'EACCES' || error.code === 'EPERM' ? '没有访问权限或文件正在使用'
  : error.code === 'EEXIST' ? '已存在同名文件' : error.message;

async function mapLimit(rows, count, fn) {
  let next = 0;
  const out = new Array(rows.length);
  await Promise.all(Array.from({ length: Math.min(count, rows.length) }, async () => {
    while (next < rows.length) {
      const index = next++;
      out[index] = await fn(rows[index]);
    }
  }));
  return out;
}

async function inspect(file, directory = false) {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile())) {
    throw new Error(directory ? '请选择实际文件夹，不能使用链接' : '需要普通文件，不能使用链接');
  }
  return stat;
}

async function fileExists(file) {
  try { await fs.lstat(file); return true; }
  catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}

function validateName(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('名称不能为空');
  if (value.length > 100) throw new Error('名称不能超过 100 个字符');
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(value) || /[. ]$/.test(value) || value.trim() !== value) {
    throw new Error('请输入有效的文件名，勿包含路径、特殊符号或结尾的点');
  }
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\.|$)/i.test(value)) {
    throw new Error('名称为系统保留字');
  }
}

// Reserve a new name without replacing an existing file, even if another
// process creates it between validation and the operation.
async function moveExclusive(from, to) {
  try {
    await fs.link(from, to);
  } catch (e) {
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EINVAL', 'EMLINK'].includes(e.code)) throw e;
    await fs.copyFile(from, to, constants.COPYFILE_EXCL);
  }
  try {
    await fs.unlink(from);
  } catch (err) {
    await fs.unlink(to).catch(() => {});
    throw err;
  }
}

async function renameGroup(pairs) {
  const undo = [];
  async function change(from, to) {
    await moveExclusive(from, to);
    undo.push([to, from]);
  }
  for (const [from, to] of pairs) {
    await inspect(from);
    if (key(from) !== key(to) && await fileExists(to)) {
      throw new Error('已存在同名文件 ' + path.basename(to));
    }
  }
  try {
    for (const [from, to] of pairs) {
      if (from === to) continue;
      if (key(from) === key(to)) {
        const temp = path.join(path.dirname(from), '.' + randomUUID() + '.renaming');
        await change(from, temp);
        await change(temp, to);
      } else {
        await change(from, to);
      }
    }
  } catch (error) {
    const failed = [];
    for (const [from, to] of undo.reverse()) {
      try { await moveExclusive(from, to); }
      catch { failed.push(from); }
    }
    if (failed.length) throw new Error(msg(error) + '。未能恢复的文件位于 ' + failed.join('、'));
    throw new Error(msg(error));
  }
}

function makeItems(files) {
  // Every supported image and video is its own visible item in 1.1.0.
  // There is intentionally no same-stem association or hidden preview row.
  for (const row of files) {
    if (row.type === 'audio' || row.type === 'file') {
      row.preview = '';
      row.previewSize = 0;
      row.previewExt = '';
    } else {
      row.preview = row.path;
      row.previewSize = row.size;
      row.previewExt = row.ext;
    }
  }
  return files;
}

function createLibrary(userDataDir) {
  // Only the current scan is retained. No database or sidecar files are written.
  let index = new Map();
  let pending = Promise.resolve();
  const serial = fn => (...args) => {
    const work = pending.then(() => fn(...args));
    pending = work.catch(() => {});
    return work;
  };

  async function scan(roots = [], { signal, shallow = false } = {}) {
    const items = [], folders = [], errors = [];
    const queue = [], visited = new Set(), realRoots = new Set(), sources = new Map();
    for (const source of roots) {
      signal?.throwIfAborted();
      if (!source || [false, 0, '0', 'false'].includes(source.enabled)) continue;
      const raw = typeof source === 'string' ? source : source.path;
      if (typeof raw !== 'string' || !raw.trim() || /^(?:https?:\/\/|www\.)/i.test(raw)) continue;
      if (!path.isAbsolute(raw)) { errors.push(raw + '：请选择绝对目录路径'); continue; }
      const root = path.resolve(raw);
      if (visited.has(key(root))) continue;
      try {
        await inspect(root, true);
        const real = key(await fs.realpath(root));
        if (realRoots.has(real)) continue;
        realRoots.add(real);
        sources.set(root, typeof source === 'string' ? {path:root} : source);
        visited.add(key(root));
        queue.push({ path: root, root, parent: '', name: source.name || path.basename(root) || root });
      } catch (e) { errors.push(root + '：' + msg(e)); }
    }
    // Process a bounded number of directories and file metadata requests at once.
    async function readDir(folder) {
      const { path: dir, root } = folder;
      try {
        if (folder.parent) await inspect(dir, true);
        const entries = await fs.readdir(dir, { withFileTypes: true });
        entries.sort((a, b) => order.compare(a.name, b.name));
        const children = [], media = [], source = sources.get(root);
        const allFiles = source.showAllFiles === true || source.showFilesIn?.includes(dir) || canManage(source,dir);
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue;
          if (entry.isDirectory()) {
            if (/^(?:\$RECYCLE\.BIN|System Volume Information|\.git)$/i.test(entry.name)) continue;
            children.push({ path: path.join(dir, entry.name), root, parent: dir, name: entry.name });
          } else if (entry.isFile() && (allFiles || (!entry.name.startsWith('._') && ALL_EXTENSIONS.has(extOf(entry.name))))) {
            if (!isImportTemp(entry.name)) media.push(entry.name);
          }
        }
        const rows = await mapLimit(media, 12, async name => {
          signal?.throwIfAborted();
          const file = path.join(dir, name), ext = extOf(name);
          try {
            const stat = await inspect(file);
            return { path: file, name, ext, dir, root, size: stat.size, mtime: stat.mtimeMs,
              ctime: stat.birthtimeMs || stat.ctimeMs, type: classify(ext) === 'image' ? 'asset' : classify(ext) || 'file' };
          } catch (e) {
            if (e.code !== 'ENOENT') errors.push(file + '：' + msg(e));
            return null;
          }
        });
        return { folder, children, rows: makeItems(rows.filter(Boolean)) };
      } catch (e) { errors.push(dir + '：' + msg(e)); return null; }
    }
    let head = 0;
    while (head < queue.length) {
      signal?.throwIfAborted();
      const dirs = queue.slice(head, head + 5);
      head += dirs.length;
      for (const result of await Promise.all(dirs.map(readDir))) {
        if (!result) continue;
        folders.push(result.folder);
        for (const child of result.children) {
          const id = key(child.path);
          if (!visited.has(id)) { visited.add(id); (shallow ? folders : queue).push(child); }
        }
        for (const row of result.rows) items.push(row);
      }
    }
    signal?.throwIfAborted();
    adopt(items);
    return { items, folders, errors };
  }

  function adopt(items) {
    const current = new Map();
    for (const row of items) current.set(key(row.path), row);
    index = current;
  }

  async function rename(item, newName, includePreview = true) {
    validateName(newName);
    const row = index.get(key(item?.path || ''));
    if (!row) throw new Error('素材未在当前素材库中，请刷新后重试');
    const dir = path.dirname(row.path);
    // Recheck every directory component below the selected root before writing.
    for (let current = dir; ; current = path.dirname(current)) {
      await inspect(current, true);
      if (key(current) === key(row.root)) break;
      if (current === path.dirname(current)) throw new Error('素材目录不在当前素材库中');
    }
    const next = path.join(dir, newName + path.extname(row.path));
    // Rename only the selected file. The third argument remains for callers
    // from older versions but no longer renames same-stem files.
    await renameGroup([[row.path, next]]);
    const preview = row.preview === row.path ? next : '';
    index.delete(key(row.path));
    index.set(key(next), { root: row.root, path: next, preview });
    return { path: next, preview };
  }

  async function importFiles(files, dest) {
    const imported = [], errors = [];
    if (!Array.isArray(files)) return { imported, errors: ['请选择素材文件'] };
    if (typeof dest !== 'string' || !path.isAbsolute(dest)) return { imported, errors: ['请选择目标文件夹'] };
    dest = path.resolve(dest);
    const occupied = new Set();
    try {
      await inspect(dest, true);
      for (const name of await fs.readdir(dest)) occupied.add(key(name));
    } catch (e) { return { imported, errors: [dest + '：' + msg(e)] }; }
    const selected = [], visited = new Set();
    for (const input of files) {
      if (typeof input !== 'string' || !path.isAbsolute(input)) { errors.push('请选择本地素材文件'); continue; }
      const file = path.resolve(input);
      if (visited.has(key(file))) continue;
      visited.add(key(file));
      if (!ALL_EXTENSIONS.has(extOf(file))) { errors.push(path.basename(file) + '：不支持该格式'); continue; }
      try {
        await inspect(file);
        if (key(path.dirname(file)) === key(dest)) { errors.push(path.basename(file) + '：文件已在目标目录'); continue; }
        selected.push(file);
      } catch (e) { errors.push(file + '：' + msg(e)); }
    }
    for (const file of selected) {
      let suffix = 1, name = path.basename(file), candidate;
      do {
        const ext = path.extname(name);
        const stem = ext ? name.slice(0, -ext.length) : name;
        candidate = stem + (suffix === 1 ? '' : ' (' + suffix + ')') + ext;
        suffix++;
      } while (occupied.has(key(candidate)));
      const output = path.join(dest, candidate);
      let copied = false;
      try {
        await inspect(file);
        await fs.copyFile(file, output, constants.COPYFILE_EXCL);
        copied = true;
        imported.push(output);
        occupied.add(key(candidate));
      } catch (e) {
        errors.push(path.basename(file) + '：' + msg(e));
        if (copied) await fs.unlink(output).catch(() => {});
      }
    }
    return { imported, errors };
  }

  return { scan: serial(scan), adopt, rename: serial(rename), importFiles: serial(importFiles) };
}

module.exports = { createLibrary };

