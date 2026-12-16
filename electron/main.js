const { app, BrowserWindow, Menu, ipcMain, dialog, safeStorage, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const childProcess = require('child_process');
const net = require('net');

const { autoUpdater } = require('electron-updater');

const isDev = process.env.NODE_ENV === 'development';

let mainWindow;
let serverProcess = null;
let serverPort = 3001;

// ── Find a free port ─────────────────────────────────────────────────────────
function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

// ── Start the Express server as a child process ──────────────────────────────
function findServerEntry() {
  // In production, server/ is placed at resources/server/ via extraResources.
  // This is a real filesystem path, so require() and node_modules both work.
  // In dev mode, server is at electron/server/ (copied by copy-deps.ps1).
  const candidates = [
    // Production: extraResources puts it at resources/server/
    path.join(process.resourcesPath, 'server', 'dist', 'server', 'src', 'index.js'),
    // Dev mode: __dirname = electron/, server is at ./server/
    path.join(__dirname, 'server', 'dist', 'server', 'src', 'index.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    'Server entry point not found. Looked in:\n' +
      candidates.map((c) => '  ' + c).join('\n')
  );
}

async function startServer() {
  if (isDev) {
    // In dev mode, assume server is already running externally
    serverPort = 3001;
    return;
  }

  // Use fixed port for production so client (built with hardcoded 3001) can connect
  serverPort = 3001;

  // Set DB path to user data directory for production isolation
  const userDataPath = app.getPath('userData');
  const dbDir = path.join(userDataPath, 'database');
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  // Set environment before requiring the server module
  process.env.PORT = String(serverPort);
  process.env.BUDGET_DB_PATH = path.join(dbDir, 'budget.db');
  process.env.NODE_ENV = 'production';

  // Prevent process.exit from killing the Electron app on server error
  const originalExit = process.exit;
  process.exit = (code) => {
    console.error(`[Server] Server tried to exit with code ${code}, intercepted.`);
    throw new Error(`Server startup failed (exit code ${code})`);
  };

  try {
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        // Resolve the compiled server entry point
        const serverEntry = findServerEntry();
        const serverModule = require(serverEntry);
        const startFn = serverModule?.startServer || serverModule?.default;
        if (typeof startFn === 'function') {
          await startFn();
        } else {
          // Fallback: the module auto-started (old behavior)
          console.log('[Server] Module auto-started');
        }
        break; // success
      } catch (err) {
        lastErr = err;
        const isAddrInUse = err?.message?.includes('EADDRINUSE') || err?.code === 'EADDRINUSE';
        if (isAddrInUse && attempt < 3) {
          console.log(`[Server] Port ${serverPort} in use (old process still dying), retrying in 3s... (attempt ${attempt}/3)`);
          // On first retry, try to kill any process holding the port (Windows)
          if (attempt === 1 && process.platform === 'win32') {
            try {
              const { execSync } = require('child_process');
              // Find PID using port 3001 and kill it
              const netstat = execSync(`netstat -ano | findstr :${serverPort}`, { encoding: 'utf8', windowsHide: true });
              const lines = netstat.split('\n').filter(l => l.includes('LISTENING'));
              for (const line of lines) {
                const parts = line.trim().split(/\s+/);
                const pid = parts[parts.length - 1];
                if (pid && !isNaN(parseInt(pid))) {
                  console.log(`[Server] Killing old process holding port ${serverPort}: PID ${pid}`);
                  try { execSync(`taskkill /F /PID ${pid}`, { windowsHide: true }); } catch {}
                }
              }
            } catch (e) {
              // No process found or taskkill failed — continue to wait
            }
          }
          // Clear require cache so next attempt gets a fresh Express app instance
          const serverEntry = findServerEntry();
          delete require.cache[require.resolve(serverEntry)];
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }
        throw err;
      }
    }
  } finally {
    process.exit = originalExit;
  }

  // Wait for server to be ready (health check)
  await waitForServer(serverPort, 10000);
}

function waitForServer(port, timeout) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = net.createConnection({ port, host: '127.0.0.1' }, () => {
        req.destroy();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - start > timeout) {
          reject(new Error('Server start timeout'));
        } else {
          setTimeout(check, 200);
        }
      });
    };
    check();
  });
}

