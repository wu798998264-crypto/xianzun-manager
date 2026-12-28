'use strict';

const DEFAULT_QUICK_KEY = 'Control+Alt+Z';
const modifiers = ['Control','Alt','Shift','Super','Command'];
const aliases = new Map(modifiers.map(name => [name.toLowerCase(), name]));
aliases.set('ctrl','Control');
aliases.set('cmd','Command');

function normalizeQuickKey(value) {
  if (value === '') return '';
  const invalid = () => Error('请使用 Ctrl、Alt 或系统键搭配字母、数字或空格，也可使用 F1 至 F24');
  if (typeof value !== 'string' || value.length > 80) throw invalid();
  const parts = value.split('+').map(part => part.trim().toLowerCase());
  const key = parts.pop();
  const fn = /^f(?:[1-9]|1\d|2[0-4])$/.test(key);
  if (!fn && !/^(?:[a-z0-9]|space)$/.test(key)) throw invalid();
  const used = new Set();
  for (const part of parts) {
    const name = aliases.get(part);
    if (!name || used.has(name)) throw invalid();
    used.add(name);
  }
  if (!fn && ![...used].some(name => name !== 'Shift')) throw invalid();
  return [...modifiers.filter(name => used.has(name)), key === 'space' ? 'Space' : key.toUpperCase()].join('+');
}

function createQuickKey({globalShortcut, toggle, onResume = () => {}}) {
  let key = '', registered = false, disposed = false, recorder = null, contents = null;
  let wasRegistered = false;
  function acquire(candidate) {
    try {
      return !!globalShortcut.register(candidate, () => {
        if (!disposed && !recorder && registered && candidate === key) toggle();
      });
    } catch { return false; }
  }
  function release() {
    if (registered) globalShortcut.unregister(key);
    registered = false;
  }
  function start(value = DEFAULT_QUICK_KEY) {
    if (disposed || recorder || registered) return registered;
    try { key = normalizeQuickKey(value); } catch { key = DEFAULT_QUICK_KEY; }
    registered = !!key && acquire(key);
    return registered;
  }

  function detach() {
    recorder.off('blur', resume);
    recorder.off('closed', resume);
    contents?.off?.('render-process-gone', resume);
    contents?.off?.('did-start-loading', resume);
    contents = null;
    recorder = null;
  }
  function resume() {
    if (!recorder) return;
    detach();
    if (!disposed && key) registered = acquire(key);
    if (!disposed && registered !== wasRegistered) onResume();
  }
  function suspend(owner, enabled) {
    if (disposed || !owner || typeof enabled !== 'boolean') throw Error('无法切换快捷键录制状态');
    if (!enabled) {
      if (recorder === owner) resume();
    } else if (recorder !== owner) {
      if (recorder) throw Error('另一窗口正在录制快捷键，请先结束录制');
      if (owner.isDestroyed() || !owner.isFocused()) throw Error('请先激活当前窗口再录制快捷键');
      wasRegistered = registered;
      release();
      recorder = owner;
      owner.on('blur', resume);
      owner.on('closed', resume);
      contents = owner.webContents;
      contents?.on?.('render-process-gone', resume);
      contents?.on?.('did-start-loading', resume);
    }
    return registered;
  }
  function set(value, owner) {
    if (disposed) throw Error('应用正在退出');
    if (recorder && owner && recorder !== owner) throw Error('另一窗口正在录制快捷键，请先结束录制');
    const recording = !!recorder;
    if (recording) detach();
    try {
      const next = normalizeQuickKey(value);
      if (next === key && (registered || !next)) return key;
      // Outside recording, keep the old binding live until the OS accepts its replacement.
      if (next && !acquire(next)) throw Error('快捷键已被占用或系统不支持，请更换组合');
      release();
      key = next;
      registered = !!next;
      return key;
    } catch (error) {
      if (recording && key) registered = acquire(key);
      throw error;
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (recorder) detach();
    release();
  }
  return {start, set, suspend, dispose, get registered() { return registered; },
    get available() { return recorder ? wasRegistered : registered; }, get key() { return key; }};
}

module.exports = {DEFAULT_QUICK_KEY, normalizeQuickKey, createQuickKey};
