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
const last=p=>p.split(/[\\/]/).pop(),label=(r)=>r.name.slice(0,-r.ext.length-1);
const source=(r,mode='original',p=r.preview||r.path)=>'asset://local/media?path='+encodeURIComponent(p)+'&mode='+mode+'&v='+r.mtime+'-'+r.previewSize+'-'+revision;
const modes={all:['全部','layout-grid'],asset:['图片','image'],audio:['音频','audio-lines'],video:['视频','video']};
const defaults={theme:'light',nav:'top',size:4,bg:'auto',scope:'all',audio:'click',gif:200,autoCheck:true,sort:'dir-asc',fit:'contain',leftWidth:224};
const navs={all:['全部素材','layers-3'],fav:['我的收藏','star'],recent:['最近使用','history']};
const sortNames={dir:'目录',name:'名称',size:'大小',ctime:'创建时间',mtime:'修改时间'};
const cmp=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'}),pop=$('popover'),dialog=$('dialog'),view=$('viewer'),grid=$('grid');
let state,prefs,db={items:[],folders:[],errors:[]},now='all',kind='all',order=['all'],pos=0,visible=[],nodes=[],current=null,viewerItem=null,menuItem=null,expanded=new Set(),toastTimer,revision=0,topFolded=false,activeAudio=null,scanBusy=false,rerun=false,paintId=0,selectedRoot=null,lastUpdate,autoTimer;
let byFolder=new Map(),childMap=new Map(),counts=new Map(),starSet=new Set(),itemsByPath=new Map(),busyFilter=false;
function toast(t){clearTimeout(toastTimer);const box=$('toast');if(view.open)view.append(box);else if(dialog.open)dialog.append(box);else document.body.append(box);box.textContent=String(t);box.hidden=false;toastTimer=setTimeout(()=>box.hidden=true,3200)}
function restoreToast(){if($('toast'))document.body.append($('toast'))}
function error(e){toast((e?.message||String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/,''))}
window.addEventListener('unhandledrejection',e=>{error(e.reason);e.preventDefault()});
function setPref(k,v){prefs[k]=v;state.prefs[k]=v;apply();return api.pref(k,v)}
function apply(){
 const h=document.documentElement;h.classList.toggle('dark',prefs.theme==='dark');h.classList.toggle('right',prefs.nav==='right');h.classList.toggle('top',prefs.nav==='top');
 h.style.setProperty('--sidebar',Math.max(192,Math.min(prefs.leftWidth,innerWidth*.32,390))+'px');
 h.style.setProperty('--fit',prefs.fit);h.style.setProperty('--backdrop',({auto:'var(--field)',black:'#101114',white:'#fff',gray:'#888e96',green:'#20ba77'})[prefs.bg]||'var(--field)');
 $('layoutSwitch').innerHTML=ic('panel-'+prefs.nav);$('layoutSwitch').title='切换目录位置 · 当前'+({top:'顶部',left:'左侧',right:'右侧'})[prefs.nav];icons($('layoutSwitch'));
 $('theme').innerHTML=ic(prefs.theme==='dark'?'sun':'moon');icons($('theme'));$('scope').value=prefs.scope;$('size').value=prefs.size;$('sort').value=prefs.sort;layout()
}
function layout(){const width=grid.clientWidth;if(!width)return;const n=Math.max(1,Math.floor((width+15)/(145+prefs.size*34)));grid.style.setProperty('--cols',n)}
function route(id,back=false){if(!navs[id]&&!byFolder.has(id))id='all';if(!back&&now!==id){order.splice(pos+1);order.push(id);pos++}now=id;
 if(prefs.nav==='top')$('folderQuery').value='';
 if(byFolder.has(id)){topFolded=false;selectedRoot=id;for(let r=byFolder.get(id);r;r=byFolder.get(r.parent))expanded.add(r.path)}
 $('query').value='';kind='all';render();$('scroller').scrollTop=0}
function listFor(id){if(id==='all')return db.items;if(id==='fav')return state.stars.map(p=>itemsByPath.get(p)).filter(Boolean);if(id==='recent')return state.recent.map(p=>itemsByPath.get(p)).filter(Boolean);
 const root=byFolder.get(id)?.root;
 const prefix=id.replace(/[\\/]$/,'')+'\\';return db.items.filter(r=>r.root===root&&(r.dir===id||r.dir.startsWith(prefix)||r.dir.startsWith(id+'/')))}
