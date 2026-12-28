'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), vm=require('node:vm');
const {pathToFileURL}=require('node:url');
const dns=require('node:dns/promises'), https=require('node:https');
const {Readable}=require('node:stream');
const {EventEmitter}=require('node:events');
const {decodeDrop}=require('../src/chat-drop.cjs');
const image=fs.readFileSync(path.join(__dirname,'../src/ui/icon.png'));
const dataUrl='data:image/png;base64,'+image.toString('base64');
function scratch(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zhichuang-drop-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;
}
function preload(){
 let api,listener,calls=[];
 const events=new EventEmitter();
 const electron={contextBridge:{exposeInMainWorld:(key,value)=>{api=value}},
  ipcRenderer:Object.assign(events,{invoke:async(...args)=>{calls.push(args);return args[1]}}),
  webUtils:{getPathForFile:file=>file.nativePath||''}};
 const document={createElement(tag){
  assert.equal(tag,'template');const template={content:{querySelectorAll(selector){
   assert.equal(selector,'img');
   return [...template.innerHTML.matchAll(/<img src="([^"]+)"/g)].map(m=>({getAttribute:n=>n==='src'?m[1]:null}));
  }}};
  return template;
 }};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/preload.cjs'),'utf8'),{
   require:n=>{assert.equal(n,'electron');return electron},
   window:{addEventListener:(event,fn,capture)=>{if(event==='drop'){assert.equal(capture,true);listener=fn}}},
   document,Uint8Array,setTimeout
 });
 return {api,calls,events,capture:dt=>listener({dataTransfer:dt})};
}
test('拖入路径、目录和混合内容，保留普通文件，临时无扩展名图片使用实际格式',async t=>{
 const dir=scratch(t), photo=path.join(dir,'wxcache'), doc=path.join(dir,'说明.txt'), other=path.join(dir,'opaque.bin');
 fs.writeFileSync(photo,image);fs.writeFileSync(doc,'文本');fs.writeFileSync(other,'opaque');
 const result=await decodeDrop({paths:[dir,doc,doc,photo,other,path.join(dir,'missing')]});
 assert.deepEqual(result.sources.slice(0,2),[dir,doc]);assert.equal(result.sources[3],other);
 assert.equal(result.sources[2].name,'wxcache.png');assert.deepEqual(result.sources[2].bytes,image);
 assert.equal(result.errors.length,1);assert.match(result.errors[0],/missing/);
 assert.deepEqual(fs.readFileSync(photo),image);
});
test('临时图片在选择目标库前已读取，聊天缓存占位文件优先取可用的嵌入图片',async t=>{
 const dir=scratch(t),photo=path.join(dir,'临时聊天图片.png'),cache=path.join(dir,'占位.dat');
 fs.writeFileSync(photo,image);fs.writeFileSync(cache,'opaque');
 const buffered=await decodeDrop({paths:[photo]});
 fs.unlinkSync(photo);
 assert.deepEqual(buffered.sources[0].bytes,image);
 const recovered=await decodeDrop({paths:[cache],urls:[{url:dataUrl,image:true}]});
 assert.equal(recovered.sources.length,1);
 assert.equal(recovered.sources[0].name,'占位.png');
 assert.deepEqual(recovered.sources[0].bytes,image);
 assert.equal(fs.readFileSync(cache,'utf8'),'opaque');
});
test('聊天图片没有磁盘路径时读取真实二进制，去重并限制名称、大小和文件类型',async()=>{
 const result=await decodeDrop({images:[{name:'../..\\片段.cmd',bytes:new Uint8Array(image)},
   {name:'重复.png',bytes:image},{name:'bad.jpg',bytes:Buffer.from('<script>bad</script>')}]});
 assert.equal(result.sources.length,1);assert.equal(result.sources[0].name,'片段.png');
 assert.deepEqual(result.sources[0].bytes,image);assert.equal(result.errors.length,1);
 for(const name of ['CON.exe','aux.jpg','nul.bin','']){
   const {sources}=await decodeDrop({images:[{name,bytes:image}]});
   assert.match(sources[0].name,/^聊天图片-.*\.png$/);
 }
 const large=await decodeDrop({images:[{name:'too-large.png',bytes:new Uint8Array(32*1024*1024+1)}]});
 assert.equal(large.sources.length,0);assert.match(large.errors[0],/过大/);
});
test('纯文件链接与 HTML 内嵌图片都可导入，不接收伪造类型、本机目录或临时 blob 地址',async t=>{
 const dir=scratch(t), photo=path.join(dir,'聊天 图片 甲.tmp'), doc=path.join(dir,'说明.txt');
 fs.writeFileSync(photo,image);fs.writeFileSync(doc,'password');
 for(const url of [pathToFileURL(photo).href,photo,dataUrl]){
   const {sources,errors}=await decodeDrop({urls:[{url},{url}]});
   assert.equal(errors.length,0);assert.equal(sources.length,1);assert.deepEqual(sources[0].bytes,image);
 }
 for(const url of ['blob:https://test.invalid/597','data:image/png;base64,aHRtbA==','javascript:alert(42)',
                    pathToFileURL(dir).href,pathToFileURL(doc).href,'https://test.invalid/a-page']){
   const {sources,errors}=await decodeDrop({urls:[{url}]});
   assert.equal(sources.length,0);assert.ok(errors.length);assert.match(errors.join(''),/粘贴/);
 }
});
test('公开图片检验主机与响应上限，不下载内网、重定向或伪造图片，不发送 Cookie',async t=>{
 let target='127.0.0.1',requests=0,mode='ok';
 const lookup=t.mock.method(dns,'lookup',async()=>({address:target,family:4}));
 t.mock.method(https,'get',(url,options,cb)=>{
   requests++;assert.equal(options.headers.Cookie,undefined);
   assert.equal(options.agent,false);assert.equal(url.hostname,'img.example.test');
   options.lookup(url.hostname,{},(_,addr,family)=>{assert.equal(addr,target);assert.equal(family,4)});
   const response=Readable.from([mode==='bad'?Buffer.from('not an image'):image]);
   response.statusCode=mode==='redirect'?302:200;
   response.headers={'content-type':'image/png','content-length':mode==='huge'?'33554433':String(image.length)};
   cb(response);return new EventEmitter();
 });
 const drop=url=>decodeDrop({urls:[{url,image:true}]});
 for(const url of ['https://localhost/a','http://127.0.0.1:80/k','https://[::1]/a','https://10.20.30.40/a',
    'https://169.254.169.254/a','https://192.168.2.5/a','https://172.16.5.8/a','https://x:secret@img.example.test/a',
    'https://img.example.test:9000/a','https://img.example.test/no.jpg']){
   const r=await drop(url);assert.equal(r.sources.length,0);assert.match(r.errors[0],/公开/);
 }
 assert.equal(requests,0);assert.equal(lookup.mock.callCount(),1);
 target='93.184.216.34';
 const good=await drop('https://img.example.test/chat/image?sig=redacted');
 assert.equal(requests,1);assert.equal(good.errors.length,0);assert.equal(good.sources[0].name,'image.png');
 for(mode of ['redirect','huge','bad']){
   const r=await drop('https://img.example.test/picture.jpg');
   assert.equal(r.sources.length,0);assert.ok(r.errors.length>0);
 }
 assert.equal(requests,4);
 const cached=await decodeDrop({images:[{name:'chat.jpg',bytes:image}],urls:[{url:'https://img.example.test/a.jpg',image:true}]});
 assert.equal(cached.sources.length,1);assert.equal(requests,4);
 const embedded=await decodeDrop({urls:[{url:'https://img.example.test/a.png',image:true},{url:dataUrl}]});
 assert.equal(embedded.sources.length,1);assert.equal(requests,4);
 const controller=new AbortController();
 controller.abort();
 await assert.rejects(decodeDrop({urls:[{url:'https://img.example.test/a.png'}]},{signal:controller.signal}),{name:'AbortError'});
 assert.equal(requests,4);
});
test('预加载在当前拖放事件内提取虚拟文件和 HTML，异步读取后仍可导入',async()=>{
 const {api,capture,calls}=preload();
 let expired=false,started=false;
 const file={size:image.length,name:'聊天图片.png',arrayBuffer:async()=>{
   started=!expired;await Promise.resolve();return Uint8Array.from(image).buffer;
 }};
 const dt={items:[{kind:'file',getAsFile:()=>file}],files:[],getData:type=>{
   assert.equal(expired,false);
   return type==='text/html'?'<img src="'+dataUrl+'">':type==='text/uri-list'?'# Windows\r\nhttps://img.example.test/image.png':'';
 }};
 capture(dt);expired=true;
 const payload=await api.drop([]);
 assert.equal(calls.length,1);assert.ok(started);assert.equal(payload.images.length,1);
 assert.equal(payload.urls.length,2);assert.equal(payload.urls[0].url,dataUrl);
 const {sources,errors}=await decodeDrop(payload);
 assert.deepEqual(errors,[]);assert.equal(sources.length,1);assert.deepEqual(sources[0].bytes,image);
 capture({files:[],getData:type=>type==='text/html'?'<img src="'+dataUrl+'">':''});
 assert.deepEqual((await decodeDrop(await api.drop([]))).sources[0].bytes,image);
 capture({files:[{name:'expired',size:30,arrayBuffer(){throw Error('no access')}}],
    getData:type=>type==='text/plain'?dataUrl:''});
 const recovered=await decodeDrop(await api.drop([]));
 assert.equal(recovered.errors.length,0);assert.deepEqual(recovered.sources[0].bytes,image);
});
test('内部拖出回到原窗口不产生重复导入，旧拖出标记不会拦截不同文件，进度可解绑',async()=>{
 const {api,capture,calls,events}=preload();
 const p='D:\\资料\\聊天截图.png';
 capture({files:[{nativePath:p}]});
 const skipped=await api.drop([],p);assert.equal(skipped.pending.length,0);assert.equal(calls.length,0);
 capture({files:[{nativePath:p},{nativePath:p}]});
 const payload=await api.drop([],'D:\\发出.webp');
 assert.deepEqual([...payload.paths],[p]);assert.equal(calls.length,1);
 const log=[];const off=api.onImportProgress(status=>log.push(status.files));
 events.emit('import-progress',null,{files:3});off();events.emit('import-progress',null,{files:8});
 assert.deepEqual(log,[3]);
 await api.createLibrary('新库','D:\\素材');await api.chooseLibraryBase();await api.cancelImport();
 assert.deepEqual(calls.map(c=>c[0]),['drop','createLibrary','chooseLibraryBase','cancelImport']);
});
