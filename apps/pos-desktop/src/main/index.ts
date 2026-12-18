import { app, BrowserWindow, Menu, dialog, safeStorage } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getMeta } from './db/migrations.js';
import { openDatabase, type DB } from './db/database.js';
import { buildHandlers, registerIpc } from './ipc.js';
import { SyncEngine } from './services/sync-engine.js';

const APP_VERSION = app.getVersion();
const isDev = !app.isPackaged;

let mainWindow: BrowserWindow | null = null;
let db: DB | null = null;
let engine: SyncEngine | null = null;
let autoSyncTimer: NodeJS.Timeout | null = null;
let debounceTimer: NodeJS.Timeout | null = null;

if (process.env.POS_DATA_DIR) {
  app.setPath('userData', path.resolve(process.env.POS_DATA_DIR));
}

function loadOrCreateDbKey(userDataDir: string): { key: string; osProtected: boolean } {
  if (process.env.POS_DB_KEY) {
    return { key: process.env.POS_DB_KEY, osProtected: false };
  }
  const keyPath = path.join(userDataDir, 'pos-db.key');
  if (existsSync(keyPath)) {
    const raw = readFileSync(keyPath, 'utf8').trim();
    if (raw.startsWith('safe:')) {
      const buf = Buffer.from(raw.slice(5), 'base64');
      return { key: safeStorage.decryptString(buf), osProtected: true };
    }
    if (raw.startsWith('plain:')) {
      return { key: raw.slice(6), osProtected: false };
    }
    return { key: raw, osProtected: false };
  }
  const key = randomBytes(32).toString('hex');
  const canSafe = safeStorage.isEncryptionAvailable();
  const content = canSafe ? `safe:${safeStorage.encryptString(key).toString('base64')}` : `plain:${key}`;
  writeFileSync(keyPath, content, { mode: 0o600 });
  return { key, osProtected: canSafe };
}

function emitEvent(event: { type: string; data?: unknown }): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pos:sync-event', event);
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    backgroundColor: '#f4f1ea',
    title: 'نقطة البيع',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    if (devUrl && url.startsWith(devUrl)) return;
    if (url.startsWith('file://')) return;
    event.preventDefault();
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
  return win;
}

function scheduleSync(): void {
  if (!db || !engine) return;
  if (!getMeta(db, 'device_token')) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    if (!engine || engine.runtime.running) return;
    void engine.runOnce().catch(() => undefined);
  }, 1500);
}

app.whenReady().then(() => {
  app.setAppUserModelId('com.retailerp.pos');
  Menu.setApplicationMenu(null);

  const userDataDir = app.getPath('userData');
  mkdirSync(userDataDir, { recursive: true });
  const dbPath = path.join(userDataDir, 'pos.db');
  let keyInfo: { key: string; osProtected: boolean };
  try {
    keyInfo = loadOrCreateDbKey(userDataDir);
  } catch (error) {
    dialog.showErrorBox(
      'خطأ في مفتاح التشفير',
      `تعذر قراءة أو إنشاء مفتاح تشفير قاعدة البيانات المحلية. ${error instanceof Error ? error.message : ''}`,
    );
    app.quit();
    return;
  }

  let database: DB;
  try {
    database = openDatabase(dbPath, { key: keyInfo.key });
    database.prepare('SELECT count(*) AS c FROM sqlite_master').get();
  } catch (error) {
    dialog.showErrorBox(
      'خطأ في فتح قاعدة البيانات',
      `تعذر فتح قاعدة بيانات نقطة البيع المشفرة. قد تكون النسخة تالفة أو المفتاح غير مطابق. ${error instanceof Error ? error.message : ''}`,
    );
    app.quit();
    return;
  }
  db = database;

  const syncEngine = new SyncEngine({
    db: database,
    appVersion: APP_VERSION,
    baseUrl: () => getMeta(database, 'base_url'),
    token: () => getMeta(database, 'device_token'),
    onChange: emitEvent,
  });
  engine = syncEngine;

  const handlers = buildHandlers({
    db: database,
    dbPath,
    encryptedKeyStorage: keyInfo.osProtected,
    appVersion: APP_VERSION,
    platform: process.platform,
    backupDir: path.join(userDataDir, 'backups'),
    engine: syncEngine,
    getWindow: () => mainWindow,
    scheduleSync,
    emitEvent,
  });
  registerIpc(handlers);

  mainWindow = createWindow();

  // مزامنة تلقائية دورية عند توفر التسجيل
  autoSyncTimer = setInterval(() => {
    if (!db || !engine) return;
    if (!getMeta(db, 'device_token')) return;
    if (engine.runtime.running) return;
    if (getMeta(db, 'sync_blocked_reason')) return;
    void engine.runOnce().catch(() => undefined);
  }, 30000);

  mainWindow.webContents.once('did-finish-load', () => {
    if (getMeta(database, 'device_token')) {
      setTimeout(() => {
        void syncEngine.runOnce().catch(() => undefined);
      }, 800);
    }
    emitEvent({ type: 'sync-status' });
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow();
    }
  });
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (autoSyncTimer) clearInterval(autoSyncTimer);
  if (debounceTimer) clearTimeout(debounceTimer);
  autoSyncTimer = null;
  debounceTimer = null;
  if (db) {
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
      db.close();
    } catch {
      // تجاهل أخطاء الإغلاق
    }
    db = null;
  }
});
