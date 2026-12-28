'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: wait } = require('node:timers/promises');
const { createScanEngine, decoder, readNative, isNetwork } = require('../src/scan-engine.cjs');
const { createCatalog } = require('../src/catalog.cjs');
const { createLibrary } = require('../src/library.cjs');
const helper = path.resolve(__dirname, '../build/LibraryIndex.exe');
const native = process.platform === 'win32' && fs.existsSync(helper);
const result = () => ({ folders: [], items: [], errors: [] });
const root = suffix => ({ path: path.resolve(os.tmpdir(), 'catalog-fixture-' + suffix), enabled: true, name: suffix });
const fill = (source, out) => {
  out.folders.push({ name: source.name, path: source.path, root: source.path, parent: '' });
  out.items.push({ path: path.join(source.path, 'one.png'), dir: source.path, root: source.path });
};

test('选择已有目录时先发布本层全部文件和子库，再合并后台深层索引', async t => {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'zhichuang-show-existing-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const picked={path:base,name:'已有目录',managed:true,enabled:true};
  const child=path.join(base,'第一集');
  fs.mkdirSync(path.join(child,'人物'),{recursive:true});
  for(const f of ['无扩展名','分镜.aep','封面.png',path.join('第一集','内部.png')])
    fs.writeFileSync(path.join(base,f),'sample');
  const listing=await createLibrary().scan([picked],{shallow:true});
  assert.deepEqual(listing.folders.map(r=>r.path),[base,child]);
  assert.deepEqual(listing.items.map(r=>r.name).sort(),['无扩展名','分镜.aep','封面.png'].sort());
  const publications=[];
  const catalog=createCatalog({watch:()=>{},failure:assert.fail,progress:()=>{},
    publish:(data,opts)=>publications.push({data,opts})});
  t.after(()=>catalog.close());
  catalog.openFolder([picked],picked,listing);
  assert.equal(publications[0].opts.partial,true);
  assert.equal(publications[0].data.items.length,3);
  await catalog.current.promise;
  assert.equal(catalog.data.items.length,4);
  assert.equal(catalog.data.folders.length,3);
  assert.equal(new Set(catalog.data.items.map(r=>r.path)).size,4);
});

test('扫描协议只接受目录内的文件名，拒绝越界路径、非法类型和截断', () => {
  assert.ok(isNetwork('\\\\fileserver\\media\\audio'));
  assert.ok(!isNetwork('C:\\media\\image.png'));
  const output = result(), decode = decoder(root('A'), output, () => {});
  decode('D\t0\t-1\t');
  decode('D\t1\t0\t分组 02');
  decode('F\t1\t202\t500\t400\t音效.WAV');
  assert.equal(output.items[0].type, 'audio');
  assert.equal(output.items[0].ext, 'wav');
  assert.equal(output.items[0].preview, '');
  assert.equal(output.items[0].path, path.join(root('A').path,'分组 02','音效.WAV'));
  for (const bad of ['..\\违规.jpg','bad.js','../outside.mp4','file.txt:stream.jpg','C:\\file.mp4'])
    assert.throws(() => decode('F\t1\t20\t500\t400\t'+bad));
  assert.throws(() => decode('D\t2\t0\t..'));
  assert.throws(() => decode('D\t3\t99\tmissing'));
  assert.throws(() => decode(null), /中断/);
  decode('Z'); decode(null);
  assert.throws(() => decode('D\t4\t0\tbad'));
});

test('新库保留普通 .part 文件，并在两种索引路径上隐藏未完成的至极导入', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zhichuang-part-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const temporary='.zhichuang-import-7182965a-b143-4848-9c9b-dcbfc18b89da.part';
  for(const name of [temporary,'我的文件.part'])fs.writeFileSync(path.join(dir,name),'bytes');
  const roots=[{path:dir,enabled:true,managed:true,name:'新库'}];
  const fallback=await createLibrary().scan(roots);
  assert.deepEqual(fallback.items.map(row=>row.name),['我的文件.part']);
  const out=result(),decode=decoder(roots[0],out,()=>{});
  decode('D\t0\t-1\t');
  for(const name of [temporary,'我的文件.part'])decode('F\t0\t5\t500\t400\t'+name);
  decode('Z');decode(null);
  assert.deepEqual(out.items.map(row=>row.name),['我的文件.part']);
});

