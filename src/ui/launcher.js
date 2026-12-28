'use strict';
const button = document.getElementById('launcher');
let pointer = null;
button.addEventListener('pointerenter', () => window.launcher.pointer('enter', 0, 0));
button.addEventListener('pointerleave', () => window.launcher.pointer('leave', 0, 0));
function cancel() {
  if (!pointer) return;
  pointer = null;
  button.classList.remove('dragging');
  window.launcher.pointer('cancel', 0, 0);
}
button.addEventListener('pointerdown', event => {
  if (event.button !== 0 || pointer) return;
  event.preventDefault();
  button.setPointerCapture(event.pointerId);
  pointer = {id:event.pointerId, x:event.screenX, y:event.screenY};
  window.launcher.pointer('down', event.screenX, event.screenY);
});
button.addEventListener('pointermove', event => {
  if (event.pointerId !== pointer?.id) return;
  if (!(event.buttons & 1)) return cancel();
  if (Math.hypot(event.screenX - pointer.x, event.screenY - pointer.y) >= 5) {
    button.classList.add('dragging');
  }
  window.launcher.pointer('move', event.screenX, event.screenY);
});
button.addEventListener('pointerup', event => {
  if (event.pointerId !== pointer?.id) return;
  pointer = null;
  button.classList.remove('dragging');
  window.launcher.pointer('up', event.screenX, event.screenY);
});
for (const name of ['pointercancel', 'lostpointercapture']) {
  button.addEventListener(name, event => { if (event.pointerId === pointer?.id) cancel(); });
}
document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); });
// Pointer clicks are resolved in the main process so a drag never becomes a click.
button.addEventListener('click', event => {
  if (event.detail === 0 && !pointer) window.launcher.open();
});
