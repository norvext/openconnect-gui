const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('submitAdministratorPassword', (password, remember) => {
  ipcRenderer.send('sudo-password-entered', password, remember);
});
