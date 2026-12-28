'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { classify } = require('./formats.cjs');
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const maxBytes = 64 * 1024 * 1024;
const maxPixels = 21000000;
const errors = {
  busy: '剪贴板正在被其他应用占用，请稍后再试',
  missing: '源文件已移动或删除，请刷新素材库',
  many: '剪贴板中的文件太多，请分批导入',
  failed: '系统剪贴板操作失败，请重试',
};

function runBridge(exe, args, input) {
  if (typeof exe !== 'string' || !path.isAbsolute(exe)) throw Error('未找到系统剪贴板组件');
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const parts = [];
    let size = 0;
    const timer = setTimeout(() => cancel('剪贴板操作超时，请重试'), 25000);
    function cancel(message) {
      clearTimeout(timer);
      child.kill();
      reject(Error(message));
    }
    child.once('error', () => {
      clearTimeout(timer);
      reject(Error('无法启动系统剪贴板组件，请检查安装文件'));
    });
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) return cancel(errors.many);
      parts.push(chunk);
    });
    child.stdout.on('error', () => cancel(errors.failed));
    // The helper may close its input early when the source file disappears.
    // Its exit code and stdout carry the actual outcome in that case.
    child.stdin.on('error', e => { if (e.code !== 'EPIPE' && e.code !== 'EOF') cancel(errors.failed); });
    child.once('close', code => {
      clearTimeout(timer);
      const result = Buffer.concat(parts).toString('utf8');
      if (code === 0) resolve(result);
      else reject(Error(Object.hasOwn(errors, result) ? errors[result] : errors.failed));
    });
    child.stdin.end(input);
  });
}

function asPng(data) {
  if (data instanceof ArrayBuffer) data = new Uint8Array(data);
  if (!(data instanceof Uint8Array) || data.byteLength < 33 || data.byteLength > maxBytes) return;
  const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (!buffer.subarray(0, 8).equals(signature) || buffer.toString('ascii', 12, 16) !== 'IHDR') return;
  const w = buffer.readUInt32BE(16), h = buffer.readUInt32BE(20);
  if (w > 0 && h > 0 && w * h <= maxPixels) return buffer;
}

function createClipboard({ helperPath, imageProvider, allowFile = () => false, run = (args, bytes) => runBridge(helperPath, args, bytes) }) {
  // Serialize through the entire decoding and publishing step. A previous,
  // slower image copy must never overwrite a more recent click on a video.
  let tail = Promise.resolve();
  function enqueue(fn) {
    const work = tail.then(fn);
    tail = work.catch(() => {});
    return work;
  }
  function copy(file, png) {
    return enqueue(async () => {
      if (typeof file !== 'string' || file.includes('\0') || !path.isAbsolute(file) || (!classify(file) && !allowFile(file))) {
        throw Error('请选择素材库中的图片、音频或视频');
      }
      const stat = await fs.lstat(file).catch(() => null);
      if (!stat?.isFile() || stat.isSymbolicLink()) throw Error(errors.missing);
      const image = classify(file) === 'image';
      // Preserve the original file even for images. Canvas apps can consume
      // the bitmap flavor, and Explorer, chats and editors can use CF_HDROP.
      let bytes = image ? asPng(png) : undefined;
      if (image && !bytes && stat.size <= maxBytes && imageProvider && /\.(webp|avif|heics?|heifs?|jxl)$/i.test(file)) {
        try { bytes = asPng(await imageProvider(file)); }
        catch { /* WIC can still try the original, or publish just the file. */ }
      }
      const mode = bytes ? 'png' : image && stat.size <= maxBytes ? 'auto' : 'none';
      const result = await run(['copy', file, mode], bytes);
      if (result !== 'file' && result !== 'image') throw Error(errors.failed);
      return { path: file, image: result === 'image', format: result === 'image' ? 'files+png+dib' : 'files' };
    });
  }
  function copyMany(files) {
    if (!Array.isArray(files) || !files.length) return Promise.reject(Error('请先选择素材'));
    if (files.length === 1) return copy(files[0]);
    const list = files.slice();
    return enqueue(async () => {
      if (list.length > 4096) throw Error('一次最多复制 4096 个文件，请分批复制');
      if (list.some(p => typeof p !== 'string' || p.includes('\0') || !path.isAbsolute(p) ||
          p.length > 32767 || (!classify(p) && !allowFile(p))) || new Set(list).size !== list.length) {
        throw Error('请选择不同的图片、音频或视频文件');
      }
      const text = list.join('\0');
      if (text.length > 2000000) throw Error('文件路径总长度过大，请分批复制');
      // Keep file checks bounded, and send names on stdin to avoid the Windows
      // process command line limit. Only the helper publishes to the clipboard.
      for (let i = 0; i < list.length; i += 16) {
        const stats = await Promise.all(list.slice(i, i + 16).map(p => fs.lstat(p).catch(() => null)));
        if (stats.some(s => !s?.isFile() || s.isSymbolicLink())) throw Error(errors.missing);
      }
      const result = await run(['copy-many'], Buffer.from(text, 'utf8'));
      if (result !== 'files') throw Error(errors.failed);
      return { count: list.length, image: false, format: 'files' };
    });
  }
  function readFiles() {
    return enqueue(async () => {
      const text = await run(['read']);
      if (!text) return [];
      const files = text.split('\0');
      if (files.length > 4096) throw Error(errors.many);
      return files.filter(file => file.length <= 32767 && (process.platform === 'darwin' ?
        file.startsWith('/') && !file.startsWith('//') : /^(?:[a-z]:[\\/]|\\\\(?![?.]\\)[^\\]+\\[^\\]+)/i.test(file)));
    });
  }
  return { copy, copyMany, readFiles };
}

module.exports = { createClipboard };
