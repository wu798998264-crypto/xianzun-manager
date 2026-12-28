'use strict';

const {DEFAULT_QUICK_KEY, normalizeQuickKey} = require('./quick-key.cjs');
const boolKeys = new Set(['showTray', 'startMinimized', 'rememberWindow', 'showLauncher', 'autoUpdate', 'updateReminder']);
const closeModes = new Set(['exit', 'minimize', 'tray']);
const navModes = new Set(['left', 'top', 'right']);
const lightSkins = new Set(['original', 'mint', 'peach', 'butter']);
const darkSkins = new Set(['sky', 'ice', 'sunset', 'twilight']);

function normalizePreferences(saved) {
  const p = { ...saved };
  // Start new and pre-1.2.4 profiles on the left. A normal preferences
  // save records the migration together with any later manual choice.
  if (p.leftSidebarDefaultApplied !== true || !navModes.has(p.nav)) p.nav = 'left';
  p.leftSidebarDefaultApplied = true;
  if (!lightSkins.has(p.lightAudioSkin)) p.lightAudioSkin = 'original';
  if (!darkSkins.has(p.darkAudioSkin)) p.darkAudioSkin = 'ice';
  // Respect the 1.2.0 opt-out. Never turn background downloads on during migration.
  if (typeof p.updateReminder !== 'boolean') p.updateReminder = p.autoCheck !== false;
  delete p.autoCheck;
  // Older profiles wrote rememberWindow=false even when the control was never
  // touched. Enable it once on upgrade, then keep the user's new choice.
  if (typeof p.showLauncher !== 'boolean') p.rememberWindow = true;
  for (const k of boolKeys) if (typeof p[k] !== 'boolean') p[k] = ['showTray','showLauncher','rememberWindow'].includes(k);
  try { p.quickKey = normalizeQuickKey(p.quickKey); } catch { p.quickKey = DEFAULT_QUICK_KEY; }
  // 1.2.7 persisted the old default along with every settings change. Migrate
  // it once so users may still assign Alt+K explicitly in later sessions.
  if (p.quickKeyDefaultV2 !== true && p.quickKey === 'Alt+K') p.quickKey = DEFAULT_QUICK_KEY;
  p.quickKeyDefaultV2 = true;
  if (!p.showLauncher && !p.quickKey) p.quickKey = DEFAULT_QUICK_KEY;
  if (!closeModes.has(p.closeBehavior)) p.closeBehavior = 'tray';
  if (!p.showTray && p.closeBehavior === 'tray') p.closeBehavior = 'minimize';
  return p;
}

function setDesktopPreference(p, key, value) {
  if (key === 'lightAudioSkin' || key === 'darkAudioSkin') {
    if (!(key === 'lightAudioSkin' ? lightSkins : darkSkins).has(value)) throw Error('请选择当前外观的音频卡片皮肤');
  } else if (key === 'nav') {
    if (!navModes.has(value)) throw Error('请选择有效的素材库位置');
  } else if (key === 'closeBehavior') {
    if (!closeModes.has(value)) throw Error('请选择支持的关闭行为');
    if (value === 'tray') p.showTray = true;
  } else if (boolKeys.has(key)) {
    if (typeof value !== 'boolean') throw Error('请选择开启或关闭');
    if (key === 'showTray' && !value && p.closeBehavior === 'tray') p.closeBehavior = 'minimize';
  } else return false;
  p[key] = value;
  return true;
}

function restorePlacement(saved, displays) {
  if (!saved || !['x','y','width','height'].every(k => Number.isSafeInteger(saved[k])) ||
      saved.width < 1 || saved.height < 1) return null;
  const areas = displays.map(d => d.workArea).filter(a => a.width > 0 && a.height > 0);
  let best, score = 0;
  for (const a of areas) {
    const w = Math.min(a.x+a.width,saved.x+saved.width)-Math.max(a.x,saved.x);
    const h = Math.min(a.y+a.height,saved.y+saved.height)-Math.max(a.y,saved.y);
    if (w > 0 && h > 0 && w*h > score) { best = a; score = w*h; }
  }
  // A disconnected monitor must never strand the title bar off screen.
  if (!best) return null;
  const width = Math.min(best.width, Math.max(900, saved.width));
  const height = Math.min(best.height, Math.max(570, saved.height));
  return {
    x:Math.max(best.x, Math.min(saved.x, best.x + best.width - width)),
    y:Math.max(best.y, Math.min(saved.y, best.y + best.height - height)), width, height,
  };
}

function createLoginItem(app, executable = process.execPath, platform = process.platform) {
  // This is a per-user Windows setting. Reading preferences never creates it.
  const supported = app.isPackaged && ['win32','darwin'].includes(platform) &&
    typeof app.getLoginItemSettings === 'function' && typeof app.setLoginItemSettings === 'function';
  function read() {
    if (!supported) return { supported:false, enabled:false };
    try {
      const info = app.getLoginItemSettings(platform === 'darwin' ? {} : {path:executable,args:[]});
      return { supported:true, enabled:!!info.openAtLogin && (platform === 'darwin' || info.executableWillLaunchAtLogin !== false) };
    } catch { return { supported:false, enabled:false }; }
  }
  function write(enabled) {
    if (typeof enabled !== 'boolean' || !supported) throw Error('请在正式安装版设置开机自启动');
    app.setLoginItemSettings(platform === 'darwin' ? {openAtLogin:enabled} : {path:executable,args:[],openAtLogin:enabled,enabled});
    const value = read();
    if (!value.supported || value.enabled !== enabled) throw Error('开机自启动未生效，请检查系统的登录项或启动应用设置');
    return value;
  }
  return { read, write };
}

