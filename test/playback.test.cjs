'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPlaybackSession}=require('../src/playback-session.cjs');

test('四档全局倍速与 50 个素材中的单独设置互不影响，新进程恢复原速',()=>{
  const files=new Map(Array.from({length:50},(_,i)=>['file'+i,{type:i%2?'video':'audio'}]));
  const messages=[];
  const start=()=>createPlaybackSession(file=>files.get(file),change=>messages.push(change));
  const player=start(),normal={rate:1,chosen:false,overrides:[]};
  assert.deepEqual(player.snapshot(),normal);
  for(const rate of [1,1.25,1.5,2]){
    player.set(rate);
    assert.deepEqual(player.snapshot(),{rate,chosen:true,overrides:[]});
  }
  player.set(1.25,'file0');
  const snap=player.snapshot(),oneOff=new Map(snap.overrides);
  assert.equal([...files.keys()].filter(file=>(oneOff.get(file)??snap.rate)===2).length,49);
  player.set(1.75,'file1');
  player.set(1.5);
  assert.deepEqual(player.snapshot().overrides,[['file0',1.25],['file1',1.75]]);
  player.set(null,'file0');
  assert.deepEqual(messages.at(-1),{file:'file0',rate:null});
  player.rename('file1','new');
  assert.deepEqual(player.snapshot().overrides,[['new',1.75]]);
  assert.deepEqual(start().snapshot(),normal);
  player.forget('new');
  assert.deepEqual(player.snapshot().overrides,[]);
});

test('不接受图片、未知路径、无效全局速度和异常的独立倍速',()=>{
  const player=createPlaybackSession(file=>({pic:{type:'image'},audio:{type:'audio'}})[file],assert.fail);
  for(const rate of [0,1.75,3,Infinity,'2',null])assert.throws(()=>player.set(rate));
  for(const file of ['pic','missing',123])assert.throws(()=>player.set(1.25,file));
  for(const rate of [0,-1,9,NaN,'2'])assert.throws(()=>player.set(rate,'audio'));
  assert.deepEqual(player.snapshot(),{rate:1,chosen:false,overrides:[]});
});
