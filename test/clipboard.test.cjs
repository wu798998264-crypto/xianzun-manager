'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createClipboard } = require('../src/clipboard.cjs');
const sample = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAARSURBVBhXY5AT4fp/IsWIAQALbAKa78CZgAAAAABJRU5ErkJggg==','base64');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xz-copy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return name => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, sample);
    return file;
  };
}

test('copy requests a real file for audio/video and a second bitmap flavor for images', async t => {
  const makeFile = setup(t);
  const calls = [];
  const api = createClipboard({ run: async (args, bytes) => {
    calls.push([args, bytes]);
    return args[2] === 'none' ? 'file' : 'image';
  } });
  for (const ext of ['WAV', 'm4a', 'flac', 'MP4', 'mov', 'webm']) {
    const file = makeFile('示例 音视频&文件.' + ext);
    assert.deepEqual(await api.copy(file, sample), { path: file, format: 'files', image: false });
    assert.deepEqual(calls.pop(), [['copy', file, 'none'], undefined]);
  }
  const file = makeFile('冬天的山.PNG');
  assert.deepEqual(await api.copy(file), { path: file, format: 'files+png+dib', image: true });
  assert.deepEqual(calls.pop(), [['copy', file, 'auto'], undefined]);
  await api.copy(file, new Uint8Array(sample));
  assert.deepEqual(calls.pop(), [['copy', file, 'png'], sample]);
  await api.copy(file, Uint8Array.from(sample).buffer);
  assert.deepEqual(calls.pop(), [['copy', file, 'png'], sample]);
  const oversized = Buffer.from(sample);
  oversized.writeUInt32BE(22000000, 16);
  for (const invalid of [Buffer.from('invalid'), oversized]) {
    await api.copy(file, invalid);
    assert.deepEqual(calls.pop(), [['copy', file, 'auto'], undefined]);
  }
});

test('copy falls back to the file and rejects missing, unsafe or unsupported items before publishing', async t => {
  const makeFile = setup(t);
  let count = 0;
  const api = createClipboard({ run: async () => { count++; return 'file'; } });
  const file = makeFile('美术.heif');
  assert.deepEqual(await api.copy(file), { path: file, format: 'files', image: false });
  const dir = path.join(path.dirname(file), '非文件.png');
  fs.mkdirSync(dir);
  for (const bad of ['relative.png', makeFile('动画.fla'), file + '\0a.png', dir, file + '.mp4']) {
    await assert.rejects(api.copy(bad));
  }
  assert.equal(count, 1);
});

test('readFiles preserves Unicode, spaces, multiple paths and rejects shell/device paths', async () => {
  const paths = ['C:\\素材 库\\图.png', '\\\\工作站\\共享\\片头.mov', 'd:\\ 节拍.wav'];
  let output = [...paths, 'relative.png', '\\\\?\\GLOBALROOT\\Device', '\\\\.\\pipe\\test', 'https://example.org/'].join('\0');
  const api = createClipboard({ run: async args => { assert.deepEqual(args, ['read']); return output; } });
  assert.deepEqual(await api.readFiles(), paths);
  output = '';
  assert.deepEqual(await api.readFiles(), []);
  output = Array(4097).fill(paths[0]).join('\0');
  await assert.rejects(api.readFiles(), /分批/);
});

test('clipboard operations queue in click order and recover after a failed copy', async t => {
  const makeFile = setup(t);
  const a = makeFile('先.png'), b = makeFile('后.wav');
  const calls = [];
  const api = createClipboard({ run: async ([action, file]) => {
    calls.push(file || action);
    if (file === a) {
      await new Promise(resolve => setTimeout(resolve, 12));
      calls.push('failed');
      throw Error('busy');
    }
    return file ? 'file' : '';
  } });
  const first = assert.rejects(api.copy(a), /busy/);
  const second = api.copy(b);
  const read = api.readFiles();
  await Promise.all([first, second, read]);
  assert.deepEqual(calls, [a, 'failed', b, 'read']);
});