// ── Stop the server ──────────────────────────────────────────────────────────
function stopServer() {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
  // In inline mode, call the server's exported stopServer to close HTTP connections
  try {
    const serverEntry = findServerEntry();
    const serverModule = require(serverEntry);
    if (typeof serverModule?.stopServer === 'function') {
      serverModule.stopServer();
    }
  } catch (e) {
    // Ignore errors during shutdown
  }
}

// ── Create the main window ───────────────────────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      enableRemoteModule: false,
      preload: path.join(__dirname, 'preload.js'),
    },
    icon: path.join(__dirname, 'assets', 'icon.png'),
    show: false,
  });

  // Content Security Policy for production
  mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' http://127.0.0.1:${serverPort} http://localhost:${serverPort} https://graph.microsoft.com https://login.microsoftonline.com https://*.1drv.com https://*.sharepoint.com https://*.sharepoint-df.com https://*.microsoftpersonalcontent.com; img-src 'self' data:;`
        ],
      },
    });
  });

  // Load the app
  if (isDev) {
    mainWindow.loadURL('http://localhost:3000');
    mainWindow.webContents.openDevTools();
  } else {
    const indexPath = path.join(__dirname, 'client', 'dist', 'index.html');
    if (!fs.existsSync(indexPath)) {
      dialog.showErrorBox('Startup Error', 'App files not found at: ' + indexPath);
      app.quit();
      return;
    }
    mainWindow.loadFile(indexPath);
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    dialog.showErrorBox('Load Error', `Failed to load app: ${errorDescription} (${errorCode})`);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Create menu
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Quit',
          accelerator: process.platform === 'darwin' ? 'Cmd+Q' : 'Ctrl+Q',
          click: () => {
            app.quit();
          },
        },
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
      label: 'Help',
      submenu: [
        {
          label: 'Check for Updates',
          click: () => {
            if (isCheckingForUpdate) {
              dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: 'Checking for Updates',
                message: 'An update check is already in progress.',
                buttons: ['OK'],
              }).catch(() => {});
              return;
            }
            console.log('[Updater] Manual check triggered from menu');
            isCheckingForUpdate = true;
            manualUpdateCheck = true;
            // checkForUpdates respects autoDownload=true and will start the download
            // automatically when an update is available.
            autoUpdater.checkForUpdates().catch((err) => {
              isCheckingForUpdate = false;
              const is404 = err.statusCode === 404 || err.message?.includes('404') || err.message?.includes('latest.yml');
              if (is404) {
                console.log('[Updater] No desktop update channel configured (latest.yml not found). Skipping update check.');
                dialog.showMessageBox(mainWindow, {
                  type: 'info',
                  title: 'No Updates Available',
                  message: 'Your app is up to date.',
                  detail: 'Desktop auto-update is not configured for this release channel.',
                  buttons: ['OK'],
                }).catch(() => {});
              } else {
                console.error('[Updater] Manual check failed:', err.message);
                dialog.showMessageBox(mainWindow, {
                  type: 'warning',
                  title: 'Update Check Failed',
                  message: 'Could not check for updates.',
                  detail: err.message,
                  buttons: ['OK'],
                }).catch(() => {});
              }
            });
          },
        },
        { type: 'separator' },
        {
          label: `Version ${app.getVersion()}`,
          enabled: false,
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

// ── IPC Handlers ─────────────────────────────────────────────────────────────

// Native Save dialog
ipcMain.handle('dialog:save', async (event, options) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: options?.title || 'Save File',
    defaultPath: options?.defaultPath || 'budget-backup',
    filters: options?.filters || [
      { name: 'Budget Backup', extensions: ['budgetbackup'] },
      { name: 'JSON', extensions: ['json'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  return result;
});

// Native Open dialog
ipcMain.handle('dialog:open', async (event, options) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: options?.title || 'Open File',
    filters: options?.filters || [
      { name: 'Budget Backup', extensions: ['budgetbackup', 'json'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });
  return result;
});

// Native Open Directory dialog
ipcMain.handle('dialog:open-directory', async (event, options) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: options?.title || 'Select Folder',
    properties: ['openDirectory'],
  });
  return result;
});