function tree(){
 const q=$('folderQuery').value.trim().toLowerCase(),side=prefs.nav!=='top',roots=childMap.get('')||[];
 const chain=[];for(let f=byFolder.get(now);f;f=byFolder.get(f.parent))chain.unshift(f);
 const navButton=(id,name,icon,count,selected,extra='')=>'<button data-route="'+esc(id)+'" class="nav '+(selected?'chosen':'')+'" title="'+esc(byFolder.has(id)?id:name)+'" '+extra+'>'+(icon?ic(icon):'')+'<span class="label">'+esc(name)+'</span><small>'+count+'</small></button>';
 let quick=Object.entries(navs).map(([id,[name,icon]])=>navButton(id,name,icon,listFor(id).length,id===now)).join(''),out='';
 const sites=state.links.map((l,i)=>'<button class="nav" data-site="'+i+'" title="'+esc(l.url)+'">'+ic('globe')+'<span class="label">'+esc(l.name)+'</span></button>').join('');
 if(side){
  function node(r,level){
   const sub=childMap.get(r.path)||[],open=expanded.has(r.path);
   if(!q||r.name.toLowerCase().includes(q))out+='<button class="nav '+(now===r.path?'chosen':'')+'" data-route="'+esc(r.path)+'" title="'+esc(r.path)+'" style="padding-left:'+(11+Math.min(level,6)*13)+'px"><span class="arrow" data-branch="1">'+(sub.length?ic(open?'chevron-down':'chevron-right'):'')+'</span>'+ic(level?'folder':'folder-open')+'<span class="label">'+esc(r.name)+'</span><small>'+(counts.get(r.path)||0)+'</small></button>';
   if(q||open)sub.forEach(x=>node(x,level+1))
  }
  roots.forEach(r=>node(r,0));out+=sites;
  if(!out)out='<small class="noFolder">'+(q?'没有匹配的文件夹':'暂无可用目录')+'</small>';
 }else{
  if(roots.length||sites)quick+='<span class="rule"></span>';
  quick+=roots.map(r=>navButton(r.path,r.name,'folder-open',counts.get(r.path)||0,r.path===chain[0]?.path)).join('')+sites;
  if(q){
   const results=db.folders.filter(r=>r.name.toLowerCase().includes(q));
   out='<div class="level">'+(results.map(r=>navButton(r.path,r.name,'folder',counts.get(r.path)||0,r.path===now)).join('')||'<small class="noFolder">没有匹配的文件夹</small>')+'</div>';
  }else if(!topFolded){
   for(const [i,f] of chain.entries()){
    const sub=childMap.get(f.path)||[];if(!sub.length)continue;
    out+='<div class="level"><span class="levelName" title="'+esc(f.name)+'">'+esc(f.name)+'</span>'+ic('chevron-right')+navButton(f.path,'全部','',counts.get(f.path)||0,now===f.path)+sub.map(c=>navButton(c.path,c.name,'',counts.get(c.path)||0,c.path===chain[i+1]?.path)).join('')+'</div>'
   }
  }
 }
 $('foldTop').hidden=!chain.length||!childMap.has(chain[0].path);
 $('foldTop').innerHTML=ic(topFolded?'chevrons-down':'chevrons-up');
 $('folders').hidden=!out;$('folders').innerHTML=out;
 const scroll=$('quick').scrollLeft;$('quick').innerHTML=quick;$('quick').scrollLeft=scroll;icons($('side'));
 if(!side)for(const button of qa('#quick .chosen,.level .chosen'))button.scrollIntoView({block:'nearest',inline:'nearest'});
 qs('[data-op=back]').disabled=pos===0;qs('[data-op=forward]').disabled=pos>=order.length-1
}
function indexData(data){
 db=data;itemsByPath=new Map(db.items.map(r=>[r.path,r]));byFolder=new Map(db.folders.map(r=>[r.path,r]));childMap=new Map();counts=new Map();
 for(const r of db.folders){if(!childMap.has(r.parent))childMap.set(r.parent,[]);childMap.get(r.parent).push(r);if(!r.parent&&!nodes.includes(r.path)){nodes.push(r.path);expanded.add(r.path)}}
 for(const r of db.items)counts.set(r.dir,1+(counts.get(r.dir)||0));for(const f of [...db.folders].reverse())if(f.parent)counts.set(f.parent,(counts.get(f.parent)||0)+(counts.get(f.path)||0));
 if(!navs[now]&&!byFolder.has(now)){now='all';order=['all'];pos=0}
 if(order.some(id=>!navs[id]&&!byFolder.has(id))){order=[now];pos=0}
 if(!byFolder.has(selectedRoot))selectedRoot=null;
 if(viewerItem&&!itemsByPath.has(viewerItem.path))view.close();
 render()
}
async function refreshLibrary(force=false){
 if(scanBusy){rerun=true;return}scanBusy=true;qs('[data-op=refresh]').classList.add('busy');$('status').textContent='正在读取素材…';
 try{if(force){await api.command('clear-cache');revision++}indexData(await api.scan())}finally{scanBusy=false;qs('[data-op=refresh]').classList.remove('busy');if(rerun){rerun=false;refreshLibrary()}}
}
window.refreshLibrary=refreshLibrary;
function render(){tree();filter()}
function filter(){
 const q=$('query').value.trim().toLowerCase(),all=q&&prefs.scope==='all';let rows=listFor(all?'all':now);
 if(q)rows=rows.filter(r=>r.name.toLowerCase().includes(q));
 const count={all:rows.length,asset:0,video:0,audio:0};rows.forEach(r=>count[r.type]++);
 const name=byFolder.get(now)?.name||navs[now]?.[0]||'全部素材';
 $('name').textContent=q?'搜索结果':name;
 const n=db.folders.filter(f=>!f.parent).length;
 $('crumb').textContent=q?(all?'所有素材库':name)+'　/　“'+$('query').value.trim()+'”':byFolder.has(now)?now:now==='all'?(n?'本地素材库　/　'+n+' 个目录':'图片、音频和视频'):now==='fav'?'星标素材　/　按 D 收藏或取消':'最近复制、播放或打开的素材';
 $('total').textContent=count[kind]+' 项';
 $('types').innerHTML=Object.entries(modes).map(([key,[label,ico]])=>'<button data-kind="'+key+'" class="'+(kind===key?'selected':'')+'">'+ic(ico)+label+'<small>'+count[key]+'</small></button>').join('');icons($('types'));
 if(kind!=='all')rows=rows.filter(r=>r.type===kind);else rows=rows.slice();
 const [field,dir]=prefs.sort.split('-');$('sort').disabled=now==='recent'&&!all;
 if(!$('sort').disabled)rows.sort((a,b)=>{const n=['name','dir'].includes(field)?cmp.compare(a[field],b[field]):a[field]-b[field];return (n||cmp.compare(a.name,b.name))*(dir==='asc'?1:-1)});
 visible=rows;current=null;paint(q);
 $('status').textContent=rows.length.toLocaleString()+' 项　·　'+fmt(rows.reduce((n,r)=>n+r.size,0));
 $('errorInfo').hidden=!db.errors.length;$('clearRecords').hidden=!['fav','recent'].includes(now)||!!q;$('statusTip').hidden=!$('clearRecords').hidden;
}
function highlighted(name,q){if(!q)return esc(name);let i=name.toLowerCase().indexOf(q);if(i<0)return esc(name);return esc(name.slice(0,i))+'<mark>'+esc(name.slice(i,i+q.length))+'</mark>'+esc(name.slice(i+q.length))}
function fallback(r){return '<div class="placeholder">'+ic(r.type==='video'?'film':'file-image')+'<span>'+esc(r.ext.toUpperCase())+' · 暂无预览</span></div>'}
function tile(r,i,q){
 const audio=r.type==='audio',video=r.type==='video',fav=starSet.has(r.path),gif=r.ext==='gif';
 const media=audio?'<div class="soundIcon">'+ic('audio-lines')+'</div><audio controls preload="none" controlslist="nodownload" draggable="false" src="'+esc(source(r))+'" aria-label="试听 '+esc(r.name)+'"></audio><span class="mediaHint" hidden></span>':'<img draggable="false" loading="lazy" decoding="async" alt="" src="'+esc(source(r,gif&&r.size<=prefs.gif*1024?'original':'thumb'))+'">';
 const play=video?btn('preview','play','打开视频播放器 · 空格','play-video'):audio?'':btn('preview','expand','预览大图 · 空格','enlarge');
 return '<article class="tile card" data-id="'+i+'" data-index="'+i+'" data-type="'+r.type+'" tabindex="0" draggable="true" title="'+esc(r.name)+' · 单击复制，拖出原文件"><div class="cover '+(audio?'audioCover':'')+'">'+media+'<span class="pill">'+esc(r.ext.toUpperCase())+'</span><span class="bytes">'+fmt(r.size)+'</span>'+play+btn('fav','star',fav?'取消收藏 · D':'收藏 · D','star '+(fav?'faved':''))+'</div><div class="tileInfo"><span class="truncate">'+highlighted(r.name,q)+'</span>'+btn('open','external-link','用系统应用打开原件','icon act')+btn('copy','copy','复制素材 · Ctrl + C','icon act')+btn('more','ellipsis','更多操作')+'</div></article>'
}
// Read duration only for visible, natively playable audio. Incompatible files
// wait for an explicit play request before a conversion starts.
const probeAudio=new IntersectionObserver(entries=>{
 for(const {target,isIntersecting} of entries){
  if(!isIntersecting||!target.isConnected)continue;
  probeAudio.unobserve(target);
  if(target.paused&&!target.error&&!target.dataset.retry)target.preload='metadata'
 }
},{root:$('scroller'),rootMargin:'80px'});
function paint(q){
 const pid=++paintId;probeAudio.disconnect();silence();grid.replaceChildren();$('empty').hidden=!!visible.length;
 if(!visible.length){
  const first=!db.folders.length&&now==='all'&&!q,records=['fav','recent'].includes(now);
  const title=q?'找不到匹配的素材':first?(state.roots.length?'没有可用的素材库':'添加第一个素材库'):now==='fav'?'还没有收藏':now==='recent'?'还没有使用记录':'这里还没有'+(kind==='all'?'素材':modes[kind][0]);
  const hint=q?'换个关键词，或切换搜索范围。':first?(state.roots.length?'请在管理中启用素材库，或检查文件夹是否可访问。':'将文件夹拖到这里，或选择电脑上的图片、音乐和视频目录。'):now==='fav'?'在卡片上按 D 或点击星标，即可收藏。':now==='recent'?'复制、试听或打开的素材会出现在这里。':'拖入文件，或从电脑选择素材导入当前目录。';
  const [op,text]=q?['reset-query','清除搜索']:first?(state.roots.length?['manage','管理素材库']:['add','添加素材库']):records?['all','浏览全部素材']:['import','素材导入'];
  $('empty').innerHTML='<div class="emptyIcon">'+ic(q?'search-x':records?navs[now][1]:'folder-plus')+'</div><b>'+title+'</b><span>'+hint+'</span><button class="primary" data-op="'+op+'">'+ic(op==='add'?'plus':op==='import'?'import':'arrow-right')+text+'</button>';icons($('empty'));return}
 let i=0;function append(){if(pid!==paintId)return;const end=Math.min(i+60,visible.length),temp=document.createElement('template');let markup='';for(;i<end;i++)markup+=tile(visible[i],i,q);
 temp.innerHTML=markup;icons(temp.content);
 for(const m of qa('audio',temp.content)){
  const r=entry(m);if(r&&['mp3','mp4','m4a','aac','ogg','opus','flac','wav'].includes(r.ext))probeAudio.observe(m)
 }
 grid.append(temp.content);if(i<visible.length)requestAnimationFrame(append)}append()
}
function entry(t){const card=t.closest?.('.tile');return card?visible[Number(card.dataset.index)]:null}
function silence(){if(activeAudio){activeAudio.pause();activeAudio=null}}
function compatible(m,r,host){
 if(!m.isConnected)return;
 const hint=qs('.mediaHint',host);
 if(!m.dataset.retry){
  m.dataset.retry='1';if(hint){hint.hidden=false;hint.textContent='正在生成兼容预览…'}
  m.src=source(r,'compatible');if(m.tagName!=='IMG')m.play().catch(()=>{})
 }else{
  if(hint){hint.hidden=false;hint.textContent='无法预览，请用系统应用打开'}
  if(host.id==='stage')m.remove()
 }
}
let guardedCard;
function releaseCard(){if(guardedCard){guardedCard.draggable=true;guardedCard=null}}
function requestAudio(m){
 if(!m)return;m.dataset.requested='1';
 if(m.error&&!m.dataset.retry)compatible(m,entry(m),m.closest('.tile'))
}
grid.addEventListener('pointerdown',e=>{
 releaseCard();
 if(!e.target.closest('button,audio'))return;
 guardedCard=e.target.closest('.tile');if(guardedCard)guardedCard.draggable=false;
 requestAudio(e.target.closest('audio'))
},true);
for(const event of ['pointerup','pointercancel','blur'])window.addEventListener(event,releaseCard);
grid.addEventListener('keydown',e=>{if(e.key===' '||e.key==='Enter')requestAudio(e.target.closest('audio'))},true);
grid.addEventListener('play',e=>{
 const m=e.target;if(m.tagName!=='AUDIO')return;
 m.dataset.requested='1';if(activeAudio!==m)silence();activeAudio=m
},true);
grid.addEventListener('playing',e=>{
 const m=e.target,t=m.closest('.tile');if(!t)return;
 qs('.mediaHint',t).hidden=true;t.classList.add('playing');api.file('played',entry(t).path)
},true);
grid.addEventListener('pause',e=>e.target.closest('.tile')?.classList.remove('playing'),true);
grid.addEventListener('mouseover',e=>{
 const t=e.target.closest('.tile');if(!t||t.contains(e.relatedTarget))return;
 const r=entry(t);if(!r)return;current=r;
 if(r.ext==='gif'){const img=qs('img',t);if(img)img.src=source(r)}
 if(r.type==='audio'&&prefs.audio==='hover'){const m=qs('audio',t);requestAudio(m);m?.play().catch(()=>{})}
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
 if(!m.dataset.tried&&r.type==='asset'){m.dataset.tried='1';m.src=source(r);return}
 const host=m.closest('.cover');m.outerHTML=fallback(r);icons(host)
},true);
grid.addEventListener('dragstart',e=>{
 const r=entry(e.target);if(!r)return;e.preventDefault();if(e.target.closest('audio,button'))return;
 if(e.dataTransfer)e.dataTransfer.effectAllowed='copy';api.drag(r.path)
});
grid.addEventListener('contextmenu',e=>{const r=entry(e.target);if(r){e.preventDefault();more(r,e.clientX,e.clientY)}});
function syncStars(){
 for(const el of qa('.tile',grid)){const r=entry(el);if(!r)continue;const b=qs('.star',el);b.classList.toggle('faved',starSet.has(r.path));b.title=starSet.has(r.path)?'取消收藏 · D':'收藏 · D'}
 if(viewerItem)qs('[data-op=fav]',view)?.classList.toggle('heart',starSet.has(viewerItem.path))
}
function more(r,x,y){
 menuItem=r;
 const row=(k,i,t,cls='')=>'<button data-op="'+k+'" class="'+cls+'">'+ic(i)+t+'</button>';
 pop.innerHTML=row('copy','copy','复制素材')+row('path','link','复制文件路径')+'<hr>'+row('preview',r.type==='asset'?'expand':'play',r.type==='asset'?'预览大图':r.type==='audio'?'试听音频':'播放视频')+row('open','external-link','用系统应用打开')+row('locate','folder-open','打开所在目录')+row('fav','star',starSet.has(r.path)?'取消收藏':'收藏素材')+'<hr>'+row('rename','pencil','重命名')+row('trash','trash-2','移到回收站','danger');
 icons(pop);pop.hidden=false;pop.style.top=Math.max(5,Math.min(y,innerHeight-pop.offsetHeight-9))+'px';pop.style.left=Math.max(5,Math.min(x,innerWidth-pop.offsetWidth-9))+'px'
}
function closePop(){pop.hidden=true;menuItem=null}
function stopViewer(){
 const media=qs('video,audio',$('stage'));if(media){media.onerror=null;media.pause();media.removeAttribute('src');media.load()}
 $('stage').replaceChildren()
}
function preview(r){
 if(!r)return;silence();stopViewer();viewerItem=r;const i=visible.indexOf(r);if(!view.open)view.showModal();restoreToast();
 $('viewerHead').innerHTML=btn('prev','chevron-left','上一项')+btn('next','chevron-right','下一项')+'<small>'+(i+1)+' / '+visible.length+'</small><b>'+esc(r.name)+'</b><span class="space"></span>'+btn('fav','star','收藏 · D','icon '+(starSet.has(r.path)?'heart':''))+btn('close-view','x','关闭 · Esc');
 $('viewerFoot').innerHTML='<div class="truncate" title="'+esc(r.path)+'">'+esc(r.path)+'</div><small>'+fmt(r.size)+'</small><button data-op="locate">'+ic('folder-open')+'目录</button><button data-op="open">'+ic('external-link')+'打开原件</button><button data-op="copy" class="primary">'+ic('copy')+'复制素材</button>';
 const stage=$('stage'),tag=r.type==='asset'?'img':r.type,media=document.createElement(tag);
 stage.classList.toggle('cinema',tag==='video');stage.innerHTML='<span class="mediaHint" hidden></span>';stage.prepend(media);
 media.onerror=()=>compatible(media,r,stage);
 const loaded=()=>{if(media.isConnected){qs('.mediaHint',stage).hidden=true;api.file('played',r.path)}};
 if(tag==='img'){
  media.alt=r.name;media.draggable=true;media.onload=loaded;
  media.onclick=()=>media.classList.toggle('zoom');media.ondragstart=e=>{e.preventDefault();api.drag(r.path)}
 }else{
  media.controls=true;media.autoplay=true;media.onplaying=loaded;
  if(tag==='video')media.onloadedmetadata=()=>{if(media.isConnected&&media.videoWidth===0&&!media.dataset.retry)compatible(media,r,stage)};
  media.setAttribute('controlslist','nodownload');
 }
 media.src=source(r);icons(view)
}
view.addEventListener('close',()=>{restoreToast();stopViewer();viewerItem=null;current=null});
function next(step){if(visible.length)preview(visible[(Math.max(0,visible.indexOf(viewerItem))+step+visible.length)%visible.length])}

