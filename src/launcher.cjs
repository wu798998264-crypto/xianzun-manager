'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const page = path.join(__dirname, 'ui', 'launcher.html');
const pageUrl = pathToFileURL(page).href;
const channel = 'launcher:pointer';
const size = 48, dragDistance = 5;
const monitorEvents = ['display-added', 'display-removed', 'display-metrics-changed'];

function validPoint(p) {
  return p && [p.x, p.y].every(n => Number.isFinite(n) && Math.abs(n) < 1000000);
}

// Work throughout in screen DIPs, including displays left of or above the primary.
function position(screen, point, near) {
  if (!validPoint(point)) {
    const a = screen.getPrimaryDisplay().workArea;
    point = {x:a.x + a.width - size - 18, y:a.y + (a.height - size) / 2};
  }
  const center = near || {x:point.x + size / 2, y:point.y + size / 2};
  const area = screen.getDisplayNearestPoint({x:Math.round(center.x), y:Math.round(center.y)}).workArea;
  const fit = (n, start, length) => Math.max(start, Math.min(Math.round(n), start + length - size));
  return {x:fit(point.x, area.x, area.width), y:fit(point.y, area.y, area.height)};
}

function createLauncher({app, screen, BrowserWindow, ipcMain, icon, cfg, save, open, notify}) {
  let button = null, ready = false, visible = false, disposed = false, press = null;
  const owns = w => !!w && w === button && !w.isDestroyed();

  function finish() {
    const moved = press?.moved;
    press = null;
    if (!moved || !owns(button)) return;
    const {x,y} = button.getBounds();
    if (x === cfg.launcherPosition?.x && y === cfg.launcherPosition?.y) return;
    cfg.launcherPosition = {x,y};
    try { save(); } catch { notify('未能保存悬浮按钮位置，请检查配置目录是否可写'); }
  }
  function align() {
    if (!ready || !owns(button)) return;
    // Do not overwrite the preferred monitor when it is temporarily unplugged.
    press = null;
    const {x,y} = position(screen, cfg.launcherPosition);
    const b = button.getBounds();
    if (b.x !== x || b.y !== y || b.width !== size || b.height !== size) {
      button.setBounds({x,y,width:size,height:size});
    }
  }
  function reveal() {
    sync(false);
    open();
  }
  function pointer(event, phase, x, y) {
    if (!visible || !ready || !owns(button) || event.sender !== button.webContents ||
        event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== pageUrl) return;
    if (phase === 'open' && !press) return reveal();
    if (phase === 'cancel') return finish();
    if (!validPoint({x,y})) return;
    if (phase === 'down') {
      press = {x,y,origin:button.getBounds(),moved:false};
      return;
    }
    if (!press || (phase !== 'move' && phase !== 'up')) return;
    const dx = x - press.x, dy = y - press.y;
    if (Math.hypot(dx,dy) >= dragDistance) press.moved = true;
    if (press.moved) {
      const p = position(screen, {x:press.origin.x + dx, y:press.origin.y + dy}, {x,y});
      const b = button.getBounds();
      if (p.x !== b.x || p.y !== b.y) button.setPosition(p.x, p.y);
    }
    if (phase === 'up') {
      const clicked = !press.moved;
      finish();
      if (clicked) reveal();
    }
  }
  function remove() {
    const w = button;
    button = null;
    ready = false;
    if (w && !w.isDestroyed()) w.destroy();
  }
  function failed(w) {
    if (button !== w || disposed) return;
    press = null;
    remove();
    if (visible) notify('悬浮按钮暂时不可用，请通过快捷键、任务栏或托盘打开至极管理器');
  }
  function create() {
    const w = button = new BrowserWindow({
      ...position(screen, cfg.launcherPosition), width:size, height:size,
      frame:false, transparent:true, backgroundColor:'#00000000', hasShadow:false,
      show:false, focusable:false, acceptFirstMouse:true, skipTaskbar:true,
      alwaysOnTop:true, minimizable:false, maximizable:false, fullscreenable:false,
      resizable:false, useContentSize:true, autoHideMenuBar:true, icon, title:'至极管理器',
      webPreferences:{preload:path.join(__dirname,'launcher-preload.cjs'),
        nodeIntegration:false, contextIsolation:true, sandbox:true, webSecurity:true, webviewTag:false},
    });
    w.webContents.setWindowOpenHandler(() => ({action:'deny'}));
    w.webContents.on('will-navigate', e => e.preventDefault());
    w.webContents.once('render-process-gone', () => failed(w));
    w.webContents.once('preload-error', () => failed(w));
    w.once('closed', () => failed(w));
    w.once('ready-to-show', () => {
      if (!owns(w)) return;
      ready = true;
      sync(visible);
    });
    w.loadFile(page).catch(() => failed(w));
  }
  function sync(show) {
    if (disposed) return;
    visible = !!show;
    if (!visible) {
      finish();
      if (cfg.prefs?.showLauncher === false) remove();
      else if (owns(button) && button.isVisible()) button.hide();
      return;
    }
    if (!button) {
      try { create(); } catch { failed(button); }
    } else if (ready && !button.isVisible()) {
      align();
      button.showInactive();
      button.setAlwaysOnTop(true, 'floating');
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    visible = false;
    finish();
    remove();
    ipcMain.off(channel, pointer);
    for (const event of monitorEvents) screen.off(event, align);
    app.off('before-quit', dispose);
  }
  ipcMain.on(channel, pointer);
  for (const event of monitorEvents) screen.on(event, align);
  app.on('before-quit', dispose);
  return {sync, dispose, owns};
}
module.exports = {createLauncher};
