'use strict';
const {contextBridge, ipcRenderer} = require('electron');

ipcRenderer.on('launcher:dock', (_event, top) => {
  document.documentElement.classList.toggle('docked', top === true);
  document.getElementById('launcher').title = top
    ? '单击打开至极管理器，左右拖动调整位置，向下拖离顶部'
    : '单击打开至极管理器，拖至屏幕顶部可吸附';
});

contextBridge.exposeInMainWorld('launcher', {
  pointer(phase, x, y) {
    if (['down','move','up','cancel','enter','leave'].includes(phase) && Number.isFinite(x) && Number.isFinite(y)) {
      ipcRenderer.send('launcher:pointer', phase, x, y);
    }
  },
  open() { ipcRenderer.send('launcher:pointer', 'open'); },
});
