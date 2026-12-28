'use strict';

// Recursive Windows watches can wait on network I/O during setup. Isolate
// them from the event loop that owns the windows, menus and media controls.
const { parentPort } = require('node:worker_threads');
const fs = require('node:fs');
const watched = new Map();
parentPort.on('message', roots => {
  const enabled = new Set(roots);
  for (const [dir, watcher] of watched) {
    if (!enabled.has(dir)) { watcher.close(); watched.delete(dir); }
  }
  for (const dir of enabled) {
    if (watched.has(dir)) continue;
    try {
      const canonical = fs.realpathSync.native(dir);
      const watcher = fs.watch(canonical, { recursive: true, persistent: false }, () => {
        if (watched.has(dir)) parentPort.postMessage(dir);
      });
      watcher.on('error', () => { watcher.close(); watched.delete(dir); });
      watched.set(dir, watcher);
    } catch { /* Offline or unsupported shares remain available to F5. */ }
  }
});
