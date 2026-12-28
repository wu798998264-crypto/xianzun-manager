'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {normalizeQuickKey, createQuickKey} = require('../src/quick-key.cjs');

function setup() {
  const active = new Map(), busy = new Set(), calls = [];
  let toggles = 0;
  const keys = createQuickKey({
    globalShortcut: {
      register(key, callback) {
        calls.push('+' + key);
        if (key === 'F24') throw Error('unsupported');
        if (active.has(key) || busy.has(key)) return false;
        active.set(key, callback);
        return true;
      },
      unregister(key) {
        calls.push('-' + key);
        assert.ok(active.delete(key));
      }
    },
    toggle() { toggles++; }
  });
  return {keys, active, busy, calls, count:() => toggles};
}
const owner = () => Object.assign(new EventEmitter(), {
  isDestroyed:() => false, isFocused:() => true, webContents:new EventEmitter()
});

test('快捷键规范化、限制单键和修饰键、允许关闭', () => {
  assert.equal(normalizeQuickKey('shift+alt+Ctrl+k'), 'Control+Alt+Shift+K');
  assert.equal(normalizeQuickKey('Cmd + space'), 'Command+Space');
  assert.equal(normalizeQuickKey('Super+0'), 'Super+0');
  for (const value of ['','F1','F12','Shift+F24','Control+Alt+Z','Control+7']) assert.equal(normalizeQuickKey(value), value);
  for (const value of [null,undefined,42,{},' ','K','Alt+','Shift+A','Space','F0','F25','Control+Ctrl+C',
    'C+Control','Alt+Tab','Control+Enter','Control++A','Control+KeyA','Alt+F01']) {
    assert.throws(() => normalizeQuickKey(value), /请使用/);
  }
});

test('默认 Ctrl+Alt+Z、无重复注册、先注册后释放、停用与退出清理', () => {
  const {keys, active, calls, count} = setup();
  assert.equal(keys.start(), true);
  keys.start();
  keys.set('ctrl+alt+z');
  const previous = active.get('Control+Alt+Z');
  previous();
  assert.equal(keys.set('Ctrl+Alt+J'), 'Control+Alt+J');
  assert.deepEqual(calls, ['+Control+Alt+Z','+Control+Alt+J','-Control+Alt+Z']);
  previous();
  active.get(keys.key)();
  assert.equal(count(), 2);
  keys.set('');
  assert.equal(keys.registered, false);
  assert.equal(active.size, 0);
  keys.set('F10');
  const stale = active.get('F10');
  keys.dispose();
  keys.dispose();
  stale();
  assert.equal(count(), 2);
  assert.equal(keys.registered, false);
  assert.equal(active.size, 0);
});

test('启动冲突不影响启动，更换被占用或不受支持的组合时保持原绑定', () => {
  const {keys, active, busy} = setup();
  busy.add('Control+Alt+Z');
  assert.equal(keys.start(), false);
  assert.equal(keys.key, 'Control+Alt+Z');
  keys.set('Control+8');
  for (const rejected of ['Control+Alt+Z','F24']) {
    assert.throws(() => keys.set(rejected), /占用/);
    assert.equal(keys.key, 'Control+8');
    assert.equal(keys.registered, true);
    assert.deepEqual([...active.keys()], ['Control+8']);
  }
  busy.clear();
  keys.set('Control+Alt+Z');
  assert.equal(active.has('Control+Alt+Z'), true);
});

test('录制仅限前台窗口，取消、失焦、销毁及渲染进程中断均恢复旧键', () => {
  const {keys, active} = setup();
  keys.start();
  const win = owner(), other = owner();
  assert.throws(() => keys.suspend({...other, isFocused:() => false}, true), /激活/);
  for (const event of ['cancel','blur','closed','did-start-loading','render-process-gone']) {
    keys.suspend(win,true);
    keys.suspend(win,true);
    assert.equal(active.size, 0);
    assert.equal(win.listenerCount('blur'), 1);
    assert.throws(() => keys.suspend(other,true), /另一窗口/);
    assert.throws(() => keys.set('F3',other), /另一窗口/);
    keys.suspend(other,false);
    assert.equal(active.size, 0);
    if (event === 'cancel') keys.suspend(win,false);
    else if (event === 'closed' || event === 'blur') win.emit(event);
    else win.webContents.emit(event);
    assert.equal(keys.registered, true);
    assert.ok(active.has('Control+Alt+Z'));
    assert.equal(win.listenerCount('blur'), 0);
    assert.equal(win.webContents.listenerCount('render-process-gone'), 0);
  }
});

test('录制时保存成功或冲突后立即生效，退出期间不重新注册', () => {
  const {keys, active, busy} = setup();
  const win = owner();
  keys.start();
  busy.add('Alt+A');
  for (const rejected of ['Alt+A','F24','Shift+5']) {
    keys.suspend(win,true);
    assert.throws(() => keys.set(rejected,win));
    assert.ok(active.has('Control+Alt+Z'));
    assert.equal(keys.registered, true);
  }
  keys.suspend(win,true);
  keys.set('Control+Alt+Z',win);
  assert.ok(active.has('Control+Alt+Z'));
  keys.suspend(win,true);
  keys.set('F9',win);
  keys.suspend(win,false);
  assert.deepEqual([...active.keys()], ['F9']);
  keys.suspend(win,true);
  keys.dispose();
  win.emit('blur');
  assert.equal(active.size, 0);
});

test('禁用时重启不重新占用默认键，配置损坏时回退默认组合', () => {
  const {keys, active} = setup();
  assert.equal(keys.start(''), false);
  assert.equal(active.size, 0);
  assert.equal(keys.key, '');
  assert.equal(keys.start('Shift+5'), true);
  assert.ok(active.has('Control+Alt+Z'));
});
