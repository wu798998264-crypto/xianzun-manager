'use strict';
const {contextBridge,ipcRenderer,webUtils}=require('electron');
const api={};for(const key of ['state','scan','stopScan','command','createLibrary','chooseLibraryBase','openLibrary','ensureLibrary','createSubLibrary','renameLibrary','deleteLibrary','cancelImport','setRoots','import','paste','pref','link','record','file','folder','rename','trash'])api[key]=(...args)=>ipcRenderer.invoke(key,...args);
api.drag=p=>ipcRenderer.send('drag',p);
api.playback=(rate,file)=>ipcRenderer.invoke('playback',rate,file);
// DataTransfer is only readable during the native drop event. Capture it in
// the isolated world, before crossing contextBridge or awaiting any I/O.
const maxImage=32*1024*1024;
function snapshot(transfer) {
 const paths=new Set(), files=Array.from(transfer.files||[]), errors=[], urls=[], reads=[];
 const items=Array.from(transfer.items||[]).filter(i=>i.kind==='file');
 if(items.length>files.length)for(const item of items){
  try {const f=item.getAsFile();if(f&&!files.includes(f))files.push(f)} catch {}
 }
 let total=0;
 for(const file of files){
  let nativePath;
  try {nativePath=webUtils.getPathForFile(file)} catch {}
  if(nativePath){paths.add(nativePath);continue}
  if(!file.size || typeof file.arrayBuffer!=='function'){errors.push('聊天软件没有提供可读取的图片，请复制图片后粘贴。');continue}
  if(file.size>maxImage||total+file.size>2*maxImage){errors.push('拖入的图片过大，请先保存为文件再导入。');continue}
  total+=file.size;
  reads.push((async()=>{
   try {return {name:file.name,bytes:new Uint8Array(await file.arrayBuffer())}}
   catch {errors.push('无法读取聊天图片，请复制图片后粘贴。');return null}
  })());
 }
 const read=type=>{try{return transfer.getData(type)||''}catch{return ''}};
 const seen=new Set();
 let urlSize=0;
 function add(raw,image=false){
  if(!raw)return;
  const url=raw.trim();
  if(!url||seen.has(url)||!/^(?:https?:\/\/|file:|data:image\/|blob:|[a-z]:[\\/]|\/[^/])/i.test(url))return;
  seen.add(url);
  if(urls.length>=16||(urlSize+=url.length)>maxImage*2){if(!errors.includes('图片链接过多或过大，请分批拖入。'))errors.push('图片链接过多或过大，请分批拖入。');return}
  urls.push({url,image});
 }
 const html=read('text/html');
 if(html&&html.length<=maxImage*2){
  // A detached template is inert. It must never be added to the live page.
  const t=document.createElement('template'); t.innerHTML=html;
  for(const img of t.content.querySelectorAll('img')){
   add(img.getAttribute('src'),true);
   add(img.getAttribute('data-src'),true);
  }
 }
 const download=read('DownloadURL').match(/^image\/[\w+.-]+:[^:]*:(.+)$/i);
 if(download)add(download[1],true);
 for(const line of read('text/uri-list').split(/\r?\n/))if(!line.startsWith('#'))add(line);
 add(read('text/x-moz-url').split(/\r?\n/)[0]);
 add(read('text/plain'));
 return {paths:[...paths],urls,reads,errors};
}
let captured=null;
window.addEventListener('drop',event=>{
 if(!event.dataTransfer)return;
 const current=captured=snapshot(event.dataTransfer);
 setTimeout(()=>{if(captured===current)captured=null},0);
},true);
api.drop=async(files,outgoing)=>{
 const data=captured||snapshot(files?.files?files:{files});
 captured=null;
 const {paths,urls,errors,reads}=data;
 if(outgoing&&!reads.length){
  const exported=new Set(Array.isArray(outgoing)?outgoing:[outgoing]);
  if(paths.length===exported.size&&paths.every(p=>exported.has(p)))return {pending:[],errors:[]};
 }
 const images=(await Promise.all(reads)).filter(Boolean);
 return ipcRenderer.invoke('drop',{paths,images,urls,errors});
};
for(const [fn,channel] of Object.entries({onState:'state',onIndex:'indexed',onLibraryChange:'library-change',onScan:'scan-progress',onImportProgress:'import-progress',onUpdate:'update',onNotice:'notice',onPlayback:'playback',onExport:'export-start',onExportEnd:'export-end',onRemoval:'removal'})){
 api[fn]=cb=>{const sub=(_,value)=>cb(value);ipcRenderer.on(channel,sub);return ()=>ipcRenderer.removeListener(channel,sub)}
}
contextBridge.exposeInMainWorld('api',api);
