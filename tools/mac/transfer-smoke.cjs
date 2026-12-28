'use strict';

// Exercise Chromium's real redirect and Range handling without a public
// release, a real installation, or any changes to the system's network.
const {net}=require('electron');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const {macProvider,artifact}=require('../../src/mac-updates.cjs');
const {createUpdates}=require('../../src/updates.cjs');

module.exports=async function transferSmoke(temp){
  const dir=fs.mkdtempSync(path.join(temp,'range-check-'));
  const bytes=Buffer.alloc(196617,33),cut=49215;
  bytes.fill(97,cut);bytes[bytes.length-1]=35;
  const digest='sha256:'+createHash('sha256').update(bytes).digest('hex');
  const fixture={tag_name:'v9.1.0',assets:[{name:artifact,size:bytes.length,digest}]};
  const observed=[];
  const server=http.createServer((req,res)=>{
    if(req.url==='/asset'){res.writeHead(302,{Location:'/file'});res.end();return}
    if(req.url!=='/file'){res.writeHead(404);res.end();return}
    observed.push(req.headers.range||'');
    if(observed.length===1){
      res.writeHead(200,{'Content-Type':'application/octet-stream'});
      res.write(bytes.subarray(0,cut));res.end();return;
    }
    res.writeHead(206,{'Content-Range':'bytes '+cut+'-'+(bytes.length-1)+'/'+bytes.length,
      'Content-Length':bytes.length-cut,'Content-Type':'application/octet-stream'});
    res.end(bytes.subarray(cut));
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  try{
    const repo='example/test',app={getVersion:()=>'1.0.0',getPath:()=>dir,isPackaged:true};
    const provider=macProvider({app,repo,shell:{openPath:assert.fail},idleMs:5000,retryDelayMs:5,
      fetch:async()=>Response.json(fixture),
      downloadFetch:(_url,opts)=>net.fetch('http://127.0.0.1:'+server.address().port+'/asset',opts)});
    const updates=createUpdates({app,repo,autoUpdater:provider});
    assert.equal((await updates.check()).status,'available');
    const result=await updates.download();
    assert.deepEqual(observed,['','bytes='+cut+'-']);
    assert.equal(result.status,'ready',result.message);
    assert.deepEqual(fs.readFileSync(path.join(dir,'updates','ZhichuangManager-9.1.0.dmg')),bytes);
    console.log('PASS Mac updater: Chromium redirects, interrupted response, Range resume and verified file');
  }finally{server.closeAllConnections();server.close()}
};
