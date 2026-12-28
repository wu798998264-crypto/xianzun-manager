'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { extOf, classify } = require('./formats.cjs');

// Explicit allowlists exclude playlists, scripts, image sequence globbing,
// capture devices, network protocols and demuxers which load external assets.
const demuxers = [
  'mov,mp4,m4a,3gp,3g2,mj2', 'matroska,webm', 'avi', 'asf', 'mpeg', 'mpegts',
  'mpegvideo', 'm4v', 'h264', 'hevc', 'dv', 'mxf', 'flv', 'rm', 'r3d', 'ogg',
  'aiff', 'amr', 'amrnb', 'amrwb', 'aac', 'mp3', 'flac', 'wav', 'w64', 'au',
  'caf', 'ape', 'mpc', 'mpc8', 'tak', 'tta', 'wv', 'ac3', 'eac3', 'dts', 'dtshd',
  'gif', 'apng', 'ico', 'image2pipe', 'png_pipe', 'bmp_pipe', 'jpeg_pipe',
  'gif_pipe', 'webp_pipe', 'tiff_pipe', 'psd_pipe', 'j2k_pipe', 'jpegxl_pipe',
  'exr_pipe', 'hdr_pipe', 'dds_pipe', 'dpx_pipe', 'jpegxl_anim', 'dsf', 'iff',
  'pbm_pipe', 'pgm_pipe', 'ppm_pipe', 'pcx_pipe', 'qoi_pipe', 'pam_pipe',
].join(',');

const MiB = 1024 * 1024;
const clipboardLimit = 64 * MiB;
const clipboardPixels = 21000000;
const options = {
  thumb: { ext: 'png', timeout: 15000, limit: 8 * MiB },
  image: { ext: 'png', timeout: 40000, limit: 72 * MiB },
  audio: { ext: 'mp3', timeout: 180000, limit: 192 * MiB },
  video: { ext: 'mp4', timeout: 240000, limit: 640 * MiB },
};
const owned = /^rm-preview-v2-[a-f0-9]{64}\.(?:png|mp3|mp4)$/;
const staging = /^rm-preview-v2-[a-f0-9]{64}\.(?:png|mp3|mp4)\.[a-f0-9-]{36}\.part$/;
const local = filename => typeof filename === 'string' && path.isAbsolute(filename) &&
  !/^[\\/]{2}/.test(filename) && !filename.includes('\0');

