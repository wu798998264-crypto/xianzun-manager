'use strict';
const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('launcher', {
  pointer(phase, x, y) {
    if (['down','move','up','cancel'].includes(phase) && Number.isFinite(x) && Number.isFinite(y)) {
      ipcRenderer.send('launcher:pointer', phase, x, y);
    }
  },
  open() { ipcRenderer.send('launcher:pointer', 'open'); },
});
