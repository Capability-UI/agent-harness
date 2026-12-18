import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, session, shell, type MenuItemConstructorOptions } from 'electron';
import { loadUserConfig, type ApprovalMode } from '@grantbound/harness-engine';
import {
  HarnessSessionController,
  startHarnessServer,
  type HarnessHttpServer,
} from '@grantbound/harness-server';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Packaged macOS/Linux GUI apps inherit a minimal PATH (e.g. /usr/bin:/bin).
 * Hydrate user login shell PATH and common toolchain directories so local CLIs
 * (claude, codex, git, node, python3, uv, whisper-cli, parakeet-mlx) work reliably.
 */
function hydrateShellPath(): void {
  if (process.platform === 'win32') return;
  const home = homedir();
  const candidates: string[] = [];

  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  try {
    const out = execFileSync(shell, ['-ilc', 'printf "%s" "$PATH"'], {
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (out) {
      candidates.push(...out.split(delimiter));
    }
  } catch {
    // Fall back to common paths below if login shell probe fails
  }

  candidates.push(
    ...(process.env.PATH ?? '').split(delimiter),
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/sbin',
    join(home, '.local', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.cargo', 'bin'),
    join(home, '.bun', 'bin'),
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  );

  const seen = new Set<string>();
  const merged: string[] = [];
  for (const dir of candidates) {
    const trimmed = dir.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    merged.push(trimmed);
  }
  if (merged.length > 0) {
    process.env.PATH = merged.join(delimiter);
  }
}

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

let activeServer: HarnessHttpServer | undefined;
let activeAuthToken: string | undefined;
let currentWorkspace: string | undefined;
let mainWindow: BrowserWindow | undefined;
let unsubNotifications: (() => void) | undefined;

function isTrustedStudioUrl(candidateUrl: string | undefined): boolean {
  if (!candidateUrl || !activeServer) return false;
  try {
    return new URL(candidateUrl).origin === new URL(activeServer.url).origin;
  } catch {
    return false;
  }
}

function isSafeExternalUrl(candidateUrl: string): boolean {
  try {
    const parsed = new URL(candidateUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function attachApprovalNotifications(controller: HarnessSessionController): void {
  unsubNotifications?.();
  unsubNotifications = controller.subscribe(event => {
    if (event.type === 'approval_required' && mainWindow && !mainWindow.isFocused() && Notification.isSupported()) {
      const note = new Notification({
        title: 'Grantbound Approval Required',
        body: `${event.approval.capability.id} (${event.approval.preview.risk} risk)`,
      });
      note.on('click', () => {
        if (!mainWindow) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      });
      note.show();
    }
  });
}

async function ensureWorkspaceBackend(workspaceDir: string): Promise<string> {
  if (activeServer && activeAuthToken) {
    const ctrl = await activeServer.switchWorkspace(workspaceDir);
    currentWorkspace = ctrl.workspace.root;
    return `${activeServer.url}/?token=${activeAuthToken}`;
  }

  const userCfg = await loadUserConfig();
  const approvalMode: ApprovalMode = userCfg.approvalMode ?? 'ask';
  const authToken = randomBytes(32).toString('hex');
  const controller = await HarnessSessionController.create({
    workspaceDir,
    approvalMode,
    osSandbox: userCfg.osSandbox ?? 'auto',
  });
  attachApprovalNotifications(controller);

  const server = await startHarnessServer(controller, {
    host: '127.0.0.1',
    port: 0,
    authToken,
    staticDir: resolveGuiDir(),
    onWorkspaceSwitched: nextCtrl => {
      currentWorkspace = nextCtrl.workspace.root;
      attachApprovalNotifications(nextCtrl);
    },
  });

  activeServer = server;
  activeAuthToken = authToken;
  currentWorkspace = controller.workspace.root;
  return `${server.url}/?token=${authToken}`;
}

async function createMainWindow(initialWorkspace: string): Promise<void> {
  const launchUrl = await ensureWorkspaceBackend(initialWorkspace);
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

  // M2: Restrict webContents navigation strictly to the active local Studio server origin
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isTrustedStudioUrl(targetUrl)) {
      event.preventDefault();
      if (isSafeExternalUrl(targetUrl)) {
        void shell.openExternal(targetUrl);
      }
    }
  });

  // M2: Deny new Electron windows; open validated external http(s) links in the OS browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  await mainWindow.loadURL(launchUrl);
  mainWindow.on('closed', () => {
    mainWindow = undefined;
  });
}

ipcMain.handle('grantbound:pick-directory', async (event, title?: unknown) => {
  if (!mainWindow || !isTrustedStudioUrl(event.senderFrame?.url)) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: typeof title === 'string' && title.trim() ? title.trim() : 'Select Folder',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

ipcMain.handle('grantbound:open-workspace', async event => {
  if (!mainWindow || !isTrustedStudioUrl(event.senderFrame?.url)) return { canceled: true };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Workspace Directory',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  const target = result.filePaths[0];
  if (activeServer) {
    const ctrl = await activeServer.switchWorkspace(target);
    currentWorkspace = ctrl.workspace.root;
    return { canceled: false, workspace: ctrl.workspace.root };
  }
  const launchUrl = await ensureWorkspaceBackend(target);
  await mainWindow.loadURL(launchUrl);
  return { canceled: false, workspace: target };
});

ipcMain.handle('grantbound:switch-workspace', async (event, workspaceDir: unknown) => {
  if (!mainWindow || !isTrustedStudioUrl(event.senderFrame?.url)) {
    throw new Error('Unauthorized IPC origin');
  }
  if (typeof workspaceDir !== 'string' || !workspaceDir.trim()) {
    throw new Error('Workspace directory is required');
  }
  const target = resolve(workspaceDir);
  if (!existsSync(target)) {
    throw new Error(`Directory does not exist: ${target}`);
  }
  if (activeServer) {
    const ctrl = await activeServer.switchWorkspace(target);
    currentWorkspace = ctrl.workspace.root;
    return { workspace: ctrl.workspace.root };
  }
  const launchUrl = await ensureWorkspaceBackend(target);
  await mainWindow.loadURL(launchUrl);
  return { workspace: target };
});

function resolveInitialWorkspace(): string {
  if (process.env.GRANTBOUND_WORKSPACE) return process.env.GRANTBOUND_WORKSPACE;
  const cwd = process.cwd();
  const isUnusableRoot =
    !cwd
    || cwd === '/'
    || cwd === homedir()
    || cwd.startsWith('/Applications')
    || /^[A-Za-z]:\\(Windows|Program Files)/i.test(cwd);
  if (isUnusableRoot) {
    const defaultDir = join(homedir(), 'GrantboundWorkspace');
    mkdirSync(defaultDir, { recursive: true });
    return defaultDir;
  }
  return cwd;
}

function setupApplicationMenu(): void {
  const isMac = process.platform === 'darwin';
  const openFolderAction = async () => {
    if (!mainWindow) return;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Workspace Directory',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return;
    const target = result.filePaths[0];
    if (activeServer) {
      const ctrl = await activeServer.switchWorkspace(target);
      currentWorkspace = ctrl.workspace.root;
    } else {
      const launchUrl = await ensureWorkspaceBackend(target);
      await mainWindow.loadURL(launchUrl);
    }
  };

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            { role: 'about' as const },
            { type: 'separator' as const },
            { role: 'hide' as const },
            { role: 'hideOthers' as const },
            { role: 'unhide' as const },
            { type: 'separator' as const },
            { role: 'quit' as const },
          ],
        }]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Folder…',
          accelerator: 'CmdOrCtrl+O',
          click: () => { void openFolderAction(); },
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        ...(isMac ? [{ role: 'zoom' as const }] : []),
        { role: 'close' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(async () => {
  hydrateShellPath();
  setupApplicationMenu();
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL();
    callback(isTrustedStudioUrl(url) && permission === 'media');
  });
  const initialWorkspace = resolveInitialWorkspace();
  await createMainWindow(initialWorkspace);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow(currentWorkspace ?? initialWorkspace);
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

let isQuitting = false;
app.on('before-quit', event => {
  if (isQuitting) return;
  unsubNotifications?.();
  unsubNotifications = undefined;
  if (activeServer) {
    event.preventDefault();
    isQuitting = true;
    const srv = activeServer;
    activeServer = undefined;
    const ctrl = srv.getController();
    void srv
      .close()
      .catch(() => {})
      .finally(() => {
        try {
          ctrl.close();
        } catch {
          // ignore close errors during shutdown
        }
        app.exit(0);
      });
  }
});
