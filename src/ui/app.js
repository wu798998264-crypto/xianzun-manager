(() => {
'use strict';
const api=window.api,$=id=>document.getElementById(id),qs=(s,t=document)=>t.querySelector(s),qa=(s,t=document)=>[...t.querySelectorAll(s)];
const esc=s=>String(s??'').replace(/[&<>"']/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[k]));
const ic=k=>'<i data-lucide="'+k+'"></i>';
const svgCache=new Map();
function icons(ctx=document){for(const el of qa('i[data-lucide]',ctx)){
 const k=el.dataset.lucide;if(!svgCache.has(k)){
 const name=k.split('-').map(t=>t[0].toUpperCase()+t.slice(1)).join('');const node=lucide.icons[name]||lucide.icons.Circle;
 const svg=lucide.createElement(node);svg.classList.add('lucide');svg.setAttribute('aria-hidden','true');svgCache.set(k,svg)}
 el.replaceWith(svgCache.get(k).cloneNode(true))}}
const btn=(id,icon,title,cls='icon')=>'<button class="'+cls+'" data-op="'+id+'" title="'+esc(title)+'" aria-label="'+esc(title)+'">'+ic(icon)+'</button>';
const fmt=s=>s<1024?s+' B':s<1048576?(s/1024).toFixed(1)+' KB':s<1073741824?(s/1048576).toFixed(1)+' MB':(s/1073741824).toFixed(2)+' GB';
const last=p=>p.split(/[\\/]/).pop(),label=(r)=>r.ext?r.name.slice(0,-r.ext.length-1):r.name;
const source=(r,mode='original',p=r.preview||r.path)=>'asset://local/media?path='+encodeURIComponent(p)+'&mode='+mode+'&v='+r.mtime+'-'+r.previewSize+'-'+revision;
const remoteFile=r=>/^[\\/]{2}/.test(r.path)||mac&&r.path.startsWith('/Volumes/');
let mac=false,platformLabel='Windows x64';
const commandKey=e=>mac?e.metaKey:e.ctrlKey;
const wording=text=>mac?text.replaceAll('Ctrl','⌘')
 .replaceAll('Windows x64','Mac 通用版').replaceAll('Windows','macOS').replaceAll('任务栏','程序坞')
 .replaceAll('回收站','废纸篓').replaceAll('托盘','菜单栏'):text;
const modes={all:['全部','layout-grid'],asset:['图片','image'],audio:['音频','audio-lines'],video:['视频','video'],file:['其他','file-text']};
const skinNames={
 lightAudioSkin:{original:'原色',mint:'薄荷青',peach:'桃花粉',butter:'奶杏黄'},
 darkAudioSkin:{sky:'晴夜蓝',ice:'冰透紫',sunset:'霞光粉',twilight:'星幕紫'}
};
const skinKey=()=>prefs.theme==='dark'?'darkAudioSkin':'lightAudioSkin';
function applySkin(){
 const key=skinKey(),names=skinNames[key];
 const selected=Object.hasOwn(names,prefs[key])?prefs[key]:(key==='darkAudioSkin'?'ice':'original');
 document.documentElement.dataset.audioSkin=selected;
 const group=$('skinOptions');
 if(!group)return;
 if(group.dataset.key!==key){
  group.dataset.key=key;
  group.innerHTML=Object.entries(names).map(([value,label])=>
   '<label class="skinOption"><input type="radio" name="audioSkin" value="'+value+'">'+
   '<span class="skinPreview" data-audio-skin="'+value+'" aria-hidden="true">'+ic('audio-lines')+
    '<span class="skinBar"></span><span class="skinCheck">'+ic('check')+'</span></span>'+
   '<span class="skinName">'+label+'</span></label>').join('');
  icons(group);
 }
 for(const input of qa('input',group))input.checked=input.value===selected;
}
const defaults={theme:'light',nav:'left',size:4,bg:'auto',scope:'all',audio:'click',gif:200,autoUpdate:false,updateReminder:true,showTray:true,startMinimized:false,rememberWindow:true,showLauncher:true,closeBehavior:'tray',sort:'dir-asc',fit:'contain',leftWidth:224};
const navs={all:['全部素材','layers-3'],fav:['我的收藏','star'],recent:['最近使用','history']};
const sortNames={dir:'目录',name:'名称',size:'大小',ctime:'创建时间',mtime:'修改时间'};
const cmp=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'}),pop=$('popover'),dialog=$('dialog'),view=$('viewer'),grid=$('grid');
let state,prefs,db={items:[],folders:[],errors:[]},now='all',kind='all',order=['all'],pos=0,visible=[],current=null,viewerItem=null,menuItem=null,toastTimer,revision=0,topFolded=false,activeAudio=null,scanBusy=false,paintId=0,selectedRoot=null,lastUpdate;
// Expansion belongs to this window. Loading an index or selecting a folder
// must never open a branch the user left closed.
const expanded=new Set();
let savingRoots=false,copyingBatch=false,scanId=0,cancelledScan=0,routeAfterScan=null;
let metrics=null,virtual=false,frame=0,band='',folderLimit=240;
let byFolder=new Map(),childMap=new Map(),filesByFolder=new Map(),starSet=new Set(),itemsByPath=new Map(),busyFilter=false;
const selection=new Set();
let scroller=$('scroller'),probeAudio,probeRemote;
const playback=window.createPlayback({api,grid,view,entry,error,onClose:scheduleAnnouncement});
// Owned by this renderer only. Capture the rendered view, since inputs can
// already contain a different folder, filter or a pending search string.
const pagePositions=new Map(),searchPositions=new Map(),pageKinds=new Map();
let displayedView=null;
function rememberPosition(){
 if(!displayedView||!metrics||!visible.length)return;
 const {store,key}=displayedView,{columns,stride}=metrics;
 const top=scroller.scrollTop;
 store.delete(key);
 if(top<=0)return;
 const row=Math.floor(top/stride),index=Math.min(row*columns,visible.length-1);
 store.set(key,{top,index,path:visible[index].path,columns,stride,fraction:top/stride-row,
  bottom:scroller.scrollHeight-scroller.clientHeight-top<=1,count:visible.length});
 // A long sequence of typed searches must not displace folder positions.
 if(store===searchPositions&&store.size>80)store.delete(store.keys().next().value)
}
function positionFor(rows,place){
 if(!place||!metrics||!rows.length)return 0;
 const {columns,stride}=metrics;
 if(place.bottom&&place.count===rows.length)return Math.ceil(rows.length/columns)*stride;
 let i=place.index;
 if(rows[i]?.path!==place.path){
  const moved=rows.findIndex(r=>r.path===place.path);
  i=moved<0?Math.min(i,rows.length-1):moved
 }
 if(i===place.index&&columns===place.columns&&stride===place.stride)return place.top;
 return (Math.floor(i/columns)+place.fraction)*stride
}
let batching=false,rangeStart=null,dragged=false;
const singleTip=$('statusTip').textContent;

function updateBatchBar(){
 $('normalOps').hidden=batching;
 $('batchBar').hidden=!batching;
 grid.classList.toggle('batching',batching);
 $('clearRecords').hidden=batching||!['fav','recent'].includes(now)||!!$('query').value.trim();
 $('statusTip').hidden=!$('clearRecords').hidden;
 if(!batching){$('statusTip').textContent=singleTip;return}
 const count=selection.size,shown=visible.reduce((n,r)=>n+Number(selection.has(r.path)),0);
 const outside=count-shown;
 $('batchCount').textContent='已选 '+count+' 项';
 $('batchHandle').draggable=count>0;
 $('batchHandle').title=count?'拖出全部 '+count+' 项'+(outside?'，含其他视图中的 '+outside+' 项':''):'先勾选需要的素材';
 $('selectVisible').disabled=!visible.length;
 $('selectVisible').textContent=shown&&shown===visible.length?'取消全选':'全选当前';
 $('clearSelection').disabled=!count;
 $('copySelection').disabled=copyingBatch||!count;
 $('statusTip').textContent=wording((outside?'另有 '+outside+' 项不在当前列表　·　':'')+
   (count?'拖动已选卡片或上方计数可一起拖出　·　Ctrl + C 复制　·　Esc 退出':'点击勾选　·　按住 Shift 连选　·　Ctrl + A 全选当前　·　Esc 退出'))
}
function syncSelection(){
 for(const el of grid.children){
  const selected=selection.has(entry(el).path);
  el.classList.toggle('picked',selected);
  qs('.pick',el).checked=selected;
 }
 updateBatchBar()
}
function setBatch(on){
 batching=on;rangeStart=null;
 if(!on)selection.clear();
 syncSelection()
}
function toggleItem(r,range){
 if(!batching)batching=true;
 const start=range&&rangeStart?visible.findIndex(item=>item.path===rangeStart):-1;
 const end=visible.indexOf(r);
 if(start>=0&&end>=0&&start!==end){
  for(let i=Math.min(start,end);i<=Math.max(start,end);i++)selection.add(visible[i].path)
 }else{
  if(selection.has(r.path))selection.delete(r.path);else selection.add(r.path);
  rangeStart=r.path
 }
 syncSelection()
}
function selectVisible(toggle){
 batching=true;rangeStart=null;
 const remove=toggle&&visible.every(r=>selection.has(r.path));
 for(const r of visible)if(remove)selection.delete(r.path);else selection.add(r.path);
 syncSelection()
}
async function copySelection(){
 if(copyingBatch)return;
 const files=[...selection];
 if(!files.length)return toast('请先勾选要复制的素材');
 const button=$('copySelection'),text=button.innerHTML;
 copyingBatch=true;button.disabled=true;button.textContent='复制中…';
 try{
  await api.file('copy-many',files);
  toast(wording('已复制 '+files.length+' 个文件　·　Ctrl + V 粘贴'))
 }finally{copyingBatch=false;button.innerHTML=text;button.disabled=!selection.size}
}
function toast(t){clearTimeout(toastTimer);const box=$('toast');if(view.open)view.append(box);else if(dialog.open)dialog.append(box);else document.body.append(box);box.textContent=String(t);box.hidden=false;toastTimer=setTimeout(()=>box.hidden=true,3200)}
function restoreToast(){if($('toast'))document.body.append($('toast'))}
const errorMessage=e=>(e?.message||String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');
function error(e){toast(errorMessage(e))}
window.addEventListener('unhandledrejection',e=>{error(e.reason);e.preventDefault()});
function setPref(k,v){prefs[k]=v;state.prefs[k]=v;apply();return api.pref(k,v)}
function apply(){
 const h=document.documentElement;h.classList.toggle('dark',prefs.theme==='dark');h.classList.toggle('right',prefs.nav==='right');h.classList.toggle('top',prefs.nav==='top');
 applySkin();
 h.style.setProperty('--sidebar',Math.max(192,Math.min(prefs.leftWidth,innerWidth*.32,390))+'px');
 h.style.setProperty('--fit',prefs.fit);h.style.setProperty('--backdrop',({auto:'var(--field)',black:'#101114',white:'#fff',gray:'#888e96',green:'#20ba77'})[prefs.bg]||'var(--field)');
 $('layoutSwitch').innerHTML=ic('panel-'+prefs.nav);$('layoutSwitch').title='切换目录位置 · 当前'+({top:'顶部',left:'左侧',right:'右侧'})[prefs.nav];icons($('layoutSwitch'));
 $('theme').innerHTML=ic(prefs.theme==='dark'?'sun':'moon');icons($('theme'));$('scope').value=prefs.scope;$('size').value=prefs.size;$('sort').value=prefs.sort;layout()
}
function layout(){
 const width=grid.getBoundingClientRect().width;if(!width)return;
 const gap=parseFloat(getComputedStyle(grid).columnGap);
 const n=Math.max(1,Math.floor((width+gap)/(145+prefs.size*34)));
 grid.style.setProperty('--cols',n);
 // A skipped (content-visibility) row must reserve exactly the same space as
 // a decoded one, even far down a library. The footer has a fixed CSS height.
 const cell=(width-gap*(n-1))/n,height=cell*9/16+42;
 grid.style.setProperty('--tile-height',height+'px');
 grid.style.setProperty('--tile-width',cell+'px');
 const previous=metrics;
 metrics={columns:n,step:cell+gap,stride:height+parseFloat(getComputedStyle(grid).rowGap),height};
 if(virtual&&(!previous||previous.columns!==n||previous.height!==height)){
  const anchor=previous?Math.floor(scroller.scrollTop/previous.stride)*previous.columns:0;
  sizeVirtual();
  if(previous)scroller.scrollTop=Math.floor(anchor/n)*metrics.stride+scroller.scrollTop%previous.stride;
  drawVirtual(true)
 }
}
function route(id,back=false){
 if(!navs[id]&&!byFolder.has(id))id='all';
 if(!back&&now!==id){order.splice(pos+1);order.push(id);pos++}
 now=id;
 if(prefs.nav==='top')$('folderQuery').value='';
 if(byFolder.has(id)){
  topFolded=false;selectedRoot=id;
  // Opening a library and expanding it are independent. Only reveal its
  // ancestors when revisiting it through history or the horizontal bar.
  if(!$('folderQuery').value.trim()&&(back||prefs.nav==='top'))
   for(let f=byFolder.get(id);f?.parent;f=byFolder.get(f.parent))expanded.add(f.parent);
 }
 $('query').value='';kind=pageKinds.get(id)||'all';render(true)
}
function listFor(id){
 if(id==='all')return db.items;
 if(id==='fav')return state.stars.map(p=>itemsByPath.get(p)).filter(Boolean);
 if(id==='recent')return state.recent.map(p=>itemsByPath.get(p)).filter(Boolean);
 return filesByFolder.get(id)||[]
}
const directCount=id=>filesByFolder.get(id)?.length||0;
function hasOpenRoot(){
 return (childMap.get('')||[]).some(r=>expanded.has(r.path)&&childMap.has(r.path))
}
const moreFolders='<button class="nav moreFolders" data-op="more-folders">'+ic('chevrons-down')+'显示更多目录</button>';
const quickTitle=(id,count)=>navs[id][0]+' · '+count;
function navButton(id,name,icon,count,selected,options={}){
 const folder=byFolder.has(id),key=esc(id);
 return '<button data-route="'+key+'"'+(folder?' data-folder="'+key+'"':'')+
  (now===id?' aria-current="page"':'')+' class="nav '+(selected?'chosen ':'')+(options.cls||'')+
  '" title="'+(folder?key:esc(options.title||name))+'"'+(options.attrs||'')+'>'+
  (options.leading||'')+(icon?ic(icon):'')+'<span class="label">'+esc(name)+'</span><small>'+count+'</small>'+(options.after||'')+'</button>'
}
function sideFolders(roots,q,current){
 const chain=new Set();
 for(let f=current;f;f=byFolder.get(f.parent))chain.add(f.path);
 const stack=roots.map(folder=>({folder,level:0})).reverse(),lines=[];
 let drawn=0,more=false;
 // Use an explicit stack even for "expand all". The number of visible
 // rows is paged, but the hierarchy itself has no application depth limit.
 while(stack.length){
  const {folder:r,level}=stack.pop(),sub=childMap.get(r.path),open=expanded.has(r.path);
  if(!q||r.name.toLowerCase().includes(q)){
   if(level&&++drawn>folderLimit&&!chain.has(r.path)){
    more=true;
    if(!q)continue
   }else{
    const depth=q?0:level;
    const arrow=sub?'<span class="arrow" data-branch="1" title="'+(open?'收起':'展开')+'子库">'+ic(open?'chevron-down':'chevron-right')+'</span>':'';
    const options={cls:'libraryRow'+(level?'':' rootRowNav'),leading:arrow,
     attrs:' data-depth="'+level+'" style="--depth:'+depth+'"'+(sub?' aria-expanded="'+open+'"':'')};
    lines.push(navButton(r.path,r.name,!level||open?'folder-open':'folder',directCount(r.path),now===r.path,options))
   }
  }
  if(sub&&(q||open))for(let i=sub.length-1;i>=0;i--)stack.push({folder:sub[i],level:level+1})
 }
 return lines.join('')+(more?moreFolders:'')
}
function topFolders(q,current){
 // Show one child row at every depth. A leaf stays beside its siblings.
 const level=childMap.has(now)?current:byFolder.get(current?.parent);
 if(!q&&(topFolded||!level))return '';
 const list=q?db.folders.filter(r=>r.name.toLowerCase().includes(q)):childMap.get(level.path)||[];
 const subset=list.slice(0,folderLimit);
 if(current&&!subset.includes(current)&&list.includes(current))subset.push(current);
 let head='';
 if(q)head='<span class="levelLabel">搜索结果</span>';
 else{
  const up=byFolder.get(current.parent);
  if(up)head+='<button class="icon levelUp" data-op="parent-level" data-parent="'+esc(up.path)+'" title="返回「'+esc(up.name)+'」" aria-label="返回上一级">'+ic('arrow-up')+'</button>';
  if(level.parent)head+=navButton(level.path,level.name,'folder-open',directCount(level.path),now===level.path,{cls:'levelName'})+ic('chevron-right');
  else head+='<span class="levelLabel">子库</span>'
 }
 const buttons=subset.map(r=>navButton(r.path,r.name,'folder',directCount(r.path),now===r.path,
  {after:childMap.has(r.path)?'<span class="hasChildren">'+ic('chevron-right')+'</span>':''})).join('');
 return '<div class="level"><div class="levelHead">'+head+'</div><div class="levelTrack">'+
  (buttons||'<small class="noFolder">没有匹配的素材库</small>')+(subset.length<list.length?moreFolders:'')+'</div></div>'
}
function tree(){
 const q=$('folderQuery').value.trim().toLowerCase(),side=prefs.nav!=='top',roots=childMap.get('')||[],current=byFolder.get(now);
 const pane=$('folders'),oldActive=qs('.libraryRow.chosen',pane)?.dataset.route;
 const previous=qs('.levelTrack',pane)?.scrollLeft||0;
 let quick=Object.entries(navs).map(([id,[name,icon]])=>{
  const count=listFor(id).length;
  return navButton(id,name,icon,count,id===now,side?{}:{
   cls:'quickNav',title:quickTitle(id,count),attrs:' aria-label="'+esc(name)+'"'
  })
 }).join(''),out='';
 const sites=state.links.map((l,i)=>'<button class="nav" data-site="'+i+'" title="'+esc(l.url)+'">'+ic('globe')+'<span class="label">'+esc(l.name)+'</span></button>').join('');
 if(side){
  out=sideFolders(roots,q,current)+(q?'':sites);
  if(!out)out='<small class="noFolder">'+(q?'没有匹配的素材库':'暂无可用目录')+'</small>';
 }else{
  if(roots.length||sites)quick+='<span class="rule"></span>';
  quick+=roots.map(r=>navButton(r.path,r.name,'folder-open',directCount(r.path),r.path===current?.root)).join('')+sites;
  out=topFolders(q,current)
 }
 $('foldTop').hidden=!!q||!current||(!current.parent&&!childMap.has(now));
 $('foldTop').title=topFolded?'展开子库栏':'收起子库栏';
 $('foldTop').setAttribute('aria-expanded',String(!topFolded));
 $('fold').title=hasOpenRoot()?'收起所有目录':'展开所有目录';
 $('fold').setAttribute('aria-label',$('fold').title);
 $('fold').disabled=childMap.size<=1;
 $('foldTop').innerHTML=ic(topFolded?'chevrons-down':'chevrons-up');
 pane.hidden=!out;pane.innerHTML=out;
 const scroll=$('quick').scrollLeft;$('quick').innerHTML=quick;$('quick').scrollLeft=scroll;icons($('side'));
 if(side){
  if(!q&&oldActive!==now)qs('.libraryRow.chosen .label',pane)?.scrollIntoView({block:'nearest',inline:'nearest'})
 }else{
  const track=qs('.levelTrack',pane);
  if(track&&track.querySelector('.chosen'))track.scrollLeft=previous;
  for(const button of qa('#quick .chosen,.levelTrack .chosen'))button.scrollIntoView({block:'nearest',inline:'nearest'})
 }
 qs('[data-op=back]').disabled=pos===0;qs('[data-op=forward]').disabled=pos>=order.length-1
}
$('side').addEventListener('wheel',e=>{
 if(prefs?.nav!=='top'||e.ctrlKey||e.deltaX||e.shiftKey)return;
 const strip=e.target.closest('#quick,.levelTrack');
 if(!strip||strip.scrollWidth<=strip.clientWidth)return;
 const before=strip.scrollLeft;
 strip.scrollLeft+=e.deltaY*(e.deltaMode===1?24:e.deltaMode===2?strip.clientWidth:1);
 if(before!==strip.scrollLeft)e.preventDefault()
},{passive:false});
function indexData(data,force=false){
 if(data.id&&data.id<scanId)return;
 force=force||data.force;
 $('empty').classList.remove('scanning');
 db=data;itemsByPath=new Map(db.items.map(r=>[r.path,r]));byFolder=new Map(db.folders.map(r=>[r.path,r]));childMap=new Map();filesByFolder=new Map();
 for(const r of db.folders){if(!childMap.has(r.parent))childMap.set(r.parent,[]);childMap.get(r.parent).push(r)}
 if(!data.partial)for(const path of expanded)if(!byFolder.has(path))expanded.delete(path);
 for(const [parent,children] of childMap)if(parent)children.sort((a,b)=>cmp.compare(a.name,b.name));
 for(const r of db.items){
  if(!filesByFolder.has(r.dir))filesByFolder.set(r.dir,[]);
  filesByFolder.get(r.dir).push(r)
 }
 if(!navs[now]&&!byFolder.has(now)){now='all';order=['all'];pos=0}
 if(order.some(id=>!navs[id]&&!byFolder.has(id))){order=[now];pos=0}
 if(!byFolder.has(selectedRoot))selectedRoot=null;
 if(viewerItem&&!itemsByPath.has(viewerItem.path))view.close();
 else if(viewerItem)viewerItem=itemsByPath.get(viewerItem.path);
 for(const p of selection)if(!itemsByPath.has(p))selection.delete(p);
 if(rangeStart&&!itemsByPath.has(rangeStart))rangeStart=null;
 if(menuItem&&!itemsByPath.has(menuItem.path))closePop();
 render(!force);
 if(routeAfterScan&&byFolder.has(routeAfterScan))showLibrary(routeAfterScan);
 else if(!data.partial&&!scanBusy)routeAfterScan=null;
}
function scanProgress(s){
 if(s.id<scanId)return;
 scanId=s.id;scanBusy=s.running;
 const refresh=qs('[data-op=refresh]');
 refresh.classList.toggle('busy',scanBusy);refresh.disabled=scanBusy;
 const stop=qs('button',$('scanStatus'));
 $('scanStatus').hidden=!scanBusy&&!s.cancelled;
 stop.dataset.op=s.cancelled?'refresh':'stop-scan';
 stop.textContent=s.cancelled?'重新扫描':'停止扫描';
 if(scanBusy){
  $('scanLabel').textContent='扫描中'+(s.total>1?'　'+s.completed+'/'+s.total+' 个素材库':'')+'　'+(s.folders||0).toLocaleString()+' 个目录　'+(s.items||0).toLocaleString()+' 项';
  if(!db.folders.length&&now==='all'&&!$('query').value&&state.roots.some(r=>r.enabled)&&!$('empty').classList.contains('scanning')){
   $('empty').hidden=false;$('empty').classList.add('scanning');
   $('empty').innerHTML=ic('folder-search')+'<b>正在读取素材库</b><span>首批素材就绪后即可浏览，你也可以随时停止扫描。</span>';icons($('empty'))
  }
 }else if(s.cancelled){
  cancelledScan=s.id;routeAfterScan=null;
  $('scanLabel').textContent=db.partial?'扫描已停止，当前仅显示部分结果':'扫描已停止';
  if($('empty').classList.contains('scanning')){$('empty').classList.remove('scanning');render(true)}
  toast('已停止扫描，目录设置已保留。按 F5 可重新扫描')
 }
}
async function refreshLibrary(force=false,initial=false){
 if(scanBusy){if(!initial)toast('正在扫描素材库，可在窗口底部停止');return false}
 if(force){await api.command('clear-cache');revision++}
 const result=await api.scan({events:true,initial,force});
 if(result)indexData(result,force);
 return !cancelledScan||cancelledScan!==scanId
}
window.refreshLibrary=refreshLibrary;
function render(preserve=false){filter(preserve,true)}
function filter(preserve=false,rebuildTree=false){
 clearTimeout(busyFilter);
 const q=$('query').value.trim().toLowerCase(),all=q&&prefs.scope==='all';let rows=listFor(all?'all':now);
 if(!q&&displayedView?.query)kind=pageKinds.get(now)||'all';
 if(!q){if(kind==='all')pageKinds.delete(now);else pageKinds.set(now,kind)}
 const store=q?searchPositions:pagePositions;
 const key=JSON.stringify([all?'global':now,kind,q]);
 const switching=displayedView!==null&&displayedView.key!==key;
 preserve=preserve&&displayedView!==null&&!switching;
 if(!preserve)rememberPosition();
 displayedView={key,store,query:q};
 if(rebuildTree)tree();
 if(q)rows=rows.filter(r=>r.name.toLowerCase().includes(q));
 const count={all:rows.length,asset:0,video:0,audio:0,file:0};rows.forEach(r=>count[r.type]++);
 const name=byFolder.get(now)?.name||navs[now]?.[0]||'全部素材';
 $('name').textContent=q?'搜索结果':name;
 const n=db.folders.filter(f=>!f.parent).length;
 const folder=byFolder.get(now);
 $('crumb').textContent=q?(all?'所有素材库':name)+'　/　“'+$('query').value.trim()+'”':folder?(isManaged(folder)?'':legacyLabel(activeRoot(folder))+'　/　')+now:now==='all'?(n?'本地素材库　/　'+n+' 个库':'图片、音频、视频和其他文件'):now==='fav'?'星标素材　/　按 D 收藏或取消':'最近复制、播放或打开的素材';
 $('crumb').title=$('crumb').textContent;
 $('total').textContent=count[kind]+' 项';
 $('types').innerHTML=Object.entries(modes).filter(([key])=>key!=='file'||count.file||kind==='file').map(([key,[label,ico]])=>'<button data-kind="'+key+'" class="'+(kind===key?'selected':'')+'">'+ic(ico)+label+'<small>'+count[key]+'</small></button>').join('');icons($('types'));
 if(kind!=='all')rows=rows.filter(r=>r.type===kind);else rows=rows.slice();
 const [field,dir]=prefs.sort.split('-');$('sort').disabled=now==='recent'&&!all;
 if(!$('sort').disabled)rows.sort((a,b)=>{const n=['name','dir'].includes(field)?cmp.compare(a[field],b[field]):a[field]-b[field];return (n||cmp.compare(a.name,b.name))*(dir==='asc'?1:-1)});
 const previous=visible;
 visible=rows;
 current=preserve&&current?itemsByPath.get(current.path):null;
 const target=preserve?0:positionFor(rows,store.get(key));
 const windowed=metrics&&(rows.length>120||db.partial&&rows.length>40||virtual&&preserve&&rows.length);
 const rebuild=!preserve||!windowed&&(virtual||!previous.length||!rows.length||!grid.childElementCount);
 if(rebuild)clearCards(switching);
 if(windowed)windowGrid(previous,q,preserve,target);
 else if(rebuild)paint(q,target);
 else reconcile(previous,q);
 $('status').textContent=rows.length.toLocaleString()+' 项　·　'+fmt(rows.reduce((n,r)=>n+r.size,0));
 $('errorInfo').hidden=!db.errors.length;updateBatchBar();
}
function highlighted(name,q){if(!q)return esc(name);let i=name.toLowerCase().indexOf(q);if(i<0)return esc(name);return esc(name.slice(0,i))+'<mark>'+esc(name.slice(i,i+q.length))+'</mark>'+esc(name.slice(i+q.length))}
function fallback(r){return '<div class="placeholder">'+ic(r.type==='video'?'film':'file-image')+'<span>'+esc(r.ext.toUpperCase())+' · 暂无预览</span></div>'}
function tile(r,i,q){
 const audio=r.type==='audio',video=r.type==='video',file=r.type==='file',fav=starSet.has(r.path),gif=r.ext==='gif';
 const media=file?'<div class="fileGlyph">'+ic('file-text')+'<b>'+esc((r.ext||'文件').toUpperCase().slice(0,9))+'</b></div>':audio?'<div class="soundIcon">'+ic('audio-lines')+'</div><span class="mediaHint" hidden></span>':
  '<img draggable="false" loading="lazy" decoding="async" alt="" '+(remoteFile(r)?'data-remote':'src')+'="'+esc(source(r,!remoteFile(r)&&gif&&r.size<=prefs.gif*1024?'original':'thumb'))+'">';
 const play=video?btn('preview','play','打开视频播放器 · 空格','play-video'):audio||file?'':btn('preview','expand','预览大图 · 空格','enlarge');
 const picked=selection.has(r.path);
 // Chromium retargets native control gestures to draggable ancestors. Keep
 // the drag surfaces strictly separate from media, buttons and checkboxes.
 return '<article class="tile card'+(picked?' picked':'')+'" data-id="'+i+'" data-index="'+i+'" data-type="'+r.type+'" tabindex="0" title="'+esc(r.name)+'">'+
  '<div class="cover '+(audio?'audioCover':'')+'">'+media+
  '<span class="fileHandle" draggable="true" aria-hidden="true"></span>'+
  '<input type="checkbox" class="pick" aria-label="选择 '+esc(r.name)+'" '+(picked?'checked':'')+'>'+
  (file?'':'<span class="pill">'+esc(r.ext.toUpperCase())+'</span>')+'<span class="bytes">'+fmt(r.size)+'</span>'+play+
  btn('fav','star',fav?'取消收藏 · D':'收藏 · D','star '+(fav?'faved':''))+'</div>'+
  '<div class="tileInfo"><span class="truncate fileHandle" draggable="true">'+highlighted(r.name,q)+'</span>'+
  (audio||video?'<span class="fileSpeed" title="单独倍速 · 在更多菜单中可恢复跟随全局">'+playback.badge(r.path)+'</span>':'')+
  btn('open','external-link','用系统应用打开原件','icon act')+btn('copy','copy',wording('复制素材 · Ctrl + C'),'icon act')+btn('more','ellipsis','更多操作')+'</div></article>'
}
// A native player owns a shadow tree and a media pipeline. Mount only around
// the viewport, keep the current track alive, and remember paused positions.
const audioPositions=new Map();
const removing=new Set();
api.onRemoval?.(({file,stage})=>{
 const prepare=stage==='prepare';
 if(prepare)removing.add(file);else removing.delete(file);
 if(prepare&&viewerItem?.path===file){stopViewer();view.close()}
 if(!prepare&&stage!=='cancelled'){
  audioPositions.delete(file);playback.forget(file);return
 }
 for(const card of grid.children){
  const item=entry(card);
  if(!item||item.path!==file)continue;
  const cover=qs('.audioCover',card);
  if(!cover)continue;
  if(!prepare){
   if(cover.classList.contains('nearby'))attachPlayer(cover);
   continue
  }
  const m=qs('audio',cover);
  if(!m)continue;
  if(activeAudio===m)activeAudio=null;
  m.pause();m.autoplay=false;
  card.classList.remove('playing');
  if(m.readyState>0)audioPositions.set(file,{mtime:item.mtime,size:item.size,time:m.ended?0:m.currentTime,
   volume:m.volume,muted:m.muted,compatible:!!m.dataset.retry&&!m.error});
  m.remove();m.removeAttribute('src');m.load()
 }
});
const nativeAudio=new Set(['mp3','mp4','m4a','aac','ogg','opus','flac','wav']);
function attachPlayer(cover){
 const existing=qs('audio',cover);if(existing)return existing;
 const r=entry(cover);if(!r||r.type!=='audio'||removing.has(r.path))return;
 const m=document.createElement('audio');
 m.controls=true;m.draggable=false;m.setAttribute('controlslist','nodownload');
 m.setAttribute('aria-label','试听 '+r.name);
 const saved=audioPositions.get(r.path);
 const resume=saved&&saved.mtime===r.mtime&&saved.size===r.size;
 m.preload=resume||!remoteFile(r)&&nativeAudio.has(r.ext)?'metadata':'none';
 if(resume){
  m.muted=saved.muted;m.volume=saved.volume;
  if(saved.time>0)m.addEventListener('loadedmetadata',()=>{
   if(m.isConnected&&m.paused&&m.currentTime===0&&saved.time<m.duration)m.currentTime=saved.time
  },{once:true});
  if(saved.compatible)m.dataset.retry='1'
 }
 playback.bind(m,r);
 m.src=source(r,resume&&saved.compatible?'compatible':'original');
 cover.append(m);return m
}
function releasePlayer(cover){
 const m=qs('audio',cover),r=entry(cover);
 if(!m||!r||!m.paused||m===activeAudio||m===document.activeElement||cover.matches(':focus-within'))return;
 if(m.readyState>0&&(m.dataset.requested||m.currentTime>0||m.volume!==1||m.muted||audioPositions.has(r.path))){
  audioPositions.set(r.path,{mtime:r.mtime,size:r.size,time:m.ended?0:m.currentTime,volume:m.volume,
   muted:m.muted,compatible:!!m.dataset.retry&&!m.error})
 }
 m.remove();m.removeAttribute('src');m.load();
 qs('.mediaHint',cover).hidden=true
}
function nearbyAudio(entries){
 for(const {target,isIntersecting} of entries){
  if(!target.isConnected)continue;
  target.classList.toggle('nearby',isIntersecting);
  if(isIntersecting)attachPlayer(target);else releasePlayer(target)
 }
}
// Start network previews only after a card settles near the viewport.
// A fast pass over hundreds of videos should create no thumbnail backlog.
const remoteTimers=new WeakMap();
function nearbyRemote(entries){
 for(const {target,isIntersecting} of entries){
  clearTimeout(remoteTimers.get(target));
  if(!isIntersecting||!target.isConnected)continue;
  remoteTimers.set(target,setTimeout(()=>{
   probeRemote.unobserve(target);
   if(!target.isConnected||!target.dataset.remote)return;
   target.src=target.dataset.remote;delete target.dataset.remote
  },140))
 }
}
const viewportResize=new ResizeObserver(()=>{layout();scheduleGrid()});
function bindViewport(){
 probeAudio=new IntersectionObserver(nearbyAudio,{root:scroller,rootMargin:'420px 0px'});
 probeRemote=new IntersectionObserver(nearbyRemote,{root:scroller,rootMargin:'100px 0px'});
 viewportResize.observe(scroller);
 scroller.addEventListener('scroll',onGridScroll,{passive:true});
 scroller.addEventListener('wheel',onGridWheel,{passive:false})
}
function clearCards(switching){
 probeAudio.disconnect();probeRemote.disconnect();silence(true);audioPositions.clear();grid.replaceChildren();
 if(!switching)return;
 // A pending native wheel gesture can commit after a route change, even
 // after assigning scrollTop=0. Give the next view its own scroll target.
 // Retain only the offset/anchor per view, never a hidden grid of players.
 if(frame){cancelAnimationFrame(frame);frame=0}
 viewportResize.unobserve(scroller);
 scroller.removeEventListener('scroll',onGridScroll);
 scroller.removeEventListener('wheel',onGridWheel);
 const next=scroller.cloneNode(false);
 next.append(...scroller.childNodes);
 scroller.replaceWith(next);
 scroller=next;
 bindViewport()
}
function observeCards(fragment){
 for(const cover of qa('.audioCover',fragment))probeAudio.observe(cover);
 for(const img of qa('img[data-remote]',fragment))probeRemote.observe(img)
}
function forgetRemote(el){
 const img=qs('img[data-remote]',el);
 if(img){clearTimeout(remoteTimers.get(img));probeRemote.unobserve(img)}
}
function createTiles(start,end,q){
 const temp=document.createElement('template');let markup='';
 for(let i=start;i<end;i++)markup+=tile(visible[i],i,q);
 temp.innerHTML=markup;icons(temp.content);
 observeCards(temp.content);
 return temp.content
}
// The scroll range represents all items, but only the viewport and a small
// buffer own DOM nodes and decoders. A playing or focused control stays mounted.
function sizeVirtual(){
 const rows=Math.ceil(visible.length/metrics.columns);
 grid.style.height=((rows-1)*metrics.stride+metrics.height)+'px'
}
function discardCard(el,remember){
 forgetRemote(el);
 const cover=qs('.audioCover',el);
 if(cover){
  probeAudio.unobserve(cover);
  if(activeAudio&&cover.contains(activeAudio))silence(true);
  if(remember)releasePlayer(cover)
 }
 el.remove()
}
function windowGrid(previous,q,preserve,target){
 ++paintId;band='';
 const top=scroller.scrollTop,{columns,stride}=metrics;
 let offset=0;
 if(preserve){
  const next=new Map(visible.map((r,i)=>[r.path,i]));
  const first=Math.floor(top/stride)*columns;
  let anchored=false;
  for(const el of [...grid.children]){
   const i=+el.dataset.index,old=previous[i],j=old&&next.get(old.path),row=visible[j];
   if(!row||old.mtime!==row.mtime||old.size!==row.size||old.type!==row.type){
    if(old)audioPositions.delete(old.path);
    discardCard(el,false);continue
   }
   if(!anchored&&first>0&&i>=first){
    offset=Math.trunc((j-i)/columns)*stride;anchored=true
   }
   el.dataset.index=el.dataset.id=String(j)
  }
 }
 virtual=true;grid.classList.add('virtual');grid.dataset.query=q;$('empty').hidden=true;
 sizeVirtual();scroller.scrollTop=preserve?top+offset:target;drawVirtual(true)
}
function drawVirtual(force=false){
 if(!virtual)return;
 const {columns,stride,step}=metrics,top=scroller.scrollTop;
 const first=Math.max(0,Math.floor(top/stride)-2)*columns;
 const end=Math.min(visible.length,(Math.ceil((top+scroller.clientHeight)/stride)+2)*columns);
 const range=first+'-'+end;
 if(!force&&band===range)return;
 band=range;
 const mounted=new Map(),wanted=[];
 for(const el of [...grid.children]){
  const i=+el.dataset.index;
  if(i<first||i>=end){
   if(!el.contains(activeAudio)&&!el.contains(document.activeElement)){discardCard(el,true);continue}
   wanted.push(i)
  }
  mounted.set(i,el)
 }
 const temp=document.createElement('template');
 let markup='';
 for(let i=first;i<end;i++){
  wanted.push(i);
  if(!mounted.has(i))markup+=tile(visible[i],i,grid.dataset.query)
 }
 if(markup){
  temp.innerHTML=markup;icons(temp.content);observeCards(temp.content);
  for(const el of temp.content.children){
   mounted.set(+el.dataset.index,el);
  }
 }
 let cursor=grid.firstElementChild;
 for(const i of wanted.sort((a,b)=>a-b)){
  const el=mounted.get(i);
  el.style.top=Math.floor(i/columns)*stride+'px';
  el.style.left=i%columns*step+'px';
  if(el!==cursor){
   if(el.isConnected&&grid.moveBefore)grid.moveBefore(el,cursor);
   else grid.insertBefore(el,cursor)
  }
  cursor=el.nextElementSibling
 }
}
function scheduleGrid(){
 if(!virtual||frame)return;
 frame=requestAnimationFrame(()=>{frame=0;drawVirtual()})
}
function paint(q,target){
 virtual=false;band='';grid.classList.remove('virtual');grid.style.height='';
 grid.dataset.query=q;
 const pid=++paintId;$('empty').hidden=!!visible.length;
 if(!visible.length){
  if(!q&&kind==='all'&&byFolder.has(now)){
   const children=childMap.get(now)?.length||0,managed=isManaged(byFolder.get(now));
   const hint=children?'这里有 '+children+' 个子库，选择子库可查看其中的素材。':
    managed?'直接拖入素材，或右键单击空白处新建子库。':'可在这里新建子库，再把素材导入子库。';
   const action=managed?'<button class="primary" data-op="import">'+ic('import')+'素材导入</button>':
    '<button class="primary" data-op="new-child" data-dir="'+esc(now)+'">'+ic('folder-plus')+'新建子库</button>';
   $('empty').innerHTML='<div class="emptyIcon">'+ic(children?'folders':'folder-plus')+'</div><b>本层还没有素材</b><span>'+hint+'</span>'+action;
   icons($('empty'));return
  }
  const first=!db.folders.length&&now==='all'&&!q,records=['fav','recent'].includes(now);
  const oldOnly=first&&state.roots.length>0&&state.roots.every(r=>!r.managed&&!r.enabled);
  const title=q?'找不到匹配的素材':first?(oldOnly?'旧版素材库已保留':state.roots.length?'没有可用的素材库':'新建第一个素材库'):now==='fav'?'还没有收藏':now==='recent'?'还没有使用记录':'这里还没有'+(kind==='all'?'素材':modes[kind][0]);
  const hint=q?'换个关键词，或切换搜索范围。':first?(state.roots.length?'可在管理中启用素材库，或直接拖入素材创建新库。':'拖入文件、文件夹或聊天图片，至极会自动创建「我的素材库」。'):now==='fav'?'在卡片上按 D 或点击星标，即可收藏。':now==='recent'?'复制、试听或打开的素材会出现在这里。':'拖入聊天图片、文件或文件夹，即可把副本保存到素材库。';
  const [op,text]=q?['reset-query','清除搜索']:first?(state.roots.length&&!oldOnly?['manage','管理素材库']:['add','新建素材库']):records?['all','浏览全部素材']:['import','素材导入'];
  $('empty').innerHTML='<div class="emptyIcon">'+ic(q?'search-x':records?navs[now][1]:'folder-plus')+'</div><b>'+title+'</b><span>'+(oldOnly?'原文件仍在原处。需要复制时，打开「管理」并选择「转入新库」。':hint)+'</span><button class="primary" data-op="'+op+'">'+ic(op==='add'?'plus':op==='import'?'import':'arrow-right')+text+'</button>';icons($('empty'));return}
 let i=0;
 function append(){
  if(pid!==paintId)return;
  // A restored viewport can extend beyond the first batch. Mount enough
  // rows before assigning scrollTop so Chromium cannot clamp it to row 60.
  const needed=!i&&target&&metrics?(Math.ceil((target+scroller.clientHeight)/metrics.stride)+1)*metrics.columns:0;
  const end=Math.min(Math.max(i+60,needed),visible.length);
  grid.append(createTiles(i,end,q));i=end;
  if(i<visible.length)requestAnimationFrame(append)
 }
 append();
 scroller.scrollTop=target
}
// Background scans often repeat the index sent immediately after a removal.
// Retain unchanged nodes and their media state. Never empty the scroller while
// waiting for later frames, or its scrollTop will clamp to the first 60 items.
function reconcile(previous,q){
 ++paintId;
 const old=[...grid.children],reuse=new Map();
 const positions=new Map(visible.map((r,i)=>[r.path,i]));
 const top=scroller.scrollTop;
 const style=getComputedStyle(grid);
 const columns=Number(style.getPropertyValue('--cols'))||1;
 const stride=(old[0]?.getBoundingClientRect().height||0)+parseFloat(style.rowGap);
 const firstRow=Math.floor(top/stride);
 let offset=0,anchored=false;
 for(let i=0;i<old.length;i++){
  const el=old[i],r=previous[i],next=visible[positions.get(r.path)];
  if(!next)continue;
  if(!anchored&&firstRow>0&&i>=firstRow*columns){
   // A single removal shifts all subsequent cells left. Anchor to the
   // nearest whole-row change rather than jumping to the preceding row
   // just because its last cell now holds the old first item.
   const delta=positions.get(r.path)-i;
   offset=Math.trunc(delta/columns)*stride;
   anchored=true
  }
  if(next.mtime===r.mtime&&next.size===r.size&&next.type===r.type&&next.preview===r.preview&&next.previewSize===r.previewSize)
   reuse.set(r.path,el)
 }
 for(let i=0;i<old.length;i++){
  const el=old[i];
  if(reuse.get(previous[i].path)===el)continue;
  forgetRemote(el);
  const cover=qs('.audioCover',el);
  if(cover){probeAudio.unobserve(cover);if(activeAudio&&cover.contains(activeAudio))silence(true)}
  audioPositions.delete(previous[i].path);
  el.remove()
 }
 let cursor=grid.firstElementChild;
 for(let i=0;i<visible.length;){
  const el=reuse.get(visible[i].path);
  if(!el){
   const start=i++;
   while(i<visible.length&&!reuse.has(visible[i].path))i++;
   grid.insertBefore(createTiles(start,i,q),cursor);
   continue
  }
  if(el!==cursor){
   if(grid.moveBefore)grid.moveBefore(el,cursor);else grid.insertBefore(el,cursor)
  }
  if(el.dataset.index!==String(i))el.dataset.id=el.dataset.index=String(i);
  cursor=el.nextElementSibling;i++
 }
 if(Math.abs(scroller.scrollTop-top-offset)>.5)scroller.scrollTop=top+offset
}
function entry(t){const card=t.closest?.('.tile');return card?visible[Number(card.dataset.index)]:null}
function silence(discard=false){
 if(!activeAudio)return;
 const old=activeAudio;activeAudio=null;
 old.pause();
 // The index of a removed player may already refer to its successor.
 // Never save that player's position or volume against the new track.
 if(discard)return;
 const cover=old.closest('.audioCover');
 if(cover?.isConnected&&!cover.classList.contains('nearby'))releasePlayer(cover)
}
function compatible(m,r,host){
 if(!m.isConnected)return;
 const hint=qs('.mediaHint',host);
 if(!m.dataset.retry){
  m.dataset.retry='1';if(hint){hint.hidden=false;hint.textContent='正在生成兼容预览…'}
  m.src=source(r,'compatible');if(m.tagName!=='IMG'&&!playback.pausedByDrag(m))m.play().catch(()=>{})
 }else{
  if(hint){hint.hidden=false;hint.textContent='无法预览，请用系统应用打开'}
  if(host.id==='stage')m.remove()
 }
}
function requestAudio(m){
 if(!m)return;m.dataset.requested='1';
 if(m.error&&!m.dataset.retry)compatible(m,entry(m),m.closest('.tile'))
}
// A drag cancelled by the OS can still be followed by a click. Reset only for
// the next physical gesture, never halfway through a native slider interaction.
let outgoingFiles=null,hoverGuard=null;
function finishExport(){
 if(!outgoingFiles)return;
 outgoingFiles=null;
 scheduleAnnouncement()
}
api.onExportEnd?.(finishExport);
document.addEventListener('pointerdown',()=>{dragged=false;finishExport()},true);
document.addEventListener('dragend',finishExport,true);
document.addEventListener('keydown',()=>{if(mac)finishExport()},true);
window.addEventListener('focus',()=>{if(mac)finishExport()});
document.addEventListener('pointermove',e=>{
 if(e.buttons)return;
 if(outgoingFiles&&mac)finishExport();
 if(hoverGuard&&!hoverGuard.contains(e.target))hoverGuard=null
},true);
grid.addEventListener('pointerdown',e=>requestAudio(e.target.closest('audio')),true);
grid.addEventListener('keydown',e=>{if(e.key===' '||e.key==='Enter')requestAudio(e.target.closest('audio'))},true);
grid.addEventListener('play',e=>{
 const m=e.target;if(m.tagName!=='AUDIO'||m.paused)return;
 m.dataset.requested='1';if(activeAudio!==m)silence();activeAudio=m
},true);
grid.addEventListener('playing',e=>{
 const m=e.target,t=m.closest('.tile');if(!t||m.paused)return;
 qs('.mediaHint',t).hidden=true;t.classList.add('playing');api.file('played',entry(t).path)
},true);
grid.addEventListener('pause',e=>e.target.closest('.tile')?.classList.remove('playing'),true);
grid.addEventListener('mouseover',e=>{
 const t=e.target.closest('.tile');if(!t||t.contains(e.relatedTarget))return;
 const r=entry(t);if(!r)return;current=r;
 if(r.ext==='gif'&&(!remoteFile(r)||r.size<=2*1024*1024)){const img=qs('img',t);if(img){forgetRemote(t);delete img.dataset.remote;img.src=source(r)}}
 if(r.type==='audio'&&prefs.audio==='hover'&&!outgoingFiles&&!e.buttons&&hoverGuard!==t){
  const m=attachPlayer(qs('.audioCover',t));requestAudio(m);m?.play().catch(()=>{})
 }
});
grid.addEventListener('mouseout',e=>{
 const t=e.target.closest('.tile');if(!t||t.contains(e.relatedTarget))return;
 const r=entry(t);if(r?.ext==='gif'&&r.size>prefs.gif*1024){const img=qs('img',t);if(img)img.src=source(r,'thumb')}
 if(r?.type==='audio'&&prefs.audio==='hover')qs('audio',t)?.pause();
 if(current===r)current=null
});
grid.addEventListener('error',e=>{
 const m=e.target,r=entry(m);if(!r)return;
 if(m.tagName==='AUDIO'){if(m.dataset.requested)compatible(m,r,m.closest('.tile'));return}
 if(m.tagName!=='IMG')return;
 if(!m.dataset.tried&&r.type==='asset'&&!remoteFile(r)){m.dataset.tried='1';m.src=source(r);return}
 const host=m.closest('.cover');m.outerHTML=fallback(r);icons(host)
},true);
function exportDrag(e,r){
 e.preventDefault();
 dragged=true;
 if(batching&&(!selection.size||(r&&!selection.has(r.path)))){
  toast('请从已勾选的卡片或上方已选计数拖出');return
 }
 // Pause synchronously, before native drag can take over the event loop.
 // A click, a slider gesture or an invalid batch never reaches this point.
 playback.pauseForDrag(batching?selection:r.path);
 outgoingFiles=batching?[...selection]:r.path;
 if(prefs.audio==='hover')hoverGuard=e.target.closest('.tile');
 if(e.dataTransfer)e.dataTransfer.effectAllowed='copy';
 api.drag(outgoingFiles)
}
grid.addEventListener('dragstart',e=>{
 const handle=e.target.closest('.fileHandle'),r=entry(e.target);
 if(!handle||!r){e.preventDefault();return}
 exportDrag(e,r)
});
$('batchHandle').addEventListener('dragstart',e=>{
 if(!batching||!selection.size){e.preventDefault();return}
 exportDrag(e)
});
grid.addEventListener('contextmenu',e=>{const r=entry(e.target);if(r){e.preventDefault();more(r,e.clientX,e.clientY)}});
document.addEventListener('contextmenu',e=>{
 if(e.target.matches('input[type="search"],input[type="text"],textarea')){
  if(!pop.hidden)closePop();
  playback.close();return
 }
 if(e.defaultPrevented||dialog.open||view.open||e.target.closest('#popover,.tile,input,select,textarea,a'))return;
 const node=e.target.closest('#side [data-folder]');
 if(!node&&(!e.target.closest('#scroller,#folders,#side,#heading,.tools,main')||e.target.closest('button,#grip')))return;
 e.preventDefault();
 const folder=byFolder.get(node?.dataset.folder||now);
 folderMenu(folder,!!node,e.clientX,e.clientY)
});
function folderMenu(folder,onNode,x,y){
 playback.close();menuItem=null;menuScrollTop=scroller.scrollTop;
 const root=folder&&state.roots.find(r=>r.path===folder.root);
 const writable=folder&&isManaged(folder);
 const alias=root&&!folder.parent&&(root.attached||!root.managed);
 const path=folder?.path||'';
 const row=(op,icon,title,dir=path,cls='')=>'<button type="button" data-op="'+op+'" data-dir="'+esc(dir)+'" class="'+cls+'">'+ic(icon)+title+'</button>';
 const sub=folder?.parent?'子库':'素材库';
 let body='<small class="folderMenuName truncate" title="'+esc(path)+'">'+esc(folder?.name||'素材库')+'</small>';
 if(!folder||root?.enabled)body+=row('new-child','folder-plus','新建子库');
 if(writable||!folder)body+=row('import-here','import','导入素材');
 if(!onNode)body+=row('add','folder-open','新建素材库','')+row('open-library','folder-input','使用已有文件夹','');
 if(folder)body+=row('browse-folder','external-link','打开所在文件夹');
 if(onNode&&folder&&(writable||alias)){
  body+='<hr>'+row('rename-folder','pencil','重命名')+
    row('delete-folder',alias?'folder-minus':'trash-2',alias?'移除素材库':'删除'+sub,path,'danger')
 }else if(folder&&!writable)body+='<hr><small>新建子库后可导入素材</small>';
 pop.innerHTML=body;icons(pop);pop.hidden=false;
 pop.style.top=Math.max(5,Math.min(y,innerHeight-pop.offsetHeight-9))+'px';
 pop.style.left=Math.max(5,Math.min(x,innerWidth-pop.offsetWidth-9))+'px'
}
function folderDialog(dir,rename){
 const folder=byFolder.get(dir),root=folder&&state.roots.find(r=>r.path===folder.root);
 if(dir&&!folder)throw Error('该文件夹已变化，请刷新后重试');
 if(dir&&!root?.enabled)throw Error('素材库已停用，请先在管理中启用');
 const alias=rename&&root&&!folder.parent&&(root.attached||!root.managed);
 const choices=dir?[folder]:state.roots.filter(r=>r.enabled).map(r=>byFolder.get(r.path)).filter(Boolean);
 const first=choices.find(r=>r.path===selectedRoot)||choices[0];
 const siblings=new Set((childMap.get(first?.path)||[]).map(f=>f.name.toLowerCase()));
 let name='新建子库';
 for(let i=2;siblings.has(name.toLowerCase());i++)name='新建子库 ('+i+')';
 const noun=rename&&!folder.parent?'素材库':'子库';
 const select=!rename&&choices.length>1?'<label for="folderParent">上级素材库</label><select id="folderParent">'+choices.map(r=>'<option value="'+esc(r.path)+'"'+(r===first?' selected':'')+'>'+esc(r.name)+'</option>').join('')+'</select>':'';
 const note=rename?(alias?'只修改至极中的显示名称，磁盘上的文件夹名称保持不变。':'磁盘上的文件夹将一同改名。已引用这个路径的项目可能需要重新链接。'):creationNote(first);
 const label=rename?'当前文件夹':'将创建在';
 modal(rename?'重命名'+noun:'新建子库','<div class="libraryForm">'+select+
  '<label for="folderName">'+noun+'名称</label><input type="text" id="folderName" maxlength="100" spellcheck="false" autocomplete="off" value="'+esc(rename?folder.name:name)+'">'+
  '<div class="libraryPreview">'+ic(rename?'folder-pen':'folder-plus')+'<div><b>'+label+'</b><small id="folderParentPath">'+esc(first?.path||'我的素材库（自动创建）')+'</small></div></div>'+
  '<p class="small" id="folderNote">'+note+'</p></div>',
  '<button data-op="cancel">取消</button><button class="primary" data-op="save-folder" data-dir="'+esc(first?.path||'')+'" data-rename="'+!!rename+'">'+(rename?'保存':'创建子库')+'</button>');
 $('folderName').focus();$('folderName').select()
}
function creationNote(folder){
 return folder&&!isManaged(folder)?'将在原目录下新建文件夹。可以向新子库导入素材，也可以重命名或删除新子库。':'可继续在子库中创建文件夹，按角色、场景或集数分类。'
}
async function saveFolder(button){
 const name=$('folderName').value.trim(),rename=button.dataset.rename==='true';
 if(creatingLibrary||!name)return;
 let dir=$('folderParent')?.value||button.dataset.dir;
 const controls=qa('input,button,select',dialog);
 creatingLibrary=true;controls.forEach(el=>el.disabled=true);
 try{
  if(!dir&&!rename)dir=(await api.ensureLibrary())?.path;
  if(!dir)return;
  const result=rename?await api.renameLibrary(dir,name):await api.createSubLibrary(dir,name);
  if(!result?.path)throw Error('操作未完成，请刷新后重试');
  endModal();
  if(!rename)showLibrary(result.path);
  toast((rename?'已重命名为「':'已新建子库「')+result.name+'」')
 }finally{creatingLibrary=false;controls.forEach(el=>el.disabled=false)}
}
function libraryChanged({oldPath,path,parent,deleted}){
 if(!oldPath||(!deleted&&oldPath===path))return;
 const matches=p=>typeof p==='string'&&(p===oldPath||p.startsWith(oldPath+(mac?'/':'\\')));
 const rebase=p=>!matches(p)?p:deleted?null:path+p.slice(oldPath.length);
 for(const set of [expanded,selection])for(const key of [...set])if(matches(key)){
  set.delete(key);if(!deleted)set.add(rebase(key))
 }
 for(const [key,v] of [...pageKinds])if(matches(key)){pageKinds.delete(key);if(!deleted)pageKinds.set(rebase(key),v)}
 if(matches(now))routeAfterScan=deleted?(parent||null):rebase(now);
 else routeAfterScan=rebase(routeAfterScan);
 selectedRoot=rebase(selectedRoot);
 if(!pop.hidden)closePop()
}
function syncStars(){
 for(const el of qa('.tile',grid)){const r=entry(el);if(!r)continue;const b=qs('.star',el);b.classList.toggle('faved',starSet.has(r.path));b.title=starSet.has(r.path)?'取消收藏 · D':'收藏 · D'}
 if(viewerItem)qs('[data-op=fav]',view)?.classList.toggle('heart',starSet.has(viewerItem.path))
}
let menuScrollTop=0;
function more(r,x,y){
 menuScrollTop=$('scroller').scrollTop;
 menuItem=r;
 const row=(k,i,t,cls='')=>'<button data-op="'+k+'" class="'+cls+'">'+ic(i)+wording(t)+'</button>';
 const previewEntry=r.type==='audio'||r.type==='file'?'':row('preview',r.type==='asset'?'expand':'play',r.type==='asset'?'预览大图':'播放视频');
 const speed=r.type==='asset'||r.type==='file'?'':row('speed-menu','gauge','单独倍速<span class="space"></span><span class="rateValue">'+(playback.badge(r.path)||'跟随全局')+'</span>'+ic('chevron-right'));
 const edits=(isManaged(r)?row('rename','pencil','重命名'):'')+
  (canTrash(r)?row('trash','trash-2','移到回收站','danger'):'<small>仅查看，无法删除原件</small>');
 pop.innerHTML=row('copy','copy','复制素材')+row('path','link','复制文件路径')+'<hr>'+previewEntry+speed+row('open','external-link','用系统应用打开')+row('locate','folder-open','打开所在目录')+row('fav','star',starSet.has(r.path)?'取消收藏':'收藏素材')+'<hr>'+edits;
 icons(pop);pop.hidden=false;pop.style.top=Math.max(5,Math.min(y,innerHeight-pop.offsetHeight-9))+'px';pop.style.left=Math.max(5,Math.min(x,innerWidth-pop.offsetWidth-9))+'px'
}
function itemSpeedMenu(r){
 const selected=playback.override(r.path);
 const values=playback.options.slice();
 if(selected!==undefined&&!values.includes(selected))values.push(selected);
 const option=(v,label)=>'<button data-op="file-speed" data-rate="'+(v??'global')+'" aria-pressed="'+(selected===v)+'">'+
   (selected===v?ic('check'):'<span class="spacer"></span>')+label+'</button>';
 menuItem=r;
 pop.innerHTML='<button data-op="speed-back">'+ic('chevron-left')+'仅此素材</button><hr>'+
  option(undefined,'跟随全局 · '+playback.global()+' 倍')+
  values.sort((a,b)=>a-b).map(v=>option(v,v+' 倍')).join('');
 icons(pop);pop.hidden=false;qs('[aria-pressed=true]',pop).focus({preventScroll:true})
}
function closePop(){pop.hidden=true;menuItem=null;scheduleAnnouncement()}
function stopViewer(){
 const media=qs('video,audio',$('stage'));if(media){playback.syncCard(media);media.onerror=null;media.pause();media.removeAttribute('src');media.load()}
 $('stage').replaceChildren()
}
function preview(r){
 if(!r||removing.has(r.path))return;silence();stopViewer();viewerItem=r;const i=visible.indexOf(r);if(!view.open)view.showModal();restoreToast();
 $('viewerHead').innerHTML=btn('prev','chevron-left','上一项')+btn('next','chevron-right','下一项')+'<small>'+(i+1)+' / '+visible.length+'</small><b>'+esc(r.name)+'</b><span class="space"></span>'+btn('fav','star','收藏 · D','icon '+(starSet.has(r.path)?'heart':''))+btn('close-view','x','关闭 · Esc');
 $('viewerFoot').innerHTML='<div class="truncate" title="'+esc(r.path)+'">'+esc(r.path)+'</div><small>'+fmt(r.size)+'</small><button data-op="locate">'+ic('folder-open')+'目录</button><button data-op="open">'+ic('external-link')+'打开原件</button><button data-op="copy" class="primary">'+ic('copy')+'复制素材</button>';
 const stage=$('stage');
 if(r.type==='file'){
  stage.classList.remove('cinema');
  stage.innerHTML='<div class="genericInfo">'+ic('file-text')+'<strong>'+esc(r.name)+'</strong><small>'+esc((r.ext||'文件').toUpperCase())+'　·　'+fmt(r.size)+'</small></div>';
  icons(view);return
 }
 const tag=r.type==='asset'?'img':r.type,media=document.createElement(tag);
 stage.classList.toggle('cinema',tag==='video');stage.innerHTML='<span class="mediaHint" hidden></span>';stage.prepend(media);
 media.onerror=()=>compatible(media,r,stage);
 const loaded=()=>{if(media.isConnected){qs('.mediaHint',stage).hidden=true;api.file('played',r.path)}};
 if(tag==='img'){
  media.alt=r.name;media.draggable=true;media.onload=loaded;
  media.onclick=()=>{if(!dragged)media.classList.toggle('zoom')};media.ondragstart=e=>exportDrag(e,r)
 }else{
  media.draggable=false;media.ondragstart=e=>e.preventDefault();
  // Keep drag handles outside native controls, including the video scrubber.
  if(!batching||selection.has(r.path)){
   const grip=document.createElement('span'),name=qs('b',$('viewerHead'));
   grip.className='viewerDrag';
   grip.innerHTML=ic('grip-vertical')+(batching?'拖出已选':'拖出素材');
   $('viewerFoot').insertBefore(grip,qs('button',$('viewerFoot')));
   for(const handle of [name,grip]){
    handle.draggable=true;
    handle.title=batching?'按住拖出已勾选的素材':'按住拖出原文件，播放会暂停';
    handle.ondragstart=e=>exportDrag(e,r)
   }
  }
  media.controls=true;media.autoplay=true;media.onplaying=loaded;
  playback.bind(media,r);
  if(tag==='video')media.onloadedmetadata=()=>{if(media.isConnected&&media.videoWidth===0&&!media.dataset.retry)compatible(media,r,stage)};
  media.setAttribute('controlslist','nodownload');
 }
 media.src=source(r);icons(view)
}
view.addEventListener('close',()=>{restoreToast();stopViewer();viewerItem=null;current=null});
function next(step){if(visible.length)preview(visible[(Math.max(0,visible.indexOf(viewerItem))+step+visible.length)%visible.length])}

function modal(title,body,foot='',wide=false){
 stopQuickRecording();
 if(title==='偏好设置'||title==='快捷键')body=wording(body);
 restoreToast();dialog.classList.remove('versionDialog','preferences');dialog.classList.toggle('wide',wide);
 dialog.innerHTML='<div class="dHead"><h2>'+esc(title)+'</h2><span class="space"></span>'+btn('cancel','x','关闭')+'</div><div class="dBody">'+body+'</div><div class="dFoot">'+(foot||'<button class="primary" data-op="cancel">完成</button>')+'</div>';icons(dialog);if(!dialog.open)dialog.showModal()
}
function endModal(){if(dialog.open)dialog.close()}
dialog.addEventListener('close',restoreToast);
const opt=(a,sel)=>Object.entries(a).map(([k,l])=>'<option value="'+esc(k)+'" '+(String(sel)===k?'selected':'')+'>'+esc(l)+'</option>').join('');
const desktopKeys=new Set(['autoUpdate','updateReminder','startAtLogin','rememberWindow','showLauncher','showTray','startMinimized','closeBehavior']);
function prefRow(key,label,detail,control){
 const id='pref-'+key;
 return '<div class="row prefLine"><label for="'+id+'"><b>'+label+'</b>'+
  (detail?'<small id="'+id+'-hint">'+detail+'</small>':'')+'</label>'+control+'</div>'
}
function prefSelect(key,label,options,detail=''){
 return prefRow(key,label,detail,'<select id="pref-'+key+'" data-pref="'+key+'" '+
  (detail?'aria-describedby="pref-'+key+'-hint"':'')+'>'+opt(options,prefs[key])+'</select>')
}
function prefSwitch(key,label,detail,checked=prefs[key],disabled=false){
 return prefRow(key,label,detail,'<input class="switch" type="checkbox" role="switch" data-pref="'+key+'" id="pref-'+key+
  '" aria-describedby="pref-'+key+'-hint" '+(checked?'checked ':'')+(disabled?'disabled':'')+'>')
}
function quickKeyLabel(value){
 const names={Control:mac?'⌃':'Ctrl',Alt:mac?'⌥':'Alt',Shift:mac?'⇧':'Shift',Super:'Win',Command:'⌘',Space:'空格'};
 return value?value.split('+').map(k=>names[k]||k).join(' + '):'未设置'
}
function quickControls(){
 return '<section class="quickAccess" aria-label="快速打开">'+
  prefSwitch('showLauncher','<img src="icon.png" alt="" width="32" height="32">显示桌面悬浮按钮','单击打开至极，拖到屏幕顶部可吸附，向下拖可脱离。')+
  prefRow('quickKey',ic('keyboard')+'全局快捷键','呼出或隐藏至极',
   '<div class="quickActions"><button id="pref-quickKey" data-op="record-quick-key" aria-describedby="pref-quickKey-hint" title="点击修改快捷键">'+
   ic('pencil')+'<span></span></button>'+btn('reset-quick-key','rotate-ccw','恢复默认快捷键')+btn('clear-quick-key','x','清除快捷键')+'</div>')+
  '</section>'
}
let quickCapture=null,quickSaving=false,quickProblem='';
function syncQuickKey(){
 const button=$('pref-quickKey');
 if(!button)return;
 const help=$('pref-quickKey-hint'),off=!prefs.quickKey||!state.globalKey;
 const reset=qs('[data-op=reset-quick-key]',dialog),clear=qs('[data-op=clear-quick-key]',dialog);
 const launcher=$('pref-showLauncher');
 $('pref-showLauncher-hint').textContent=off&&!quickCapture&&!quickSaving
  ?(prefs.showLauncher?'请先设置可用的快捷键，再关闭悬浮按钮。':'快捷键不可用，请打开悬浮按钮或更改快捷键。')
  :(prefs.showLauncher?'至极在后台时显示。单击打开，拖到屏幕顶部可吸附，向下拖可脱离。':'已关闭悬浮按钮，可使用下方快捷键呼出至极。');
 launcher.disabled=quickSaving||(!quickCapture&&off&&prefs.showLauncher);
 reset.disabled=quickSaving||(!quickCapture&&prefs.quickKey===state.defaultQuickKey&&!off);
 reset.title='恢复默认快捷键 '+quickKeyLabel(state.defaultQuickKey);
 clear.disabled=quickSaving||!prefs.quickKey||!prefs.showLauncher;
 clear.title=!prefs.showLauncher?'请先开启悬浮按钮，再清除快捷键':'清除快捷键';
 button.disabled=quickSaving;
 button.setAttribute('aria-pressed',String(!!quickCapture));
 button.title=quickCapture?'取消录入':'点击修改快捷键';
 qs('span',button).textContent=quickSaving?'正在保存…':quickCapture?'请按组合键':quickKeyLabel(prefs.quickKey);
 help.setAttribute('role','status');
 help.classList.toggle('keyError',!!quickProblem||(!quickCapture&&!quickSaving&&!!prefs.quickKey&&off));
 help.textContent=quickProblem||(quickCapture?'按下新组合键即可保存，按 Esc 取消。':
  quickSaving?'正在设置全局快捷键…':!prefs.quickKey?'点击右侧按键设置快捷键。':
  off?'快捷键不可用，请点击右侧重新设置。':'在其他应用中也能呼出至极，再按一次隐藏。')
}
function stopQuickRecording(){
 if(!quickCapture)return;
 clearTimeout(quickCapture.timer);
 quickCapture=null;
 quickProblem='';
 api.command('quick-record',false).catch(error);
 syncQuickKey()
}
async function recordQuickKey(){
 if(quickCapture)return stopQuickRecording();
 if(quickSaving)return;
 const button=$('pref-quickKey');
 button.focus({preventScroll:true});
 quickProblem='';
 const session=quickCapture={timer:setTimeout(stopQuickRecording,30000)};
 syncQuickKey();
 try{
  // Let the native layer release the previous binding, so recording that
  // same combination will not hide the window.
  await api.command('quick-record',true);
 }catch(err){
  if(session!==quickCapture)return;
  stopQuickRecording();
  quickProblem=errorMessage(err);
  syncQuickKey()
 }
}
async function saveQuickKey(value){
 if(quickSaving)return;
 quickSaving=true;
 quickProblem='';
 try{
  // Only the main process can confirm registration. Do not replace the
  // displayed binding optimistically when another app may already own it.
  const result=api.pref('quickKey',value);
  stopQuickRecording();
  syncQuickKey();
  await result;
  toast(value?'已设置快捷键 '+quickKeyLabel(value):'已清除全局快捷键')
 }catch(err){
  quickProblem=errorMessage(err);
  if(!dialog.open||!$('pref-quickKey'))error(err)
 }finally{
  quickSaving=false;
  syncQuickKey()
 }
}
window.addEventListener('keydown',e=>{
 if(!quickCapture)return;
 if(e.key==='Tab'){stopQuickRecording();return}
 e.preventDefault();
 e.stopImmediatePropagation();
 if(e.repeat)return;
 if(e.key==='Escape')return stopQuickRecording();
 if(['Control','Shift','Alt','Meta','AltGraph'].includes(e.key))return;
 const key=e.code.replace(/^Key(?=[A-Z]$)|^Digit(?=[0-9]$)/,'');
 const fn=/^F([1-9]|1[0-9]|2[0-4])$/.test(key);
 if(!fn&&(!/^[A-Z0-9]$|^Space$/.test(key)||!(e.ctrlKey||e.altKey||e.metaKey))){
  quickProblem=mac?'请用 ⌘、⌃ 或 ⌥ 搭配字母、数字或空格，也可按功能键。':'请用 Ctrl、Alt 或 Win 搭配字母、数字或空格，也可按功能键。';
  return syncQuickKey()
 }
 const parts=[e.ctrlKey&&'Control',e.altKey&&'Alt',e.shiftKey&&'Shift',e.metaKey&&(mac?'Command':'Super'),key];
 saveQuickKey(parts.filter(Boolean).join('+'))
},true);
window.addEventListener('blur',stopQuickRecording);
dialog.addEventListener('close',stopQuickRecording);
dialog.addEventListener('focusout',e=>{if(e.target.id==='pref-quickKey')stopQuickRecording()});
const supportZoom=$('supportZoom'),portraitZoom=$('portraitZoom');
for(const zoom of [supportZoom,portraitZoom]){
 zoom.addEventListener('click',e=>{if(e.target===zoom)zoom.close()});
 dialog.addEventListener('close',()=>{if(zoom.open)zoom.close()})
}
function prepareSupportCode(){
 $('developerName').textContent=state.developer.name;
 $('developerContact').textContent='微信号：'+state.developer.wechat;
 qs('.contact',dialog).setAttribute('aria-label','复制微信号 '+state.developer.wechat);
 const card=qs('.supportCode.wechat',dialog),image=qs('img',card);
 const status=$('supportUnavailable');
 function showResult(){
  const ready=image.naturalWidth>0&&image.naturalHeight>0;
  card.hidden=!ready;
  status.hidden=ready;
  if(!ready)status.textContent='微信收款码暂时不可用。';
 }
 if(image.complete)showResult();
 else{
  image.addEventListener('load',showResult,{once:true});
  image.addEventListener('error',showResult,{once:true});
 }
}
async function copyWechat(button){
 if(!await api.command('copy-wechat'))throw Error('微信号复制失败');
 const result=qs('.copyResult',button);
 result.textContent='已复制';
 clearTimeout(button.copyTimer);
 button.copyTimer=setTimeout(()=>{result.textContent=''},1800)
}
function showCode(button){
 if(button.hidden||supportZoom.open)return;
 qs('img',supportZoom).src=qs('img',button).src;
 supportZoom.showModal()
}
function settings(tab='appearance'){
 const pages=[['appearance','sliders-horizontal','外观与预览'],['window','panels-top-left','窗口与启动'],['update','circle-arrow-down','软件更新'],['about','heart','赞助支持']];
 const nav='<div class="prefTabs" role="group" aria-label="设置类别">'+pages.map(([id,icon,name])=>
  '<button data-op="pref-page" data-page="'+id+'" aria-pressed="'+(id===tab)+'">'+ic(icon)+name+'</button>').join('')+'</div>';
 let body='';
 if(tab==='window'){
  quickProblem='';
  body=quickControls()+
   prefSwitch('rememberWindow','记住主窗口布局','重新启动后恢复窗口的位置、大小、最大化和置顶状态。')+
   prefSwitch('startAtLogin','开机自启动','登录 Windows 后自动打开至极管理器。',state.loginStatus?.enabled,!state.loginStatus?.supported)+
   prefSelect('startMinimized','启动后自动最小化',{false:'停用',true:'启用'},'启动时最小化到任务栏，需要时再展开。')+
   prefSelect('closeBehavior','窗口关闭行为',{exit:'退出应用',minimize:'最小化到任务栏',tray:'隐藏到托盘'},'选择最小化或隐藏到托盘，可继续使用悬浮按钮和快捷键。')+
   prefSwitch('showTray','显示托盘图标','单击托盘图标恢复窗口，右键可退出。关闭此项时，隐藏到托盘会改为最小化到任务栏。');
 }else if(tab==='update'){
  body='<div class="versionRow"><img src="icon.png" width="44" height="44" alt=""><div><strong>至极管理器</strong><small>当前版本 '+esc(state.version)+' · Windows x64</small></div><span class="space"></span><button data-op="updates" id="prefCheck">'+ic('refresh-cw')+'检查更新</button></div>'+
   prefSelect('autoUpdate','后台自动更新',{false:'关闭（手动更新）',true:'开启（静默更新）'},'发现新版本后在后台下载并校验，由你决定何时重启安装。')+
   prefSelect('updateReminder','更新提醒',{true:'开启（提示更新）',false:'关闭（不提示）'},'启动时发现新版就弹出公告。关闭或跳过后，本次运行不再提醒，下次启动会重新检查。')+
   '<p class="prefInfo" id="checkSchedule"></p>'+
   '<button data-win="github" class="releaseLink">'+ic('external-link')+'在 GitHub 查看历史版本</button>';
 }else if(tab==='about'){
  body=$('aboutTemplate').innerHTML;
 }else{
  body=prefSelect('theme','外观',{light:'浅色',dark:'深色'})+
   '<div class="row prefLine skinLine"><div><b id="skinTitle">音频卡片皮肤</b><small>浅色和深色分别保存</small></div>'+
   '<div id="skinOptions" role="radiogroup" aria-labelledby="skinTitle"></div></div>'+
   prefSelect('nav','素材库位置',{left:'左侧栏',top:'顶部栏',right:'右侧栏'})+
   prefSelect('fit','卡片画面',{contain:'显示完整画面',cover:'填充卡片'})+
   prefSelect('bg','预览背景',{auto:'跟随外观',black:'黑色',white:'白色',gray:'中灰色',green:'绿色'})+
   prefSelect('gif','GIF 自动播放',{0:'仅悬停播放',200:'小于 200 KB',2048:'小于 2 MB',10240:'小于 10 MB',102400:'小于 100 MB'})+
   prefSelect('audio','音频试听',{click:'点击播放',hover:'悬停播放'})+
   '<div class="row prefLine"><span>预览缓存</span><button data-op="force">清除缩略图缓存</button></div>'+
   '<details><summary>素材调用与支持的文件格式</summary><p class="small">单击封面或文件名复制原件，也可拖出。点击「批量选择」跨目录勾选后，拖动任意已选卡片或上方计数。播放条和音量条可独立调节。</p>'+
   Object.entries(state.formats||{}).map(([k,exts])=>'<p class="small"><b>'+modes[k][0]+'</b>　'+esc(exts.join('、').toUpperCase())+'</p>').join('')+
   '<p class="small">部分专业格式仅支持文件管理。预览失败时可以用系统应用打开。</p></details>';
 }
 modal('偏好设置',nav+'<div class="prefPanel" data-panel="'+tab+'">'+body+'</div>',
  '<button data-op="keys">'+ic('keyboard')+'快捷键</button><span class="space"></span>'+
  (tab==='window'?'<button data-win="quit-app">退出应用</button>':'')+'<button class="primary" data-op="cancel">完成</button>');
 dialog.classList.add('preferences');
 if(tab==='about')prepareSupportCode();
 qs('.dBody',dialog).scrollTop=0;
 syncSettings();
 if(tab==='window')readLoginStatus().catch(error)
}
async function readLoginStatus(){
 const login=await api.command('login-status');
 if(login){state.loginStatus=login;syncSettings()}
}
function syncSettings(){
 if(!dialog.open||!dialog.classList.contains('preferences'))return;
 if($('skinOptions'))applySkin();
 syncQuickKey();
 for(const input of qa('[data-pref]',dialog)){
  const key=input.dataset.pref;
  if(key==='startAtLogin'){
   input.checked=!!state.loginStatus?.enabled;
   input.disabled=!state.loginStatus?.supported;
   $('pref-startAtLogin-hint').textContent=wording(input.disabled?'开机自启动在 Windows 安装版中可用。':'登录 Windows 后自动打开至极管理器。')
  }else if(input.type==='checkbox')input.checked=!!prefs[key];
  else input.value=String(prefs[key])
 }
 if($('checkSchedule'))$('checkSchedule').textContent=prefs.autoUpdate||prefs.updateReminder
  ?'启动后自动检查，此后每 6 小时检查一次。'+(!prefs.updateReminder?'已关闭弹窗，请在「软件更新」查看下载状态。':'')
  :'两项都已关闭。仅在你点击「检查更新」时连接 GitHub。';
 const check=$('prefCheck');
 if(check){
  const label=({available:'查看更新',downloading:'查看进度',ready:'重启选项',checking:'正在检查…'})[lastUpdate?.status]||'检查更新';
  if(check.textContent!==label){check.innerHTML=ic('refresh-cw')+label;icons(check)}
 }
}
async function setDesktopOption(el,key){
 const value=key==='closeBehavior'?el.value:el.type==='checkbox'?el.checked:el.value==='true';
 el.disabled=true;
 try{
  const result=await api.pref(key,value);
  if(key==='startAtLogin')state.loginStatus=result;
  if(key==='closeBehavior'&&value==='tray')toast(wording('关闭最后一个窗口后，可单击托盘图标恢复'))
 }catch(err){
  if(key==='startAtLogin')await readLoginStatus().catch(()=>{});
  error(err)
 }finally{
  el.disabled=false;syncSettings()
 }
}
function syncQuickHelp(){
 const key=$('currentQuickKey');
 if(key)key.textContent=quickKeyLabel(prefs.quickKey)+(prefs.quickKey&&!state.globalKey?' · 不可用':'')
}
function keys(){
 modal('快捷键','<p class="small">鼠标停在卡片上即可操作。输入文字时单键快捷键暂停。</p>'+
  '<div class="row">呼出或隐藏窗口<button class="releaseLink" data-op="quick-settings">修改</button><span class="space"></span><kbd id="currentQuickKey"></kbd></div>'+
  Object.entries({'搜索素材':'Ctrl + F','预览 / 关闭预览':'空格','切换上一项 / 下一项':'←　→','打开原件':'Enter','复制素材':'C / Ctrl + C','单个素材移到回收站（需确认）':'Delete','批量勾选 / 连选':'Ctrl / Shift + 单击','全选当前列表':'Ctrl + A','复制全部已选':'Ctrl + C','退出批量选择':'Esc','复制文件路径':'Ctrl + Shift + C','粘贴到素材库':'Ctrl + V','收藏或取消收藏':'D','在文件夹中显示':'F','调整缩略图大小':'Ctrl + 滚轮','刷新素材库':'F5','关闭弹出层':'Esc'}).map(([n,k])=>'<div class="row">'+n+'<kbd>'+k+'</kbd></div>').join(''));
 syncQuickHelp()
}
let announcementTimer,claiming=false,pointerBusy=false,announcementKey='';
const updatePending=s=>s?.status==='available'||s?.status==='ready';
const noticeState=s=>updatePending(s)||s?.status==='downloading';
function canAnnounce(s){
 return prefs?.updateReminder&&noticeState(s)&&!view.open&&!dialog.open&&pop.hidden&&!pointerBusy&&
  !document.hidden&&!outgoingFiles&&$('dropTarget').hidden&&!playback.isOpen()
}
function scheduleAnnouncement(){
 // Progress events must not keep pushing the announcement into the future.
 if(announcementTimer||claiming||!canAnnounce(lastUpdate)||announcementKey===lastUpdate.version)return;
 announcementTimer=setTimeout(async()=>{
  announcementTimer=0;
  const s=lastUpdate;
  if(!canAnnounce(s)||announcementKey===s.version)return;
  claiming=true;let retry=false;
  try{
   const granted=await api.command('claim-update',s.version,s.status);
   if(!granted){retry=lastUpdate.status!==s.status||lastUpdate.version!==s.version;return}
   if(canAnnounce(lastUpdate)&&lastUpdate.version===s.version)updatesDialog(true);
   else {await api.command('release-claim',s.version,s.status);retry=true}
  }catch(err){error(err)}finally{claiming=false;if(retry)scheduleAnnouncement()}
 },120)
}
function updateUI(){
 const s=lastUpdate||state.update;
 const pending=noticeState(s)&&prefs.updateReminder;
 $('updates').classList.toggle('alert',pending);
 $('updateQuick').hidden=!pending;
 $('quickUpdateText').textContent=s.status==='ready'?(mac?'打开安装包':'重启更新'):s.status==='downloading'?'正在下载':'发现新版本';
 $('quickUpdateVersion').textContent='v'+s.version;
 $('updates').title=pending?$('quickUpdateText').textContent+' '+s.version:'检查更新';
 syncSettings();
 if(!dialog.open||!dialog.classList.contains('versionDialog')){scheduleAnnouncement();return}
 const ready=s.status==='ready',busy=['checking','downloading'].includes(s.status);
 const fetching=s.status==='downloading',hasUpdate=noticeState(s);
 if(hasUpdate&&dialog.dataset.seen!==s.version){
  announcementKey=dialog.dataset.seen=s.version;
  api.command('seen-update',s.version,s.status).catch(error)
 }
 qs('.dHead h2',dialog).textContent=hasUpdate?'更新公告':'软件更新';
 $('versionTitle').textContent=ready?'新版本已准备好':fetching?'正在下载更新':hasUpdate?'发现新版本':'至极管理器';
 $('targetVersion').hidden=!hasUpdate;$('targetVersion').textContent='v'+s.version;
 $('versionMeta').textContent=['当前版本 '+state.version,platformLabel,hasUpdate&&s.size?fmt(s.size):'',hasUpdate&&s.date?s.date:''].filter(Boolean).join('　·　');
 $('updateNotes').hidden=!hasUpdate;
 const notes=$('updateList');
 if(hasUpdate&&notes.dataset.version!==s.version){
  const rows=s.changes?.length?s.changes:['本次更新的详细内容可在 GitHub 发布页查看。'];
  notes.replaceChildren(...rows.map(t=>{const li=document.createElement('li');li.textContent=t;return li}));
  notes.dataset.version=s.version
 }
 const message=$('updateMsg');
 message.hidden=s.status==='available'||s.status==='idle'&&s.message==='当前版本 '+state.version;
 message.textContent=s.message||'当前版本 '+state.version;
 message.classList.toggle('problem',s.status==='error');
 $('progress').hidden=!fetching;$('progress').value=s.percent||0;
 const a=$('updateAction');a.disabled=busy||s.message==='正在启动安装程序…';
 a.dataset.op=ready?'install':s.status==='available'?'download':'check';
 a.textContent=({available:'下载更新',ready:mac?'打开安装包':'重启并安装',checking:'正在检查…',downloading:'正在下载…',error:'重新检查'})[s.status]||'检查更新';
 $('skipUpdate').hidden=!updatePending(s);
 $('laterUpdate').dataset.op=updatePending(s)?'later':'cancel';
 $('laterUpdate').textContent=fetching?'后台下载':'关闭';
 $('skipUpdate').title=$('laterUpdate').title=hasUpdate?'本次运行不再弹出此版本的公告，下次启动时重新提醒':'';
 $('updateHint').textContent=ready?'请先保存工作，安装后会重新打开至极管理器。':
  fetching?'可以关闭此窗口，下载将在后台继续。':hasUpdate?'下载完成后，由你选择重启安装的时间。':'从 GitHub 获取正式发布的 Windows 版本。';
 if(mac)$('updateHint').textContent=hasUpdate?'下载后打开磁盘映像，退出管理器并将新版本拖入「应用程序」。':'从 GitHub 获取适用于两种芯片的 Mac 通用版。'
}
function updatesDialog(automatic=false){
 modal('软件更新','<div class="versionRow"><img src="icon.png" width="54" height="54" alt=""><div>'+
  '<div class="versionTitle"><strong id="versionTitle"></strong><span id="targetVersion"></span></div><small id="versionMeta"></small></div></div>'+
  '<section id="updateNotes"><h3>本次更新</h3><ul id="updateList"></ul></section>'+
  '<div role="status" id="updateMsg" hidden></div><progress id="progress" aria-label="下载进度" max="100" hidden></progress>'+
  '<div class="releaseRow"><span id="updateHint"></span><button data-win="github" class="releaseLink">发布页'+ic('external-link')+'</button></div>',
  '<button id="skipUpdate" data-op="skip">跳过此版本</button><span class="space"></span>'+
  '<button id="laterUpdate" data-op="cancel">关闭</button><button id="updateAction" class="primary" data-op="check">检查更新</button>');
 dialog.classList.add('versionDialog');delete dialog.dataset.seen;
 updateUI();
 if(!automatic&&['idle','current','error'].includes(lastUpdate.status))updateAction('check').catch(error)
}
async function updateAction(op){
 if(['skip','later'].includes(op)){
  const s=lastUpdate;
  if(!await api.command(op,s.version)){updateUI();return}
  endModal();toast(op==='skip'?'本次已跳过，下次启动时仍会提醒':'下次启动时再提醒');return
 }
 const result=await api.command(op);
 if(result){lastUpdate=result;updateUI()}
}
for(const event of ['focus','pageshow'])window.addEventListener(event,scheduleAnnouncement);
document.addEventListener('visibilitychange',scheduleAnnouncement);
document.addEventListener('focusout',()=>queueMicrotask(scheduleAnnouncement));
document.addEventListener('pointerdown',()=>{pointerBusy=true},true);
for(const event of ['pointerup','pointercancel','dragend','drop']){
 document.addEventListener(event,()=>{pointerBusy=false;scheduleAnnouncement()},true)
}
window.addEventListener('blur',()=>{pointerBusy=false;scheduleAnnouncement()});
document.addEventListener('pointermove',e=>{
 if(pointerBusy&&!e.buttons){pointerBusy=false;scheduleAnnouncement()}
},true);
for(const node of [dialog,view])node.addEventListener('close',scheduleAnnouncement);
let pendingRoots=[],pendingSites=[],removedRoots=[];
let importRequest=null,importBusy=false,creatingLibrary=false,readingDrop=false;
function activeRoot(entry){return state.roots.find(r=>r.path===entry.root&&r.enabled!==false)}
function legacyLabel(root){return root?.showAllFiles===true?'仅查看':'旧库'}
function canTrash(entry){
 const root=activeRoot(entry);
 // Explicit view-only roots still have editable branches created in the app.
 return !!root&&(root.showAllFiles!==true||isManaged(entry))
}
function isManaged(entry){
 const root=activeRoot(entry);
 if(!root||root.managed===true)return !!root;
 const dir=entry.dir||entry.path;
 return root.managedSubfolders?.some(p=>dir===p||dir.startsWith(p+(mac?'/':'\\')))===true
}
function managedRoots(){return state.roots.filter(r=>r.managed===true&&r.enabled!==false)}
function showLibrary(path){
 if(!byFolder.has(path)){routeAfterScan=path;return}
 routeAfterScan=null;pageKinds.delete(path);$('folderQuery').value='';
 for(let r=byFolder.get(path);r?.parent;r=byFolder.get(r.parent))expanded.add(r.parent);
 route(path)
}
function discardRequest(request){
 if(request?.mode==='drop'&&request.files?.length)api.command('discard-drop',request.files).catch(()=>{})
}
dialog.addEventListener('cancel',e=>{if(creatingLibrary)e.preventDefault()});
dialog.addEventListener('close',()=>{
 if(dialog.open)return;
 discardRequest(importRequest);importRequest=null
});
// Only the configured default is a parent directory. Any other selection
// is the library itself, even when the folder is empty or shares its name.
function libraryKey(path){
 const clean=(path||'').replace(/[\\/]+$/,'');
 return mac?clean:clean.replaceAll('/','\\').toLowerCase()
}
function libraryPath(){
 const input=$('libraryName'),base=$('libraryBase').value,name=input.value.trim();
 const referenced=$('libraryForm').dataset.mode==='reference';
 const invalid=(!referenced||name!==input.dataset.autoName)&&(/[<>:"/\\|?*\u0000-\u001f]/.test(name)||name.endsWith('.'));
 const preview=$('libraryPath');
 preview.textContent=!base?'请选择要直接使用的文件夹':invalid?'名称不能包含特殊字符或以点结尾':
  referenced?base:base.replace(/[\\/]+$/,'')+(mac?'/':'\\')+(name||'素材库名称');
 preview.classList.toggle('danger',invalid);
 input.setAttribute('aria-invalid',String(invalid));
 qs('[data-op=create-library]',dialog).disabled=creatingLibrary||!base||(!referenced&&!name)||invalid
}
function setLibraryLocation(selected){
 const form=$('libraryForm'),base=$('libraryBase'),input=$('libraryName');
 $('libraryError').hidden=true;
 const known=state.libraryBase||'',key=libraryKey(selected);
 const referenced=!!selected&&key!==libraryKey(known);
 const current=referenced&&state.roots.find(r=>libraryKey(r.path)===key);
 const child=referenced&&!current&&state.roots.some(r=>r.enabled&&key.startsWith(libraryKey(r.path)+(mac?'/':'\\')));
 const reopen=child||(current&&current.managed&&!current.attached);
 const path=referenced?selected:known;
 const autoName=referenced?(current?.name||last(path.replace(/[\\/]+$/,''))):'';
 if(form.dataset.mode==='default')form.dataset.defaultName=input.value;
 const manual=input.value.trim()&&input.value!==input.dataset.autoName&&!input.readOnly?input.value:'';
 form.dataset.mode=referenced?'reference':'default';
 base.value=base.title=path;
 input.readOnly=!!reopen;
 input.value=referenced?(reopen||current?autoName:manual||autoName):form.dataset.defaultName||'';
 input.dataset.autoName=autoName;
 input.placeholder=referenced?autoName:'例如，旅行影像';
 $('libraryMode').textContent=referenced?(reopen?'已在库中':'引用文件夹'):known?'默认位置':'未选择';
 qs('[data-op=reset-base]',form).hidden=!referenced||!known;
 $('libraryPreviewTitle').textContent=referenced?(reopen?'将打开已有目录':'将直接使用此文件夹'):known?'将在默认位置新建文件夹':'选择素材库位置';
 $('libraryNote').textContent=referenced?(reopen?'直接进入已有目录，保留原名称和文件。':
  '库名只影响显示。文件保留在原位置，对素材的修改会影响原件。'):
  known?'选择其他文件夹时，直接使用其中的文件和子库。':'当前没有可用的默认位置。选择文件夹后将直接使用其中的文件。';
 $('libraryNameLabel').textContent=!referenced?'素材库名称':reopen?'已有名称':'素材库名称（可选）';
 qs('[data-op=create-library]',dialog).textContent=referenced?(reopen||current?'打开素材库':'添加素材库'):'创建素材库';
 libraryPath()
}
function newLibrary(selected){
 importRequest=null;
 modal('新建素材库','<div id="libraryForm" class="libraryForm">'+
  '<div class="libraryLocation"><label for="libraryBase">素材库位置</label><small id="libraryMode"></small>'+
  '<button type="button" data-op="reset-base" hidden>恢复默认位置</button></div>'+
  '<div class="baseChoice"><input id="libraryBase" type="text" readonly placeholder="请选择文件夹">'+
  '<button type="button" data-op="choose-base">'+ic('folder-open')+'选择文件夹</button></div>'+
  '<label id="libraryNameLabel" for="libraryName">素材库名称</label>'+
  '<input id="libraryName" type="text" maxlength="100" autocomplete="off" spellcheck="false" aria-describedby="libraryNote">'+
  '<div class="libraryPreview" aria-live="polite">'+ic('folder-plus')+ic('folder-input')+
  '<div><b id="libraryPreviewTitle"></b><small id="libraryPath"></small></div></div>'+
  '<small id="libraryNote"></small><div id="libraryError" role="alert" hidden></div></div>',
  '<button data-op="cancel">取消</button><button class="primary" data-op="create-library" disabled>创建素材库</button>');
 setLibraryLocation(selected||state.libraryBase);
 if($('libraryBase').value)$('libraryName').focus();else qs('[data-op=choose-base]',dialog).focus()
}
async function chooseBase(){
 if(creatingLibrary)return;
 const input=$('libraryBase');
 creatingLibrary=true;
 let base;
 try{base=await api.chooseLibraryBase()}finally{creatingLibrary=false}
 if(!base||!input?.isConnected||!dialog.open)return;
 setLibraryLocation(base);
 const name=$('libraryName');
 if(name.readOnly)qs('[data-op=create-library]',dialog).focus();
 else{name.focus();name.select()}
}
async function openLibrary(){
 if(creatingLibrary)return;
 if(dialog.open&&$('rootsList')?.isConnected&&pendingChanges())return toast('请先保存管理中的更改');
 creatingLibrary=true;
 let base;
 try{base=await api.chooseLibraryBase()}finally{creatingLibrary=false}
 if(base)newLibrary(base)
}
async function createLibrary(){
 const submit=qs('[data-op=create-library]',dialog);
 if(creatingLibrary||!submit||submit.disabled)return;
 const name=$('libraryName').value.trim(),base=$('libraryBase').value;
 const referenced=$('libraryForm').dataset.mode==='reference';
 creatingLibrary=true;const controls=qa('button,input',dialog),text=submit.textContent;
 controls.forEach(el=>el.disabled=true);submit.textContent=referenced?'打开中…':'创建中…';
 let root;
 const feedback=$('libraryError');
 feedback.hidden=true;
 try{root=await api.createLibrary(name,base)}
 catch(err){
  if(!feedback.isConnected||!dialog.open)throw err;
  feedback.textContent=errorMessage(err);feedback.hidden=false;
  feedback.scrollIntoView({block:'nearest'});return
 }
 finally{
  creatingLibrary=false;controls.forEach(el=>el.disabled=false);submit.textContent=text;
  if(submit.isConnected)libraryPath()
 }
 if(!root)return;
 if(!root.path)throw Error('未能打开素材库，请重试');
 showLibrary(root.path);endModal();toast((referenced?'已打开「':'已新建素材库「')+root.name+'」')
}
function pendingChanges(){
 return savingRoots||JSON.stringify(pendingRoots)!==JSON.stringify(state.roots)||JSON.stringify(pendingSites)!==JSON.stringify(state.links)||
  !!$('siteUrl')?.value.trim()||!!$('siteName')?.value.trim()
}
function syncRemoval(){
 const button=$('removeEnabled');if(!button)return;
 const count=pendingRoots.filter(r=>r.enabled).length;
 button.disabled=savingRoots||!count;
 button.title=count?'移除已勾选的 '+count+' 个目录记录，不删除原文件':'没有勾选启用的目录';
 $('removedInfo').hidden=!removedRoots.length;
 $('removedText').textContent='已移除 '+removedRoots.length+' 个勾选的目录，保存后生效。原文件不受影响。';
 qs('[data-op=undo-remove]',dialog).disabled=savingRoots
}
function removeEnabled(){
 const removed=pendingRoots.flatMap((root,index)=>root.enabled?[{root,index}]:[]);
 if(!removed.length||savingRoots)return;
 removedRoots=removed;
 pendingRoots=pendingRoots.filter(r=>!r.enabled);
 rootTable()
}
function undoRemoval(){
 if(savingRoots)return;
 const paths=new Set(pendingRoots.map(r=>r.path.toLowerCase()));
 for(const {root,index} of removedRoots){
  if(!paths.has(root.path.toLowerCase()))pendingRoots.splice(index,0,root)
 }
 removedRoots=[];rootTable()
}
function rootTable(){
 const list=$('rootsList');if(!list)return;
 syncRemoval();
 list.innerHTML=pendingRoots.map((r,i)=>'<div class="row rootRow" data-root="'+i+'"><input type="checkbox" title="启用" '+(r.enabled?'checked':'')+'><input type="text" maxlength="100" value="'+esc(r.name)+'" aria-label="素材库名称"><small title="'+esc(r.path)+'" class="truncate">'+(!r.managed?'<b class="legacyTag">'+legacyLabel(r)+'</b>':'')+esc(r.path)+'</small>'+(!r.managed?'<button data-op="import-legacy" title="将整个文件夹复制到新素材库">转入新库</button>':'')+btn('up','arrow-up','上移')+btn('down','arrow-down','下移')+btn('remove','minus-circle','移除素材库，不删除文件','icon danger')+'</div>').join('')||'<div class="note">点击「新建素材库」，为素材创建专用文件夹。</div>';
 $('sitesList').innerHTML=pendingSites.map((l,i)=>'<div class="row" data-remove-site="'+i+'"><span>'+esc(l.name)+'</span><small class="truncate">'+esc(l.url)+'</small>'+btn('remove-site','minus-circle','移除网址','icon danger')+'</div>').join('');icons(dialog)
}
function manage(){
 removedRoots=[];pendingRoots=state.roots.map(r=>({...r}));pendingSites=state.links.map(l=>({...l}));
 modal('管理素材库','<p class="small">取消勾选可暂时停用。移除记录后仍保留磁盘文件，可用「使用已有文件夹」再次打开。</p>'+
  '<div class="row"><button class="primary" data-op="pick">'+ic('folder-plus')+'新建素材库</button><button data-op="open-library">'+ic('folder-open')+'使用已有文件夹</button><span class="space"></span>'+
  '<button id="removeEnabled" class="danger" data-op="remove-enabled">移除已启用</button><button data-op="enable">全部启用</button><button data-op="disable">全部停用</button></div>'+
  '<div id="removedInfo" role="status" hidden><span id="removedText"></span><button data-op="undo-remove">撤销</button></div>'+
  '<div class="rootHeader"><span>启用</span><span>素材库名称</span><span>文件夹路径</span><span>排序与移除</span></div><div id="rootsList"></div>'+
  '<h3>网站快捷入口</h3><div id="sitesList"></div><div class="row"><input type="text" id="siteName" placeholder="网站名称" style="max-width:145px"><input type="text" id="siteUrl" placeholder="https://"><button data-op="site-add">添加网址</button></div><p class="small">网站将在系统浏览器中打开。添加网址不会读取或下载网站内容。</p>',
  '<button data-op="cancel">取消</button><button data-op="save-roots" class="primary">保存</button>',true);rootTable()
}
async function saveRoots(){
 if(savingRoots)return;
 if($('siteUrl')?.value.trim()&&!addLink())return;
 const button=qs('[data-op=save-roots]',dialog),old=state.links,sites=pendingSites.slice();
 savingRoots=true;button.disabled=true;button.textContent='保存中…';syncRemoval();
 try{
  const stored=await api.setRoots(pendingRoots,{background:true});
  for(const l of old)if(!sites.some(x=>x.url===l.url))await api.link('remove',l.url);
  for(const l of sites)if(!old.some(x=>x.url===l.url))await api.link('add',l);
  if(button.isConnected)endModal();
  if(stored?.items)indexData(stored);
  toast(stored?.background&&scanBusy?'目录已保存，正在后台扫描':'已保存素材库')
 }finally{savingRoots=false;button.disabled=false;button.textContent='保存';syncRemoval()}
}
function addLink(){try{const url=new URL($('siteUrl').value.trim());if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw Error();
 if(!pendingSites.some(l=>l.url===url.href))pendingSites.push({name:$('siteName').value.trim()||url.hostname,url:url.href});
 $('siteUrl').value='';$('siteName').value='';rootTable();return true}catch{toast('请输入 http 或 https 网址');return false}}
function renameDialog(r){
 menuItem=r;modal('重命名素材','<p class="small">'+esc(r.name)+'</p><div class="row"><input id="newName" type="text" maxlength="100" value="'+esc(label(r))+'">'+(r.ext?'<small>.'+esc(r.ext)+'</small>':'')+'</div>','<button data-op="cancel">取消</button><button class="primary" data-op="do-rename">保存</button>');$('newName').focus();$('newName').select()
}
function importDestinations(fresh){
 const roots=managedRoots(),folder=byFolder.get(now);
 const current=folder&&isManaged(folder)?folder:null;
 const list=roots.slice();
 if(current?.parent)list.unshift({...current,name:current.name+'（当前子库）'});
 if(fresh&&!list.some(r=>r.path===fresh.path))list.unshift(fresh);
 const direct=fresh||current||(roots.length===1?roots[0]:null);
 const target=direct||list.find(r=>r.path===selectedRoot)||roots[0];
 return {list,target,direct}
}
function updateDest(){
 const dest=$('dest');if(!dest)return;
 $('destPath').textContent=dest.value||'首次导入时自动建库，可稍后右键重命名';$('destPath').title=dest.value
}
function chooseImport(mode,files,errors=[],fresh){
 const request={mode,files,errors};
 if(importBusy){discardRequest(request);return toast('正在导入，请等待完成或先停止当前任务')}
 importRequest=request;
 const {list,target,direct}=importDestinations(fresh);
 if((mode==='drop'||mode==='paste')&&(direct||!list.length))return doImport(mode,direct?.path);
 const paste=mode==='paste',drop=mode==='drop',legacy=mode==='legacy';
 const intro=paste?'将剪贴板中的图片或文件复制到所选素材库。':drop?'已接收拖入的内容，请选择要保存的素材库。':
  legacy?'把「'+esc(last(files[0]))+'」整个文件夹复制到所选素材库，旧目录保持不变。':'选择要存放素材的库，再选择文件或整个文件夹。';
 const options=list.map(r=>'<option value="'+esc(r.path)+'" '+(r===target||r.path===target.path?'selected':'')+'>'+esc(r.name)+'</option>').join('')||'<option value="">我的素材库（自动创建）</option>';
 const body='<div class="libraryForm"><p class="small">'+intro+'</p><label for="dest">导入到</label><select id="dest">'+options+'</select>'+
  '<small id="destPath"></small>'+
  (mode==='import'?'<div class="importChoices"><button data-op="do-import">'+ic('files')+'<strong>导入文件</strong><small>可一次选择多个文件</small></button>'+
   '<button data-op="import-folder">'+ic('folder-input')+'<strong>导入文件夹</strong><small>保留子文件夹和全部文件</small></button></div>':'')+
  '<small class="vaultNote">'+ic('copy-check')+(mode==='import'?'也可直接拖入聊天图片。':'')+'保留源文件，重名时自动添加序号。</small></div>';
 const footer='<button data-op="cancel">取消</button>'+(mode==='import'?'':'<button class="primary" data-op="do-'+mode+'">'+(paste?'粘贴':legacy?'复制到这里':'确认导入')+'</button>');
 modal(paste?'粘贴素材':legacy?'转入新库':'素材导入',body,footer);updateDest()
}
function importProgress({files=0,folders=0,bytes=0,current=''}={}){
 if(!importBusy)return;
 const info=$('importLabel');
 info.title=current||'';
 info.textContent='正在导入　'+files.toLocaleString()+' 个文件　·　'+folders.toLocaleString()+' 个文件夹　·　'+fmt(bytes)
}
async function doImport(mode,destination){
 if(importBusy)return;
 let d=destination??(dialog.open?$('dest')?.value:'');
 const request=importRequest;importRequest=null;endModal();
 const cancel=qs('[data-op=cancel-import]');
 importBusy=true;cancel.disabled=false;cancel.textContent='停止导入';$('importStatus').hidden=false;
 $('importLabel').textContent='准备导入…';$('importLabel').title=d||'我的素材库';
 try{
  if(!d){
   if(managedRoots().length>1)throw Error('请选择导入目标');
   d=(await api.ensureLibrary())?.path;
   if(!d)return
  }
  const res=mode==='paste'?await api.paste(d):await api.import(d,request?.files,mode==='import'?'files':mode);
  if(!res)return;
  const count=res.imported?.length||0,folders=res.folders||0;
  const errors=[...(request?.errors||[]),...(res.errors||[])];
  if((count||folders)&&!dialog.open&&!view.open){
   const top=res.topFolders||[],prefix=top.length===1?top[0]+(mac?'/':'\\'):'';
   if(top.length)expanded.add(d);
   const goInside=prefix&&res.imported.every(p=>p.startsWith(prefix));
   if(goInside)expanded.add(top[0]);
   showLibrary(goInside?top[0]:d)
  }
  const summary=(res.cancelled?'已停止导入，已复制 ':'已导入 ')+count+' 个文件'+(folders?'、'+folders+' 个文件夹':'')+(res.skipped?'，跳过 '+res.skipped+' 项':'');
  if(errors.length&&!dialog.open&&!view.open){
   modal('导入结果','<p>'+esc(summary)+'</p><div class="importErrors">'+errors.slice(0,100).map(esc).join('<br>')+'</div>'+(errors.length>100?'<p class="small">另有 '+(errors.length-100)+' 条提示</p>':''))
  }else if(count||folders||res.cancelled||res.skipped||errors.length)toast(summary+(errors.length?'。'+errors[0]:''))
 }catch(err){error(err)}
 finally{
  discardRequest(request);
  importBusy=false;$('importStatus').hidden=true
 }
}
async function perform(op,r,el){
 if(!op)return;
 if(op==='batch')return setBatch(true);
 if(op==='end-batch')return setBatch(false);
 if(op==='select-visible')return selectVisible(true);
 if(op==='clear-selection'){selection.clear();rangeStart=null;return syncSelection()}
 if(op==='copy-selection')return copySelection();
 if(op==='cancel'){if(!creatingLibrary)endModal();return}
 if(op==='back'||op==='forward'){pos=Math.max(0,Math.min(order.length-1,pos+(op==='back'?-1:1)));route(order[pos],true);return}
 if(op==='theme'){await setPref('theme',prefs.theme==='dark'?'light':'dark');return}
 if(op==='keys')return keys();if(op==='settings')return settings();if(op==='updates')return updatesDialog();
 if(op==='record-quick-key')return recordQuickKey();
 if(op==='quick-settings'){settings('window');$('pref-quickKey').focus();return}
 if(op==='reset-quick-key')return saveQuickKey(state.defaultQuickKey);
 if(op==='clear-quick-key')return saveQuickKey('');
 if(op==='pref-page'){
  settings(el.dataset.page);
  qs('.prefTabs [aria-pressed=true]',dialog).focus({preventScroll:true});
  return
 }
 if(op==='copy-wechat')return copyWechat(el);
 if(op==='zoom-portrait'){
  qs('img',portraitZoom).src=qs('img',el).src;
  return portraitZoom.showModal()
 }
 if(op==='zoom-code')return showCode(el);
 if(['check','download','install','skip','later'].includes(op))return updateAction(op);
 if(op==='layout'){const modes=['left','top','right'];await setPref('nav',modes[(modes.indexOf(prefs.nav)+1)%3]);tree();return}
 if(op==='parent-level')return route(el.dataset.parent);
 if(op==='fold-top'){topFolded=!topFolded;tree();return}
 if(op==='more-folders'){folderLimit+=240;tree();return}
 if(op==='all')return route('all');
 if(op==='fold'){
  if(hasOpenRoot())expanded.clear();
  else for(const id of childMap.keys())if(id)expanded.add(id);
  return tree()
 }
 if(op==='stop-scan'){await api.stopScan();return}
 if(op==='refresh'||op==='force'){if(op==='force')endModal();if(await refreshLibrary(op==='force'))toast(op==='force'?'已清理缓存并重新读取':'已刷新');return}
 if(op==='reset-query'){$('query').value='';filter();return}
 if(op==='errors')return modal('扫描提示','<p>'+db.errors.map(esc).join('<br>')+'</p>');
 if(op==='clear')return modal(now==='fav'?'清空收藏？':'清空最近打开记录？','<p>只清除记录，所有素材文件都会保留。</p>','<button data-op="cancel">取消</button><button class="dangerSolid" data-op="confirm-clear">清空记录</button>');
 if(op==='confirm-clear'){await api.record(now==='fav'?'clear-stars':'clear-recent');endModal();return}
 if(op==='manage')return manage();
 if(op==='add')return newLibrary();
 if(op==='open-library')return openLibrary();
 if(op==='new-child'||op==='rename-folder')return folderDialog(el.dataset.dir,op==='rename-folder');
 if(op==='save-folder')return saveFolder(el);
 if(op==='browse-folder')return api.folder(el.dataset.dir);
 if(op==='import-here')return chooseImport('import',undefined,[],byFolder.get(el.dataset.dir));
 if(op==='delete-folder'){
  const result=await api.deleteLibrary(el.dataset.dir);
  if(result?.deleted)toast(result.detached?'已移除库记录，磁盘文件已保留':wording('文件夹及其内容已移到回收站'));
  return
 }
 if(op==='pick'||op==='import-legacy'){
  if(pendingChanges())return toast('请先保存管理中的更改，再新建或导入素材库');
  if(op==='pick')return newLibrary();
  const legacy=pendingRoots[+el.closest('[data-root]').dataset.root];
  return chooseImport('legacy',[legacy.path])
 }
 if(op==='choose-base')return chooseBase();
 if(op==='reset-base'){setLibraryLocation(state.libraryBase);$('libraryName').focus();return}
 if(op==='create-library')return createLibrary();
 if(op==='cancel-import'){
  el.disabled=true;el.textContent='正在停止…';
  try{await api.cancelImport()}catch(err){el.disabled=false;el.textContent='停止导入';throw err}
  return
 }
 if(op==='remove-enabled')return removeEnabled();
 if(op==='undo-remove')return undoRemoval();
 if(op==='enable'||op==='disable'){pendingRoots.forEach(r=>r.enabled=op==='enable');rootTable();return}
 if(op==='site-add')return addLink();
 if(op==='remove-site'){pendingSites.splice(+el.closest('[data-remove-site]').dataset.removeSite,1);return rootTable()}
 if(op==='save-roots')return saveRoots();
 if(['up','down','remove'].includes(op)){const i=+el.closest('[data-root]').dataset.root,j=i+(op==='up'?-1:1);if(op==='remove')pendingRoots.splice(i,1);else if(pendingRoots[j])[pendingRoots[i],pendingRoots[j]]=[pendingRoots[j],pendingRoots[i]];return rootTable()}
 if(op==='paste'||op==='import')return chooseImport(op);
 if(op==='import-folder')return doImport('folder');
 if(['do-paste','do-import','do-drop','do-legacy'].includes(op))return doImport(op.slice(3));
 if(op==='prev'||op==='next')return next(op==='prev'?-1:1);if(op==='close-view'){view.close();return}
 if(!r)return;
 if(op==='speed-menu')return itemSpeedMenu(r);
 if(op==='speed-back')return more(r,parseFloat(pop.style.left),parseFloat(pop.style.top));
 if(op==='file-speed')return playback.set(el.dataset.rate==='global'?null:+el.dataset.rate,r.path);
 if(op==='more'){const a=el.getBoundingClientRect();more(r,a.left,a.bottom);return}
 if(op==='fav'){await api.record('fav',r.path);toast(starSet.has(r.path)?'已收藏 '+r.name:'已取消收藏');return}
 if(op==='preview')return preview(r);
 if(op==='copy'){
  const info=await api.file('copy',r.path);
  toast((info?.image?'已复制图片和文件':'已复制文件')+'　'+r.name+wording('　·　Ctrl + V 粘贴'));return
 }
 if(op==='path'){await api.file('path',r.path);toast('已复制路径　'+r.name);return}
 if(['open','locate'].includes(op))return api.file(op,r.path);
 if(['rename','do-rename'].includes(op)&&!isManaged(r))return toast('旧库原件不能直接改名，可在「管理」中转入新库');
 if(op==='rename')return renameDialog(r);
 if(op==='do-rename'){
  const picked=selection.has(r.path),p=await api.rename(r.path,$('newName').value);
  if(picked&&batching&&itemsByPath.has(p.path)){selection.add(p.path);syncSelection()}
  endModal();toast('已重命名为 '+last(p.path));return
 }
 if(op==='trash'){
  if(!canTrash(r))return toast('仅查看，无法删除原件');
  return api.trash(r.path)
 }
}

document.addEventListener('click',async e=>{
 if(dragged&&e.detail){e.preventDefault();return}
 const el=e.target.closest('button'),op=el?.dataset.op,card=entry(e.target);
 const r=view.open?viewerItem:card||menuItem||current;
 if(!pop.hidden)closePop();
 if(el?.dataset.win){const x=await api.command(el.dataset.win);if(el.id==='pin'){el.classList.toggle('on',!!x);toast(x?'窗口已置顶':'已取消置顶')}return}
 if(el?.dataset.route){const id=el.dataset.route;if(e.target.closest('.arrow')&&childMap.get(id)?.length){if(expanded.has(id))expanded.delete(id);else expanded.add(id);tree();return}route(id);return}
 if(el?.dataset.site!==undefined){await api.link('open',state.links[+el.dataset.site].url);return}
 if(el?.dataset.kind){kind=el.dataset.kind;filter(true);return}
 if(op){try{await perform(op,r,el)}catch(err){error(err)}return}
 if(card&&e.target.matches('.pick'))return toggleItem(card,e.shiftKey);
 if(card&&e.target.closest('.fileHandle')){
  if(batching||commandKey(e)||e.shiftKey){if(e.detail!==2)toggleItem(card,e.shiftKey);return}
  if(e.detail===2){if(card.type!=='audio')preview(card);return}
  await perform('copy',card)
 }
});
document.addEventListener('input',e=>{
 if(e.target.id==='libraryName'){$('libraryError').hidden=true;libraryPath()}
 if(e.target.id==='folderName')qs('[data-op=save-folder]',dialog).disabled=!e.target.value.trim();
 const parent=e.target.closest('[data-root]');if(parent){const r=pendingRoots[Number(parent.dataset.root)];if(e.target.type==='text')r.name=e.target.value;else{r.enabled=e.target.checked;syncRemoval()}}
 if(e.target.id==='size'){$('size').title=e.target.value;setPref('size',Number(e.target.value))}
 if(e.target.id==='folderQuery'){folderLimit=240;tree()}
 if(e.target.id==='query'){clearTimeout(busyFilter);busyFilter=setTimeout(()=>filter(),90)}
});
document.addEventListener('change',async e=>{
 if(e.target.id==='dest')return updateDest();
 if(e.target.id==='folderParent'){
  $('folderParentPath').textContent=e.target.value;
  $('folderNote').textContent=creationNote(byFolder.get(e.target.value));return
 }
 if(e.target.name==='audioSkin'&&e.target.checked&&e.target.closest('#skinOptions')){
  const key=skinKey();
  if(Object.hasOwn(skinNames[key],e.target.value))await setPref(key,e.target.value);
  return
 }
 const el=e.target,k=el.dataset.pref||(['sort','scope'].includes(el.id)?el.id:null);if(!k)return;
 if(desktopKeys.has(k))return setDesktopOption(el,k);
 await setPref(k,el.type==='checkbox'?el.checked:k==='gif'?Number(el.value):el.value);
 if(!['theme','size','bg','fit'].includes(k))render()
});
// Scroll notifications may arrive after a click already opened a menu at the new position.
function onGridScroll(e){if(!pop.hidden&&e.target.scrollTop!==menuScrollTop)closePop();scheduleGrid()}
function onGridWheel(e){if(!commandKey(e))return;e.preventDefault();setPref('size',Math.max(1,Math.min(9,+prefs.size+(e.deltaY<0?1:-1))))}
document.addEventListener('keydown',e=>{
 const k=e.key.toLowerCase();if(dialog.open){
  if(k==='enter'&&!e.isComposing){
   if(e.target.id==='newName')qs('[data-op=do-rename]',dialog).click();
   if(e.target.id==='libraryName'){e.preventDefault();qs('[data-op=create-library]',dialog).click()}
   if(e.target.id==='folderName'){e.preventDefault();qs('[data-op=save-folder]',dialog).click()}
  }
  return
 }
 if(!pop.hidden){if(k==='escape')closePop();return}
 if(k==='f'&&commandKey(e)&&!view.open){e.preventDefault();$('query').focus();$('query').select();return}
 if(e.target.matches('input:not(.pick),textarea,select,[contenteditable]')){if(k==='escape')e.target.blur();return}
 if(e.altKey||(!mac&&e.metaKey)||e.repeat)return;
 if(k==='delete'){
  if(view.open||batching||e.ctrlKey||e.metaKey||e.shiftKey||e.isComposing||e.defaultPrevented||
   e.target.closest('input,textarea,select,[contenteditable],audio,video'))return;
  // Do not reuse a previously hovered item after scrolling or changing pages.
  const card=e.target.closest('.tile')||qs('.tile:hover',grid),item=card&&entry(card);
  if(!item)return;
  e.preventDefault();perform('trash',item).catch(error);return
 }
 if(e.target.matches('#folders button[aria-expanded]')&&['arrowleft','arrowright'].includes(k)){
  e.preventDefault();
  const id=e.target.dataset.route;
  if(k==='arrowright')expanded.add(id);else expanded.delete(id);
  tree();qa('#folders button').find(b=>b.dataset.route===id)?.focus({preventScroll:true});return
 }
 if(k==='f5'||mac&&e.metaKey&&k==='r'){e.preventDefault();refreshLibrary(k==='r'?e.shiftKey:commandKey(e));return}
 if(!view.open&&k==='escape'&&batching){e.preventDefault();setBatch(false);return}
 if(!view.open&&commandKey(e)&&!e.shiftKey&&k==='a'){e.preventDefault();selectVisible(false);return}
 if(!view.open&&batching&&commandKey(e)&&!e.shiftKey&&k==='c'){e.preventDefault();copySelection().catch(error);return}
 if(k===' '&&e.target.matches('.pick,button'))return;
 if(!view.open&&batching&&[' ','enter'].includes(k)&&e.target.matches('.tile')){
  e.preventDefault();toggleItem(entry(e.target),e.shiftKey);return
 }
 if(!view.open&&commandKey(e)&&k==='v'){e.preventDefault();chooseImport('paste');return}
 if(view.open&&['arrowleft','arrowright'].includes(k)){if(e.target.matches('video,audio'))return;e.preventDefault();next(k==='arrowleft'?-1:1);return}
 const r=viewerItem||current||entry(document.activeElement);if(!r||commandKey(e)&&k!=='c')return;
 if([' ','arrowleft','arrowright','enter'].includes(k)&&e.target.matches('audio,video'))return;
 if(k==='enter'&&e.target.matches('button:focus-visible'))return;
 if(k===' '){e.preventDefault();if(view.open)view.close();else preview(r);return}
 const op=({d:'fav',c:commandKey(e)&&e.shiftKey?'path':'copy',f:'locate',enter:r.type==='video'?'preview':'open',f2:'rename'})[k];if(!op)return;if(op==='rename'&&view.open)return;
 e.preventDefault();perform(op,r)
});
$('grip').addEventListener('pointerdown',e=>{
 const g=$('grip');g.setPointerCapture(e.pointerId);
 g.onpointermove=ev=>{prefs.leftWidth=Math.max(192,Math.min(prefs.nav==='right'?innerWidth-ev.clientX:ev.clientX,innerWidth*.32,390));document.documentElement.style.setProperty('--sidebar',prefs.leftWidth+'px');layout()};
 g.onpointerup=()=>{g.onpointermove=null;setPref('leftWidth',prefs.leftWidth)}
});
let dragCount=0;
const dropPayload=data=>Array.from(data?.types||[]).some(t=>/^(?:files|text\/(?:html|uri-list|plain|x-moz-url)|downloadurl|image\/.+)$/i.test(t));
const dropChooser=()=>dialog.open&&importRequest?.mode==='import'&&$('dest');
window.addEventListener('dragenter',e=>{
 if(!dropPayload(e.dataTransfer))return;
 e.preventDefault();
 if(outgoingFiles||view.open||importBusy||readingDrop)return;
 if(dialog.open){if(dropChooser()){dragCount++;dialog.classList.add('receivingDrop')}return}
 if(!dragCount++){
  const {direct,list}=importDestinations();
  // Keep library names visible while dragging across the navigation area.
  const box=scroller.getBoundingClientRect();
  $('dropTarget').style.inset=[box.top+5,innerWidth-box.right+12,innerHeight-box.bottom+8,box.left+12].map(n=>Math.max(4,n)+'px').join(' ');
  $('dropHint').textContent=direct?'保存到「'+direct.name+'」':list.length?'松开后选择目标素材库':'自动保存到「我的素材库」，可稍后重命名';
  $('dropTarget').hidden=false
 }
});
let dropNode;
const draggedFolder=e=>byFolder.get(e.target?.closest?.('#side [data-folder]')?.dataset.folder);
function markDropNode(node){
 if(node===dropNode)return;
 dropNode?.classList.remove('dropHere');dropNode=node;dropNode?.classList.add('dropHere')
}
window.addEventListener('dragover',e=>{
 e.preventDefault();
 const folder=draggedFolder(e);
 e.dataTransfer.dropEffect=(outgoingFiles&&!mac)||(folder&&!isManaged(folder))?'none':'copy';
 if(!dialog.open&&!view.open&&!outgoingFiles&&!readingDrop&&!importBusy&&dropPayload(e.dataTransfer)){
  markDropNode(folder?e.target.closest('[data-folder]'):null);
  $('dropTarget').hidden=!!folder
 }
});
window.addEventListener('dragleave',()=>{dragCount=Math.max(0,dragCount-1);if(!dragCount){markDropNode(null);dialog.classList.remove('receivingDrop');$('dropTarget').hidden=true;scheduleAnnouncement()}});
window.addEventListener('drop',async e=>{
 e.preventDefault();dragCount=0;markDropNode(null);$('dropTarget').hidden=true;dialog.classList.remove('receivingDrop');
 const outgoing=outgoingFiles;finishExport();scheduleAnnouncement();
 const folder=draggedFolder(e);
 if(folder&&!isManaged(folder))return toast('旧库不能直接导入，请将素材拖入新建的子库');
 const chooser=dropChooser(),destination=chooser?chooser.value:folder?.path||importDestinations().direct?.path;
 if((outgoing&&!mac)||(dialog.open&&!chooser)||view.open||!e.dataTransfer||(!e.dataTransfer.files.length&&!dropPayload(e.dataTransfer)))return;
 if(importBusy||readingDrop)return toast('请等待当前导入完成，再拖入新素材');
 // macOS may deliver the next Finder drop without an intervening pointer
 // event. Only suppress the original files, never unrelated imports.
 readingDrop=true;
 try{
  const {pending=[],errors=[]}=await api.drop(e.dataTransfer.files,outgoing);
  if(!pending.length){if(!outgoing||errors.length)toast(errors[0]||'没有可导入的图片或文件，请尝试复制图片后粘贴');return}
  if((dialog.open&&!chooser)||view.open||importBusy||(chooser&&(chooser!==dropChooser()||chooser.value!==destination))){
   discardRequest({mode:'drop',files:pending});
   toast('请先关闭当前弹窗，再拖入素材');return
  }
  if(destination){
   importRequest={mode:'drop',files:pending,errors};
   await doImport('drop',destination)
  }else await chooseImport('drop',pending,errors)
 }catch(err){error(err)}finally{readingDrop=false}
});
function refreshState(s){
 const old=prefs,stars=state.stars.join('\n')!==s.stars.join('\n'),recent=state.recent.join('\n')!==s.recent.join('\n');
 const links=JSON.stringify(state.links)!==JSON.stringify(s.links);
 state=s;prefs={...defaults,...s.prefs};starSet=new Set(s.stars);
 if(old.quickKey!==prefs.quickKey)quickProblem='';
 syncQuickHelp();
 // A played/used record changes a counter, not the viewport or navigation.
 if(JSON.stringify(old)!==JSON.stringify(prefs))apply();
 if(old.nav!==prefs.nav||links)tree();
 else for(const id of ['fav','recent']){
  const button=qs('#quick [data-route="'+id+'"]');
  if(!button)continue;
  const count=listFor(id).length;
  qs('small',button).textContent=count;
  if(prefs.nav==='top')button.title=quickTitle(id,count)
 }
 if(stars)syncStars();
 if(old.updateReminder!==prefs.updateReminder||old.autoUpdate!==prefs.autoUpdate)updateUI();else syncSettings();
 if(old.nav!==prefs.nav||old.sort!==prefs.sort||old.scope!==prefs.scope||old.gif!==prefs.gif)filter();
 else if(now==='fav'&&stars||now==='recent'&&recent&&!activeAudio&&!view.open)filter(true)
}
async function init(){
 icons();
 // Subscribe before requesting state. A fast startup check can complete
 // while the initial IPC snapshot is still travelling to this renderer.
 api.onUpdate(s=>{lastUpdate=s;if(prefs)updateUI()});
 state=await api.state();prefs={...defaults,...state.prefs};lastUpdate??=state.update;starSet=new Set(state.stars);
 $('pin').classList.toggle('on',!!state.pinned);
 playback.start(state.playback);
 mac=state.platform==='darwin';if(mac){
  platformLabel='Mac 通用版';document.documentElement.classList.add('mac');
  for(const el of qa('[title]'))el.title=wording(el.title)
 }
 const options={};for(const [key,name] of Object.entries(sortNames)){options[key+'-asc']=name+'升序';options[key+'-desc']=name+'降序'}$('sort').innerHTML=opt(options,prefs.sort);
 apply();bindViewport();updateUI();api.onState(refreshState);api.onIndex(indexData);api.onLibraryChange?.(libraryChanged);api.onScan?.(scanProgress);api.onImportProgress?.(importProgress);api.onNotice(toast);
 if(prefs.quickKey&&!state.globalKey)toast('全局快捷键不可用，请在「偏好设置 → 窗口与启动」中更换组合');
 window.addEventListener('resize',()=>{apply();closePop()});
 await refreshLibrary(false,true)
}
init().catch(error);
})();
