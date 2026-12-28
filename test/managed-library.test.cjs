'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readdirSync} = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {defaultBase,createManagedRoot,importInto} = require('../src/managed-library.cjs');

async function setup(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'zhichuang-managed-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const base = path.join(temp,'至极管理器','素材库');
  const dest = (await createManagedRoot(base,'已建库')).path;
  const put = async (name,bytes=name) => {
    const file = path.join(temp,name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,bytes);
    return file;
  };
  return {base,dest,temp,put};
}

test('默认位置优先使用非系统盘，应用目录卸载不会移除资料库',()=>{
  const win={platform:'win32',executable:'C:\\Apps\\Manager\\app.exe',drives:['E:\\','C:\\','D:\\']};
  assert.equal(defaultBase(win),'D:\\软件\\至极管理器\\素材库');
  assert.equal(defaultBase({...win,drives:['E:\\']}),'E:\\软件\\至极管理器\\素材库');
  assert.equal(defaultBase({...win,drives:['C:\\']}),'');
  assert.equal(defaultBase({...win,executable:'E:\\应用\\至极\\app.exe'}),'E:\\应用\\至极管理器数据\\素材库');
  assert.equal(defaultBase({platform:'darwin',home:'/Users/example'}),'/Users/example/Pictures/至极管理器/素材库');
});

test('新建库只创建新文件夹，不接管已有目录，不接受路径穿越或系统保留名称',async t=>{
  const {base,dest} = await setup(t);
  const root=await createManagedRoot(base,'镜头素材');
  assert.deepEqual(root,{path:path.join(base,'镜头素材'),name:'镜头素材',managed:true,enabled:true});
  assert.deepEqual(await fs.readdir(root.path),[]);
  await fs.writeFile(path.join(dest,'旧资料.txt'),'old');
  await assert.rejects(createManagedRoot(base,'已建库'),/已有同名/);
  assert.equal(await fs.readFile(path.join(dest,'旧资料.txt'),'utf8'),'old');
  for (const name of ['',' ','..','../逃逸','a\\b','x:y','AUX.doc','CON','COM1','NUL ','a.','.git','a'.repeat(101)]) {
    await assert.rejects(createManagedRoot(base,name));
  }
  await assert.rejects(createManagedRoot('relative','库'));
  assert.deepEqual((await fs.readdir(base)).sort(),['已建库','镜头素材'].sort());
});

test('递归导入包含空目录、无扩展名和普通非媒体文件，原件独立且重名时保留两份',async t=>{
  const {temp,dest,put} = await setup(t);
  const source=path.join(temp,'源');
  const file=await put('源/角色/原图.png','first');
  await put('源/角色/说明.txt','说明');
  await put('源/角色/工程/主工程.aep','source project');
  await put('源/LICENSE','old');
  await put('源/.git/config','not copied');
  await fs.mkdir(path.join(source,'空文件夹'));
  const progress=[];
  const first=await importInto(dest,[source],{onProgress:value=>progress.push(value)});
  assert.deepEqual(first.errors,[]);
  assert.deepEqual([first.imported.length,first.folders,first.skipped],[4,4,1]);
  assert.equal(progress.at(-1).files,4);
  assert.equal(progress.at(-1).folders,4);
  assert.equal(progress.at(-1).bytes,Buffer.byteLength('first说明source projectold'));
  assert.deepEqual(await fs.readdir(path.join(dest,'源','空文件夹')),[]);
  assert.equal(await fs.readFile(path.join(dest,'源','角色','工程','主工程.aep'),'utf8'),'source project');
  await fs.writeFile(file,'second');
  const second=await importInto(dest,[source]);
  assert.equal(second.imported.length,4);
  assert.equal(await fs.readFile(path.join(dest,'源','角色','原图.png'),'utf8'),'first');
  assert.equal(await fs.readFile(path.join(dest,'源 (2)','角色','原图.png'),'utf8'),'second');
  assert.equal(await fs.readFile(file,'utf8'),'second');
});

