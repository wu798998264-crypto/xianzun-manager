'use strict';

// Playback choices belong to the running application, never to library.json.
// Broadcast small changes so other windows (including paused players) follow.
function createPlaybackSession(lookup, notify) {
  const overrides = new Map();
  let rate = 1, chosen = false;
  const snapshot = () => ({ rate, chosen, overrides:[...overrides] });
  function forget(file) {
    if (overrides.delete(file)) notify({ file, rate:null });
  }
  function rename(from, to) {
    if (!overrides.has(from) || from === to) return;
    const value = overrides.get(from);
    forget(from);
    overrides.set(to,value);
    notify({file:to,rate:value});
  }
  function set(value, file) {
    if (file === undefined) {
      if (![1,1.25,1.5,2].includes(value)) throw Error('请选择有效的全局倍速');
      if (chosen && value === rate) return;
      rate = value;
      chosen = true;
      notify({rate});
      return;
    }
    if (typeof file !== 'string' || !['audio','video'].includes(lookup(file)?.type)) {
      throw Error('仅可设置素材库中音频和视频的倍速');
    }
    if (value === null) return forget(file);
    // Native media controls also offer slow speeds and 1.75x.
    if (!Number.isFinite(value) || value < 0.25 || value > 4) throw Error('播放速度不受支持');
    if (overrides.get(file) === value) return;
    overrides.set(file,value);
    notify({file, rate:value});
  }
  return {set, snapshot, forget, rename};
}
module.exports = { createPlaybackSession };
