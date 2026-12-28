'use strict';

// Each renderer mirrors the running application's playback settings. Only
// mounted players are touched, regardless of the size of the library.
window.createPlayback = function createPlayback({api, grid, view, entry, error, onClose}) {
  const group=document.getElementById('speedGroup');
  const toggle=document.getElementById('speedToggle');
  const label=document.getElementById('speedLabel');
  const strip=document.getElementById('speedStrip');
  const options=Array.from(strip.querySelectorAll('[data-speed]'));
  const files=new WeakMap(), exceptions=new Map();
  // Keep only positions interrupted by an export, scoped to this window.
  // A viewer can close or a virtual card can unmount before the next play.
  const resume=new Map(), dragPaused=new WeakSet();
  const mounted=()=>document.querySelectorAll('#grid audio, #stage audio, #stage video');
  let rate=1, chosen=false;
  const effective=file=>exceptions.get(file)??rate;
  function apply(m) {
    const file=files.get(m)?.path;
    if(!file)return;
    const value=effective(file);
    // Setting both also preserves the speed across load(), source changes
    // and a retry with a converted preview.
    if(m.defaultPlaybackRate!==value)m.defaultPlaybackRate=value;
    if(m.playbackRate!==value)m.playbackRate=value;
  }
  function restore(m,item) {
    const saved=resume.get(item.path);
    if(!saved||!m.isConnected)return;
    if(saved.mtime!==item.mtime||saved.size!==item.size||saved.time>=m.duration){
      resume.delete(item.path);return;
    }
    m.volume=saved.volume;m.muted=saved.muted;
    if(m.currentTime!==saved.time)m.currentTime=saved.time;
  }
  function bind(m,item) {
    const file=item.path;
    files.set(m,item);
    apply(m);
    if(resume.has(file)){
      dragPaused.add(m);
      m.addEventListener('loadedmetadata',()=>restore(m,item),{once:true});
    }
    m.addEventListener('play',()=>{if(!m.paused)dragPaused.delete(m)});
    m.addEventListener('playing',()=>{if(!m.paused)resume.delete(file)});
    m.addEventListener('seeked',()=>{
      if(m.isConnected&&m.paused&&dragPaused.has(m))remember(m,item);
    });
    m.addEventListener('ratechange',()=>{
      if(!m.isConnected||!m.getAttribute('src')||m.playbackRate===effective(file))return;
      // Chromium's own three-dot menu is still usable. A native change is
      // local to this file, including when it is later opened in the viewer.
      set(m.playbackRate,file);
    });
  }
  function remember(m,item) {
    if(m.ended||!Number.isFinite(m.currentTime)||m.currentTime<=0)resume.delete(item.path);
    else resume.set(item.path,{time:m.currentTime,mtime:item.mtime,size:item.size,volume:m.volume,muted:m.muted});
  }
  function pauseForDrag(paths) {
    const targets=paths instanceof Set?paths:new Set(Array.isArray(paths)?paths:[paths]);
    for(const m of mounted()){
      const item=files.get(m);
      if(!item||!targets.has(item.path))continue;
      // Do not reset src/currentTime, volume or speed. Cancel autoplay even
      // when a slow network preview is still waiting for its first frame.
      if(m.paused&&!m.autoplay&&(!m.dataset.requested||m.readyState>0))continue;
      m.autoplay=false;
      m.pause();
      dragPaused.add(m);
      m.closest('.tile')?.classList.remove('playing');
      if(m.readyState>0)remember(m,item);
    }
  }
  function syncCard(m) {
    const item=files.get(m);
    if(!item||!dragPaused.has(m))return;
    if(m.readyState>0)remember(m,item);
    for(const card of grid.querySelectorAll('audio')){
      const other=files.get(card);
      if(other?.path===item.path&&card.paused){
        if(card.readyState>0)restore(card,other);
        else card.addEventListener('loadedmetadata',()=>restore(card,other),{once:true});
      }
    }
  }
  function badge(file) {
    const value=exceptions.get(file);
    return value===undefined?'':value+'×';
  }
  function render(file) {
    label.textContent=chosen?rate+' 倍速':'倍速播放';
    toggle.classList.toggle('chosen',chosen);
    toggle.title='全局倍速播放 · '+rate+' 倍 · 仅音频和视频';
    toggle.setAttribute('aria-label','倍速播放，当前全局 '+rate+' 倍');
    for(const b of options)b.setAttribute('aria-pressed',String(+b.dataset.speed===rate));
    for(const m of mounted()){
      if(!file||files.get(m)?.path===file)apply(m);
    }
    if(file){
      for(const node of grid.querySelectorAll('.fileSpeed')){
        if(entry(node)?.path===file)node.textContent=badge(file);
      }
    }
  }
  function receive(change) {
    if(change.file===undefined){rate=change.rate;chosen=true}
    else if(change.rate===null)exceptions.delete(change.file);
    else exceptions.set(change.file,change.rate);
    render(change.file);
  }
  function set(value,file) {
    receive({rate:value,file});
    api.playback(value,file).catch(async err=>{
      // A file may have been deleted or renamed in a different window.
      try { reset((await api.state()).playback);render(file) } catch {}
      error(err);
    });
  }
  function reset(snapshot) {
    if(!snapshot)return;
    rate=snapshot.rate;chosen=snapshot.chosen;
    exceptions.clear();
    for(const [file,value] of snapshot.overrides)exceptions.set(file,value);
    render();
  }
  function close(restore=false) {
    if(strip.hidden)return;
    strip.hidden=true;
    toggle.setAttribute('aria-expanded','false');
    if(restore)toggle.focus({preventScroll:true});
    onClose();
  }
  function open(keyboard) {
    strip.hidden=false;
    toggle.setAttribute('aria-expanded','true');
    // Avoid covering the sort control on compact windows and wide sidebars.
    const right=group.getBoundingClientRect().right;
    const space=document.getElementById('layoutSwitch').getBoundingClientRect().left-right;
    group.classList.toggle('below',space<strip.offsetWidth+12);
    if(keyboard)options.find(b=>+b.dataset.speed===rate).focus({preventScroll:true});
  }
  toggle.addEventListener('click',e=>strip.hidden?open(e.detail===0):close(true));
  for(const b of options)b.addEventListener('click',()=>{
    close(true);set(+b.dataset.speed);
  });
  document.addEventListener('pointerdown',e=>{if(!group.contains(e.target))close()},true);
  document.addEventListener('focusin',e=>{if(!group.contains(e.target))close()});
  window.addEventListener('blur',()=>close());
  window.addEventListener('resize',()=>close());
  document.addEventListener('keydown',e=>{
    if(strip.hidden)return;
    if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();close(true);return}
    if(!group.contains(e.target))return;
    const i=options.indexOf(e.target);
    if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){
      e.preventDefault();e.stopImmediatePropagation();
      const next=e.key==='Home'?0:e.key==='End'?options.length-1:i===-1?options.findIndex(b=>+b.dataset.speed===rate):
        (i+options.length+(e.key==='ArrowLeft'?-1:1))%options.length;
      options[next].focus({preventScroll:true});
    }
  },true);
  return {
    start(snapshot){reset(snapshot);api.onPlayback?.(receive);api.onExport?.(pauseForDrag)},
    bind, badge, close, set, pauseForDrag, syncCard,
    forget:file=>resume.delete(file),
    pausedByDrag:m=>dragPaused.has(m),
    isOpen:()=>!strip.hidden,
    global:()=>rate,
    override:file=>exceptions.get(file),
    options:options.map(b=>+b.dataset.speed)
  };
};
