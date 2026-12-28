'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {pathToFileURL} = require('node:url');
const {createLauncher} = require('../src/launcher.cjs');

function fixture(saved) {
  const app = new EventEmitter(), screen = new EventEmitter(), ipcMain = new EventEmitter();
  const cfg = {prefs:{showLauncher:true}, launcherPosition:saved};
  const buttons = [], notices = [], saves = [];
  let opens = 0, attached = true;
  const primary = {workArea:{x:0,y:34,width:1440,height:866},scaleFactor:1.25};
  const left = {workArea:{x:-1280,y:-80,width:1280,height:720},scaleFactor:1.5};
  screen.getPrimaryDisplay = () => primary;
  screen.getDisplayNearestPoint = p => attached && p.x < 0 ? left : primary;
  class Window extends EventEmitter {
    constructor(options) {
      super();
      const {x,y,width,height} = options;
      this.bounds = {x,y,width,height};
      this.options = options;
      this.visible = false;
      this.dead = false;
      this.shows = 0;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler:fn => { this.popup = fn; },
      });
      buttons.push(this);
    }
    loadFile(file) {
      this.webContents.mainFrame = {url:pathToFileURL(file).href};
      return new Promise((_,reject) => { this.fail = () => reject(Error('load failed')); });
    }
    send(phase, x, y, event={}) {
      ipcMain.emit('launcher:pointer', {sender:this.webContents,senderFrame:this.webContents.mainFrame,...event}, phase,x,y);
    }
    isVisible() { return this.visible; }
    isDestroyed() { return this.dead; }
    destroy() { this.dead = true; this.visible = false; this.emit('closed'); }
    showInactive() { this.visible = true; this.shows++; }
    setAlwaysOnTop(on,level) { this.level = on && level; }
    hide() { this.visible = false; }
    getBounds() { return {...this.bounds}; }
    setBounds(b) { this.bounds = {...b}; }
    setPosition(x,y) { this.setBounds({...this.bounds,x,y}); }
  }
  const manager = createLauncher({app,screen,ipcMain,BrowserWindow:Window,cfg,
    save:() => saves.push({...cfg.launcherPosition}), open:() => opens++, notify:m => notices.push(m)});
  return {app,screen,ipcMain,cfg,buttons,saves,notices,primary,opens:() => opens,...manager,
    monitor:on => { attached = on; screen.emit(on ? 'display-added' : 'display-removed'); },
    show:() => { manager.sync(true); const w = buttons.at(-1); w.emit('ready-to-show'); return w; }};
}

test('悬浮按钮不占焦点，重复显示不新建，加载时隐藏不会闪现', () => {
  const f = fixture({x:Infinity,y:NaN});
  f.sync(true); f.sync(true);
  const [w] = f.buttons;
  const o = w.options;
  assert.equal(f.buttons.length,1);
  assert.ok(f.owns(w) && !f.owns(null));
  assert.ok(!o.focusable && !o.frame && o.skipTaskbar && o.alwaysOnTop && o.transparent && !o.resizable);
  assert.ok(!o.webPreferences.nodeIntegration && o.webPreferences.sandbox && o.webPreferences.contextIsolation);
  assert.equal(w.popup().action,'deny');
  assert.deepEqual(w.getBounds(),{x:1374,y:443,width:48,height:48});
  f.sync(false);
  w.setBounds({...w.getBounds(),width:41,height:41});
  w.emit('ready-to-show');
  assert.equal(w.shows,0);
  f.sync(true); f.sync(true);
  assert.equal(w.shows,1);
  assert.equal(w.level,'floating');
  assert.equal(w.getBounds().width,48);
  f.sync(false); f.sync(true);
  assert.equal(f.buttons.length,1);
  f.cfg.prefs.showLauncher = false;
  f.sync(false);
  assert.ok(!f.owns(w) && w.dead);
  assert.deepEqual(f.notices,[]);
});

test('单击允许小幅抖动，单次展开，忽略取消、失效或来自其他页面的手势', () => {
  const f = fixture(), w = f.show();
  w.send('up',1,1);
  w.send('open',0,0,{sender:{}});
  w.send('open',0,0,{senderFrame:{url:w.webContents.mainFrame.url}});
  w.send('down',100,100); w.send('cancel'); w.send('up',100,100);
  w.send('down',NaN,0); w.send('up',1,1);
  assert.equal(f.opens(),0);
  w.send('down',200,250); w.send('move',201,250); w.send('up',203,251);
  w.send('open');
  assert.equal(f.opens(),1);
  assert.equal(w.visible,false);
  assert.equal(f.saves.length,0);
  f.sync(true);
  w.send('open');
  assert.equal(f.opens(),2);
  assert.deepEqual(f.notices,[]);
});

test('拖动不打开，松开只保存一次；跨屏、重启与显示器断开后位置始终可用', () => {
  const f = fixture({x:140,y:150}), w = f.show();
  w.send('down',170,170);
  w.send('move',175,170);
  w.send('move',170,170);
  w.send('up',170,170);
  assert.equal(f.opens(),0);
  assert.equal(f.saves.length,0);
  w.send('down',170,170);
  w.send('move',-180,60);
  w.send('move',-600,70);
  assert.deepEqual(w.getBounds(),{x:-630,y:50,width:48,height:48});
  assert.equal(f.saves.length,0);
  w.send('up',-1300,660);
  assert.deepEqual(f.saves,[{x:-1280,y:592}]);
  assert.equal(f.opens(),0);
  const restart = fixture(f.cfg.launcherPosition), next = restart.show();
  assert.deepEqual(next.getBounds(),w.getBounds());
  restart.monitor(false);
  assert.deepEqual(next.getBounds(),{x:0,y:592,width:48,height:48});
  restart.primary.workArea.height = 440;
  restart.screen.emit('display-metrics-changed');
  assert.equal(next.getBounds().y,426);
  restart.monitor(true);
  assert.deepEqual(next.getBounds(),w.getBounds());
  assert.equal(restart.saves.length,0);
});

test('启动失败或渲染崩溃不会激活主窗口，重试与退出均释放事件', async () => {
  const f = fixture();
  f.sync(true);
  f.buttons[0].fail();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.buttons[0].dead);
  const w = f.show();
  w.webContents.emit('render-process-gone');
  assert.ok(w.dead);
  assert.equal(f.notices.length,2);
  const next = f.show();
  w.send('open');
  f.app.emit('before-quit');
  f.dispose(); f.sync(true);
  assert.ok(next.dead);
  assert.equal(f.screen.listenerCount('display-added'),0);
  assert.equal(f.screen.listenerCount('display-removed'),0);
  assert.equal(f.screen.listenerCount('display-metrics-changed'),0);
  assert.equal(f.ipcMain.listenerCount('launcher:pointer'),0);
  assert.equal(f.opens(),0);
  assert.equal(f.buttons.length,3);
});