function ffmpegArgs(file, kind, out) {
  const clipboard = kind === 'clipboard';
  const image = kind === 'thumb' || kind === 'image' || clipboard;
  const args = [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-n', '-max_alloc', '268435456',
    '-filter_threads', '1', '-threads', '2', '-max_pixels', clipboard ? String(clipboardPixels) : '80000000',
    '-protocol_whitelist', 'file', '-format_whitelist', demuxers,
    '-probesize', '8388608', '-analyzeduration', '6000000',
  ];
  if (extOf(file) === 'tga') args.push('-f', 'image2pipe', '-c:v', 'targa');
  args.push('-i', file, '-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn', '-threads', '2');
  if (image) {
    const [w, h] = kind === 'thumb' ? [544, 336] : [4096, 4096];
    const filter = "scale=w='min(" + w + ",iw)':h='min(" + h + ",ih)':force_original_aspect_ratio=decrease";
    args.push('-map', '0:v:0', '-frames:v', '1', '-an');
    if (!clipboard) args.push('-vf', filter);
    args.push('-c:v', 'png',
      '-compression_level', '3', '-pix_fmt', 'rgba', '-f', 'image2pipe');
  } else if (kind === 'audio') {
    args.push('-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', '192k',
      '-ac', '2', '-ar', '48000', '-f', 'mp3');
  } else {
    args.push('-map', '0:V:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast',
      '-crf', '23', '-pix_fmt', 'yuv420p', '-vf',
      "scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '160k', '-movflags', '+faststart', '-f', 'mp4');
  }
  return args.concat('-fs', String(clipboard ? clipboardLimit : options[kind].limit), out);
}

function createConverter({ cacheDir, ffmpegPath }) {
  const queue = [], shared = new Map(), children = new Set(), failures = new Map();
  let running = 0, generation = 0, stopped = false, lastPrune = 0;
  function run(args, timeout, job) {
    return new Promise(resolve => {
      // Never inherit FFREPORT or any proxy/codec environment from a parent shell.
      const env = {};
      for (const name of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LANG']) {
        if (process.env[name]) env[name] = process.env[name];
      }
      const child = spawn(ffmpegPath, args, {
        windowsHide: true, shell: false, stdio: 'ignore', cwd: cacheDir, env,
      });
      children.add(child);
      if (job) job.child = child;
      const timer = setTimeout(() => child.kill(), timeout);
      timer.unref();
      const finish = ok => {
        clearTimeout(timer);
        children.delete(child);
        if (job) job.child = null;
        resolve(ok);
      };
      child.once('error', () => finish(false));
      child.once('close', code => finish(code === 0));
    });
  }
  // Clipboard conversion has a separate slot so a long video queue cannot
  // indefinitely stall a user copy. Never substitute the preview cache here.
  let copying = false;
  async function clipboardPng(file) {
    if (copying || stopped || !local(ffmpegPath) || !local(cacheDir) || !local(file) ||
        classify(file) !== 'image' || ['svg', 'svgz'].includes(extOf(file))) return;
    const epoch = generation;
    const random = randomUUID();
    const temp = path.join(cacheDir, 'rm-preview-v2-' +
      createHash('sha256').update(random).digest('hex') + '.png.' + random + '.part');
    copying = true;
    try {
      const info = await fs.lstat(file);
      if (!info.isFile() || !info.size || info.size > clipboardLimit) return;
      await fs.mkdir(cacheDir, { recursive: true });
      if (epoch !== generation || stopped) return;
      if (!await run(ffmpegArgs(file, 'clipboard', temp), 12000) || epoch !== generation) return;
      const result = await fs.lstat(temp);
      if (!result.isFile() || result.size < 45 || result.size > clipboardLimit) return;
      const png = await fs.readFile(temp);
      if (!png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
          png.toString('ascii', 12, 16) !== 'IHDR' ||
          !png.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'))) return;
      const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
      if (!width || !height || width * height > clipboardPixels) return;
      const current = await fs.lstat(file);
      if (current.isFile() && current.mtimeMs === info.mtimeMs && current.ctimeMs === info.ctimeMs &&
          current.size === info.size && epoch === generation) return png;
    } catch {
      // The file-list representation remains available if bitmap decoding fails.
    } finally {
      await fs.unlink(temp).catch(() => {});
      copying = false;
    }
  }
  async function prune(force = false) {
    if (!force && Date.now() - lastPrune < 60000) return 0;
    lastPrune = Date.now();
    const candidates = await fs.readdir(cacheDir, { withFileTypes: true }).catch(() => []);
    const records = [];
    for (const entry of candidates) {
      if (!entry.isFile() || !(owned.test(entry.name) || staging.test(entry.name))) continue;
      const file = path.join(cacheDir, entry.name);
      const info = await fs.lstat(file).catch(() => null);
      if (!info?.isFile()) continue;
      const partial = staging.test(entry.name);
      if (partial && Date.now() - info.mtimeMs < 3600000) continue;
      records.push({ file, partial, size: info.size, time: info.mtimeMs });
    }
    records.sort((a, b) => b.time - a.time);
    let total = 0, removed = 0;
    for (const r of records) {
      if (!r.partial) total += r.size;
      if (force || r.partial || total > 1536 * MiB || Date.now() - r.time > 14 * 86400000) {
        try { await fs.unlink(r.file); removed++; } catch {}
      }
    }
    return removed;
  }
  async function work(file, kind, target, info, epoch, active, job) {
    if (generation !== epoch || !active()) return null;
    const opts = options[kind];
    const cached = await fs.lstat(target).catch(() => null);
    if (cached?.isFile() && cached.size > 0 && cached.size < opts.limit) return target;
    if (cached || !info.size || stopped) return null;
    await fs.mkdir(cacheDir, { recursive: true });
    const temp = target + '.' + randomUUID() + '.part';
    try {
      if (generation !== epoch || !active()) return null;
      const success = await run(ffmpegArgs(file, kind, temp), opts.timeout, job);
      if (!success || generation !== epoch || stopped || job.cancelled) return null;
      const result = await fs.lstat(temp);
      if (!result.isFile() || !result.size || result.size >= opts.limit) return null;
      const current = await fs.lstat(file);
      if (!current.isFile() || current.mtimeMs !== info.mtimeMs ||
          current.ctimeMs !== info.ctimeMs || current.size !== info.size || generation !== epoch) return null;
      await fs.rename(temp, target);
      if (generation !== epoch) {
        await fs.unlink(target).catch(() => {});
        return null;
      }
      void prune().catch(() => {});
      return target;
    } finally {
      await fs.unlink(temp).catch(() => {});
    }
  }
  function drain() {
    while (!stopped && running < 2 && queue.length) {
      const job = queue.shift();
      running++;
      job.work().then(job.finish, () => job.finish(null)).finally(() => { running--; drain(); });
    }
  }
  function convert(file, kind, stat, signal) {
    if (stopped || !local(ffmpegPath) || !local(file) || !local(cacheDir) ||
        !Object.hasOwn(options, kind) || signal?.aborted) return Promise.resolve(null);
    const key = createHash('sha256').update(JSON.stringify([
      file, stat.size, stat.mtimeMs, stat.ctimeMs, kind,
    ])).digest('hex');
    if (failures.get(key) > Date.now()) return Promise.resolve(null);
    const existing = shared.get(key);
    if (existing) { existing.signals.add(signal); return existing.promise; }
    if (queue.length > 192) return Promise.resolve(null);
    const epoch = generation;
    const target = path.join(cacheDir, 'rm-preview-v2-' + key + '.' + options[kind].ext);
    const signals = new Set([signal]);
    const active = () => !job.cancelled && [...signals].some(s => !s?.aborted);
    let finish;
    const promise = new Promise(resolve => { finish = resolve; });
    const job = {
      file, signals, promise, work: () => work(file, kind, target, stat, epoch, active, job),
      finish: result => {
        shared.delete(key);
        if (!result && epoch === generation && active()) {
          if (failures.size > 512) failures.delete(failures.keys().next().value);
          failures.set(key, Date.now() + 30000);
        }
        finish(result);
      },
    };
    shared.set(key, job);
    if (kind === 'thumb') queue.push(job); else queue.unshift(job);
    drain();
    return promise;
  }
  async function cancelFile(file) {
    const matches = [...shared.values()].filter(job => job.file === file);
    for (const job of matches) {
      job.cancelled = true;
      const i = queue.indexOf(job);
      if (i >= 0) { queue.splice(i, 1); job.finish(null); }
      else job.child?.kill();
    }
    await Promise.all(matches.map(job => job.promise));
  }
  function cancelAll() {
    generation++;
    for (const job of queue.splice(0)) job.finish(null);
    for (const child of children) child.kill();
    failures.clear();
  }
  async function clear() {
    cancelAll();
    await Promise.all([...shared.values()].map(job => job.promise));
    return prune(true);
  }
  function dispose() { stopped = true; cancelAll(); }
  return { convert, clear, dispose, clipboardPng, cancelFile };
}

module.exports = { createConverter, ffmpegArgs };