const exe = path.join(__dirname, '..', 'build', 'ClipboardBridge.exe');
test('图片、音频、视频整组复制只发布一次，单张保留位图，失效路径不会部分成功',async t=>{
  const make=setup(t);
  const paths=[make('雪 岭.png'),make('甲 & 乙.wav'),make('开场 (2).mp4')],calls=[];
  const api=createClipboard({run:async(args,input)=>{
    calls.push([args,input]);
    return args[0]==='copy-many'?'files':'image';
  }});
  assert.deepEqual(await api.copyMany(paths),{count:3,image:false,format:'files'});
  assert.deepEqual(calls[0][0],['copy-many']);
  assert.deepEqual(calls[0][1].toString('utf8').split('\0'),paths);
  assert.ok((await api.copyMany([paths[0]])).image);
  assert.equal(calls[1][0][0],'copy');
  fs.unlinkSync(paths[2]);
  for(const bad of [paths,[],[paths[0],paths[0]],[paths[0],'x.wav'],[paths[0],paths[1]+'\0foo.mp4'],Array(4097).fill(paths[0])])
    await assert.rejects(api.copyMany(bad));
  assert.equal(calls.length,2);
});

test('Windows 批量文件列表超过命令行长度时仍原样保留中文路径和顺序',{
  skip:process.platform!=='win32'||!fs.existsSync(exe)
},()=>{
  const names=Array.from({length:1200},(_,i)=>'D:\\音乐资料\\雪山与远景 参考段落 2026\\第 '+i+' 组 & 片头.'+['png','wav','mp4'][i%3]);
  const input=Buffer.from(names.join('\0'),'utf8');
  assert.ok(input.length>32767);
  const raw=execFileSync(exe,['--fixture-batch'],{input,windowsHide:true,timeout:10000,encoding:'utf8'});
  const block=Buffer.from(raw,'base64');
  assert.equal(block.readUInt32LE(0),20);
  assert.equal(block.readUInt32LE(16),1);
  assert.equal(block.toString('utf16le',20),names.join('\0')+'\0\0');
  for(const bad of ['relative.png','D:\\1.wav\0D:\\1.wav','D:\\a\\..\\1.wav']){
    assert.throws(()=>execFileSync(exe,['--fixture-batch'],{input:bad,windowsHide:true,timeout:5000}));
  }
});
test('offline Windows fixture emits Unicode DROPFILES, PNG and compatible bitmap variants', {
  skip: process.platform !== 'win32' || !fs.existsSync(exe) ? 'build ClipboardBridge.exe on Windows to validate its fixture' : false,
}, () => {
  // --fixture uses generated pixels and hardcoded examples only. Never copy/read here.
  const output = execFileSync(exe, ['--fixture'], { windowsHide: true, encoding: 'utf8', timeout: 15000 });
  const [drop, png, v5, dib] = output.split('\n').map(s => Buffer.from(s, 'base64'));
  assert.equal(drop.readUInt32LE(0), 20);
  assert.equal(drop.readUInt32LE(16), 1);
  assert.equal(drop.toString('utf16le', 20), 'C:\\测试 空格\\雪.png\0D:\\录音\\片头.wav\0\0');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 2);
  assert.equal(png.readUInt32BE(20), 1);
  assert.equal(png[25], 6); // RGBA
  assert.equal(v5.readUInt32LE(0), 124);
  assert.equal(v5.readInt32LE(8), -1);
  assert.equal(v5.readUInt16LE(14), 32);
  assert.equal(v5.readUInt32LE(52), 0xff000000);
  assert.deepEqual([...v5.subarray(124)], [10, 20, 30, 255, 50, 100, 200, 0]);
  assert.equal(dib.readUInt32LE(0), 40);
  assert.equal(dib.readInt32LE(8), 1);
  assert.equal(dib.readUInt16LE(14), 24);
  assert.deepEqual([...dib.subarray(40)], [10, 20, 30, 255, 255, 255, 0, 0]);
});

test('WebP 位图转换维持单击顺序，解码失败时仍有原文件',async t=>{
  const make=setup(t), first=make('云.webp'), second=make('海.avif'), third=make('音效.wav'), calls=[];
  const service=createClipboard({
    imageProvider:async p=>{if(p===second)throw Error('decode');await new Promise(resolve=>setTimeout(resolve,8));return sample},
    run:async (args,buf)=>{calls.push([args[1],args[2],buf]);return buf?'image':'file'}
  });
  await Promise.all([first,second,third].map(p=>service.copy(p)));
  assert.deepEqual(calls,[[first,'png',sample],[second,'auto',undefined],[third,'none',undefined]]);
});