test('多种来源混合导入，原文件、聊天图片和并发同名写入互不覆盖',async t=>{
  const {dest,put} = await setup(t);
  const source=await put('下载/聊天.png','original');
  const bytes=Buffer.from('virtual image');
  const blob={name:'聊天.png',bytes};
  const result=await importInto(dest,[source,source,blob,{name:'../越界.png',bytes}, {name:'无效.png',bytes:Buffer.alloc(0)}]);
  assert.deepEqual(result.imported,[path.join(dest,'聊天.png'),path.join(dest,'聊天 (2).png')]);
  assert.equal(result.errors.length,2);
  assert.equal(result.skipped,3);
  assert.equal(await fs.readFile(result.imported[0],'utf8'),'original');
  assert.deepEqual(await fs.readFile(result.imported[1]),bytes);
  const many=await Promise.all([1,2,3].map(()=>importInto(dest,[blob])));
  assert.equal(new Set(many.flatMap(r=>r.imported)).size,3);
  assert.equal((await fs.readdir(dest)).length,5);
  assert.equal(await fs.readFile(source,'utf8'),'original');
});

test('拒绝重叠的导入、目标联接和上层联接，跳过循环与外部链接',async t=>{
  const {base,dest,put,temp}=await setup(t);
  const source=path.join(temp,'来源'), external=path.join(temp,'外部');
  await put('来源/原文件.txt','source');
  await put('外部/原文件.txt','external');
  const link=path.join(temp,'联接');
  const type=process.platform==='win32'?'junction':'dir';
  await fs.symlink(external,link,type);
  await fs.symlink(source,path.join(source,'循环'),type);
  await fs.symlink(external,path.join(source,'外部'),type);
  await assert.rejects(createManagedRoot(path.join(link,'下层'),'逃逸'),/链接|联接/);
  const denied=await importInto(link,[source]);
  assert.equal(denied.errors.length,1);
  assert.deepEqual(await fs.readdir(external),['原文件.txt']);
  const result=await importInto(dest,[source,path.join(link,'原文件.txt'),dest,base]);
  assert.deepEqual(result.imported,[path.join(dest,'来源','原文件.txt')]);
  assert.equal(result.skipped,5);
  assert.equal(result.errors.length,3);
  const overlap=await importInto(dest,result.imported);
  assert.equal(overlap.imported.length,0);
  assert.match(overlap.errors[0],/重叠/);
});

test('中止只保留已完成的导入，不会覆盖或删除原有文件',async t=>{
  const {dest,put}=await setup(t);
  const source=await put('源/视频.mp4',Buffer.alloc(9*1024*1024,7));
  const copy=await importInto(dest,[source]);
  assert.deepEqual(copy.errors,[]);
  assert.equal((await fs.stat(copy.imported[0])).size,9*1024*1024);
  const controller = new AbortController();
  const cancelled=await importInto(dest,[source],{signal:controller.signal,onProgress:()=>controller.abort()});
  assert.equal(cancelled.cancelled,true);
  assert.equal(cancelled.imported.length,0);
  assert.deepEqual(await fs.readdir(dest),['视频.mp4']);
  assert.deepEqual(await fs.readFile(copy.imported[0]),await fs.readFile(source));
});

const staging=/^\.zhichuang-import-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.part$/i;

test('大文件传输中只出现临时名，中途取消会清理本次临时文件，保留已完成文件和旧副本',async t=>{
  const {dest,put}=await setup(t);
  const video=await put('源/视频.mp4',Buffer.alloc(9*1024*1024,8));
  await fs.writeFile(path.join(dest,'视频.mp4'),'old');
  const abort=new AbortController(), seen=[];
  let clock=Date.now();
  t.mock.method(Date,'now',()=>clock+=130);
  const result=await importInto(dest,[{name:'先完成.png',bytes:Buffer.from('image')},video],{
    signal:abort.signal,
    onProgress:p=>{
      if (!abort.signal.aborted && p.current===video && p.bytes>5) {
        seen.push(...readdirSync(dest));
        abort.abort();
      }
    }
  });
  assert.equal(result.cancelled,true);
  assert.deepEqual(result.imported,[path.join(dest,'先完成.png')]);
  assert.equal(seen.filter(s=>staging.test(s)).length,1);
  assert.ok(!seen.includes('视频 (2).mp4'));
  assert.deepEqual((await fs.readdir(dest)).sort(),['先完成.png','视频.mp4'].sort());
  assert.equal(await fs.readFile(path.join(dest,'视频.mp4'),'utf8'),'old');
  assert.equal((await fs.stat(video)).size,9*1024*1024);
});