function modal(title,body,foot='',wide=false){
 restoreToast();dialog.classList.toggle('wide',wide);
 dialog.innerHTML='<div class="dHead"><h2>'+esc(title)+'</h2><span class="space"></span>'+btn('cancel','x','关闭')+'</div><div class="dBody">'+body+'</div><div class="dFoot">'+(foot||'<button class="primary" data-op="cancel">完成</button>')+'</div>';icons(dialog);if(!dialog.open)dialog.showModal()
}
function endModal(){if(dialog.open)dialog.close()}
dialog.addEventListener('close',restoreToast);
const opt=(a,sel)=>Object.entries(a).map(([k,l])=>'<option value="'+esc(k)+'" '+(String(sel)===k?'selected':'')+'>'+esc(l)+'</option>').join('');
function settings(){
 const field=(k,n,opts)=>'<div class="row"><label for="pref-'+k+'">'+n+'</label><select data-pref="'+k+'" id="pref-'+k+'">'+opt(opts,prefs[k])+'</select></div>';
 modal('偏好设置','<h3>窗口与浏览</h3>'+field('theme','外观',{light:'浅色',dark:'深色'})+field('nav','素材库位置',{left:'左侧栏',top:'顶部栏',right:'右侧栏'})+field('fit','卡片画面',{contain:'显示完整画面',cover:'填充卡片'})+field('bg','预览背景',{auto:'跟随外观',black:'黑色',white:'白色',gray:'中灰色',green:'绿色'})+field('gif','GIF 自动播放',{0:'仅悬停播放',200:'小于 200 KB',2048:'小于 2 MB',10240:'小于 10 MB',102400:'小于 100 MB'})+field('audio','音频试听',{click:'点击播放',hover:'悬停播放'})+'<h3>素材调用</h3><div class="note">单击卡片复制文件，在画布、剪辑软件或聊天窗口按 Ctrl + V 粘贴。也可直接拖出原文件。目标应用须支持接收相应格式。</div><details><summary>查看可入库的文件格式</summary>'+Object.entries(state.formats||{}).map(([k,exts])=>'<p class="small"><b>'+modes[k][0]+'</b>　'+esc(exts.join('、').toUpperCase())+'</p>').join('')+'<p class="small">部分专业格式只支持文件管理。预览失败时，可用系统应用打开。</p></details><div class="row"><span>自动检查 GitHub 更新</span><input type="checkbox" data-pref="autoCheck" '+(prefs.autoCheck?'checked':'')+'></div><div class="row"><span>仙尊管理器 '+esc(state.version)+'</span><button data-op="updates">检查更新</button><button data-op="force">清除缩略图缓存</button></div>','<button data-op="keys">快捷键</button><span class="space"></span><button class="primary" data-op="cancel">完成</button>')
}
function keys(){
 modal('快捷键','<p class="small">鼠标停在卡片上即可操作。输入文字时单键快捷键暂停。</p>'+Object.entries({'呼出或隐藏窗口':state.globalKey?'Alt + K':'Alt + K 已被占用','搜索素材':'Ctrl + F','预览 / 关闭预览':'空格','切换上一项 / 下一项':'←　→','打开原件':'Enter','复制素材':'C / Ctrl + C','复制文件路径':'Ctrl + Shift + C','粘贴到素材库':'Ctrl + V','收藏或取消收藏':'D','在文件夹中显示':'F','调整缩略图大小':'Ctrl + 滚轮','刷新素材库':'F5','关闭弹出层':'Esc'}).map(([n,k])=>'<div class="row">'+n+'<kbd>'+k+'</kbd></div>').join(''))
}
function updateUI(){
 const s=lastUpdate||state.update,b=$('updateMsg');$('updates').classList.toggle('alert',['available','ready'].includes(s.status));
 if(!b||!dialog.open)return;b.textContent=s.message||'当前版本 '+state.version;const a=$('updateAction');a.disabled=['checking','downloading'].includes(s.status);a.dataset.op=s.status==='available'?'download':s.status==='ready'?'install':'check';a.textContent=({available:'下载更新',ready:'重启并安装',checking:'正在检查…',downloading:'正在下载…'})[s.status]||'检查更新';
 $('progress').hidden=s.status!=='downloading';$('progress').value=s.percent||0;
}
function updatesDialog(){
 modal('软件更新','<div class="row"><img src="icon.png" width="54" height="54" alt=""><span><h2>仙尊管理器</h2><small>Windows x64　·　版本 '+esc(state.version)+'</small></span></div><div class="note" id="updateMsg"></div><progress max="100" id="progress" hidden></progress><p class="small">从 GitHub Releases 检查正式版本。下载和安装分别需要你的确认。</p><button data-win="github">'+ic('github')+esc(state.repo)+'</button><div class="row"><span>启动后及每 6 小时检查一次更新</span><input type="checkbox" data-pref="autoCheck" '+(prefs.autoCheck?'checked':'')+'></div>','<button data-op="cancel">关闭</button><button id="updateAction" class="primary" data-op="check">检查更新</button>');updateUI()
}
let pendingRoots=[],pendingSites=[],pendingFiles=null,pendingMode=null;
function rootTable(){
 const list=$('rootsList');if(!list)return;
 list.innerHTML=pendingRoots.map((r,i)=>'<div class="row rootRow" data-root="'+i+'"><input type="checkbox" title="启用" '+(r.enabled?'checked':'')+'><input type="text" maxlength="100" value="'+esc(r.name)+'" aria-label="素材库名称"><small title="'+esc(r.path)+'" class="truncate">'+esc(r.path)+'</small>'+btn('up','arrow-up','上移')+btn('down','arrow-down','下移')+btn('remove','minus-circle','移除素材库，不删除文件','icon danger')+'</div>').join('')||'<div class="note">点击「选择文件夹」添加本地素材库。支持一次选择多个文件夹。</div>';
 $('sitesList').innerHTML=pendingSites.map((l,i)=>'<div class="row" data-remove-site="'+i+'"><span>'+esc(l.name)+'</span><small class="truncate">'+esc(l.url)+'</small>'+btn('remove-site','minus-circle','移除网址','icon danger')+'</div>').join('');icons(dialog)
}
function manage(added=[]){
 pendingRoots=state.roots.map(r=>({...r}));pendingSites=state.links.map(l=>({...l}));
 modal('管理素材库','<p class="small">勾选启用的目录。可以改名、调整顺序或移除记录，原文件不会被移动。</p><div class="row"><button class="primary" data-op="pick">'+ic('folder-plus')+'选择文件夹</button><span class="space"></span><button data-op="enable">全部启用</button><button data-op="disable">全部停用</button></div><div class="rootHeader"><span>启用</span><span>素材库名称</span><span>文件夹路径</span><span>排序与移除</span></div><div id="rootsList"></div><h3>网站快捷入口</h3><div id="sitesList"></div><div class="row"><input type="text" id="siteName" placeholder="网站名称" style="max-width:145px"><input type="text" id="siteUrl" placeholder="https://"><button data-op="site-add">添加网址</button></div><p class="small">网站将在系统浏览器中打开。添加网址不会读取或下载网站内容。</p>','<button data-op="cancel">取消</button><button data-op="save-roots" class="primary">保存</button>',true);addPending(added)
}
function addPending(added){for(const r of added)if(!pendingRoots.some(t=>t.path.toLowerCase()===r.path.toLowerCase()))pendingRoots.push(r);rootTable()}
async function saveRoots(){
 if($('siteUrl')?.value.trim()&&!addLink())return;
 const old=state.links,active=pendingRoots.find(r=>r.enabled&&!state.roots.some(t=>t.path===r.path));const stored=await api.setRoots(pendingRoots);
 for(const l of old)if(!pendingSites.some(x=>x.url===l.url))await api.link('remove',l.url);
 for(const l of pendingSites)if(!old.some(x=>x.url===l.url))await api.link('add',l);
 endModal();if(stored)indexData(stored);route(active&&byFolder.has(active.path)?active.path:'all');toast('已保存素材库')
}
function addLink(){try{const url=new URL($('siteUrl').value.trim());if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw Error();
 if(!pendingSites.some(l=>l.url===url.href))pendingSites.push({name:$('siteName').value.trim()||url.hostname,url:url.href});
 $('siteUrl').value='';$('siteName').value='';rootTable();return true}catch{toast('请输入 http 或 https 网址');return false}}
