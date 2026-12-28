'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { createRemoval, onShare } = require('../src/removal.cjs');
const { createMedia } = require('../src/media.cjs');

const dir = path.resolve('test','examples'), file = path.join(dir,'测试.mp3');
function make(overrides = {}) {
  const item = { path:file, dir, root:path.dirname(dir), mtime:1234, size:33 };
  const identity = { dev:7n, ino:8n, mtimeMs:1234n, mtimeNs:1234000000n, birthtimeNs:1n, size:33n,
    isSymbolicLink:()=>false, isFile:()=>true };
  const events = [], requests = [], answers = [1,1];
  const owner = { isDestroyed:()=>false };
  const config = {
    lookup:p=>p === file ? item : null,
    checkDir:async d=>assert.equal(d,dir),
    confirm:async (w,o)=>{assert.equal(w,owner);requests.push(o);return {response:answers.shift()};},
    recycle:async p=>{assert.equal(p,file);events.push('recycle');throw Error('Failed to perform delete operation');},
    prepare:async p=>{assert.equal(p,file);events.push('pause');},
    finish:async (r,status)=>{assert.equal(r,item);events.push(status);},
    isShared:async p=>p===file,
    io:{lstat:async p=>{assert.equal(p,file);return {...identity};},unlink:async p=>{assert.equal(p,file);events.push('unlink');}},
    mac:false, ...overrides,
  };
  const remove=createRemoval(config);
  return { item,identity,owner,events,requests,answers,config,remove,go:()=>remove(owner,file) };
}
test('共享盘回收成功时只询问一次，保留系统恢复通道',async()=>{
  const x=make({recycle:async()=>x.events.push('ok')});
  assert.equal(await x.go(),true);
  assert.deepEqual(x.events,['pause','ok','recycled']);assert.equal(x.requests.length,1);
});
test('共享盘先回收，独立的第二次确认明确告知文件、后果、取消默认值',async()=>{
  const x=make();
  assert.equal(await x.go(),true);assert.deepEqual(x.events,['pause','recycle','unlink','deleted']);
  assert.equal(x.requests.length,2);
  for(const r of x.requests){assert.equal(r.defaultId,0);assert.equal(r.cancelId,0);assert.equal(r.buttons[0],'取消');assert.ok(r.detail.includes(file))}
  assert.equal(x.requests[0].title,'移到回收站');assert.match(x.requests[1].message,/永久删除.*测试\.mp3/);
  assert.match(x.requests[1].detail,/所有共享用户/);assert.match(x.requests[1].detail,/无法通过本机回收站恢复/);
});
test('任何一步取消或关闭窗口都不执行永久删除，不能用 IPC 参数绕过',async()=>{
  const first=make();first.answers[0]=0;assert.equal(await first.remove(first.owner,file,true),false);assert.deepEqual(first.events,[]);
  for(const value of [0,-1,undefined,2]){
    const x=make();x.answers[1]=value;
    assert.equal(await x.remove(x.owner,file,{force:true}),false);
    assert.deepEqual(x.events,['pause','recycle','cancelled']);
  }
  const closed=make({confirm:async()=>{closed.owner.isDestroyed=()=>true;return {response:1}}});
  assert.equal(await closed.go(),false);assert.deepEqual(closed.events,[]);
});
test('本机回收失败保持原件，中文反馈，不给出永久删除选项',async()=>{
  const x=make({isShared:async()=>false});
  await assert.rejects(x.go(),/未能移到回收站/);
  assert.equal(x.requests.length,1);assert.deepEqual(x.events,['pause','recycle','cancelled']);
  const mac=make({mac:true,isShared:async()=>false});await assert.rejects(mac.go(),/废纸篓/);
});
test('旧库原件必须单独确认，遇到共享盘或回收失败不允许永久删除',async()=>{
  const legacy={recycleOnly:()=>true};
  const cancelled=make(legacy);cancelled.answers[0]=0;
  assert.equal(await cancelled.go(),false);
  assert.deepEqual(cancelled.events,[]);
  const prompt=cancelled.requests[0];
  assert.equal(prompt.defaultId,0);assert.equal(prompt.cancelId,0);
  assert.deepEqual(prompt.buttons,['取消','移到回收站']);
  assert.match(prompt.message,/旧库.*原文件/);assert.ok(prompt.detail.includes(file));
  const shared=make(legacy);
  await assert.rejects(shared.go(),/共享盘.*取消/);
  assert.deepEqual(shared.events,[]);assert.equal(shared.requests.length,1);
  let checks=0;
  const failed=make({...legacy,isShared:async()=>++checks>1});
  await assert.rejects(failed.remove(failed.owner,file,{force:true}),/未能移到回收站/);
  assert.deepEqual(failed.events,['pause','recycle','cancelled']);assert.equal(failed.requests.length,1);
  const changed=make({...legacy,isShared:async()=>{changed.identity.ino++;return false}});
  await assert.rejects(changed.go(),/刷新/);
  assert.deepEqual(changed.events,['pause','cancelled']);
  const ok=make({...legacy,isShared:async()=>false,recycle:async()=>ok.events.push('ok')});
  assert.equal(await ok.go(),true);assert.deepEqual(ok.events,['pause','ok','recycled']);
});
test('移除前核对已启用的索引、普通文件和目录，不接受任意路径',async()=>{
  const x=make();
  for(const value of [null,{},dir,[file],file+'.tmp'])await assert.rejects(x.remove(x.owner,value),/刷新/);
  x.identity.isSymbolicLink=()=>true;await assert.rejects(x.go(),/刷新/);
  x.identity.isSymbolicLink=()=>false;x.identity.isFile=()=>false;await assert.rejects(x.go(),/刷新/);
  x.identity.isFile=()=>true;x.identity.size=44n;await assert.rejects(x.go(),/刷新/);
  assert.equal(x.requests.length,0);assert.deepEqual(x.events,[]);
});
test('同名替换、网络盘改成本地、目录被替换及索引变化时均拒绝继续删除',async()=>{
  for(const key of ['ino','dev','birthtimeNs','mtimeNs','size']){
    const x=make({confirm:async()=>{if(x.events.includes('recycle'))x.identity[key]++;return {response:1}}});
    await assert.rejects(x.go(),/刷新/);assert.deepEqual(x.events,['pause','recycle','cancelled']);
  }
  let n=0;const mount=make({isShared:async()=>++n===1});await assert.rejects(mount.go(),/刷新/);
  assert.ok(!mount.events.includes('unlink'));
  const switched=make({checkDir:async()=>{if(switched.events.includes('recycle'))throw Error('目录已更改')}});
  await assert.rejects(switched.go(),/目录已更改/);assert.ok(!switched.events.includes('unlink'));
  const disabled=make({lookup:()=>disabled.events.includes('recycle')?null:disabled.item});
  await assert.rejects(disabled.go(),/刷新/);assert.ok(!disabled.events.includes('unlink'));
});
test('文件已丢失、共享被拒绝、占用、只读和断网均显示中文且不清除记录',async()=>{
  for(const [code,pattern]of [['ENOENT',/刷新/],['EBUSY',/正在使用/],['EACCES',/删除权限/],['EROFS',/只读/],['EIO',/网络/],['ECONNRESET',/网络/]]){
    const x=make();x.config.io.unlink=async()=>{throw Object.assign(Error('denied'),{code})};
    await assert.rejects(x.go(),pattern);assert.equal(x.events.at(-1),'cancelled');
  }
  const missing=make();
  missing.config.io.lstat=async()=>{if(missing.events.includes('recycle'))throw Object.assign(Error(),{code:'ENOENT'});return missing.identity};
  await assert.rejects(missing.go(),/刷新/);assert.equal(missing.requests.length,1);assert.ok(!missing.events.includes('unlink'));
});
test('并发删除同一文件只执行一次，失败或取消后释放锁',async()=>{
  const x=make();x.answers[0]=0;
  assert.deepEqual(await Promise.all([x.go(),x.go()]),[false,false]);assert.equal(x.requests.length,1);
  x.answers.push(1);assert.equal(await x.go(),true);assert.equal(x.events.filter(e=>e==='unlink').length,1);
});
test('区分 UNC、映射盘、本机磁盘和 Mac 外接盘，探测失败时不开放永久删除',async()=>{
  const noCall=async()=>assert.fail('unexpected volume query');
  assert.equal(await onShare('\\\\server\\media\\song.wav','index','win32',noCall),true);
  assert.equal(await onShare('\\\\?\\UNC\\server\\media\\song.wav','index','win32',noCall),true);
  for(const device of ['\\\\?\\C:\\file.wav','\\\\.\\C:\\file.wav','C:file.wav','relative.wav'])
    assert.equal(await onShare(device,'index','win32',noCall),false);
  for(const [platform,input,volume]of [['win32','G:\\共享\\a.wav','G:\\'],['darwin','/Volumes/共享/a.wav','/Volumes/共享/a.wav']]){
    for(const mode of ['remote','other','unknown']){
      const exec=async(helper,args,opts)=>{assert.equal(helper,'idx');assert.deepEqual(args,['--network-volume',volume]);assert.equal(opts.windowsHide,true);return {stdout:mode+'\n'}};
      assert.equal(await onShare(input,'idx',platform,exec),mode==='remote');
    }
    assert.equal(await onShare(input,'idx',platform,async()=>{throw Error('offline')}),false);
  }
});
test('隔离临时文件实测，只移除二次确认的原件，保留同目录其他文件及其预览',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zhichuang-remove-'));
  const first=path.join(root,'样本.wav'),other=path.join(root,'不相关.wav');
  const media=createMedia({cacheDir:path.join(root,'cache')});
  t.after(async()=>{media.dispose();await fs.unlink(other);await fs.unlink(first).catch(e=>{if(e.code!=='ENOENT')throw e});await fs.rmdir(root)});
  for(const p of [first,other])await fs.writeFile(p,Buffer.alloc(600000));
  const info=await fs.lstat(first),i={root,dir:root,path:first,size:info.size,mtime:info.mtimeMs};
  const response=await media.handle(first,'original'),remaining=await media.handle(other,'original');
  const reader=response.body.getReader();assert.ok(!(await reader.read()).done);
  const remove=createRemoval({lookup:p=>p===first?i:null,checkDir:async d=>assert.equal(d,root),
    confirm:async()=>({response:1}),recycle:async()=>{throw Error('no trash')},isShared:async()=>true,
    prepare:async p=>{await media.suspend(p);assert.equal((await media.handle(p,'original')).status,409);},
    finish:async r=>media.resume(r.path)});
  assert.equal(await remove({isDestroyed:()=>false},first),true);
  await assert.rejects(fs.lstat(first),{code:'ENOENT'});
  assert.equal((await remaining.arrayBuffer()).byteLength,600000);assert.equal((await fs.lstat(other)).size,600000);
});
