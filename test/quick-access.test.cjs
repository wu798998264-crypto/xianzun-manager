'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {createQuickAccess} = require('../src/quick-access.cjs');
const {createQuickKey} = require('../src/quick-key.cjs');

function fixture(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  const app = new EventEmitter(), windows = new Set(), bindings = new Map();
  const prefs = {showLauncher:true}, transitions = [], actions = [];
  let focused = null, disposed = 0;
  const launcher = {
    sync(visible) { transitions.push(visible); },
    dispose() { disposed++; }
  };
  function show(w) {
    assert.ok(windows.has(w) && !w.isDestroyed());
    actions.push('show ' + w.name);
    if (w.minimized) { w.minimized = false; w.emit('restore'); }
    w.visible = true;
    w.emit('show');
    w.focus();
  }
  const access = createQuickAccess({app, windows, focused:() => focused, prefs, launcher, show,
    capture(w) { assert.ok(w.isVisible()); actions.push('capture ' + w.name); }});
  const keys = createQuickKey({toggle:access.toggle, globalShortcut:{
    register(key, fn) { bindings.set(key,fn); return true; },
    unregister(key) { bindings.delete(key); }
  }});
  keys.start();
  t.after(() => { keys.dispose(); access.dispose(); });

  function add(name) {
    const w = Object.assign(new EventEmitter(), {
      name, visible:true, minimized:false, destroyed:false,
      isDestroyed() { return this.destroyed; },
      isVisible() { return this.visible; },
      isMinimized() { return this.minimized; },
      isFocused() { return focused === this; },
      focus() { focused?.blur?.(); focused = this; this.emit('focus'); },
      blur() { if (focused === this) { focused = null; this.emit('blur'); } },
      hide() { actions.push('hide ' + name); this.visible = false; this.blur(); this.emit('hide'); },
      minimize() { this.minimized = true; this.blur(); this.emit('minimize'); },
      close() { this.blur(); this.destroyed = true; windows.delete(this); this.emit('closed'); }
    });
    windows.add(w);
    access.attach(w);
    return w;
  }
  return {app, prefs, access, keys, add, actions, transitions, press:key => bindings.get(key || 'Control+Alt+Z')(),
    visible:() => transitions.at(-1), disposeCount:() => disposed, focusHelper:w => { focused = w; },
    tick:(ms = 150) => t.mock.timers.tick(ms)};
}

test('失焦延迟显示按钮，窗口间切换不闪烁，点击直接恢复最近使用的窗口', t => {
  const f = fixture(t), first = f.add('A'), second = f.add('B');
  first.focus();
  first.blur();
  f.tick(60);
  second.focus();
  f.tick();
  assert.ok(!f.transitions.includes(true));
  second.blur();
  f.tick(60);
  assert.equal(f.visible(),false);
  f.tick();
  assert.equal(f.visible(),true);
  f.focusHelper({}); // A non-library surface cannot replace the last active library.
  assert.equal(f.access.active(),second);
  f.access.open();
  assert.equal(f.visible(),false);
  assert.ok(second.isFocused());
  assert.deepEqual(f.actions,['show B']);
  second.close();
  f.tick();
  assert.equal(f.access.active(),first);
  assert.equal(f.disposeCount(),0);
  f.access.open();
  assert.ok(first.isFocused());
});

test('最小化和隐藏后可单击恢复，快捷键先记录再隐藏，快速连续切换不遗留按钮', t => {
  const f = fixture(t), w = f.add('A');
  w.focus();
  w.minimize();
  f.tick();
  assert.equal(f.visible(),true);
  f.access.open();
  assert.ok(!w.isMinimized() && w.isFocused() && !f.visible());
  f.press();
  assert.deepEqual(f.actions,['show A','capture A','hide A']);
  f.tick();
  assert.ok(!w.isVisible() && f.visible());
  f.press();
  f.press();
  f.press();
  f.tick();
  assert.ok(w.isVisible() && w.isFocused() && !f.visible());
  w.blur();
  f.press();
  assert.ok(w.isVisible() && w.isFocused(), '其他应用在前台时应唤回，不能把主窗口隐藏');
});

test('关闭按钮后仅依靠自定义快捷键开关，重新启用按钮立即生效', t => {
  const f = fixture(t), w = f.add('A');
  w.focus();
  w.blur();
  f.tick();
  assert.equal(f.visible(),true);
  f.prefs.showLauncher = false;
  f.access.sync();
  assert.equal(f.visible(),false);
  f.keys.set('Control+Alt+J');
  f.press('Control+Alt+J');
  assert.ok(w.isFocused());
  f.press('Control+Alt+J');
  f.tick();
  assert.ok(!w.isVisible() && !f.visible());
  f.prefs.showLauncher = true;
  f.access.sync();
  assert.equal(f.visible(),true);
});

test('多个窗口隐藏时只显示一个悬浮按钮，按最近使用顺序恢复原窗口', t => {
  const f = fixture(t), first = f.add('A'), second = f.add('B');
  first.focus();
  first.hide();
  second.focus();
  second.hide();
  f.tick();
  assert.equal(f.transitions.filter(Boolean).length,1);
  f.access.open();
  assert.ok(second.isFocused() && second.isVisible() && !first.isVisible() && !f.visible());
  second.close();
  f.tick();
  assert.equal(f.visible(),true);
  f.press();
  assert.ok(first.isFocused() && first.isVisible() && !f.visible());
  assert.deepEqual(f.actions,['hide A','hide B','show B','show A']);
});

test('关闭最后一个窗口或退出时取消待显示任务，后续事件不会重建按钮', t => {
  for (const closeLast of [true,false]) {
    const f = fixture(t), w = f.add('A');
    w.focus();
    w.blur();
    if (closeLast) w.close();
    else f.app.emit('before-quit');
    assert.equal(f.disposeCount(),1);
    assert.equal(f.app.listenerCount('before-quit'),0);
    f.app.emit('before-quit');
    f.access.dispose();
    f.access.sync();
    f.access.open();
    f.press();
    w.emit('hide');
    f.tick();
    assert.equal(f.disposeCount(),1);
    assert.deepEqual(f.transitions,[false]);
    assert.deepEqual(f.actions,[]);
    t.mock.timers.reset();
  }
});