test('旧库仅在新建子库及其后代显示普通文件，通用扫描和原生扫描结果一致',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zhichuang-legacy-scan-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const existing=path.join(dir,'第一集'),child=path.join(existing,'新素材');
  const nested=path.join(child,'人设图'),sibling=path.join(existing,'新素材备份');
  for(const folder of [nested,sibling])fs.mkdirSync(folder,{recursive:true});
  const source={path:dir,enabled:true,managed:false,name:'旧版库',managedSubfolders:[child]};
  const entries=[
    [0,'根目录.txt'],[1,'原件.png'],[1,'原始工程.aep'],[2,'说明.txt'],[3,'工程.aep'],
    [3,'.zhichuang-import-7182965a-b143-4848-9c9b-dcbfc18b89da.part'],[4,'相似前缀.txt'],[4,'备份.jpg']
  ];
  const folders=[dir,existing,child,nested,sibling];
  for(const [id,name] of entries)fs.writeFileSync(path.join(folders[id],name),'data');
  const verify=out=>{
    assert.deepEqual(out.errors,[]);
    const actual=out.items.map(it=>[it.path,it.type]).sort();
    assert.deepEqual(actual,[
      [path.join(existing,'原件.png'),'asset'],[path.join(child,'说明.txt'),'file'],
      [path.join(nested,'工程.aep'),'file'],[path.join(sibling,'备份.jpg'),'asset']
    ].sort());
  };
  verify(await createLibrary().scan([source]));
  const out=result(),decode=decoder(source,out,()=>{});
  decode('D\t0\t-1\t');
  for(const id of [1,2,3,4]){
    const parent=folders.indexOf(path.dirname(folders[id]));
    decode(['D',id,parent,path.basename(folders[id])].join('\t'));
  }
  for(const [id,name] of entries)decode(['F',id,4,500,400,name].join('\t'));
  decode('Z');decode(null);verify(out);
  if(native){
    const listing=result();
    await readNative(helper,source,listing,()=>{});
    verify(listing);
  }
});

test('Windows 目录枚举与通用扫描结果一致，忽略非素材、联接、隐藏缓存，嵌套素材库无重复', {skip:!native}, async t => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'xz-scan-'));
  const a = path.join(scratch, '案例 1'), b = path.join(a, '音乐🌸'), c = path.join(b, '子目录');
  const link = path.join(a,'不跟随'), outside = path.join(scratch,'未添加');
  for (const dir of [c, outside, path.join(a,'.git'), path.join(a,'空目录')]) fs.mkdirSync(dir, {recursive:true});
  t.after(() => {
    if (fs.existsSync(link) && fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link);
    fs.rmSync(scratch, {recursive:true, force:true});
  });
  fs.symlinkSync(outside, link, 'junction');
  for (const p of [path.join(a,'一张.PNG'),path.join(b,'声音.flac'),path.join(c,'录像.MP4'),
    path.join(a,'._cache.png'),path.join(a,'doc.pdf'),path.join(a,'.git','skip.jpg'),path.join(outside,'skip.mp4')])
    fs.writeFileSync(p, 'test');
  const roots = [{path:a,enabled:true,name:'甲'},{path:b,enabled:true,name:'乙'}];
  const fallback = await createLibrary().scan(roots);
  const engine = createScanEngine({helper});
  const actual = await engine.scan([...roots,roots[0],{path:outside,enabled:false}]);
  assert.deepEqual(actual.errors, []);
  assert.equal(actual.items.length,3);
  const comparable = data => data.items.map(({path, root, type, size, preview}) => [path, root, type, size, preview]).sort();
  assert.deepEqual(comparable(actual), comparable(fallback));
  assert.deepEqual(actual.folders.map(f=>f.path).sort(),fallback.folders.map(f=>f.path).sort());
  assert.equal(actual.folders.find(f=>f.path===b).name,'乙');
  for (const row of actual.items) assert.ok(Math.abs(row.mtime - fs.statSync(row.path).mtimeMs) < 1.1);
  const retained = engine.retain([roots[0]]);
  assert.equal(retained.items.length, 3);
  assert.ok(retained.items.every(row => row.root === a));
  const bad = await engine.scan([{path:link,enabled:true},{path:path.join(a,'missing'),enabled:true}]);
  assert.equal(bad.items.length,0);
  assert.equal(bad.errors.length,2);
  const long = path.join(a,...Array(9).fill('long-directory-0123456789'));
  fs.mkdirSync(long,{recursive:true});
  const file = path.join(long,'长路径.wav');
  fs.writeFileSync(file,'bytes');
  assert.ok((await engine.scan([roots[0]])).items.some(r=>r.path===file));
});