// File write
ipcMain.handle('fs:write', async (event, filePath, data) => {
  await fs.promises.writeFile(filePath, Buffer.from(data));
  return { success: true };
});

// File read
ipcMain.handle('fs:read', async (event, filePath) => {
  const buffer = await fs.promises.readFile(filePath);
  return buffer;
});

// App version
ipcMain.handle('app:version', () => {
  return app.getVersion();
});

// ── OS-protected secret store (Sync v2 device keystore) ──────────────────────
// Values are encrypted with Electron safeStorage (DPAPI on Windows) and kept in
// a JSON map under userData, so the renderer can read vault secrets without the
// UI lock being open.

const secureStorePath = () => path.join(app.getPath('userData'), 'secure-store.json');

async function readSecureStore() {
  try {
    return JSON.parse(await fs.promises.readFile(secureStorePath(), 'utf8'));
  } catch {
    return {};
  }
}

async function writeSecureStore(map) {
  const tmp = secureStorePath() + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify(map));
  await fs.promises.rename(tmp, secureStorePath());
}

ipcMain.handle('secure:set', async (event, key, value) => {
  if (typeof key !== 'string' || typeof value !== 'string') return false;
  if (!safeStorage.isEncryptionAvailable()) return false;
  const map = await readSecureStore();
  map[key] = safeStorage.encryptString(value).toString('base64');
  await writeSecureStore(map);
  return true;
});

ipcMain.handle('secure:get', async (event, key) => {
  if (typeof key !== 'string' || !safeStorage.isEncryptionAvailable()) return null;
  const map = await readSecureStore();
  const b64 = map[key];
  if (!b64) return null;
  try {
    return safeStorage.decryptString(Buffer.from(b64, 'base64'));
  } catch {
    return null;
  }
});

ipcMain.handle('secure:remove', async (event, key) => {
  if (typeof key !== 'string') return;
  const map = await readSecureStore();
  if (key in map) {
    delete map[key];
    await writeSecureStore(map);
  }
});

// ── OAuth loopback (desktop provider sign-in) ────────────────────────────────
// The renderer starts a listener on 127.0.0.1, opens the provider's consent page
// in the system browser, then awaits the redirect back to the loopback address.
let oauthServer = null;
let oauthResolve = null;

ipcMain.handle('oauth:listen', async () => {
  if (oauthServer) {
    try { oauthServer.close(); } catch { /* ignore */ }
    oauthServer = null;
  }
  oauthResolve = null;
  return await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = req.url || '';
      if (!reqPath.includes('code=') && !reqPath.includes('error=')) {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body style="font-family:sans-serif;text-align:center;padding:3em"><h2>Money Weather is connected</h2><p>You can close this tab and return to the app.</p></body></html>');
      const done = oauthResolve;
      oauthResolve = null;
      if (done) done(reqPath);
      oauthServer = null;
      setTimeout(() => server.close(), 50);
    });
    server.on('error', (err) => {
      oauthResolve = null;
      oauthServer = null;
      reject(err);
    });
    server.listen(0, '127.0.0.1', () => {
      oauthServer = server;
      resolve(server.address().port);
    });
  });
});

ipcMain.handle('oauth:wait', () => {
  return new Promise((resolve, reject) => {
    oauthResolve = resolve;
    setTimeout(() => {
      if (oauthResolve === resolve) {
        oauthResolve = null;
        if (oauthServer) {
          try { oauthServer.close(); } catch { /* ignore */ }
          oauthServer = null;
        }
        reject(new Error('Sign-in timed out — no response from the browser'));
      }
    }, 3 * 60 * 1000);
  });
});

ipcMain.handle('oauth:cancel', () => {
  oauthResolve = null;
  if (oauthServer) {
    try { oauthServer.close(); } catch { /* ignore */ }
    oauthServer = null;
  }
});