function renameDialog(r){
 menuItem=r;modal('重命名素材','<p class="small">'+esc(r.name)+'</p><div class="row"><input id="newName" type="text" maxlength="100" value="'+esc(label(r))+'"><small>.'+esc(r.ext)+'</small></div>','<button data-op="cancel">取消</button><button class="primary" data-op="do-rename">保存</button>');$('newName').focus();$('newName').select()
}
function chooseImport(mode,files){
 const list=db.folders;
 pendingFiles=files||null;pendingMode=mode;
 if(!list.length){modal(mode==='paste'?'粘贴素材':'素材导入','<p>请先选择一个本地文件夹作为素材库。添加目录后，即可将文件复制到里面。</p>','<button data-op="cancel">取消</button><button data-op="import-root" class="primary">选择素材库文件夹</button>');return}
 const target=list.find(r=>r.path===now)||list.find(r=>r.path===selectedRoot)||list[0];
 modal(mode==='paste'?'粘贴素材':'素材导入','<p>'+(mode==='paste'?'把剪贴板中的文件或图片复制到素材库。':files?'已选择 '+files.length+' 个文件。':'选择目标目录后，可一次选取多个文件。')+'</p><label>保存到<select style="display:block;max-width:100%;width:100%;margin:10px 0" id="dest">'+list.map(r=>'<option value="'+esc(r.path)+'" '+(r===target?'selected':'')+'>'+esc(r.path)+'</option>').join('')+'</select></label><div class="note">保留源文件。遇到重名时自动添加序号，不会覆盖已有素材。</div>','<button data-op="cancel">取消</button><button class="primary" data-op="do-'+mode+'">'+(mode==='paste'?'粘贴':files?'复制到这里':'选择文件')+'</button>')
}
async function doImport(mode){
 const d=$('dest').value;const res=mode==='paste'?await api.paste(d):await api.import(d,pendingFiles);pendingFiles=null;endModal();
 if(res.imported.length)route(d);if(res.errors.length)modal('导入结果','<p>已复制 '+res.imported.length+' 个文件</p><p class="small">'+res.errors.map(esc).join('<br>')+'</p>');
 else if(res.imported.length)toast('已导入 '+res.imported.length+' 个文件')
}
async function perform(op,r,el){
 if(!op)return;
 if(op==='cancel'){endModal();return}
 if(op==='back'||op==='forward'){pos=Math.max(0,Math.min(order.length-1,pos+(op==='back'?-1:1)));route(order[pos],true);return}
 if(op==='theme'){await setPref('theme',prefs.theme==='dark'?'light':'dark');return}
 if(op==='keys')return keys();if(op==='settings')return settings();if(op==='updates')return updatesDialog();
 if(['check','download','install'].includes(op)){lastUpdate=await api.command(op);updateUI();return}
 if(op==='layout'){const modes=['top','left','right'];await setPref('nav',modes[(modes.indexOf(prefs.nav)+1)%3]);tree();return}
 if(op==='fold-top'){topFolded=!topFolded;tree();return}
 if(op==='all')return route('all');
 if(op==='fold'){if(expanded.size)expanded.clear();else expanded=new Set(db.folders.map(f=>f.path));return tree()}
 if(op==='refresh'||op==='force'){if(op==='force')endModal();await refreshLibrary(op==='force');toast(op==='force'?'已清理缓存并重新读取':'已刷新');return}
 if(op==='reset-query'){$('query').value='';filter();return}
 if(op==='errors')return modal('扫描提示','<p>'+db.errors.map(esc).join('<br>')+'</p>');
 if(op==='clear')return modal(now==='fav'?'清空收藏？':'清空最近打开记录？','<p>只清除记录，所有素材文件都会保留。</p>','<button data-op="cancel">取消</button><button class="dangerSolid" data-op="confirm-clear">清空记录</button>');
 if(op==='confirm-clear'){await api.record(now==='fav'?'clear-stars':'clear-recent');endModal();return}
 if(op==='manage'||op==='add'){if(op==='add'){endModal();const add=await api.pickRoots();if(add.length)manage(add)}else manage();return}
 if(op==='import-root'){const add=await api.pickRoots();if(!add.length)return;const combined=state.roots.map(r=>add.some(x=>x.path.toLowerCase()===r.path.toLowerCase())?{...r,enabled:true}:r);for(const r of add)if(!combined.some(x=>x.path.toLowerCase()===r.path.toLowerCase()))combined.push(r);const data=await api.setRoots(combined);indexData(data);if(byFolder.has(add[0].path))route(add[0].path);return chooseImport(pendingMode,pendingFiles)}
 if(op==='pick'){addPending(await api.pickRoots());return}
 if(op==='enable'||op==='disable'){pendingRoots.forEach(r=>r.enabled=op==='enable');rootTable();return}
 if(op==='site-add')return addLink();
 if(op==='remove-site'){pendingSites.splice(+el.closest('[data-remove-site]').dataset.removeSite,1);return rootTable()}
 if(op==='save-roots')return saveRoots();
 if(['up','down','remove'].includes(op)){const i=+el.closest('[data-root]').dataset.root,j=i+(op==='up'?-1:1);if(op==='remove')pendingRoots.splice(i,1);else if(pendingRoots[j])[pendingRoots[i],pendingRoots[j]]=[pendingRoots[j],pendingRoots[i]];return rootTable()}
 if(op==='paste'||op==='import')return chooseImport(op);
 if(op==='do-paste'||op==='do-import')return doImport(op.slice(3));
 if(op==='prev'||op==='next')return next(op==='prev'?-1:1);if(op==='close-view'){view.close();return}
 if(!r)return;
 if(op==='more'){const a=el.getBoundingClientRect();more(r,a.left,a.bottom);return}
 if(op==='fav'){await api.record('fav',r.path);toast(starSet.has(r.path)?'已收藏 '+r.name:'已取消收藏');return}
 if(op==='preview')return preview(r);
 if(op==='copy'){
  const info=await api.file('copy',r.path);
  toast((info?.image?'已复制图片和文件':'已复制文件')+'　'+r.name+'　·　Ctrl + V 粘贴');return
 }
 if(op==='path'){await api.file('path',r.path);toast('已复制路径　'+r.name);return}
 if(['open','locate'].includes(op))return api.file(op,r.path);
 if(op==='rename')return renameDialog(r);
 if(op==='do-rename'){const p=await api.rename(r.path,$('newName').value);endModal();toast('已重命名为 '+last(p.path));return}
 if(op==='trash')return api.trash(r.path);
}