function createWindowManager({ app, screen, Tray, Menu, nativeImage, icon, cfg, save,
    windows, active, show, create, notify, installing = () => false }) {
  let tray = null, quitting = false, primary = null, timer = null;
  const prefs = cfg.prefs;
  function capture(w) {
    if (!prefs.rememberWindow || !w || w !== primary || w.isDestroyed() || w.isMinimized() || w.isFullScreen()) return;
    const bounds = { ...w.getNormalBounds(), maximized:w.isMaximized(), pinned:!!w.isAlwaysOnTop?.() };
    if (!(bounds.width > 0 && bounds.height > 0)) return;
    if (JSON.stringify(cfg.windowPlacement) === JSON.stringify(bounds)) return;
    cfg.windowPlacement = bounds;
    try { save(); } catch { notify('未能保存窗口位置，请检查配置目录是否可写'); }
  }
  function updateTray() {
    if (!prefs.showTray) {
      if (tray) {
        // A settings change in another window must not leave a hidden window unreachable.
        for (const w of windows) if (!w.isDestroyed() && !w.isVisible() && !w.isMinimized()) show(w);
        tray.destroy(); tray = null;
      }
      return;
    }
    if (tray || !Tray) return;
    const restore = () => { const w = active(); if (w) show(w); else create(); };
    try {
      const size = process.platform === 'darwin' ? 18 : 32;
      tray = new Tray(nativeImage.createFromPath(icon).resize({width:size, height:size}));
      tray.setToolTip('至极管理器');
      tray.setContextMenu(Menu.buildFromTemplate([
        {label:'显示至极管理器', click:restore},
        {label:'新建窗口', click:() => create()},
        {type:'separator'},
        {label:'退出至极管理器', click:() => app.quit()},
      ]));
      tray.on('click', restore);
    } catch {
      tray?.destroy(); tray = null;
      prefs.showTray = false;
      if (prefs.closeBehavior === 'tray') prefs.closeBehavior = 'minimize';
      notify('托盘不可用，窗口仍可从任务栏恢复');
    }
  }
  function options(startup) {
    if (!startup || !prefs.rememberWindow || !cfg.windowPlacement) return {};
    const saved = cfg.windowPlacement, displays = screen.getAllDisplays();
    const bounds = restorePlacement(saved,displays);
    if (bounds) return bounds;
    // A disconnected display should not discard the user's window size.
    const a = screen.getPrimaryDisplay().workArea;
    const width = Math.min(a.width, Math.max(900, saved.width));
    const height = Math.min(a.height, Math.max(570, saved.height));
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return {};
    return {x:a.x+Math.floor((a.width-width)/2), y:a.y+Math.floor((a.height-height)/2), width, height};
  }
  function attach(w, startup) {
    if (!primary) primary = w;
    if (startup && prefs.rememberWindow && cfg.windowPlacement?.pinned === true) w.setAlwaysOnTop(true);
    const schedule = () => {
      if (quitting || w !== primary || !prefs.rememberWindow) return;
      clearTimeout(timer);
      timer = setTimeout(() => capture(w),450);
      timer.unref();
    };
    for (const name of ['move','resize','maximize','unmaximize','restore','always-on-top-changed']) w.on(name,schedule);
    w.on('hide', () => capture(w));
    w.on('blur', () => capture(w));
    w.on('query-session-end', () => { quitting = true; });
    w.on('close', e => {
      capture(w);
      // Closing extra views always disposes just that view.
      if (quitting || installing() || windows.size > 1 || prefs.closeBehavior === 'exit') return;
      e.preventDefault();
      if (prefs.closeBehavior === 'tray' && tray) w.hide();
      else w.minimize();
    });
    w.on('closed', () => {
      windows.delete(w);
      if (primary === w) { clearTimeout(timer); primary = [...windows][0] || null; }
    });
    w.once('ready-to-show', () => {
      if (startup && prefs.rememberWindow && cfg.windowPlacement?.maximized) w.maximize();
      if (startup && prefs.startMinimized) { w.showInactive(); w.minimize(); }
      else w.show();
    });
  }
  function changed(key) {
    if (key === 'closeBehavior' || key === 'showTray') updateTray();
    if (key === 'rememberWindow') {
      if (prefs.rememberWindow) capture(primary);
      else { clearTimeout(timer); delete cfg.windowPlacement; }
    }
  }
  app.on('before-quit', () => { quitting = true; capture(primary); });
  app.on('will-quit', () => { clearTimeout(timer); tray?.destroy(); tray = null; });
  return { options, attach, updateTray, changed, capture };
}
module.exports = { createWindowManager, createLoginItem, setDesktopPreference, normalizePreferences, restorePlacement };