ipcMain.handle('shell:open-external', (event, url) => {
  if (typeof url === 'string' && (/^https:\/\//.test(url) || /^mailto:/.test(url))) {
    return shell.openExternal(url);
  }
});

// Write feedback attachments to a temp folder and open it in Explorer so the
// user can drag the files into the mailto: draft (mailto: can't attach files).
ipcMain.handle('feedback:stage-attachments', async (event, files) => {
  if (!Array.isArray(files)) return null;
  const folder = path.join(os.tmpdir(), `MoneyWeather-feedback-${Date.now()}`);
  fs.mkdirSync(folder, { recursive: true });
  for (const f of files) {
    if (!f || typeof f.name !== 'string' || typeof f.base64 !== 'string') continue;
    const safe = path.basename(f.name).replace(/[^\w.\- ]+/g, '_') || 'attachment';
    fs.writeFileSync(path.join(folder, safe), Buffer.from(f.base64, 'base64'));
  }
  await shell.openPath(folder);
  return folder;
});

// ── Auto-updater ─────────────────────────────────────────────────────────────
let pendingInstallOnQuit = false;
let isCheckingForUpdate = false;
let manualUpdateCheck = false;

function setupAutoUpdaterHandlers() {
  // Auto-download immediately when an update is found; install on quit
  autoUpdater.autoDownload = true;
  // autoInstallOnAppQuit MUST be false.  The default behavior runs the NSIS
  // installer silently, which suppresses the progress page and finish page.
  // We handle install-on-quit manually with quitAndInstall(false, true) so
  // the wizard UI (progress + finish with Run checkbox) remains visible.
  autoUpdater.autoInstallOnAppQuit = false;

  autoUpdater.on('update-available', (info) => {
    isCheckingForUpdate = false;
    manualUpdateCheck = false;
    console.log('[Updater] Update available:', info.version, '— downloading silently');
    // Show taskbar progress bar so user knows something is happening
    if (mainWindow) mainWindow.setProgressBar(2); // indeterminate
  });

  autoUpdater.on('update-not-available', () => {
    isCheckingForUpdate = false;
    console.log('[Updater] App is up to date.');
    // If the user explicitly clicked Help > Check for Updates, show a clear
    // dialog instead of appearing to do nothing.
    if (manualUpdateCheck && mainWindow) {
      manualUpdateCheck = false;
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: 'No Updates Available',
        message: 'Money Weather is up to date.',
        detail: `You are on the latest desktop version (${app.getVersion()}).`,
        buttons: ['OK'],
      }).catch(() => {});
    }
  });

  autoUpdater.on('error', (err) => {
    isCheckingForUpdate = false;
    console.error('[Updater] Error:', err.message);
    if (mainWindow) mainWindow.setProgressBar(-1);
  });

  autoUpdater.on('download-progress', (progress) => {
    const pct = Math.round(progress.percent);
    console.log(`[Updater] Download progress: ${pct}%`);
    if (mainWindow) {
      mainWindow.setProgressBar(progress.percent / 100);
      // Send progress to renderer so UI can show a visual indicator
      mainWindow.webContents.send('update-download-progress', {
        percent: pct,
        transferred: progress.transferred,
        total: progress.total,
      });
    }
  });

  autoUpdater.on('error', (err) => {
    console.error('[Updater] Error:', err.message);
    if (mainWindow) mainWindow.setProgressBar(-1);
  });

  const runUpdateCheck = () => {
    if (isCheckingForUpdate) return;
    isCheckingForUpdate = true;
    // checkForUpdates() is the standard electron-updater API. With
    // autoDownload=true (set above), it starts downloading automatically as
    // soon as an update is found.
    autoUpdater.checkForUpdates().catch((err) => {
      isCheckingForUpdate = false;
      const is404 = err.statusCode === 404 || err.message?.includes('404') || err.message?.includes('latest.yml');
      if (is404) {
        console.log('[Updater] No desktop update channel configured (latest.yml not found).');
      } else {
        console.log('[Updater] Check skipped (update server not reachable):', err.message);
      }
    });
  };

  // Check for updates shortly after launch
  setTimeout(runUpdateCheck, 3000);

  // Also re-check periodically while the app stays open. Without this, a
  // long-running session (app left open for days) would never notice a new
  // release until the user quit and relaunched or used "Check for Updates"
  // manually — the launch-time check above only fires once per session.
  const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours
  setInterval(runUpdateCheck, UPDATE_CHECK_INTERVAL_MS);
}

