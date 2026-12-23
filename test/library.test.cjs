'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const formats = require('../src/formats.cjs');
const { createLibrary } = require('../src/library.cjs');

async function setup(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'library-personal-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, '素材 库');
  const source = path.join(base, '待导入');
  await fs.mkdir(root);
  await fs.mkdir(source);
  async function put(file, contents = file) {
    const p = path.join(base, file);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, contents);
    return p;
  }
  const lib = createLibrary(base);
  const scan = () => lib.scan([{ path: root, name: '我的素材', enabled: true }]);
  return { base, root, source, lib, put, scan };
}

test('格式表覆盖 AI 视频常见图片、RAW、音频、视频并排除工程脚本', () => {
  for (const ext of ['png','jpg','jpeg','gif','webp','avif','jxl','heic','psd','psb','dng','cr3','nef','arw','rw2']) {
    assert.equal(formats.classify(ext), 'image', ext);
  }
  for (const ext of ['wav','mp3','flac','m4a','aac','ogg','opus','amr','caf','aiff','ape','mka']) {
    assert.equal(formats.classify(ext), 'audio', ext);
  }
  for (const ext of ['mp4','mov','webm','mkv','avi','mxf','ts','m2ts','ogv','flv','3gp','rm','rmvb','braw']) {
    assert.equal(formats.classify(ext), 'video', ext);
  }
  for (const ext of ['fla','xfl','ai','aep','prproj','blend','js','jsx','py','exe','lnk','url']) {
    assert.equal(formats.classify(ext), null, ext);
  }
  assert.equal(formats.extOf('C:\\素材\\片段.MP4'), 'mp4');
  assert.equal(formats.extOf('.gitignore'), '');
  assert.equal(formats.isSupported('PSD'), true);
});

test('索引全部独立媒体，不按同名折叠或关联；图片视频预览自身，音频无预览', async t => {
  const { root, lib, source, put } = await setup(t);
  const leaf = path.join(root, '演员');
  const png = await put('素材 库/演员/剪影.png', 'png');
  const gif = await put('素材 库/演员/剪影.gif', 'gif');
  const psd = await put('素材 库/图层.psd', 'psd');
  const raw = await put('素材 库/相机.CR3', 'raw');
  const audio = await put('素材 库/鼓点.wav', 'audio');
  const video = await put('素材 库/空镜.mov', 'video');
  await put('素材 库/剪影.FLA');
  await put('素材 库/剪影.AI');
  await put('素材 库/脚本.js');
  await put('素材 库/快捷方式.lnk');
  await put('待导入/隐藏.png');
  const result = await lib.scan([{path: root, name: '动作'}, {path: root}, {path: source,enabled: false},
    {path:'https://example.com'}, {path:path.join(root,'不存在')}]);
  assert.equal(result.errors.length, 1);
  assert.equal(result.folders.length, 2);
  assert.deepEqual(result.folders[0], {path:root, root, parent:'', name:'动作'});
  assert.deepEqual(result.folders[1], {path:leaf, root, parent:root, name:'演员'});
  assert.equal(result.items.length, 6);
  const byPath = p => result.items.find(i=>i.path===p);
  for (const p of [png,gif,psd,raw,video]) {
    const row = byPath(p);
    assert.equal(row.preview, p);
    assert.equal(row.previewSize, row.size);
    assert.equal(row.previewExt, row.ext);
  }
  assert.equal(byPath(audio).type, 'audio');
  assert.equal(byPath(audio).preview, '');
  assert.equal(byPath(video).type, 'video');
  assert.ok(byPath(video).ctime > 0 && byPath(video).mtime > 0);
  const nested = await lib.scan([{path:root},{path:leaf}]);
  assert.equal(nested.items.length, 6);
  assert.equal(nested.folders.length, 2);
});

test('不跟随指向外部或上级的目录链接', async t => {
  const { root, source, put, scan, lib } = await setup(t);
  await put('待导入/外部.png');
  const link = path.join(root,'外部链接');
  await fs.symlink(source,link,process.platform === 'win32'?'junction':'dir');
  await fs.symlink(root,path.join(root,'循环'),process.platform === 'win32'?'junction':'dir');
  const result = await scan();
  assert.equal(result.items.length,0);
  assert.equal(result.folders.length,1);
  const file = await put('待导入/配乐.wav');
  const dest = await lib.importFiles([file],link);
  assert.equal(dest.imported.length,0);
  assert.equal(dest.errors.length,1);
});