test('大文件和内存图片写完后才提交，冲突自动编号，已中断的临时文件不被再次导入',async t=>{
  const {dest,put,temp}=await setup(t);
  const video=await put('源/电影.mp4',Buffer.alloc(9*1024*1024,3));
  await put('源/.zhichuang-import-12345678-1234-1234-1234-123456789abc.part','interrupted');
  await put('源/非内部.part','ordinary');
  await fs.writeFile(path.join(dest,'电影.mp4'),'old');
  const link=fs.link, linked=[];
  t.mock.method(fs,'link',async (staged,target)=>{
    linked.push({staged,target,size:(await fs.stat(staged)).size});
    return link(staged,target);
  });
  const result=await importInto(dest,[video,{name:'拍照.png',bytes:Buffer.from('img')}]);
  assert.deepEqual(result.errors,[]);
  assert.deepEqual(result.imported.map(p=>path.basename(p)),['电影 (2).mp4','拍照.png']);
  assert.ok(linked.every(e=>path.dirname(e.staged)===dest&&staging.test(path.basename(e.staged))));
  assert.deepEqual(linked.map(e=>e.size),[9*1024*1024,9*1024*1024,3]);
  assert.equal(linked[0].staged,linked[1].staged);
  assert.equal(await fs.readFile(path.join(dest,'电影.mp4'),'utf8'),'old');
  assert.deepEqual(await fs.readFile(result.imported[0]),await fs.readFile(video));
  assert.equal((await fs.readdir(dest)).filter(s=>staging.test(s)).length,0);
  const folder=await importInto(dest,[path.join(temp,'源')]);
  assert.equal(folder.skipped,1);
  assert.equal(folder.imported.length,2);
  assert.equal(await fs.readFile(path.join(dest,'源','非内部.part'),'utf8'),'ordinary');
});

test('目标磁盘不支持硬链接时使用独占复制，保留同名旧文件并清理临时文件',async t=>{
  const {dest,put}=await setup(t);
  const old=path.join(dest,'素材.mp4'),video=await put('来源/素材.mp4',Buffer.alloc(9*1024*1024,4));
  await fs.writeFile(old,'old');
  t.mock.method(fs,'link',async()=>{throw Object.assign(Error('unsupported'),{code:'ENOTSUP'})});
  const result=await importInto(dest,[video,{name:'图片.png',bytes:Buffer.from('image')}]);
  assert.deepEqual(result.errors,[]);
  assert.deepEqual(result.imported,[path.join(dest,'素材 (2).mp4'),path.join(dest,'图片.png')]);
  assert.equal(await fs.readFile(old,'utf8'),'old');
  assert.deepEqual(await fs.readFile(result.imported[0]),await fs.readFile(video));
  assert.equal(await fs.readFile(result.imported[1],'utf8'),'image');
  assert.equal((await fs.readdir(dest)).length,3);
});

test('超过一千项的导入不会截断，提供节流后的最终进度',async t=>{
  const {dest}=await setup(t);
  const rows=Array.from({length:1003},(_,i)=>({name:'图片'+i+'.png',bytes:new Uint8Array([1,2,3])}));
  const ticks=[];
  const r=await importInto(dest,rows,{onProgress:p=>ticks.push(p)});
  assert.equal(r.imported.length,rows.length);
  assert.equal(r.errors.length,0);
  assert.ok(ticks.length<rows.length);
  assert.deepEqual(ticks.at(-1),{files:1003,folders:0,bytes:3009,current:'图片1002.png'});
  assert.deepEqual(await fs.readFile(r.imported.at(-1)),Buffer.from([1,2,3]));
});