document.addEventListener('click',async e=>{
 const el=e.target.closest('button'),op=el?.dataset.op,card=entry(e.target);
 const r=view.open?viewerItem:card||menuItem||current;
 if(!pop.hidden)closePop();
 if(el?.dataset.win){const x=await api.command(el.dataset.win);if(el.id==='pin'){el.classList.toggle('on',!!x);toast(x?'窗口已置顶':'已取消置顶')}return}
 if(el?.dataset.route){const id=el.dataset.route;if(e.target.closest('.arrow')&&childMap.get(id)?.length){if(expanded.has(id))expanded.delete(id);else expanded.add(id);tree();return}route(id);return}
 if(el?.dataset.site!==undefined){await api.link('open',state.links[+el.dataset.site].url);return}
 if(el?.dataset.kind){kind=el.dataset.kind;filter();$('scroller').scrollTop=0;return}
 if(op){try{await perform(op,r,el)}catch(err){error(err)}return}
 if(card&&!e.target.closest('audio,button')){
  if(e.detail===2){if(card.type!=='audio')preview(card);return}
  await perform('copy',card)
 }
});
document.addEventListener('input',e=>{
 const parent=e.target.closest('[data-root]');if(parent){const r=pendingRoots[Number(parent.dataset.root)];if(e.target.type==='text')r.name=e.target.value;else r.enabled=e.target.checked}
 if(e.target.id==='size'){$('size').title=e.target.value;setPref('size',Number(e.target.value))}
 if(e.target.id==='folderQuery')tree();
 if(e.target.id==='query'){clearTimeout(busyFilter);busyFilter=setTimeout(()=>{filter();$('scroller').scrollTop=0},90)}
});
document.addEventListener('change',async e=>{
 const el=e.target,k=el.dataset.pref||(['sort','scope'].includes(el.id)?el.id:null);if(!k)return;
 await setPref(k,el.type==='checkbox'?el.checked:k==='gif'?Number(el.value):el.value);
 if(!['theme','autoCheck','size','bg','fit'].includes(k))render()
});
$('scroller').addEventListener('scroll',()=>{if(!pop.hidden)closePop()},{passive:true});
$('scroller').addEventListener('wheel',e=>{if(!e.ctrlKey)return;e.preventDefault();setPref('size',Math.max(1,Math.min(9,+prefs.size+(e.deltaY<0?1:-1))))},{passive:false});
document.addEventListener('keydown',e=>{
 const k=e.key.toLowerCase();if(dialog.open){if(k==='enter'&&e.target.id==='newName')qs('[data-op=do-rename]',dialog).click();return}
 if(!pop.hidden){if(k==='escape')closePop();return}
 if(k==='f'&&e.ctrlKey&&!view.open){e.preventDefault();$('query').focus();$('query').select();return}
 if(e.target.matches('input,textarea,select,[contenteditable]')){if(k==='escape')e.target.blur();return}
 if(e.altKey||e.metaKey||e.repeat)return;
 if(k==='f5'){e.preventDefault();refreshLibrary(e.ctrlKey);return}
 if(!view.open&&e.ctrlKey&&k==='v'){e.preventDefault();chooseImport('paste');return}
 if(view.open&&['arrowleft','arrowright'].includes(k)){if(e.target.matches('video,audio'))return;e.preventDefault();next(k==='arrowleft'?-1:1);return}
 const r=viewerItem||current||entry(document.activeElement);if(!r||e.ctrlKey&&k!=='c')return;
 if([' ','arrowleft','arrowright','enter'].includes(k)&&e.target.matches('audio,video'))return;
 if(k==='enter'&&e.target.matches('button:focus-visible'))return;
 if(k===' '){e.preventDefault();if(view.open)view.close();else preview(r);return}
 const op=({d:'fav',c:e.ctrlKey&&e.shiftKey?'path':'copy',f:'locate',enter:r.type==='video'?'preview':'open',f2:'rename'})[k];if(!op)return;if(op==='rename'&&view.open)return;
 e.preventDefault();perform(op,r)
});
$('grip').addEventListener('pointerdown',e=>{
 const g=$('grip');g.setPointerCapture(e.pointerId);
 g.onpointermove=ev=>{prefs.leftWidth=Math.max(192,Math.min(prefs.nav==='right'?innerWidth-ev.clientX:ev.clientX,innerWidth*.32,390));document.documentElement.style.setProperty('--sidebar',prefs.leftWidth+'px');layout()};
 g.onpointerup=()=>{g.onpointermove=null;setPref('leftWidth',prefs.leftWidth)}
});
let dragCount=0;
window.addEventListener('dragenter',e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();if(!dialog.open&&!view.open){dragCount++;$('dropTarget').hidden=false}}});
window.addEventListener('dragover',e=>{e.preventDefault();e.dataTransfer.dropEffect='copy'});
window.addEventListener('dragleave',()=>{dragCount=Math.max(0,dragCount-1);if(!dragCount)$('dropTarget').hidden=true});
window.addEventListener('drop',async e=>{e.preventDefault();dragCount=0;$('dropTarget').hidden=true;if(dialog.open||view.open||!e.dataTransfer.files.length)return;
 const {added,pending}=await api.drop(e.dataTransfer.files);if(added.length){manage(added);if(pending.length)toast('先添加文件夹，然后单独拖入文件。')}else if(pending.length)chooseImport('import',pending)
});
function refreshState(s){
 const old=prefs,stars=state.stars.join('\n'),recent=state.recent.join('\n');state=s;prefs={...defaults,...s.prefs};starSet=new Set(s.stars);apply();tree();syncStars();
 if(old.nav!==prefs.nav||old.sort!==prefs.sort||old.scope!==prefs.scope||old.gif!==prefs.gif||now==='fav'&&stars!==s.stars.join('\n')||now==='recent'&&recent!==s.recent.join('\n')&&!activeAudio&&!view.open)filter()
}
async function init(){
 icons();state=await api.state();prefs={...defaults,...state.prefs};lastUpdate=state.update;starSet=new Set(state.stars);
 const options={};for(const [key,name] of Object.entries(sortNames)){options[key+'-asc']=name+'升序';options[key+'-desc']=name+'降序'}$('sort').innerHTML=opt(options,prefs.sort);
 apply();updateUI();api.onState(refreshState);api.onIndex(indexData);api.onChange(()=>{clearTimeout(autoTimer);autoTimer=setTimeout(()=>refreshLibrary(),300)});api.onNotice(toast);api.onUpdate(s=>{lastUpdate=s;updateUI();if(s.status==='available'&&!dialog.open)toast('发现新版本 '+s.version+'，可在软件更新中下载')});
 new ResizeObserver(layout).observe($('scroller'));window.addEventListener('resize',()=>{apply();closePop()});
 await refreshLibrary()
}
init().catch(error);
})();
