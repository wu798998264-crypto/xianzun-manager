'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const vm=require('node:vm');

// Minimal media doubles cover ordering around a delayed network response.
// tools/drag-smoke.cjs also exercises the actual media clock in Electron.
function harness(){
 const cards=[],players=[],window={addEventListener(){}};
 const node={addEventListener(){},querySelectorAll:()=>[]};
 const document={...node,getElementById:()=>node,querySelectorAll:()=>players};
 const code=fs.readFileSync(path.join(__dirname,'../src/ui/playback.js'),'utf8');
 vm.runInNewContext(code,{window,document,Set});
 let notify;
 const playback=window.createPlayback({
  api:{onExport:cb=>{notify=cb}},grid:{querySelectorAll:()=>cards}
 });
 playback.start();
 function mount(file,props={},viewer=false,mtime=123){
  const handlers={};
  const m={
   isConnected:true,paused:false,autoplay:viewer,readyState:4,currentTime:6.25,
   duration:20,volume:.37,muted:false,dataset:{},classRemoved:false,pauses:0,
   pause(){this.paused=true;this.pauses++},
   closest(){return viewer?null:{classList:{remove:key=>{m.classRemoved=key==='playing'}}}},
   addEventListener(k,cb){handlers[k]=cb},emit(k){handlers[k]?.()},
   ...props
  };
  playback.bind(m,{path:file,mtime,size:120});
  players.push(m);
  if(!viewer)cards.push(m);
  return m;
 }
 return {mount,playback,notify};
}
test('拖出只暂停本条，保留进度、静音和倍速，重播清除临时断点',()=>{
 const {mount,playback}=harness();
 const a=mount('a',{muted:true}),other=mount('b');
 a.playbackRate=1.25;
 playback.pauseForDrag('a');
 assert.ok(a.paused&&a.classRemoved&&!other.paused&&a.muted);
 assert.equal(a.currentTime,6.25);assert.equal(a.volume,.37);assert.equal(a.playbackRate,1.25);
 assert.equal(other.pauses,0);
 a.paused=false;a.emit('play');a.emit('playing');
 assert.equal(playback.pausedByDrag(a),false);
 const fresh=mount('a',{currentTime:0});fresh.emit('loadedmetadata');
 assert.equal(fresh.currentTime,0);
});
test('批量和跨窗口拖出，等待首帧的播放器停止自动播放，未播的网络卡片不加载',()=>{
 const {mount,playback,notify}=harness();
 const name='\\\\server\\media\\movie.mp4';
 const pending=mount(name,{readyState:0,currentTime:0,paused:true},true);
 const idle=mount('idle',{paused:true,readyState:0,currentTime:0});
 const delayed=mount('buffering',{readyState:0,paused:true,dataset:{requested:'1'}});
 const other=mount('other');
 notify([name,'idle','buffering']);
 assert.ok(!pending.autoplay&&playback.pausedByDrag(pending));
 assert.equal(idle.pauses,0);assert.equal(other.pauses,0);
 assert.ok(playback.pausedByDrag(delayed));
 pending.emit('play');assert.ok(playback.pausedByDrag(pending));
});
test('音频大预览拖出后同步小卡片，关闭视频再打开继续，替换同名文件不继承断点',()=>{
 const {mount,playback}=harness();
 const card=mount('audio',{paused:true,currentTime:0});
 const viewer=mount('audio',{currentTime:8.4},true);
 const video=mount('video',{},true);
 playback.pauseForDrag(new Set(['audio','video']));
 assert.ok(viewer.paused&&video.paused);
 playback.syncCard(viewer);assert.equal(card.currentTime,8.4);assert.equal(card.pauses,0);
 const again=mount('video',{currentTime:0,volume:1},true);
 again.emit('loadedmetadata');assert.equal(again.currentTime,6.25);assert.equal(again.volume,.37);
 const changed=mount('video',{currentTime:0},true,999);
 changed.emit('loadedmetadata');assert.equal(changed.currentTime,0);
});
test('手动调整已暂停的进度后，以新位置续播，文件时长缩短时不跳到末尾',()=>{
 const {mount,playback}=harness();
 const a=mount('a');playback.pauseForDrag('a');
 a.currentTime=13;a.emit('seeked');
 const again=mount('a',{currentTime:0});again.emit('loadedmetadata');
 assert.equal(again.currentTime,13);
 const short=mount('a',{currentTime:0,duration:10});short.emit('loadedmetadata');
 assert.equal(short.currentTime,0);
});
