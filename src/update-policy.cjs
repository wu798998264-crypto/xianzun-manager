'use strict';

// Separate fetching the manifest, downloading the installer, presenting a
// reminder and installing. Installation always follows an explicit user action.
function createUpdatePolicy({ updates, cfg }) {
  // A dismissed release belongs to this run only. Ignore marks saved by
  // older versions and omit them from the next normal preferences write.
  delete cfg.remindLater;
  delete cfg.skippedUpdate;
  const seen = new Set();
  const skipped = new Set();
  function enabled() { return cfg.prefs.autoUpdate || cfg.prefs.updateReminder; }
  function mayNotify(s) {
    if (!cfg.prefs.updateReminder || skipped.has(s.version)) return false;
    return ['available','downloading','ready'].includes(s.status);
  }
  function claim(version, status) {
    const s = updates.getState();
    if (s.version !== version || s.status !== status || !mayNotify(s) || seen.has(version)) return false;
    seen.add(version);
    return true;
  }
  function markSeen(version, status) {
    const s = updates.getState();
    if (s.version === version && ['available','downloading','ready'].includes(status)) seen.add(version);
  }
  function release(version, status) {
    const s = updates.getState();
    if (s.version === version && !skipped.has(version)) seen.delete(version);
  }
  function dismiss(action, version) {
    const s = updates.getState();
    if (s.version !== version || !['available','ready'].includes(s.status)) return false;
    if (action !== 'skip' && action !== 'later') return false;
    seen.add(version);
    if (action === 'skip') {
      skipped.add(version);
      updates.dismiss();
    }
    return true;
  }
  async function check(manual = false) {
    if (!manual && !enabled()) return updates.getState();
    if (manual) skipped.clear();
    const s = await updates.check();
    // Preferences can change while the remote check is in flight.
    if (s.status === 'available' && skipped.has(s.version)) return updates.dismiss();
    if (s.status === 'available' && cfg.prefs.autoUpdate) return updates.download();
    return updates.getState();
  }
  function changed(pref) {
    if (!enabled()) return;
    const s = updates.getState();
    if (pref === 'autoUpdate' && cfg.prefs.autoUpdate && s.status === 'available' && !skipped.has(s.version)) return updates.download();
    if (s.status === 'idle' || s.status === 'error' || s.status === 'current') return check();
  }
  return { check, claim, dismiss, markSeen, changed, release };
}
module.exports = { createUpdatePolicy };
