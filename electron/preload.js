const { contextBridge, ipcRenderer } = require('electron');

// Expose safe IPC channels to the renderer process
contextBridge.exposeInMainWorld('electronAPI', {
  // Listen for menu-triggered export/import events
  onExportData: (callback) => ipcRenderer.on('export-data', callback),
  onImportData: (callback) => ipcRenderer.on('import-data', callback),

  // Native file dialogs
  showSaveDialog: (options) => ipcRenderer.invoke('dialog:save', options),
  showOpenDialog: (options) => ipcRenderer.invoke('dialog:open', options),
  showOpenDirectoryDialog: (options) => ipcRenderer.invoke('dialog:open-directory', options),

  // File I/O (for Electron-native save/load of backup files)
  writeFile: (filePath, data) => ipcRenderer.invoke('fs:write', filePath, data),
  readFile: (filePath) => ipcRenderer.invoke('fs:read', filePath),

  // App info
  getAppVersion: () => ipcRenderer.invoke('app:version'),
  getPlatform: () => process.platform,

  // OS-protected secret store (Sync v2 device keystore)
  secureSet: (key, value) => ipcRenderer.invoke('secure:set', key, value),
  secureGet: (key) => ipcRenderer.invoke('secure:get', key),
  secureRemove: (key) => ipcRenderer.invoke('secure:remove', key),

  // OAuth loopback sign-in + system browser (cloud providers on desktop)
  oauthListen: () => ipcRenderer.invoke('oauth:listen'),
  oauthWait: () => ipcRenderer.invoke('oauth:wait'),
  oauthCancel: () => ipcRenderer.invoke('oauth:cancel'),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),

  // Feedback: stage attachments in a temp folder (opens it in Explorer)
  stageFeedbackAttachments: (files) => ipcRenderer.invoke('feedback:stage-attachments', files),

  // Auto-updater events
  onUpdateDownloadProgress: (callback) => ipcRenderer.on('update-download-progress', callback),
  onUpdateDownloaded: (callback) => ipcRenderer.on('update-downloaded', callback),
});