test('停止 Windows 扫描会终止助手，提前取消不会打开目录', {skip:!native}, async () => {
  for (const immediate of [true,false]) {
    const controller = new AbortController();
    if (immediate) controller.abort();
    const task = readNative(helper,root('not-used'),result(),()=>{},controller.signal);
    if (!immediate) controller.abort();
    await assert.rejects(task, { name: 'AbortError' });
  }
});

test('最多同时扫描两个根目录，更新按目录复用，单个离线目录不影响其他库', async () => {
  const calls = [];
  let active = 0, peak = 0;
  const engine = createScanEngine({helper:'fake',read:async (_file, source, out) => {
    calls.push(source.name);
    peak = Math.max(++active, peak);
    await wait(4);
    active--;
    if (source.name === 'offline') throw Error('offline');
    fill(source, out);
  }});
  const roots = ['A','B','C','D','offline'].map(root);
  const data = await engine.scan(roots);
  assert.equal(peak,2);
  assert.equal(data.folders.length,4);
  assert.equal(data.errors.length,1);
  assert.deepEqual(data.folders.map(f=>f.name),['A','B','C','D']);
  calls.length = 0;
  const next = roots.slice(0,4);
  assert.equal(engine.retain(next).items.length,4);
  await engine.scan(next,{refresh:new Set([next[2].path])});
  assert.deepEqual(calls,['C']);
  assert.equal(engine.retain([next[0]]).items.length,1);
});

test('删除后切换嵌套素材库且取消重扫，父目录缓存不会带回旧条目', async () => {
  const parent = root('parent'), child = { ...root('child'), path: path.join(parent.path,'nested') };
  const removed = path.join(child.path,'one.png');
  let reads = 0;
  const engine = createScanEngine({helper:'fake',read:async (_, source, out) => {
    reads++;
    fill(source,out);
    if (source.path === parent.path) {
      out.folders.push({name:'nested',path:child.path,root:parent.path,parent:parent.path});
      out.items.push({path:removed,dir:child.path,root:parent.path});
    }
  }});
  const snapshots = [];
  const catalog = createCatalog({engine,watch:()=>{},failure:assert.fail,progress:()=>{},
    publish:data=>snapshots.push(data.items.map(row=>row.path))});
  await catalog.scan([parent,child]);
  assert.equal(snapshots[0].length,2);
  const pending = catalog.scan([parent,child]);
  catalog.forget(removed);
  await pending;
  assert.equal(catalog.data.items.length,1);
  const before = reads;
  await catalog.configure([parent],false);
  assert.equal(reads,before,'复用已完成的父目录索引');
  assert.ok(snapshots.slice(1).every(items=>items.length===1&&!items.includes(removed)));
  catalog.close();
});

test('保存先返回，晚到的旧扫描不会覆盖新目录，停止后保留已完成的索引', async () => {
  const pending = new Map(), events = [], snapshots = [];
  const engine = createScanEngine({helper:'fake',read:async (_file, source, out) => {
    await new Promise(resolve=>pending.set(source.name,resolve));
    fill(source,out);
  }});
  const catalog = createCatalog({engine,watch:()=>{},failure:assert.fail,progress:s=>events.push(s),
    publish:data=>snapshots.push(data.folders.map(f=>f.name))});
  const ack = catalog.configure([root('A')], true);
  assert.equal(ack.background,true);
  assert.equal(events[0].running,true);
  const first = catalog.current.promise;
  const second = catalog.configure([root('B')],false);
  pending.get('B')();
  await second;
  pending.get('A')();
  await first;
  assert.deepEqual(snapshots,[['B']]);
  const again = catalog.scan([root('B')]);
  assert.equal(catalog.cancel(),true);
  assert.equal(events.at(-1).cancelled,true);
  pending.get('B')();
  await again;
  assert.equal(catalog.data.items[0].root,root('B').path);
  assert.equal(snapshots.length,1);
  assert.equal(catalog.cancel(),false);
  await catalog.configure([],false);
  assert.equal(catalog.data.items.length,0);
  catalog.close();
});
