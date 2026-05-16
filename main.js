const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, shell, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { TokenWatcher } = require('./watcher');

function loadSettings() {
  try {
    const userData = app.getPath('userData');
    const p = path.join(userData, 'settings.json');
    if (!fs.existsSync(p)) return {};
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch (e) {
    console.error('[main] settings load fail', e.message);
    return {};
  }
}

function saveSettings(patch) {
  try {
    const userData = app.getPath('userData');
    fs.mkdirSync(userData, { recursive: true });
    const p = path.join(userData, 'settings.json');
    const current = loadSettings();
    const next = { ...current, ...patch };
    fs.writeFileSync(p, JSON.stringify(next, null, 2));
    return next;
  } catch (e) {
    console.error('[main] settings save fail', e.message);
    return {};
  }
}

function fmt(n) {
  if (n >= 1000) return (n / 1000).toFixed(0) + 'k';
  return String(n);
}

function fireWarning(evt) {
  const toolName = evt.tool === 'claude' ? 'Claude Code' : 'Codex';
  const action = evt.suggest === 'clear' ? 'clear the conversation' : 'compact the conversation';
  const project = evt.cwd ? path.basename(evt.cwd) : 'unknown';
  const title = evt.level === 'critical'
    ? `${toolName} (${project}) — CRITICAL ${fmt(evt.contextTokens)} tokens`
    : `${toolName} (${project}) — ${fmt(evt.contextTokens)} tokens`;
  const body = `Consider running /${evt.suggest} to ${action}.`;
  try {
    if (Notification.isSupported()) {
      const n = new Notification({
        title,
        body,
        icon: loadIcon(64),
        urgency: evt.level === 'critical' ? 'critical' : 'normal',
        silent: false,
      });
      n.on('click', () => showWindow());
      n.show();
    }
    if (tray) {
      tray.displayBalloon({
        title,
        content: body,
        iconType: evt.level === 'critical' ? 'error' : 'warning',
      });
    }
  } catch (e) {
    console.error('[main] notify fail', e.message);
  }
}

let mainWindow = null;
let tray = null;
let watcher = null;
let lastSnapshot = null;

const ICON_ICO = path.join(__dirname, 'assets', 'icon.ico');
const ICON_PNG_BY_SIZE = {
  16:  path.join(__dirname, 'assets', 'icon_16.png'),
  24:  path.join(__dirname, 'assets', 'icon_24.png'),
  32:  path.join(__dirname, 'assets', 'icon_32.png'),
  48:  path.join(__dirname, 'assets', 'icon_48.png'),
  64:  path.join(__dirname, 'assets', 'icon_64.png'),
  128: path.join(__dirname, 'assets', 'icon_128.png'),
  256: path.join(__dirname, 'assets', 'icon_256.png'),
};

function loadIcon(size) {
  const png = ICON_PNG_BY_SIZE[size];
  if (png && fs.existsSync(png)) {
    const img = nativeImage.createFromPath(png);
    if (!img.isEmpty()) return img;
  }
  if (fs.existsSync(ICON_ICO)) {
    const img = nativeImage.createFromPath(ICON_ICO);
    if (!img.isEmpty()) return img.resize({ width: size, height: size });
  }
  // fallback: solid teal square so tray/window still has something
  const buf = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    buf[i * 4 + 0] = 0xCC; buf[i * 4 + 1] = 0x77;
    buf[i * 4 + 2] = 0x2D; buf[i * 4 + 3] = 0xFF;
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function createWindow(hidden) {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 640,
    minHeight: 480,
    title: 'Token Monitor',
    icon: loadIcon(256),
    backgroundColor: '#0d1117',
    show: !hidden,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.removeMenu();
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.on('close', (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      mainWindow.hide();
      mainWindow.setSkipTaskbar(true);
    }
  });
  mainWindow.on('show', () => mainWindow.setSkipTaskbar(false));

  mainWindow.webContents.on('did-finish-load', () => {
    if (lastSnapshot) mainWindow.webContents.send('snapshot', lastSnapshot);
  });
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.setSkipTaskbar(false);
  mainWindow.show();
  mainWindow.focus();
}

function buildTrayMenu() {
  const args = buildAutostartArgs();
  const li = app.getLoginItemSettings({ args });
  return Menu.buildFromTemplate([
    { label: 'Open Dashboard', click: showWindow },
    { type: 'separator' },
    {
      label: 'Start at login',
      type: 'checkbox',
      checked: li.openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked, args });
        tray.setContextMenu(buildTrayMenu());
      },
    },
    { type: 'separator' },
    { label: 'Quit', click: () => { app.isQuitting = true; app.quit(); } },
  ]);
}

