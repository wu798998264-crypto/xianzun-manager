'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { Readable } = require('node:stream');
const { createHash, randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const gunzip = promisify(require('node:zlib').gunzip);
const { extOf, classify, MIME_BY_EXT: formats } = require('./formats.cjs');
const { createConverter } = require('./media-convert.cjs');
const { isNetwork } = require('./scan-engine.cjs');
const layered = new Set(['psd', 'psb']);
const webImages = new Set('png apng jpg jpeg jpe jfif gif webp bmp ico avif cur'.split(' '));
const raw = new Set('dng crw cr2 cr3 nef nrw arw srf sr2 rw2 raf orf pef 3fr erf kdc dcr mrw x3f rwl'.split(' '));
const safeHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox; style-src 'unsafe-inline'",
  'Cache-Control': 'private, no-cache',
  'Access-Control-Allow-Origin': '*',
};
const thumbBox = { width: 544, height: 336 };
const ownedFile = /^rm-thumb-v1-[a-f0-9]{64}\.(png|jpg)$/;

function answer(status, body = null, headers = {}) {
  return new Response(body, { status, headers: { ...safeHeaders, ...headers } });
}

function byteRange(value, size) {
  if (!value) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!m || (!m[1] && !m[2]) || size === 0) return false;
  let start = Number(m[1]), end = m[2] ? Number(m[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return false;
  if (!m[1]) {
    if (!end) return false;
    start = Math.max(size - end, 0);
    end = size - 1;
  }
  if (start > end || start >= size) return false;
  return { start, end: Math.min(size - 1, end) };
}

// Photoshop image resource 1036 (or legacy 1033) contains a flattened JPEG.
// Seek across the other resources instead of reading the entire layered file.
async function photoshopPreview(file, length) {
  const fh = await fsp.open(file, 'r');
  try {
    async function at(pos, size) {
      if (pos < 0 || pos + size > length) throw new Error('truncated image resource');
      const buf = Buffer.alloc(size);
      const { bytesRead } = await fh.read(buf, 0, size, pos);
      if (bytesRead !== size) throw new Error('truncated image resource');
      return buf;
    }
    const head = await at(0, 30);
    if (head.toString('ascii', 0, 4) !== '8BPS' || ![1, 2].includes(head.readUInt16BE(4))) return null;
    let pos = 30 + head.readUInt32BE(26);
    const resourceLength = (await at(pos, 4)).readUInt32BE(0);
    pos += 4;
    const stop = pos + resourceLength;
    if (stop > length) return null;
    let old = null;
    for (let i = 0; pos + 12 <= stop && i < 4096; i++) {
      const h = await at(pos, 7);
      if (h.toString('ascii', 0, 4) !== '8BIM') break;
      const id = h.readUInt16BE(4);
      pos += 6 + ((h[6] + 2) & ~1);
      if (pos + 4 > stop) break;
      const size = (await at(pos, 4)).readUInt32BE(0);
      pos += 4;
      if (pos + size > stop) break;
      if ((id === 1036 || id === 1033) && size > 30 && size < 16 * 1024 * 1024) {
        const t = await at(pos, 28);
        const compressed = t.readUInt32BE(20);
        if (t.readUInt32BE(0) === 1 && compressed > 2 && compressed <= size - 28) {
          const jpeg = await at(pos + 28, compressed);
          if (jpeg[0] === 255 && jpeg[1] === 216) {
            if (id === 1036) return jpeg;
            old = jpeg;
          }
        }
      }
      pos += size + (size & 1);
    }
    return old;
  } finally {
    await fh.close();
  }
}

// Most camera RAW formats contain a standard JPEG preview. Only look in the
// beginning of the file, validate segment bounds and never decode camera code.
async function rawPreview(file, length) {
  const fh = await fsp.open(file, 'r');
  let block;
  try {
    block = Buffer.alloc(Math.min(length, 16 * 1024 * 1024));
    const { bytesRead } = await fh.read(block, 0, block.length, 0);
    block = block.subarray(0, bytesRead);
  } finally { await fh.close(); }
  const start = Buffer.from([0xff, 0xd8, 0xff]), end = Buffer.from([0xff, 0xd9]);
  let offset = 0, largest = null, best = 0;
  for (let i = 0; i < 32; i++) {
    const pos = block.indexOf(start, offset);
    if (pos < 0) break;
    offset = pos + 3;
    let area = 0, cursor = pos + 2;
    for (let part = 0; part < 128 && cursor + 10 <= block.length && block[cursor] === 255; part++) {
      const marker = block[cursor + 1];
      const n = block.readUInt16BE(cursor + 2);
      if (n < 2 || cursor + n + 2 > block.length) break;
      if (marker >= 0xc0 && marker <= 0xc2 && n >= 8) {
        area = block.readUInt16BE(cursor + 5) * block.readUInt16BE(cursor + 7);
      }
      cursor += n + 2;
      if (marker !== 0xda) continue;
      if (area > best && area <= 80000000) {
        const last = block.indexOf(end, cursor);
        if (last > cursor) {
          largest = block.subarray(pos, last + 2);
          best = area;
          offset = last + 2;
        }
      }
      break;
    }
  }
  return largest;
}

function createMedia({ cacheDir, nativeImage, ffmpegPath }) {
  const converter = createConverter({ cacheDir, ffmpegPath });
  const pending = new Map();
  const suspended = new Set(), streams = new Map();
  const queue = [];
  let running = 0, generation = 0, remoteRunning = 0;
  const remote = [];
  function drainRemote() {
    while (remoteRunning < 2 && remote.length) {
      const { file, request, resolve } = remote.shift();
      if (request?.signal?.aborted) { resolve(answer(499)); continue; }
      remoteRunning++;
      serve(file, 'thumb', request).catch(() => answer(500)).then(resolve).finally(() => {
        remoteRunning--;
        drainRemote();
      });
    }
  }
  function handle(file, mode, request) {
    if (suspended.has(file)) return Promise.resolve(answer(409));
    // Throttle before lstat, not just before decoding. Otherwise fast wheel
    // scrolling can saturate every libuv I/O thread with obsolete SMB calls.
    if (mode !== 'thumb' || !isNetwork(file)) return serve(file, mode, request);
    return new Promise(resolve => {
      if (remote.length >= 80) remote.shift().resolve(answer(429));
      remote.push({ file, request, resolve });
      drainRemote();
    });
  }
  function drain() {
    while (running < 3 && queue.length) {
      const job = queue.shift();
      running++;
      Promise.resolve().then(job.task).then(job.resolve, job.reject).finally(() => {
        running--;
        drain();
      });
    }
  }
  function schedule(task) {
    return new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject });
      drain();
    });
  }

  async function makeThumbnail(file, ext, size) {
    if (layered.has(ext)) {
      const data = await photoshopPreview(file, size).catch(() => null);
      if (data) return { data, format: 'jpg' };
    }
    if (raw.has(ext)) {
      const data = await rawPreview(file, size).catch(() => null);
      if (data) return { data, format: 'jpg' };
    }
    if (!nativeImage) return null;
    let image;
    // Native PNG decoding keeps transparent artwork transparent.
    if (!isNetwork(file) && size <= 8 * 1024 * 1024 && /^(png|jpg|jpeg|jfif|webp|gif|bmp|ico)$/.test(ext)) {
      try { image = nativeImage.createFromPath(file); } catch {}
    }
    if (!image || image.isEmpty()) {
      try { image = await nativeImage.createThumbnailFromPath(file, thumbBox); } catch {}
    }
    if (!image || image.isEmpty()) return null;
    const { width, height } = image.getSize();
    if (!width || !height) return null;
    const ratio = Math.min(thumbBox.width / width, thumbBox.height / height);
    if (ratio < 1) {
      image = image.resize({ width: Math.max(1, Math.round(width * ratio)),
        height: Math.max(1, Math.round(height * ratio)), quality: 'good' });
    }
    const data = image.toPNG();
    return data.length ? { data, format: 'png' } : null;
  }

  async function thumb(file, ext, stat) {
    const key = createHash('sha256').update(JSON.stringify(
      [file, stat.size, stat.mtimeMs, stat.ctimeMs, thumbBox.width, thumbBox.height]
    )).digest('hex');
    const prefix = path.join(cacheDir, 'rm-thumb-v1-' + key);
    if (pending.has(key)) return pending.get(key);
    const epoch = generation;
    const task = schedule(async () => {
      for (const format of layered.has(ext) || raw.has(ext) ? ['jpg', 'png'] : ['png']) {
        const name = prefix + '.' + format;
        try {
          const info = await fsp.lstat(name);
          if (info.isFile() && info.size > 0 && info.size <= 16 * 1024 * 1024) {
            return { data: await fsp.readFile(name), format };
          }
        } catch {}
      }
      const result = await makeThumbnail(file, ext, stat.size);
      if (result && generation === epoch) {
        const output = prefix + '.' + result.format;
        const staging = output + '.' + randomUUID() + '.tmp';
        try {
          await fsp.mkdir(cacheDir, { recursive: true });
          await fsp.writeFile(staging, result.data, { flag: 'wx' });
          if (generation === epoch) await fsp.rename(staging, output);
        } catch {
          // A read-only or full cache must not prevent a usable preview.
        } finally {
          await fsp.unlink(staging).catch(() => {});
        }
      }
      return result;
    });
    pending.set(key, task);
    try { return await task; } finally { pending.delete(key); }
  }

  async function serve(file, mode, request) {
    const original = file;
    if (suspended.has(original)) return answer(409);
    const method = (request?.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD'].includes(method)) return answer(405, null, { Allow: 'GET, HEAD' });
    if (!['original', 'thumb', 'compatible'].includes(mode)) return answer(400);
    const ext = extOf(file);
    const kind = classify(ext);
    let mime = Object.hasOwn(formats, ext) ? formats[ext] : null;
    if (!kind || !mime) return answer(415);
    const dest = request?.destination || request?.headers?.get?.('sec-fetch-dest');
    if (dest && !['empty', 'image', 'audio', 'video'].includes(dest)) return answer(403);
    try {
      if (request?.signal?.aborted) return answer(499);
      let stat = await fsp.lstat(file);
      if (!stat.isFile()) return answer(404);
      if (request?.signal?.aborted || suspended.has(original)) return answer(499);
      let data = null;
      const converted = async target => {
        const output = await converter.convert(file, target, stat, request?.signal);
        if (!output) return false;
        const summary = await fsp.lstat(output);
        if (!summary.isFile()) return false;
        file = output;
        stat = summary;
        mime = formats[extOf(output)];
        return true;
      };
      const thumbnail = async () => {
        const result = await thumb(file, ext, stat).catch(() => null);
        if (!result) return false;
        data = result.data;
        mime = formats[result.format];
        return true;
      };
      if (ext === 'svg' || ext === 'svgz') {
        if (mode === 'thumb' && isNetwork(file) && stat.size > 2 * 1024 * 1024) return answer(413);
        if (ext === 'svgz') {
          if (stat.size > 12 * 1024 * 1024) return answer(413);
          data = await gunzip(await fsp.readFile(file), { maxOutputLength: 32 * 1024 * 1024 }).catch(() => null);
          if (!data) return answer(415);
        }
      } else if (mode === 'thumb' && kind !== 'audio') {
        // Prefer decoded video frames over the shell's generic application icon.
        if (kind === 'video') {
          if (!await converted('thumb') && !await thumbnail()) return answer(415);
        } else if (!await thumbnail() && !await converted('thumb') &&
            (!webImages.has(ext) || isNetwork(file) && stat.size > 2 * 1024 * 1024)) {
          return answer(415);
        }
      } else if (mode === 'compatible' || (kind === 'image' && !webImages.has(ext))) {
        // Don't pass a non-native format straight back to an already failed decoder.
        if (!await converted(kind) && !(kind === 'image' && await thumbnail())) return answer(415);
      }
      const size = data ? data.length : stat.size;
      const range = byteRange(request?.headers?.get?.('range'), size);
      if (range === false) return answer(416, null, { 'Content-Range': 'bytes */' + size });
      const { start, end } = range || { start: 0, end: size - 1 };
      const headers = { 'Content-Type': mime, 'Accept-Ranges': 'bytes',
        'Content-Length': String(end - start + 1), 'Last-Modified': stat.mtime.toUTCString() };
      if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
      if (method === 'HEAD' || !size) return answer(range ? 206 : 200, null, headers);
      if (request?.signal?.aborted) return answer(499);
      if (data) return answer(range ? 206 : 200, data.subarray(start, end + 1), headers);
      if (suspended.has(original)) return answer(409);
      const stream = fs.createReadStream(file, { start, end, signal: request?.signal });
      if (!streams.has(original)) streams.set(original, new Set());
      const opened = streams.get(original);
      opened.add(stream);
      stream.once('close', () => {
        opened.delete(stream);
        if (!opened.size) streams.delete(original);
      });
      const body = Readable.toWeb(stream, { strategy: { highWaterMark: 2, size: () => 1 } });
      return answer(range ? 206 : 200, body, headers);
    } catch (error) {
      return answer(error.code === 'ENOENT' ? 404 : error.code === 'EACCES' ? 403 : 500);
    }
  }

  // Release only this original across windows. Blocking new requests prevents
  // lazy preview or compatibility retries from reopening it during a dialog.
  async function suspend(file) {
    suspended.add(file);
    const jobs = [converter.cancelFile(file)];
    for (const stream of streams.get(file) || []) {
      jobs.push(new Promise(resolve => stream.once('close', resolve)));
      stream.destroy();
    }
    let timer;
    try {
      await Promise.race([Promise.all(jobs), new Promise(resolve => { timer = setTimeout(resolve, 1800); })]);
    } finally { clearTimeout(timer); }
  }
  async function clear() {
    generation++;
    const converted = await converter.clear();
    const entries = await fsp.readdir(cacheDir, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    let removed = 0;
    for (const entry of entries) {
      if (entry.isFile() && ownedFile.test(entry.name)) {
        try { await fsp.unlink(path.join(cacheDir, entry.name)); removed++; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
    return removed + converted;
  }

  function dispose() {
    for (const job of remote.splice(0)) job.resolve(answer(499));
    converter.dispose();
  }
  return { handle, clear, dispose, suspend, resume: file => suspended.delete(file), clipboardPng: converter.clipboardPng };
}

module.exports = { createMedia };
