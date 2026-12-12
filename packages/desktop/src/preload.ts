import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('grantboundDesktop', {
  platform: process.platform,
  openWorkspace: () => ipcRenderer.invoke('grantbound:open-workspace'),
});
