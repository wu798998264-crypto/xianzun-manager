'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createMedia } = require('../src/media.cjs');
const { ffmpegArgs } = require('../src/media-convert.cjs');
const { ALL_EXTENSIONS, MIME_BY_EXT, classify } = require('../src/formats.cjs');
const { execFileSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');

async function setup(t, nativeImage) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-media-test-'));
  t.after(async () => {
    if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('studio-media-test-')) {
      await fs.rm(root, { force: true, recursive: true, maxRetries: 3 });
    }
  });
  const cacheDir = path.join(root, 'thumbs');
  const media = createMedia({ cacheDir, nativeImage });
  const write = async (name, data) => {
    const file = path.join(root, name);
    await fs.writeFile(file, data);
    return file;
  };
  return { media, write, root, cacheDir };
}
const request = (range, method = 'GET') => new Request('asset://local/media', {
  method, headers: range ? { Range: range } : {}
});

test('streams originals and serves bounded, open, suffix, HEAD and invalid byte ranges', async t => {
  const { media, write } = await setup(t);
  const file = await write('镜头 #003.MP4', '0123456789');
  for (const [range, code, expected, header] of [
    [null, 200, '0123456789', null], ['bytes=2-4', 206, '234', 'bytes 2-4/10'],
    ['bytes=8-', 206, '89', 'bytes 8-9/10'], ['bytes=-4', 206, '6789', 'bytes 6-9/10'],
    ['bytes=9-200', 206, '9', 'bytes 9-9/10'], ['bytes=-99', 206, '0123456789', 'bytes 0-9/10'],
    ['bytes=10-', 416, '', 'bytes */10'], ['bytes=5-1', 416, '', 'bytes */10'],
    ['bytes=-0', 416, '', 'bytes */10'], ['bytes=0-1,3-4', 416, '', 'bytes */10'],
  ]) {
    const result = await media.handle(file, 'original', request(range));
    assert.equal(result.status, code);
    assert.equal(result.headers.get('content-range'), header);
    assert.equal(await result.text(), expected);
  }
  const head = await media.handle(file, 'original', request(null, 'HEAD'));
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal(head.headers.get('content-type'), 'video/mp4');
  assert.equal(head.body, null);
  const audio = await write('voice.flac', 'audio');
  assert.equal((await media.handle(audio, 'original', request())).headers.get('content-type'), 'audio/flac');
  const empty = await write('empty.wav', '');
  assert.equal((await media.handle(empty, 'original', request('bytes=0-'))).status, 416);
  assert.equal((await media.handle(empty, 'original', request())).headers.get('content-length'), '0');
});

test('denies executable content, navigation and non-GET methods; SVG is sandboxed', async t => {
  const { media, write } = await setup(t);
  const exe = await write('sample.exe', 'not executable');
  assert.equal((await media.handle(exe, 'original', request())).status, 415);
  assert.equal((await media.handle(exe + '.jpeg', 'original', request())).status, 404);
  const file = await write('sample.svg', '<svg/>');
  const out = await media.handle(file, 'thumb', request());
  assert.match(out.headers.get('content-security-policy'), /sandbox/);
  assert.equal(out.headers.get('content-type'), 'image/svg+xml');
  assert.equal(await out.text(), '<svg/>');
  assert.equal((await media.handle(file, 'original', { destination: 'document' })).status, 403);
  assert.equal((await media.handle(file, 'original', request('', 'POST'))).status, 405);
});

test('reads embedded PSD preview with padded resource names and rejects malformed data', async t => {
  const { media, write } = await setup(t);
  const jpeg = Buffer.from([255, 216, 255, 219, 0, 3, 0, 255, 217]);
  const head = Buffer.alloc(34);
  head.write('8BPS'); head.writeUInt16BE(1, 4);
  const block = Buffer.alloc(14 + 28 + jpeg.length + 1);
  block.write('8BIM'); block.writeUInt16BE(1036, 4);
  block[6] = 2; block.write('ab', 7);
  block.writeUInt32BE(28 + jpeg.length, 10);
  block.writeUInt32BE(1, 14);
  block.writeUInt32BE(jpeg.length, 34);
  jpeg.copy(block, 42); head.writeUInt32BE(block.length, 30);
  const f = await write('工程.psd', Buffer.concat([head, block]));
  for (const mode of ['thumb', 'original']) {
    const out = await media.handle(f, mode, request());
    assert.equal(out.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await out.arrayBuffer()), jpeg);
  }
  const bad = await write('bad.psb', head);
  assert.equal((await media.handle(bad, 'thumb', request())).status, 415);
});

