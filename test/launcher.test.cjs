'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {pathToFileURL} = require('node:url');
const {createLauncher} = require('../src/launcher.cjs');

function fixture(saved, dock) {
  const app = new EventEmitter(), screen = new EventEmitter(), ipcMain = new EventEmitter();
  const cfg = {prefs:{showLauncher:true}, launcherPosition:saved};
  if (dock !== undefined) cfg.launcherDock = dock;
  const buttons = [], notices = [], saves = [], savedDocks = [];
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
        send:() => {},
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
    save:() => { saves.push({...cfg.launcherPosition}); savedDocks.push(cfg.launcherDock); },
    open:() => opens++, notify:m => notices.push(m)});
  return {app,screen,ipcMain,cfg,buttons,saves,savedDocks,notices,primary,left,opens:() => opens,...manager,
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

test('拖至工作区上沿 24 DIP 立即吸附，可沿顶部横移，松开保存一次，轻点仍可打开', () => {
  const f = fixture({x:140,y:150}), w = f.show();
  w.send('down',160,170); // Grab 20 DIP inside the window on both axes.
  w.send('move',300,79);
  assert.equal(w.getBounds().y,59); // 25 DIP below the top of the work area.
  w.send('move',300,78);
  assert.deepEqual(w.getBounds(),{x:280,y:34,width:48,height:48});
  w.send('move',600,90);
  assert.deepEqual(w.getBounds(),{x:580,y:34,width:48,height:48});
  assert.equal(f.saves.length,0);
  w.send('up',600,90);
  assert.equal(f.opens(),0);
  assert.deepEqual(f.saves,[{x:580,y:34}]);
  assert.deepEqual(f.savedDocks,['top']);
  w.send('down',600,54); w.send('up',603,55);
  assert.equal(f.opens(),1);
  f.sync(true);
  assert.equal(w.getBounds().y,34);
  assert.equal(f.saves.length,1);
});

test('贴顶状态重启后仍可横移，向下拖过 36 DIP 后恢复自由定位并清除吸附状态', () => {
  const f = fixture({x:300,y:34},'top'), w = f.show();
  w.send('down',320,54);
  w.send('move',420,90);
  assert.deepEqual(w.getBounds(),{x:400,y:34,width:48,height:48});
  w.send('move',420,91);
  assert.equal(w.getBounds().y,71);
  w.send('up',420,85); // Outside the capture zone after detaching.
  assert.deepEqual(f.saves,[{x:400,y:65}]);
  assert.ok(!f.savedDocks[0] && !f.cfg.launcherDock);
  assert.equal(f.opens(),0);
  const next = fixture(f.cfg.launcherPosition,f.cfg.launcherDock).show();
  assert.deepEqual(next.getBounds(),w.getBounds());
});

test('按指针所在的负坐标副屏吸附，重新连接和工作区变化时保留首选屏幕并紧贴上沿', () => {
  const f = fixture({x:140,y:150}), w = f.show();
  w.send('down',150,170);
  // The pointer has crossed onto the secondary display before the button center.
  w.send('move',-1,-36);
  assert.deepEqual(w.getBounds(),{x:-48,y:-80,width:48,height:48});
  w.send('up',-600,-36);
  assert.deepEqual(f.saves,[{x:-610,y:-80}]);
  assert.deepEqual(f.savedDocks,['top']);
  w.send('leave');
  const restart = fixture(f.cfg.launcherPosition,f.cfg.launcherDock), next = restart.show();
  assert.deepEqual(next.getBounds(),w.getBounds());
  restart.monitor(false);
  assert.deepEqual(next.getBounds(),{x:0,y:34,width:48,height:22});
  restart.monitor(true);
  assert.deepEqual(next.getBounds(),w.getBounds());
  restart.left.workArea.y = -132;
  restart.screen.emit('display-metrics-changed');
  assert.deepEqual(next.getBounds(),{x:-610,y:-132,width:48,height:22});
  assert.equal(restart.saves.length,0);
});

test('贴顶后移开指针收起原生点击区域，拖动期间保持展开，悬停不写配置', () => {
  const f = fixture({x:300,y:34},'top'), w = f.show();
  assert.equal(w.getBounds().height,22);
  w.send('enter');
  assert.equal(w.getBounds().height,48);
  w.send('down',320,45); w.send('leave');
  assert.equal(w.getBounds().height,48);
  w.send('cancel');
  assert.equal(w.getBounds().height,22);
  assert.equal(f.saves.length,0);
  assert.equal(f.opens(),0);
  w.send('enter'); w.send('down',320,40); w.send('up',320,40);
  assert.equal(f.opens(),1);
  f.sync(true);
  assert.deepEqual(w.getBounds(),{x:300,y:34,width:48,height:22});
});

test('旧位置靠近顶部不会自行吸附，拖动后即使回到相同坐标也应保存贴顶状态', () => {
  const legacy = fixture({x:200,y:50}), button = legacy.show();
  assert.equal(button.getBounds().y,50);
  legacy.screen.emit('display-metrics-changed');
  assert.equal(button.getBounds().y,50);
  assert.equal(legacy.saves.length,0);
  const f = fixture({x:200,y:34}), w = f.show();
  assert.deepEqual(w.getBounds(),{x:200,y:34,width:48,height:22});
  assert.equal(f.saves.length,0);
  w.send('down',220,54); w.send('move',260,54); w.send('up',220,54);
  assert.deepEqual(f.saves,[{x:200,y:34}]);
  assert.deepEqual(f.savedDocks,['top']);
  assert.equal(f.opens(),0);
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
