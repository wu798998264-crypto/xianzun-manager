'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { ALL_EXTENSIONS, extOf, classify } = require('./formats.cjs');
const { createLibrary } = require('./library.cjs');
const { isImportTemp, canManage } = require('./managed-library.cjs');

const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
const isNetwork = value => /^(?:\\\\|\/\/)/.test(value) || process.platform === 'darwin' && value.startsWith('/Volumes/');
const empty = () => ({ items: [], folders: [], errors: [] });
const abortError = () => Object.assign(Error('扫描已停止'), { name: 'AbortError' });
function childName(value) {
  const invalid = process.platform === 'darwin' ? /[\/\x00]/ : /[\\/:*?"<>|\x00-\x1f]|[. ]$/;
  if (!value || value === '.' || value === '..' || invalid.test(value))
    throw Error('无效的目录条目');
  return value;
}

// Names are single path components, never absolute paths from a subprocess.
// The root and the extension allowlist always come from the main process.
function decoder(source, result, changed) {
  const dirs = new Map(), allFiles = new Set(), root = source.path;
  let finished = false;
  return line => {
    if (line === null) {
      if (!finished) throw Error('目录扫描中断，请刷新重试');
      return;
    }
    if (finished) throw Error('收到多余的目录数据');
    if (line === 'Z') { finished = true; return; }
    const fields = line.split('\t');
    if (['d','e','f'].includes(fields[0])) {
      fields[0] = fields[0].toUpperCase();
      const i = fields[0] === 'F' ? 5 : 3;
      fields[i] = Buffer.from(fields[i], 'base64').toString('utf8');
    }
    const [tag, id, a, b, c, name] = fields;
    if (tag === 'D') {
      const parent = dirs.get(a);
      if (dirs.has(id) || !/^\d+$/.test(id) || (id === '0' ? a !== '-1' || b !== '' : !parent))
        throw Error('目录层级无效');
      const dir = parent ? path.join(parent, childName(b)) : root;
      dirs.set(id, dir);
      if (source.showAllFiles === true || source.showFilesIn?.includes(dir) || canManage(source,dir)) allFiles.add(id);
      result.folders.push({ path: dir, root, parent: parent || '', name: parent ? b : source.name || path.basename(root) || root });
    } else if (tag === 'F' && dirs.has(id)) {
      // Filter both Windows and macOS native listings before adding a card.
      if (isImportTemp(name)) return;
      const ext = extOf(childName(name)), type = classify(ext) || (allFiles.has(id) ? 'file' : null);
      // An old tree with writable branches needs '*' from the native helper.
      // Keep the original filters on the rest of the tree.
      if ((source.managedSubfolders?.length || source.showFilesIn?.length) &&
          !allFiles.has(id) && (!type || name.startsWith('._'))) return;
      if (!type || !Number.isSafeInteger(+a) || +a < 0 ||
          !Number.isFinite(+b) || !Number.isFinite(+c)) throw Error('素材信息无效');
      const dir = dirs.get(id), file = path.join(dir, name), preview = type === 'image' || type === 'video';
      result.items.push({ path: file, name, ext, dir, root, size: +a, mtime: +b, ctime: +c || +b,
        type: type === 'image' ? 'asset' : type, preview: preview ? file : '',
        previewSize: preview ? +a : 0, previewExt: preview ? ext : '' });
    } else if (tag === 'E') {
      const target = b ? path.join(dirs.get(id) || root, childName(b)) : dirs.get(id) || root;
      const msg = { 2:'目录不存在', 3:'目录不存在', 5:'没有访问权限', 53:'网络路径不可用', 67:'找不到网络共享', 267:'请使用实际文件夹，不能使用链接' }[a];
      result.errors.push(target + '：' + (msg || '无法读取目录（错误码 ' + Number(a) + '）'));
    } else throw Error('无法解析目录信息');
    changed();
  };
}

function readNative(helper, source, result, changed, signal, timeout = 60000) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const includeFiles = source.managed === true || source.showAllFiles === true ||
      source.managedSubfolders?.length || source.showFilesIn?.length;
    const child = spawn(helper, [source.path, includeFiles ? '*' : [...ALL_EXTENSIONS].join(',')], {
      windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'ignore']
    });
    const receive = decoder(source, result, changed);
    let carry = '', timer, done = false;
    const abort = () => finish(abortError());
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) {
        child.stdout.destroy();
        if (child.exitCode === null && !child.killed) child.kill();
        reject(error);
      } else resolve();
    }
    function heartbeat() {
      clearTimeout(timer);
      timer = setTimeout(() => finish(Error('目录长时间没有响应，可检查网络后刷新')), timeout);
    }
    signal?.addEventListener('abort', abort, { once: true });
    child.once('error', finish);
    child.stdout.on('error', finish);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (done) return;
      heartbeat();
      const rows = (carry + chunk).split(/\r?\n/);
      carry = rows.pop();
      try {
        if (carry.length > 4096) throw Error('目录条目过长');
        for (const line of rows) receive(line);
      } catch (error) { finish(error); }
    });
    child.once('close', code => {
      if (done) return;
      try {
        if (code !== 0 || carry) throw Error('扫描程序意外退出，请刷新重试');
        receive(null);
        finish();
      } catch (error) { finish(error); }
    });
    heartbeat();
  });
}