test('coalesces thumbnail requests, invalidates changed input and only clears owned files', async t => {
  let count = 0;
  const native = { createFromPath() {
    count++;
    return { isEmpty: () => false, getSize: () => ({ width: 1088, height: 600 }),
      resize({ width, height }) {
        assert.equal(width, 544); assert.equal(height, 300);
        return { toPNG: () => Buffer.from('example-' + count) };
      } };
  } };
  const { media, write, cacheDir } = await setup(t, native);
  const file = await write('shot.png', 'original');
  const call = async () => (await media.handle(file, 'thumb', request())).text();
  assert.deepEqual(await Promise.all([call(), call(), call()]), Array(3).fill('example-1'));
  assert.equal(await call(), 'example-1');
  await fs.writeFile(file, 'a new original');
  assert.equal(await call(), 'example-2');
  assert.equal(await (await media.handle(file, 'original', request())).text(), 'a new original');
  await fs.writeFile(path.join(cacheDir, 'keep.png'), 'not ours');
  assert.equal(await media.clear(), 2);
  assert.deepEqual(await fs.readdir(cacheDir), ['keep.png']);
  assert.equal(await call(), 'example-3');
});

test('all indexed extensions have a MIME type; thumbnails never admit scripts or playlist demuxers', async t => {
  for (const ext of ALL_EXTENSIONS) {
    assert.ok(MIME_BY_EXT[ext], ext);
    assert.ok(classify(ext), ext);
  }
  for (const kind of ['image', 'video', 'audio', 'thumb', 'clipboard']) {
    const args = ffmpegArgs('a #试片.mp4', kind, 'output.part');
    assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'file');
    const demuxers = args[args.indexOf('-format_whitelist') + 1].split(',');
    for (const name of ['webp_pipe', 'exr_pipe', 'hdr_pipe', 'dsf']) assert.ok(demuxers.includes(name), name);
    if (kind === 'clipboard') {
      assert.equal(args[args.indexOf('-max_pixels') + 1], '21000000');
      assert.equal(args[args.indexOf('-fs') + 1], String(64 * 1024 * 1024));
      assert.equal(args.includes('-vf'), false);
    }
    for (const name of ['hls', 'concat', 'dash', 'ffmetadata', 'sdp', 'avisynth', 'image2', 'svg_pipe']) {
      assert.equal(demuxers.includes(name), false, name);
    }
    assert.ok(args.includes('-nostdin'));
    assert.equal(args[args.indexOf('-i') + 1], 'a #试片.mp4');
    assert.ok(args.includes('-fs'));
    assert.equal(args.at(-1), 'output.part');
  }
  const { media, write } = await setup(t);
  for (const ext of ['m3u8', 'asx', 'pls', 'ffconcat', 'js', 'html', 'cmd', 'bat', 'aep', 'fla']) {
    const input = await write('path.' + ext, 'data');
    assert.equal((await media.handle(input, 'compatible', request())).status, 415);
  }
  const svgz = await write('cover.svgz', gzipSync('<svg/>'));
  const svg = await media.handle(svgz, 'original', request());
  assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
  assert.equal(await svg.text(), '<svg/>');
  const invalid = await write('bad.svgz', 'text');
  assert.equal((await media.handle(invalid, 'original', request())).status, 415);
  const raw = await write('sample.NEF', Buffer.from([
    0, 1, 2, 0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 0, 12, 0, 12, 0, 0xff, 0xda,
    0, 3, 0, 1, 2, 3, 4, 0xff, 0xd9, 0,
  ]));
  const preview = await media.handle(raw, 'original', request());
  assert.equal(preview.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), (await fs.readFile(raw)).subarray(3, -1));
});

