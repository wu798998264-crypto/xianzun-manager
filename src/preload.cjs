'use strict';
const {contextBridge,ipcRenderer,webUtils}=require('electron');
const api={};for(const key of ['state','scan','command','pickRoots','setRoots','import','paste','pref','link','record','file','folder','rename','trash'])api[key]=(...args)=>ipcRenderer.invoke(key,...args);
api.drag=p=>ipcRenderer.send('drag',p);
api.drop=files=>ipcRenderer.invoke('drop',Array.from(files,f=>webUtils.getPathForFile(f)).filter(Boolean));
for(const [fn,channel] of Object.entries({onState:'state',onIndex:'indexed',onChange:'external-change',onUpdate:'update',onNotice:'notice'})){
 api[fn]=cb=>{const sub=(_,value)=>cb(value);ipcRenderer.on(channel,sub);return ()=>ipcRenderer.removeListener(channel,sub)}
}
contextBridge.exposeInMainWorld('api',api);
