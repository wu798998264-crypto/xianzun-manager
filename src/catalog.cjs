'use strict';

const { createScanEngine } = require('./scan-engine.cjs');

// One scan owner for every window. A newer set of roots supersedes the old
// request. Only complete results enter the per-root cache.
function createCatalog({ helper, publish, progress, watch, failure, engine = createScanEngine({ helper }) }) {
  let current = null, loaded = false, generation = 0, closed = false, paused = false;
  let snapshot = { items: [], folders: [], errors: [] };
  const dirty = new Set();
  let timer;
  function apply(data, options) {
    snapshot = data;
    publish(data, options);
  }
  function cancel(notify = true) {
    if (!current) return false;
    const job = current;
    current = null;
    job.controller.abort();
    if (notify) {
      paused = true;
      clearTimeout(timer);
      dirty.clear();
      progress({ running: false, cancelled: true, id: job.id });
    }
    return true;
  }
  function scan(roots, options = {}) {
    if (closed) return Promise.resolve(snapshot);
    if (current && !options.replace) return current.promise;
    cancel(false);
    paused = false;
    const start = Date.now();
    const job = current = { id: ++generation, controller: new AbortController() };
    const opts = { signal: job.controller.signal, refresh: options.refresh,
      progress: stats => {
        if (current === job) progress({ ...stats, id: job.id, running: true });
      },
      preview: !snapshot.items.length ? sample => {
        if (current === job && Date.now() - start > 250)
          apply(sample, { partial: true, id: job.id });
      } : undefined
    };
    job.promise = (async () => {
      try {
        const result = await engine.scan(roots, opts);
        if (current !== job) return snapshot;
        loaded = true;
        apply(result, { id: job.id, force: !!options.force });
        watch(result.folders.filter(f => !f.parent).map(f => f.root));
        return result;
      } catch (err) {
        if (job.controller.signal.aborted || current !== job) return snapshot;
        failure(err);
        throw err;
      } finally {
        if (current === job) {
          current = null;
          progress({ running: false, id: job.id });
        }
      }
    })();
    return job.promise;
  }
  function configure(roots, background) {
    cancel(false);
    loaded = false;
    const retained = engine.retain(roots);
    watch(retained.folders.filter(f => !f.parent).map(f => f.root));
    if (snapshot.items.length !== retained.items.length || snapshot.folders.length !== retained.folders.length)
      apply(retained, { partial: true, id: generation + 1 });
    // Unchanged libraries already have a complete in-memory index. Reuse
    // them while scanning additions. A manual refresh still checks all roots.
    const task = scan(roots, { refresh: new Set() });
    if (!background) return task;
    task.catch(() => {});
    return { background: true, id: generation };
  }
  // Commit a one-level listing to all windows before the deep scan starts.
  // Keep other roots and previously indexed descendants available throughout.
  function openFolder(roots,root,listing) {
    cancel(false);
    const paths = new Set(listing.folders.map(f=>f.path));
    const folders = snapshot.folders.filter(f=>!paths.has(f.path));
    const items = snapshot.items.filter(item=>item.dir!==listing.folders[0].path);
    apply({folders:folders.concat(listing.folders),items:items.concat(listing.items),errors:listing.errors},
      {partial:true,id:generation+1});
    scan(roots,{refresh:new Set([root.path])}).catch(()=>{});
  }
  function changed(root, getRoots) {
    if (closed || paused) return;
    dirty.add(root);
    clearTimeout(timer);
    async function flush() {
      if (closed || !dirty.size) return;
      if (current) { timer = setTimeout(flush, 500); return; }
      const roots = getRoots(), refresh = new Set(dirty);
      dirty.clear();
      if (roots.some(r => r.enabled && refresh.has(r.path))) await scan(roots, { refresh }).catch(() => {});
    }
    timer = setTimeout(flush, /^\\\\/.test(root) ? 2200 : 850);
  }
  function forget(file) {
    cancel(false);
    engine.forget(file);
    const items = snapshot.items.filter(row => row.path !== file);
    if (items.length !== snapshot.items.length) apply({ ...snapshot, items });
  }
  function close() { closed = true; clearTimeout(timer); cancel(false); }
  return { scan, configure, openFolder, cancel, changed, close, forget, get current() { return current; },
    get loaded() { return loaded; }, get data() { return snapshot; } };
}

module.exports = { createCatalog };
