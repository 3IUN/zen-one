'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('zoSettings', {
  get: () => ipcRenderer.invoke('settings-get'),
  save: (s) => ipcRenderer.invoke('settings-save', s),
  test: (u) => ipcRenderer.invoke('settings-test', u),
  close: () => ipcRenderer.send('settings-close'),
});
