import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('grantboundDesktop', {
  platform: process.platform,
  openWorkspace: () => ipcRenderer.invoke('grantbound:open-workspace'),
  switchWorkspace: (workspaceDir: string) => ipcRenderer.invoke('grantbound:switch-workspace', workspaceDir),
  pickDirectory: (title?: string) => ipcRenderer.invoke('grantbound:pick-directory', title),
});
