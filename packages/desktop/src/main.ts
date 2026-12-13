import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Notification, session } from 'electron';
import { loadUserConfig, type ApprovalMode } from '@grantbound/harness-engine';
import {
  HarnessSessionController,
  startHarnessServer,
  type HarnessHttpServer,
} from '@grantbound/harness-server';

const here = dirname(fileURLToPath(import.meta.url));

function resolveGuiDir(): string {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    ...(resourcesPath ? [join(resourcesPath, 'gui')] : []),
    resolve(here, '../../../gui/dist'),
    resolve(here, '../../gui/dist'),
  ];
  const found = candidates.find(dir => existsSync(join(dir, 'index.html')));
  if (!found) {
    throw new Error(`Grantbound Studio GUI bundle not found. Searched: ${candidates.join(', ')}`);
  }
  return found;
}

function resolveAppIconPath(): string | undefined {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    ...(resourcesPath ? [join(resourcesPath, 'icon.png')] : []),
    resolve(here, '../build/icon.png'),
    resolve(here, '../../build/icon.png'),
  ];
  return candidates.find(p => existsSync(p));
}

let activeController: HarnessSessionController | undefined;
let activeServer: HarnessHttpServer | undefined;
let mainWindow: BrowserWindow | undefined;

async function startWorkspaceBackend(workspaceDir: string): Promise<string> {
  if (activeServer) {
    await activeServer.close().catch(() => {});
    activeServer = undefined;
  }
  if (activeController) {
    activeController.close();
    activeController = undefined;
  }

  const userCfg = await loadUserConfig();
  const approvalMode: ApprovalMode = userCfg.approvalMode ?? 'ask';
  const authToken = randomBytes(32).toString('hex');
  const controller = await HarnessSessionController.create({
    workspaceDir,
    approvalMode,
    osSandbox: userCfg.osSandbox ?? 'off',
  });

  // Native OS notification when Grantbound pauses on human approval while window is unfocused
  controller.subscribe(event => {
    if (event.type === 'approval_required' && mainWindow && !mainWindow.isFocused() && Notification.isSupported()) {
      const note = new Notification({
        title: 'Grantbound Approval Required',
        body: `${event.approval.capability.id} (${event.approval.preview.risk} risk)`,
      });
      note.on('click', () => mainWindow?.focus());
      note.show();
    }
  });

  const server = await startHarnessServer(controller, {
    host: '127.0.0.1',
    port: 0,
    authToken,
    staticDir: resolveGuiDir(),
  });

  activeController = controller;
  activeServer = server;
  return `${server.url}/?token=${authToken}`;
}

async function createMainWindow(initialWorkspace: string): Promise<void> {
  const launchUrl = await startWorkspaceBackend(initialWorkspace);
  const iconPath = resolveAppIconPath();
  if (iconPath && process.platform === 'darwin') {
    try {
      app.dock?.setIcon(iconPath);
    } catch {
      // ignore if dock icon cannot be overridden
    }
  }
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    title: 'Grantbound Studio',
    icon: iconPath,
    backgroundColor: '#171513',
    webPreferences: {
      preload: resolve(here, './preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  await mainWindow.loadURL(launchUrl);
  mainWindow.on('closed', () => {
    mainWindow = undefined;
  });
}

ipcMain.handle('grantbound:open-workspace', async () => {
  if (!mainWindow) return;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Workspace Directory',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return;
  const launchUrl = await startWorkspaceBackend(result.filePaths[0]);
  await mainWindow.loadURL(launchUrl);
});

ipcMain.handle('grantbound:switch-workspace', async (_event, workspaceDir: unknown) => {
  if (!mainWindow || typeof workspaceDir !== 'string' || !workspaceDir.trim()) return;
  const target = resolve(workspaceDir);
  if (!existsSync(target)) return;
  const launchUrl = await startWorkspaceBackend(target);
  await mainWindow.loadURL(launchUrl);
});

function resolveInitialWorkspace(): string {
  if (process.env.GRANTBOUND_WORKSPACE) return process.env.GRANTBOUND_WORKSPACE;
  const cwd = process.cwd();
  const isUnusableRoot =
    !cwd
    || cwd === '/'
    || cwd.startsWith('/Applications')
    || /^[A-Za-z]:\\(Windows|Program Files)/i.test(cwd);
  return isUnusableRoot ? homedir() : cwd;
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL();
    const isLocalStudio = /^http:\/\/127\.0\.0\.1:\d+\//.test(url);
    callback(isLocalStudio && (permission === 'media' || permission === 'audioCapture'));
  });
  const initialWorkspace = resolveInitialWorkspace();
  await createMainWindow(initialWorkspace);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow(initialWorkspace);
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (activeServer) void activeServer.close().catch(() => {});
  if (activeController) activeController.close();
});