test('重命名只影响选中的媒体文件，不连带同名扩展名', async t => {
  const { root, lib, put, scan } = await setup(t);
  const file = await put('素材 库/剑.psd','original');
  const sameStem = await put('素材 库/剑.png','preview');
  const occupied = await put('素材 库/新名.psd','keep');
  const item = (await scan()).items.find(row=>row.path===file);
  for (const name of ['','../外部','COM1','空格 ','末尾.','a'.repeat(101)]) {
    await assert.rejects(lib.rename(item,name,true));
  }
  await assert.rejects(lib.rename(item,'新名',true));
  const out = await lib.rename(item, '宝剑', true);
  assert.deepEqual(out,{path:path.join(root,'宝剑.psd'),preview:path.join(root,'宝剑.psd')});
  assert.equal(await fs.readFile(out.path,'utf8'),'original');
  assert.equal(await fs.readFile(sameStem,'utf8'),'preview');
  assert.equal(await fs.readFile(occupied,'utf8'),'keep');
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
  await assert.rejects(lib.rename(item,'过时'));
  const image = (await scan()).items.find(row=>row.path===sameStem);
  const renamedImage = await lib.rename(image,'宝剑图',false);
  assert.equal(renamedImage.preview,renamedImage.path);
  assert.equal(await fs.readFile(out.path,'utf8'),'original');
});

test('重命名单张图片和仅大小写变化', async t => {
  const { lib, scan, root, put } = await setup(t);
  await put('素材 库/a.png','image');
  const item = (await scan()).items[0];
  const renamed = await lib.rename(item, 'A',true);
  assert.equal(renamed.preview,renamed.path);
  assert.equal(renamed.path,path.join(root,'A.png'));
  assert.deepEqual(await fs.readdir(root),['A.png']);
  assert.equal(await fs.readFile(renamed.path,'utf8'),'image');
});

test('导入按单文件处理冲突，同名不同扩展名独立导入且不覆盖原件', async t => {
  const { lib, root, put, scan } = await setup(t);
  const orig = await put('素材 库/角色.png','old');
  const image = await put('待导入/角色.png','image');
  const video = await put('待导入/角色.mp4','video');
  const audio = await put('待导入/角色.wav','audio');
  const extra = await put('待导入/test.cmd');
  const result = await lib.importFiles([image,video,audio,image,extra,orig],root);
  assert.equal(result.imported.length,3);
  assert.equal(result.errors.length,2);
  assert.equal(await fs.readFile(orig,'utf8'),'old');
  assert.equal(await fs.readFile(path.join(root,'角色 (2).png'),'utf8'),'image');
  assert.equal(await fs.readFile(path.join(root,'角色.mp4'),'utf8'),'video');
  assert.equal(await fs.readFile(path.join(root,'角色.wav'),'utf8'),'audio');
  const rows = (await scan()).items;
  assert.equal(rows.length,4);
  assert.equal(rows.filter(x=>x.name.startsWith('角色')).length,4);
  assert.ok(rows.every(x=>x.preview === (x.type === 'audio' ? '' : x.path)));
  const results = await Promise.all([lib.importFiles([image,video],root),lib.importFiles([image,video],root)]);
  assert.deepEqual(results.map(r=>r.imported.length),[2,2]);
  assert.notEqual(results[0].imported[0],results[1].imported[0]);
});


test('导入遇到 COPYFILE_EXCL 竞态时不删除已有目标', async t => {
  const { lib, root, put } = await setup(t);
  const source = await put('待导入/race.png', 'source');
  const existing = await put('素材 库/race.png', 'keep-1');
  const existing2 = await put('素材 库/race (2).png', 'keep-2');
  const realCopy = fs.copyFile;
  t.mock.method(fs, 'copyFile', async (from, to, flags) => {
    if (to.endsWith('race (3).png')) throw Object.assign(new Error('目标已被其他进程创建'), { code: 'EEXIST' });
    return realCopy(from, to, flags);
  });
  const result = await lib.importFiles([source], root);
  assert.equal(result.imported.length, 0);
  assert.equal(result.errors.length, 1);
  assert.equal(await fs.readFile(existing, 'utf8'), 'keep-1');
  assert.equal(await fs.readFile(existing2, 'utf8'), 'keep-2');
});