const binary = process.env.FFMPEG_PATH || (() => {
  try { return require('ffmpeg-static'); } catch { return null; }
})();
test('clipboard PNG preserves full WebP dimensions and alpha, rejects invalid or oversize files, leaves no cache', {
  skip: !binary || !require('node:fs').existsSync(binary), timeout: 40000,
}, async t => {
  const { root, cacheDir, write } = await setup(t);
  const media = createMedia({ cacheDir, ffmpegPath: binary,
    nativeImage: { createThumbnailFromPath() { throw Error('must not use thumbnails'); } } });
  t.after(() => media.dispose());
  const webp = path.join(root, '透明海报 #04.webp');
  execFileSync(binary, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi',
    '-i', 'color=red@0.5:size=4300x180,format=rgba', '-frames:v', '1', '-c:v', 'libwebp',
    '-lossless', '1', webp], { windowsHide: true, timeout: 10000 });
  const bytes = await media.clipboardPng(webp);
  assert.ok(Buffer.isBuffer(bytes));
  const png = require('pngjs').PNG.sync.read(bytes);
  assert.deepEqual([png.width, png.height], [4300, 180]);
  assert.ok(png.data[3] >= 125 && png.data[3] <= 130, 'source alpha');
  const corrupt = await write('not-an-image.webp', 'not an image');
  assert.equal(await media.clipboardPng(corrupt), undefined);
  const large = await write('large.png', '');
  await fs.truncate(large, 64 * 1024 * 1024 + 1);
  assert.equal(await media.clipboardPng(large), undefined);
  assert.equal(await media.clipboardPng(await write('movie.mp4', 'dummy')), undefined);
  assert.equal(await media.clipboardPng(path.join(root, 'missing.png')), undefined);
  assert.deepEqual(await fs.readdir(cacheDir), []);
});
test('offline FFmpeg generates PNG, MP3 and H264 previews with stable range caches', {
  skip: !binary || !require('node:fs').existsSync(binary), timeout: 90000,
}, async t => {
  const { root, cacheDir, write } = await setup(t);
  const media = createMedia({ cacheDir, ffmpegPath: binary });
  t.after(() => media.dispose());
  const make = (name, src, args) => {
    const dest = path.join(root, name);
    execFileSync(binary, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi',
      '-i', src, ...args, dest], { windowsHide: true, timeout: 15000 });
    return dest;
  };
  const clip = make('片段 #10%.avi', 'testsrc2=size=256x144:rate=8:duration=0.6', ['-c:v', 'mpeg4']);
  const mov = make('苹果.mov', 'testsrc2=size=240x136:rate=8:duration=0.5', ['-c:v', 'mpeg4']);
  const sound = make('配乐.aiff', 'sine=frequency=330:duration=0.7', ['-c:a', 'pcm_s16be']);
  const still = make('影像.tiff', 'color=red:size=140x100', ['-frames:v', '1', '-c:v', 'tiff', '-f', 'image2pipe']);
  const get = (file, mode, range) => media.handle(file, mode, request(range));
  const body = async (file, mode, type) => {
    const out = await get(file, mode);
    assert.equal(out.status, 200, path.basename(file) + ' ' + mode);
    assert.equal(out.headers.get('content-type'), type);
    return Buffer.from(await out.arrayBuffer());
  };
  const image = await body(still, 'original', 'image/png');
  assert.equal(image.toString('ascii', 1, 4), 'PNG');
  const poster = await body(clip, 'thumb', 'image/png');
  assert.equal(poster.toString('ascii', 1, 4), 'PNG');
  assert.equal((await body(mov, 'thumb', 'image/png')).toString('ascii', 1, 4), 'PNG');
  const audio = await body(sound, 'compatible', 'audio/mpeg');
  assert.equal(audio.toString('ascii', 0, 3), 'ID3');
  const [video, fragment] = await Promise.all([
    body(clip, 'compatible', 'video/mp4'), get(clip, 'compatible', 'bytes=4-11'),
  ]);
  assert.equal(video.toString('ascii', 4, 8), 'ftyp');
  assert.equal(fragment.status, 206);
  assert.deepEqual(Buffer.from(await fragment.arrayBuffer()), video.subarray(4, 12));
  const cache = await fs.readdir(cacheDir);
  assert.equal(cache.filter(name => name.endsWith('.mp4')).length, 1);
  assert.ok(cache.every(name => !name.endsWith('.part')));
  const playlist = await write('disguised.mp4', '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:1,\nfile:local.ts\n');
  assert.equal((await get(playlist, 'compatible')).status, 415);
  assert.equal(await media.clear(), cache.length);
  assert.deepEqual(await fs.readdir(cacheDir), []);
  assert.equal((await body(clip, 'original', 'video/x-msvideo')).toString('ascii', 0, 4), 'RIFF');
});