function createTray() {
  tray = new Tray(loadIcon(16));
  tray.setToolTip('Token Monitor');
  tray.setContextMenu(buildTrayMenu());
  tray.on('click', () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) mainWindow.hide();
    else showWindow();
  });
}

function buildAutostartArgs() {
  // In dev mode (electron .) we must pass the app path so the binary knows what to launch.
  // In a packaged build, app.isPackaged === true and Electron handles its own path.
  const args = ['--hidden'];
  if (!app.isPackaged) {
    args.unshift(app.getAppPath());
  }
  return args;
}

function enforceAutostart() {
  // Re-assert every launch so a broken/stale registry entry self-heals.
  try {
    app.setLoginItemSettings({ openAtLogin: true, args: buildAutostartArgs() });
  } catch (e) {
    console.error('[main] enforceAutostart fail', e.message);
  }
}

// Required for Windows native toast notifications to display.
if (process.platform === 'win32') {
  app.setAppUserModelId('com.ashle.token-monitor');
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) showWindow();
  });

  app.whenReady().then(() => {
    enforceAutostart();
    const hidden = process.argv.includes('--hidden');
    createWindow(hidden);
    createTray();

    const userSettings = loadSettings();
    watcher = new TokenWatcher(userSettings);
    watcher.on('update', (snap) => {
      lastSnapshot = snap;
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
        mainWindow.webContents.send('snapshot', snap);
      }
    });
    watcher.on('warn', (evt) => {
      fireWarning(evt);
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
        mainWindow.webContents.send('warning', evt);
      }
    });
    watcher.start();
  });

  ipcMain.handle('get-snapshot', () => lastSnapshot || (watcher ? watcher.snapshot() : null));
  ipcMain.handle('get-autostart', () => {
    const args = buildAutostartArgs();
    return app.getLoginItemSettings({ args }).openAtLogin;
  });
  ipcMain.handle('set-autostart', (_e, on) => {
    const args = buildAutostartArgs();
    app.setLoginItemSettings({ openAtLogin: !!on, args });
    tray.setContextMenu(buildTrayMenu());
    return app.getLoginItemSettings({ args }).openAtLogin;
  });
  ipcMain.handle('open-external', (_e, url) => shell.openExternal(url));

  ipcMain.handle('get-settings', () => {
    const stored = loadSettings();
    return {
      warnEnabled: stored.warnEnabled !== false,
      warnAt: stored.warnAt ?? 150_000,
      criticalAt: stored.criticalAt ?? 180_000,
      activeOnlyMs: stored.activeOnlyMs ?? 10 * 60 * 1000,
      globalCooldownMs: stored.globalCooldownMs ?? 60_000,
    };
  });
  ipcMain.handle('set-settings', (_e, patch) => {
    const cleaned = {};
    if (typeof patch.warnEnabled === 'boolean') cleaned.warnEnabled = patch.warnEnabled;
    if (Number.isFinite(patch.warnAt)) cleaned.warnAt = Math.max(1000, Math.floor(patch.warnAt));
    if (Number.isFinite(patch.criticalAt)) cleaned.criticalAt = Math.max(1000, Math.floor(patch.criticalAt));
    if (Number.isFinite(patch.activeOnlyMs)) cleaned.activeOnlyMs = Math.max(0, Math.floor(patch.activeOnlyMs));
    if (Number.isFinite(patch.globalCooldownMs)) cleaned.globalCooldownMs = Math.max(0, Math.floor(patch.globalCooldownMs));
    const saved = saveSettings(cleaned);
    if (watcher) watcher.setConfig(cleaned);
    return saved;
  });
  ipcMain.handle('test-notification', () => {
    fireWarning({
      tool: 'claude',
      sessionId: 'test',
      level: 'warn',
      contextTokens: 150_000,
      threshold: 150_000,
      model: 'test',
      cwd: process.cwd(),
      at: Date.now(),
      suggest: 'compact',
    });
    return true;
  });

  app.on('window-all-closed', (e) => {
    if (process.platform !== 'darwin') {
      // keep running in tray; don't quit
    }
  });

  app.on('before-quit', () => {
    app.isQuitting = true;
    if (watcher) watcher.stop();
  });
}