// ── App lifecycle ────────────────────────────────────────────────────────────
// autoInstallOnAppQuit is set in setupAutoUpdaterHandlers.
// When the user picks "Install on Next Launch", the update installs
// automatically when they close the app — no extra startup check needed.

const VERSION_FILE = path.join(app.getPath('userData'), 'last-version.json');
const OLD_MARKER_PATH = path.join(app.getPath('userData'), 'updating-to.json');

function writeCurrentVersion() {
  try {
    fs.writeFileSync(VERSION_FILE, JSON.stringify({ version: app.getVersion(), date: Date.now() }), 'utf8');
  } catch (e) {
    console.error('[Version] Failed to write version file:', e.message);
  }
}

function checkAndShowUpdateComplete() {
  try {
    // Clean up old marker file from previous versions
    if (fs.existsSync(OLD_MARKER_PATH)) {
      fs.unlinkSync(OLD_MARKER_PATH);
    }

    const currentVersion = app.getVersion();
    if (fs.existsSync(VERSION_FILE)) {
      const data = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8'));
      const lastVersion = data.version;

      // Only show dialog when version actually changed (successful update)
      if (lastVersion && lastVersion !== currentVersion) {
        dialog.showMessageBox(mainWindow, {
          type: 'info',
          title: 'Update Installed',
          message: `Money Weather has been updated to version ${currentVersion}.`,
          detail: `Previous version: ${lastVersion}`,
          buttons: ['OK'],
        }).catch(() => {});
      }
    }

    // Always record current version for next startup comparison
    writeCurrentVersion();
  } catch (e) {
    console.error('[Version] Failed to check version:', e.message);
    writeCurrentVersion();
  }
}

autoUpdater.on('update-downloaded', (info) => {
  console.log('[Updater] Update downloaded:', info.version);
  if (mainWindow) {
    mainWindow.setProgressBar(-1);
    mainWindow.webContents.send('update-downloaded');
  }

  // Ensure we have a valid window reference for dialog parent
  const dialogParent = mainWindow || BrowserWindow.getFocusedWindow() || undefined;

  // Notify user and offer to restart now or on next launch
  dialog.showMessageBox(dialogParent, {
    type: 'info',
    title: 'Update Ready to Install',
    message: `Money Weather ${info.version} has been downloaded.`,
    detail: 'Restart now to apply the update, or it will be installed when you close the app.',
    buttons: ['Restart Now', 'Install on Next Launch'],
    defaultId: 0,
  }).then(({ response }) => {
    if (response === 0) {
      // CRITICAL: isSilent MUST be false so the NSIS wizard shows the
      // progress page and the finish page with the checked "Run Money
      // Weather" checkbox.  Setting isSilent=true suppresses ALL UI.
      // isForceRunAfter=true ensures the app restarts after install.
      autoUpdater.quitAndInstall(false, true);
    } else {
      // "Install on Next Launch" — flag so we call quitAndInstall on next quit
      pendingInstallOnQuit = true;
      dialog.showMessageBox(dialogParent, {
        type: 'warning',
        title: 'Update Ready',
        message: 'The update will install when you close the app.',
        detail: 'Money Weather will restart automatically when the install completes.',
        buttons: ['OK'],
      }).catch(() => {});
    }
  });
});

app.whenReady().then(async () => {
  try {
    await startServer();
    createWindow();
    setupAutoUpdaterHandlers();
    // If we just finished an update, show the user a confirmation
    setTimeout(() => checkAndShowUpdateComplete(), 1500);
  } catch (err) {
    console.error('Failed to start server:', err);
    dialog.showErrorBox('Startup Error', err?.message || String(err));
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

app.on('before-quit', () => {
  if (pendingInstallOnQuit) {
    pendingInstallOnQuit = false;
    console.log('[Updater] Running installer on quit');
    // CRITICAL: isSilent=false — same reasoning as the Restart Now path.
    // The NSIS wizard must be visible so the finish page appears.
    autoUpdater.quitAndInstall(false, true);
    return;
  }
  stopServer();
});