// Preserve the chosen root order. An explicitly selected subfolder owns its
// subtree, even when its parent is also enabled.
function combine(parts) {
  const result = empty(), roots = new Set();
  for (const part of parts) if (part.folders[0]) roots.add(key(part.folders[0].root));
  for (const part of parts) {
    const omitted = new Set();
    for (const row of part.folders) {
      if (row.parent && (omitted.has(row.parent) || roots.has(key(row.path)))) omitted.add(row.path);
      else result.folders.push(row);
    }
    for (const row of part.items) if (!omitted.has(row.dir)) result.items.push(row);
    for (const msg of part.errors) result.errors.push(msg);
  }
  return result;
}

function createScanEngine({ helper, read = readNative, timeout } = {}) {
  const native = helper && (read !== readNative || ['win32','darwin'].includes(process.platform) && fs.existsSync(helper));
  let cache = new Map();
  function retain(roots) {
    const kept = new Map();
    for (const r of roots) {
      if (r.enabled === false || typeof r.path !== 'string' || !path.isAbsolute(r.path)) continue;
      const id = key(path.resolve(r.path)), part = cache.get(id);
      if (!part) continue;
      if (part.folders.length) part.folders[0].name = r.name || path.basename(r.path) || r.path;
      kept.set(id, part);
    }
    cache = kept;
    return combine([...kept.values()]);
  }
  async function scan(roots, { signal, progress, preview, refresh } = {}) {
    const list = [], seen = new Set();
    for (const r of roots) {
      if (!r || r.enabled === false || typeof r.path !== 'string' || !path.isAbsolute(r.path)) continue;
      const p = path.resolve(r.path);
      if (seen.has(key(p))) continue;
      seen.add(key(p));
      list.push({ ...r, path: p });
    }
    const parts = list.map(() => empty());
    const started = Date.now();
    let next = 0, completed = 0, last = 0, shown = false;
    function report(force = false) {
      const now = Date.now();
      if (!force && now - last < 180) return;
      last = now;
      let items = 0, folders = 0;
      for (const part of parts) { items += part.items.length; folders += part.folders.length; }
      progress?.({ items, folders, completed, total: parts.length });
      if (preview && !shown && now - started >= 260 && items >= 60 && completed < parts.length) {
        shown = true;
        // One early, bounded snapshot for a cold start. No per-file IPC.
        let left = 240;
        const sample = parts.map(p => {
          const items = p.items.slice(0, left);
          left -= items.length;
          return { items, folders: p.folders.slice(), errors: [] };
        });
        preview(combine(sample));
      }
    }
    async function run() {
      while (next < list.length) {
        if (signal?.aborted) throw abortError();
        const i = next++, source = list[i], cached = cache.get(key(source.path));
        if (cached && refresh && !refresh.has(source.path) && !cached.errors.length) {
          parts[i] = cached;
        } else {
          try {
            if (native) await read(helper, source, parts[i], report, signal, timeout);
            else parts[i] = await createLibrary().scan([source], { signal });
          } catch (error) {
            if (signal?.aborted || error.name === 'AbortError') throw abortError();
            parts[i].errors.push(source.path + '：' + error.message);
          }
        }
        if (signal?.aborted) throw abortError();
        completed++;
        report();
      }
    }
    report(true);
    await Promise.all([run(), run()]);
    if (signal?.aborted) throw abortError();
    report(true);
    cache = new Map(list.map((r,i) => [key(r.path), parts[i]]));
    return combine(parts);
  }
  function forget(file) {
    // A nested library can also appear in a parent library's cached listing.
    // Drop the row in both before a settings change can reuse either listing.
    const id = key(file);
    for (const part of cache.values()) {
      const i = part.items.findIndex(row => row.path === file || key(row.path) === id);
      if (i >= 0) part.items.splice(i, 1);
    }
  }
  return { scan, retain, forget };
}

module.exports = { createScanEngine, isNetwork, readNative, decoder, combine };
