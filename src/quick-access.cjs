'use strict';

// The launcher and keyboard shortcut always address an existing library view.
// Keep track of the last one used even after focus has moved to another app.
function createQuickAccess({app, windows, focused, launcher, prefs, show, capture}) {
  let recent = null, pending = null, disposed = false;
  const live = w => w && windows.has(w) && !w.isDestroyed();
  function active() {
    const w = focused();
    return live(w) ? w : live(recent) ? recent : [...windows].find(live);
  }
  function sync() {
    clearTimeout(pending);
    if (disposed) return;
    const w = active();
    launcher.sync(!!(prefs.showLauncher && w &&
      (!w.isVisible() || w.isMinimized() || !w.isFocused())));
  }
  function schedule() {
    // Avoid flashing the launcher during transitions between library windows.
    clearTimeout(pending);
    if (!disposed) pending = setTimeout(sync, 100);
  }
  function attach(w) {
    w.on('focus', () => {
      recent = w;
      clearTimeout(pending);
      if (!disposed) launcher.sync(false);
    });
    for (const event of ['blur','hide','minimize','show','restore']) w.on(event,schedule);
    w.on('closed', () => {
      if (recent === w) recent = null;
      // A hidden helper window would otherwise prevent window-all-closed.
      if (![...windows].some(live)) dispose();
      else schedule();
    });
  }
  function open() {
    const w = active();
    if (disposed || !w) return;
    launcher.sync(false);
    show(w);
  }
  function toggle() {
    const w = active();
    if (disposed || !w) return;
    if (w.isFocused() && w.isVisible() && !w.isMinimized()) {
      capture(w);
      w.hide();
    } else open();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(pending);
    launcher.dispose();
    app.off('before-quit',dispose);
  }
  app.on('before-quit',dispose);
  return {active, open, toggle, attach, sync, dispose};
}

module.exports = {createQuickAccess};
