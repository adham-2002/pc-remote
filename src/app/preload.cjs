const { contextBridge, ipcRenderer } = require('electron');

const METHODS = [
  'getState', 'setOn', 'getKeyMasked', 'copyKey', 'newKey', 'copyMcp', 'copyInstructions', 'checkSetup',
  'getActivity', 'listJobs', 'stopJob', 'openClaudeWindow', 'listConfirmations', 'allow', 'deny',
  'getSettings', 'setSettings', 'showConfirmations',
];

const api = Object.fromEntries(
  METHODS.map((name) => [name, (...args) => ipcRenderer.invoke(`pc:${name}`, ...args)]),
);
api.onUpdate = (listener) => {
  ipcRenderer.on('pc:update', () => listener());
};

contextBridge.exposeInMainWorld('pcRemote', api);
