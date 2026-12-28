'use strict';

// Exercise Chromium's media clock and the real dragstart handlers. The caller
// intercepts webContents.startDrag, so nothing is dropped on the user's desktop.
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');

module.exports = async function checkExport({wc, drags, media, handle, file, gesture}) {
  const js = source => wc.executeJavaScript(source, true);
  const player = 'document.querySelector(' + JSON.stringify(media) + ')';
  const surface = 'document.querySelector(' + JSON.stringify(handle) + ')';
  const waitFor = async expression => {
    const end = Date.now() + 6000;
    do { if (await js(expression)) return; await wait(45); } while (Date.now() < end);
    throw Error('Timeout: ' + expression);
  };
  await waitFor(player + '?.readyState>=2');
  const before = drags.length;
  await js('(' + (async m => {
    m.currentTime = Math.min(1, m.duration / 4);
    m.volume = 0.43;
    await m.play();
  }).toString() + ')(' + player + ')');
  await waitFor(player + '.currentTime>0.3 && !' + player + '.paused');
  const read = () => js('(' + (m => ({
    paused:m.paused, time:m.currentTime, volume:m.volume, rate:m.playbackRate,
    playing:!!m.closest('.playing'), src:m.src,
  })).toString() + ')(' + player + ')');
  const start = await read();
  const rect = await js(surface + '?.getBoundingClientRect().toJSON()');
  assert.ok(rect?.width > 4 && rect.height > 4, 'missing drag grip ' + handle);
  if (gesture) {
    const x=rect.x+rect.width/2, y=rect.y+rect.height/2;
    await gesture(x,y,x+38,y+8);
  } else {
    await js(surface + ".dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true}))");
  }
  for(let n=0;n<40 && drags.length===before;n++) await wait(20);
  assert.equal(drags.length, before+1, 'one native drag expected');
  assert.deepEqual(drags.at(-1).map(p=>p.normalize()),[file.normalize()]);
  const paused = await read();
  assert.equal(paused.paused,true,'export must pause '+media);
  assert.ok(paused.time>=start.time-0.01 && paused.time>0 && !await js(player+'.ended'));
  // A cancelled drag must neither rewind nor start playing again.
  await js(surface + ".dispatchEvent(new DragEvent('dragend',{bubbles:true}))");
  await wait(200);
  const steady = await read();
  assert.equal(steady.playing,false);
  assert.equal(steady.time,paused.time);
  for(const key of ['volume','rate','src'])assert.equal(steady[key],start[key]);
  await js(player+'.play()');
  await waitFor(player+'.currentTime>'+String(steady.time+0.04));
  assert.ok(await js(player+'.currentTime')<steady.time+1,'unexpected jump on resume');
  await js(player+'.pause()');
  console.log('PASS drag pauses, cancel holds and play resumes', media,handle,
    JSON.stringify({time:paused.time,rate:steady.rate,volume:steady.volume}));
};
