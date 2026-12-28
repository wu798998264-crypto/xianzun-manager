'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const tempDir=require('node:os').tmpdir();
const {fileURLToPath}=require('node:url');
const {createHash}=require('node:crypto');
const dns=require('node:dns/promises');
const {isIP}=require('node:net');
const http=require('node:http'),https=require('node:https');
const maxImage=32*1024*1024, maxBatch=2*maxImage;
const unavailable='聊天软件没有提供可读取的图片，请复制图片后粘贴，或保存图片后导入。';
const tooLarge='聊天图片过大，请先保存为文件后导入。';
const blocked='仅能导入公开的图片链接，请复制图片本身后粘贴。';
const supported=/\.(?:jpe?g|jfif|png|apng|gif|webp|bmp|avif|hei[cf]|tiff?|ico)$/i;

// A filename or a chat client's advertised MIME type may be missing or wrong.
// Never write downloaded bytes as a script, document, shortcut or executable.
function raster(b){
  if(b.length<12)return '';
  const head=b.toString('latin1',0,12);
  if(head.startsWith('\x89PNG\r\n\x1a\n')&&b.length>=33&&b.toString('ascii',12,16)==='IHDR')return 'png';
  if(head.startsWith('\xff\xd8\xff')&&b.length>=16)return 'jpg';
  if(/^GIF8[79]a/.test(head)&&b.length>=13)return 'gif';
  if(head.startsWith('RIFF')&&head.endsWith('WEBP')&&b.length>=20)return 'webp';
  if(head.startsWith('BM')&&b.length>=26)return 'bmp';
  if(head.startsWith('II*\0')||head.startsWith('MM\0*'))return 'tif';
  if(head.startsWith('\0\0\x01\0')&&b.length>=22&&b.readUInt16LE(4)>0)return 'ico';
  if(head.slice(4,8)==='ftyp'){
    if(/^avi[fs]$/.test(head.slice(8)))return 'avif';
    if(/^(?:hei[cfms]|mif1|msf1)$/.test(head.slice(8)))return 'heic';
  }
  return '';
}
function fileName(name,ext){
  const leaf=path.win32.basename(typeof name==='string'?name:'');
  let stem=leaf.slice(0,leaf.length-path.win32.extname(leaf).length)
    .replace(/[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'_').slice(0,100).trim().replace(/[. ]+$/,'');
  if(!stem||/^(?:con|aux|prn|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$) *(?:\.|$)/i.test(stem))
    stem='聊天图片-'+new Date().toISOString().replace(/[-:]/g,'').replace('T','-').slice(0,15);
  return stem+'.'+ext;
}
function publicV4(address){
  if(isIP(address)!==4||address==='168.63.129.16')return false;
  const [a,b,c]=address.split('.').map(Number);
  return !(a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<=127||a===169&&b===254||
    a===172&&b>=16&&b<=31||a===192&&(b===168||b===0&&(c===0||c===2)||b===88&&c===99)||
    a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
}
async function fetchImage(url,signal){
  const host=url.hostname;
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.port||
      /(?:^|\.)(?:localhost|local|internal|home|lan)\.?$/i.test(host)||!host.includes('.')||
      host.startsWith('['))throw Error(blocked);
  // Resolve once, pin the checked public IPv4 address and preserve the original
  // host for VirtualHost/TLS. No redirects, browser session, credentials or proxy.
  signal.throwIfAborted();
  const address=isIP(host)?host:await new Promise((resolve,reject)=>{
    const cancel=()=>reject(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
    dns.lookup(host,{family:4}).then(result=>resolve(result.address),reject)
      .finally(()=>signal.removeEventListener('abort',cancel));
  });
  if(!publicV4(address))throw Error(blocked);
  signal.throwIfAborted();
  const transport=url.protocol==='https:'?https:http;
  const response=await new Promise((resolve,reject)=>{
    const req=transport.get(url,{signal,agent:false,family:4,
      lookup:(_host,_options,done)=>done(null,address,4),
      headers:{Accept:'image/*','Accept-Encoding':'identity'}},resolve);
    req.on('error',reject);
  });
  try{
    const type=String(response.headers['content-type']||'').split(';')[0].trim().toLowerCase();
    if(response.statusCode!==200||!(type.startsWith('image/')||type==='application/octet-stream'))throw Error(unavailable);
    if(Number(response.headers['content-length'])>maxImage)throw Error(tooLarge);
    const chunks=[];let size=0;
    for await(const chunk of response){
      size+=chunk.length;
      if(size>maxImage)throw Error(tooLarge);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks,size);
  }finally{response.destroy()}
}
function fromDataUrl(raw){
  if(raw.length>Math.ceil(maxImage/3)*4+512)throw Error(tooLarge);
  const comma=raw.indexOf(',');
  if(comma<0||comma>256||!/^data:image\/[\w+.-]+(?:;[\w=.-]+)*;base64$/i.test(raw.slice(0,comma)))throw Error(unavailable);
  return Buffer.from(raw.slice(comma+1),'base64');
}
async function readRaster(file,stat,signal){
  if(!stat.isFile()||stat.isSymbolicLink()||!stat.size||stat.size>maxImage)throw Error(stat.size>maxImage?tooLarge:unavailable);
  const handle=await fs.open(file,'r');
  try{
    const actual=await handle.stat();
    if(!actual.isFile()||actual.size!==stat.size||actual.ino!==stat.ino||actual.dev!==stat.dev)throw Error(unavailable);
    const prefix=Buffer.alloc(Math.min(actual.size,40));
    const {bytesRead}=await handle.read(prefix,0,prefix.length,0);
    if(!raster(prefix.subarray(0,bytesRead)))return null;
    const buffer=Buffer.allocUnsafe(actual.size);
    prefix.copy(buffer,0,0,bytesRead);
    let offset=bytesRead;
    while(offset<buffer.length){
      signal?.throwIfAborted();
      const {bytesRead}=await handle.read(buffer,offset,buffer.length-offset,offset);
      if(!bytesRead)throw Error(unavailable);
      offset+=bytesRead;
    }
    return buffer;
  }finally{await handle.close()}
}
function isPath(file){
  if(typeof file!=='string'||file.includes('\0')||!path.isAbsolute(file))return false;
  if(process.platform!=='win32')return true;
  return /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/?.][^\\/]*[\\/][^\\/]+)/i.test(file)&&!file.slice(2).includes(':');
}
async function decodeDrop(payload,{signal}={}){
  if(Array.isArray(payload))payload={paths:payload};
  const list=key=>Array.isArray(payload?.[key])?payload[key]:[];
  const errors=new Set(list('errors').filter(s=>typeof s==='string').slice(0,16).map(s=>s.slice(0,240)));
  const sources=[],seen=new Set(),hashes=new Set();
  let total=0;
  function addImage(input,name){
    if(!(input instanceof Uint8Array)||!input.byteLength)throw Error(unavailable);
    if(input.byteLength>maxImage||total+input.byteLength>maxBatch)throw Error(tooLarge);
    const bytes=Buffer.from(input.buffer,input.byteOffset,input.byteLength);
    const ext=raster(bytes);
    if(!ext)throw Error(unavailable);
    const digest=createHash('sha256').update(bytes).digest('hex');
    if(hashes.has(digest))return;
    total+=bytes.length;hashes.add(digest);
    sources.push({name:fileName(name,ext),bytes});
  }
  for(const file of list('paths')){
    signal?.throwIfAborted();
    if(!isPath(file)){errors.add('未能读取拖入的本地路径。');continue}
    const resolved=path.resolve(file),id=process.platform==='win32'?resolved.toLowerCase():resolved;
    if(seen.has(id))continue;
    seen.add(id);
    try{
      const stat=await fs.lstat(resolved);
      if(stat.isSymbolicLink()||!(stat.isFile()||stat.isDirectory())){errors.add('已跳过链接或特殊文件。');continue}
      const cache=/^(?:|\.(?:dat|tmp|cache|blob|image|bin))$/i.test(path.extname(resolved));
      const rel=path.relative(tempDir,resolved);
      // A native drag can point at a short-lived file which disappears while
      // the user names a new library. Snapshot a single temporary image now.
      const ephemeral=list('paths').length===1&&supported.test(resolved)&&!path.isAbsolute(rel)&&!rel.startsWith('..'+path.sep);
      if(stat.isFile()&&stat.size&&stat.size<=maxImage&&(cache||ephemeral)){
        const bytes=await readRaster(resolved,stat,signal);
        if(bytes){addImage(bytes,path.basename(resolved));continue}
      }
      if(stat.isFile()&&cache&&list('paths').length===1){
        // Some clients accompany an unreadable cache placeholder with the
        // actual image in the HTML drag representation.
        const embedded=list('urls').slice(0,16).find(item=>typeof item?.url==='string'&&/^data:image\//i.test(item.url));
        if(embedded){
          try{addImage(fromDataUrl(embedded.url),path.basename(resolved));continue}
          catch{/* Preserve the supplied local file if the alternative is invalid. */}
        }
      }
      sources.push(resolved);
    }catch(e){
      signal?.throwIfAborted();
      errors.add(e.message===tooLarge?tooLarge:'无法读取“'+path.basename(file)+'”，请确认文件仍然可用。');
    }
  }
  for(const image of list('images')){
    try{addImage(image?.bytes,image?.name)}catch(e){errors.add(e.message)}
  }
  // A single drag often advertises a temp file, an HTML image and its web
  // address. Prefer the payload already supplied by the user and never make
  // a network request when there is a usable local representation.
  if(!sources.length){
    const fallbackErrors=new Set(),links=list('urls').slice(0,16);
    // Prefer embedded data or local image bytes to alternate web URLs. Do
    // not fetch a link's preview and its canonical URL for the same image.
    const rank=entry=>typeof entry?.url!=='string'?4:
      /^data:image\//i.test(entry.url)?0:
      /^file:/i.test(entry.url)||path.isAbsolute(entry.url)?1:entry.image===true?2:3;
    links.sort((a,b)=>rank(a)-rank(b));
    let usedRank=Infinity;
    const until=AbortSignal.timeout(15000);
    const deadline=signal?AbortSignal.any([signal,until]):until;
    for(const link of links){
      signal?.throwIfAborted();
      const raw=link?.url;
      if(rank(link)>usedRank)break;
      if(typeof raw!=='string'||!raw||seen.has(raw))continue;
      seen.add(raw);
      try{
        if(/^data:image\//i.test(raw)){addImage(fromDataUrl(raw));usedRank=0;continue}
        if(raw.length>16384)throw Error(unavailable);
        if(/^file:/i.test(raw)||path.isAbsolute(raw)){
          const file=/^file:/i.test(raw)?fileURLToPath(raw):raw;
          if(!isPath(file)||/^[\\/]{2}/.test(file))throw Error(unavailable);
          const stat=await fs.lstat(file);
          addImage(await readRaster(file,stat,signal),path.basename(file));
          usedRank=1;
          continue;
        }
        const url=new URL(raw);
        if(!['http:','https:'].includes(url.protocol)||!(link.image===true||supported.test(url.pathname)))throw Error(unavailable);
        const bytes=await fetchImage(url,deadline);
        let name=path.posix.basename(url.pathname);
        try{name=decodeURIComponent(name)}catch{}
        addImage(bytes,name);
        usedRank=rank(link);
      }catch(e){
        signal?.throwIfAborted();
        fallbackErrors.add([tooLarge,blocked].includes(e.message)?e.message:unavailable);
      }
    }
    if(sources.length)errors.clear();
    else for(const reason of fallbackErrors)errors.add(reason);
  }
  if(!sources.length&&!errors.size)errors.add(unavailable);
  return {sources,errors:[...errors]};
}

module.exports={decodeDrop};
