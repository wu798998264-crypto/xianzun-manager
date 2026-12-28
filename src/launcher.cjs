'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const page = path.join(__dirname, 'ui', 'launcher.html');
const pageUrl = pathToFileURL(page).href;
const channel = 'launcher:pointer';
const size = 48, dragDistance = 5;
const snapDistance = 24, releaseDistance = 36, foldedHeight = 22;
const monitorEvents = ['display-added', 'display-removed', 'display-metrics-changed'];

function validPoint(p) {
  return p && [p.x, p.y].every(n => Number.isFinite(n) && Math.abs(n) < 1000000);
}

// Work throughout in screen DIPs, including displays left of or above the primary.
function position(screen, point, docked, near) {
  if (!validPoint(point)) {
    const a = screen.getPrimaryDisplay().workArea;
    point = {x:a.x + a.width - size - 18, y:a.y + (a.height - size) / 2};
  }
  const center = near || {x:point.x + size / 2, y:point.y + size / 2};
  const area = screen.getDisplayNearestPoint({x:Math.round(center.x), y:Math.round(center.y)}).workArea;
  const fit = (n, start, length) => Math.max(start, Math.min(Math.round(n), start + length - size));
  // Keep a wider exit zone for sideways dragging. For pre-docking profiles
  // only adopt positions that were already flush with the top edge.
  const top = near ? point.y - area.y <= (docked ? releaseDistance : snapDistance)
    : docked || point.y === area.y;
  return {x:fit(point.x, area.x, area.width), y:top ? area.y : fit(point.y, area.y, area.height), top};
}

function createLauncher({app, screen, BrowserWindow, ipcMain, icon, cfg, save, open, notify}) {
  let button = null, ready = false, visible = false, disposed = false, press = null;
  let docked, hovered = false;
  const owns = w => !!w && w === button && !w.isDestroyed();
  const savedPosition = () => position(screen, cfg.launcherPosition,
    cfg.launcherDock === 'top' && !!validPoint(cfg.launcherPosition));

  function place({x, y, top}) {
    if (docked !== top) {
      docked = top;
      button.webContents.send('launcher:dock', top);
    }
    // Shrink the native hit area too, so the folded button doesn't intercept
    // clicks on the tabs or title bar directly underneath it.
    const height = top && !hovered && !press ? foldedHeight : size;
    const b = button.getBounds();
    if (b.width !== size || b.height !== height) button.setBounds({x,y,width:size,height});
    else if (b.x !== x || b.y !== y) button.setPosition(x,y);
  }
  function hover(on) {
    hovered = on;
    if (docked) place({...button.getBounds(),top:true});
  }

  function finish() {
    const moved = press?.moved;
    press = null;
    if (!owns(button)) return;
    if (docked) hover(hovered);
    if (!moved) return;
    const {x,y} = button.getBounds();
    if (x === cfg.launcherPosition?.x && y === cfg.launcherPosition?.y &&
        docked === (cfg.launcherDock === 'top')) return;
    cfg.launcherPosition = {x,y};
    if (docked) cfg.launcherDock = 'top';
    else delete cfg.launcherDock;
    try { save(); } catch { notify('未能保存悬浮按钮位置，请检查配置目录是否可写'); }
  }
  function align() {
    if (!ready || !owns(button)) return;
    // Do not overwrite the preferred monitor when it is temporarily unplugged.
    press = null;
    hovered = false;
    place(savedPosition());
  }
  function reveal() {
    sync(false);
    open();
  }
  function pointer(event, phase, x, y) {
    if (!visible || !ready || !owns(button) || event.sender !== button.webContents ||
        event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== pageUrl) return;
    if (phase === 'open' && !press) return reveal();
    if (phase === 'enter' || phase === 'leave') return hover(phase === 'enter');
    if (phase === 'cancel') return finish();
    if (!validPoint({x,y})) return;
    if (phase === 'down') {
      press = {x,y,origin:button.getBounds(),moved:false};
      hover(true);
      return;
    }
    if (!press || (phase !== 'move' && phase !== 'up')) return;
    const dx = x - press.x, dy = y - press.y;
    if (Math.hypot(dx,dy) >= dragDistance) press.moved = true;
    if (press.moved) {
      const p = position(screen, {x:press.origin.x + dx, y:press.origin.y + dy}, docked, {x,y});
      place(p);
      if (phase === 'up') hovered = x >= p.x && x < p.x + size && y >= p.y && y < p.y + size;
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
    docked = undefined;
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
    const {x,y,top} = savedPosition();
    const w = button = new BrowserWindow({
      x,y,width:size,height:top ? foldedHeight : size,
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
