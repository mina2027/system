import { BrowserWindow, ipcMain } from 'electron';
import type { DB } from './db/database.js';
import { getMetaInt } from './db/migrations.js';
import type {
  AppInfo,
  CashMovementInput,
  CheckoutInput,
  ClosingShiftInput,
  EnrollmentInput,
  OpeningShiftInput,
  PosConfig,
  PosMethod,
  PrinterInfoView,
  ReturnInput,
} from '../shared/types.js';
import { listCashiers, loginCashier, logoutCashier, getCurrentSession } from './core/auth.js';
import { getConfig, getDeviceInfo, saveConfig } from './core/bootstrap.js';
import { findVariantByBarcode, getCatalogCounts, searchCatalog } from './core/catalog.js';
import { checkout, getSaleDetail, getSaleReceipt, listSales } from './core/checkout.js';
import { listConflicts } from './core/conflicts.js';
import { createCustomerOffline, searchCustomers, type CreateCustomerInput } from './core/customers.js';
import { PosError, toPosError } from './core/errors.js';
import { listGrants } from './core/grants.js';
import { listOutboxViews } from './core/outbox.js';
import { renderReceiptHtml } from './core/receipts.js';
import { dailyReport, hourlySales, topProducts } from './core/reports.js';
import { createReturn, listReturns } from './core/returns.js';
import {
  addCashMovement,
  closeShift,
  getOpenShift,
  listCashMovements,
  listShiftHistory,
  openShift,
  requireOpenShift,
} from './core/shifts.js';
import { createBackup, listBackups } from './services/backup.js';
import { enrollDevice, getEnrollmentStatus, setBaseUrl } from './services/enrollment.js';
import { readSyncStatus, type SyncEngine } from './services/sync-engine.js';

export interface HandlerDeps {
  db: DB;
  dbPath: string;
  encryptedKeyStorage: boolean;
  appVersion: string;
  platform: string;
  backupDir: string;
  engine: SyncEngine;
  getWindow: () => BrowserWindow | null;
  scheduleSync: () => void;
  emitEvent: (event: { type: string; data?: unknown }) => void;
}

export type HandlerMap = Record<PosMethod, (payload: any) => Promise<unknown> | unknown>;

function asRecord(payload: unknown): Record<string, any> {
  return payload && typeof payload === 'object' ? (payload as Record<string, any>) : {};
}

async function printHtml(html: string, parent: BrowserWindow | null): Promise<{ printed: boolean; reason?: string }> {
  return new Promise((resolve) => {
    const printWin = new BrowserWindow({
      show: false,
      parent: parent ?? undefined,
      width: 420,
      height: 760,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const cleanup = () => {
      if (!printWin.isDestroyed()) printWin.destroy();
    };
    printWin.webContents.once('did-finish-load', () => {
      printWin.webContents.print({ silent: false, printBackground: true }, (success, failureReason) => {
        resolve({ printed: success, reason: success ? undefined : failureReason || 'تم إلغاء الطباعة' });
        setTimeout(cleanup, 300);
      });
    });
    printWin.webContents.once('did-fail-load', () => {
      resolve({ printed: false, reason: 'تعذر تحضير الإيصال للطباعة' });
      cleanup();
    });
    printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {
      resolve({ printed: false, reason: 'تعذر تحميل الإيصال للطباعة' });
      cleanup();
    });
  });
}

export function buildHandlers(deps: HandlerDeps): HandlerMap {
  const { db, engine } = deps;
  return {
    'system.info': (): AppInfo => ({
      appVersion: deps.appVersion,
      electronVersion: process.versions.electron ?? null,
      platform: deps.platform,
      databasePath: deps.dbPath,
      encrypted: deps.encryptedKeyStorage,
    }),

    'enrollment.status': () => getEnrollmentStatus(db),
    'enrollment.enroll': async (payload) => {
      const input = asRecord(payload) as EnrollmentInput;
      const result = await enrollDevice(db, input, {
        appVersion: deps.appVersion,
        platform: deps.platform,
        engine,
      });
      deps.emitEvent({ type: 'enrolled', data: result.device });
      return result;
    },
    'enrollment.setBaseUrl': (payload) => {
      const baseUrl = setBaseUrl(db, String(asRecord(payload).baseUrl ?? ''));
      return { baseUrl };
    },

    'auth.cashiers': () => listCashiers(db),
    'auth.login': (payload) => {
      const { username, pin } = asRecord(payload);
      return loginCashier(db, String(username ?? ''), String(pin ?? ''));
    },
    'auth.logout': () => {
      logoutCashier(db);
      return { ok: true };
    },
    'auth.current': () => getCurrentSession(db),

    'catalog.search': (payload) => {
      const { query, onlyAvailable, limit } = asRecord(payload);
      return searchCatalog(db, String(query ?? ''), {
        onlyAvailable: Boolean(onlyAvailable),
        limit: typeof limit === 'number' ? limit : undefined,
      });
    },
    'catalog.byBarcode': (payload) => findVariantByBarcode(db, String(asRecord(payload).barcode ?? '')),

    'customers.search': (payload) => {
      const { query, limit } = asRecord(payload);
      return searchCustomers(db, String(query ?? ''), typeof limit === 'number' ? limit : undefined);
    },
    'customers.create': (payload) => {
      const result = createCustomerOffline(db, asRecord(payload) as unknown as CreateCustomerInput);
      deps.scheduleSync();
      return result;
    },

    'shifts.current': () => getOpenShift(db),
    'shifts.open': (payload) => {
      const session = getCurrentSession(db);
      if (!session) throw new PosError('NOT_AUTHENTICATED', 'يرجى تسجيل الدخول أولاً');
      const result = openShift(
        db,
        { id: session.cashier.id, username: session.cashier.username, fullName: session.cashier.fullName },
        asRecord(payload) as OpeningShiftInput,
      );
      deps.scheduleSync();
      return result;
    },
    'shifts.close': (payload) => {
      const result = closeShift(db, asRecord(payload) as ClosingShiftInput);
      deps.scheduleSync();
      return result;
    },
    'shifts.movements': (payload) => {
      const { shiftId } = asRecord(payload);
      const id = typeof shiftId === 'string' && shiftId ? shiftId : requireOpenShift(db).id;
      return listCashMovements(db, id);
    },
    'shifts.addMovement': (payload) => {
      const result = addCashMovement(db, asRecord(payload) as CashMovementInput);
      deps.scheduleSync();
      return result;
    },
    'shifts.history': (payload) => {
      const { limit } = asRecord(payload);
      return listShiftHistory(db, typeof limit === 'number' ? limit : 50);
    },

    'sales.checkout': (payload) => {
      const result = checkout(db, asRecord(payload) as CheckoutInput);
      deps.scheduleSync();
      return result;
    },
    'sales.list': (payload) => {
      const { from, to, limit, shiftId, query } = asRecord(payload);
      return listSales(db, {
        from: typeof from === 'string' ? from : undefined,
        to: typeof to === 'string' ? to : undefined,
        limit: typeof limit === 'number' ? limit : undefined,
        shiftId: typeof shiftId === 'string' ? shiftId : undefined,
        query: typeof query === 'string' ? query : undefined,
      });
    },
    'sales.get': (payload) => getSaleDetail(db, String(asRecord(payload).id ?? '')),
    'sales.receipt': (payload) => {
      const { id, copyLabel } = asRecord(payload);
      return getSaleReceipt(db, String(id ?? ''), typeof copyLabel === 'string' ? copyLabel : undefined);
    },
    'sales.print': async (payload) => {
      const { id, copyLabel } = asRecord(payload);
      const receipt = getSaleReceipt(db, String(id ?? ''), typeof copyLabel === 'string' ? copyLabel : undefined);
      const html = renderReceiptHtml(receipt);
      return printHtml(html, deps.getWindow());
    },

    'returns.create': (payload) => {
      const result = createReturn(db, asRecord(payload) as ReturnInput);
      deps.scheduleSync();
      return result;
    },
    'returns.list': (payload) => {
      const { from, to, limit, saleId } = asRecord(payload);
      return listReturns(db, {
        from: typeof from === 'string' ? from : undefined,
        to: typeof to === 'string' ? to : undefined,
        limit: typeof limit === 'number' ? limit : undefined,
        saleId: typeof saleId === 'string' ? saleId : undefined,
      });
    },

    'grants.list': () => listGrants(db),

    'sync.status': () => readSyncStatus(db, engine.runtime),
    'sync.run': async () => {
      const result = await engine.runOnce();
      return {
        result,
        status: readSyncStatus(db, engine.runtime),
      };
    },
    'sync.conflicts': (payload) => listConflicts(db, typeof asRecord(payload).limit === 'number' ? asRecord(payload).limit : 100),
    'sync.outbox': (payload) => listOutboxViews(db, typeof asRecord(payload).limit === 'number' ? asRecord(payload).limit : 100),

    'reports.daily': (payload) => {
      const { from, to } = asRecord(payload);
      return dailyReport(db, typeof from === 'string' ? from : undefined, typeof to === 'string' ? to : undefined);
    },
    'reports.hourly': (payload) => {
      const { from, to } = asRecord(payload);
      return hourlySales(db, typeof from === 'string' ? from : undefined, typeof to === 'string' ? to : undefined);
    },
    'reports.topProducts': (payload) => {
      const { from, to, limit } = asRecord(payload);
      return topProducts(
        db,
        typeof from === 'string' ? from : undefined,
        typeof to === 'string' ? to : undefined,
        typeof limit === 'number' ? limit : 10,
      );
    },

    'settings.get': () => ({
      config: getConfig(db),
      device: getDeviceInfo(db),
      baseUrl: getEnrollmentStatus(db).baseUrl,
      catalogVersion: getMetaInt(db, 'catalog_version', 0),
      contractVersion: getMetaInt(db, 'contract_version', 1),
      schemaVersion: getMetaInt(db, 'schema_version', 1),
      counts: getCatalogCounts(db),
      enrollment: getEnrollmentStatus(db),
    }),
    'settings.save': (payload) => {
      const patch = asRecord(payload) as Partial<PosConfig>;
      // الحقول المركزية (الضريبة، العملة، حد الخصم) تبقى خاضعة للخادم؛ المحلي عرض فقط
      const allowed: Partial<PosConfig> = {};
      for (const key of ['companyName', 'taxNumber', 'phone', 'address', 'receiptFooter'] as const) {
        if (typeof patch[key] === 'string') {
          (allowed as Record<string, unknown>)[key] = patch[key];
        }
      }
      return saveConfig(db, allowed);
    },

    'backup.create': async () => {
      const info = await createBackup(db, deps.backupDir);
      return info;
    },
    'backup.list': () => listBackups(deps.backupDir),
    'printer.list': async (): Promise<PrinterInfoView[]> => {
      const win = deps.getWindow() ?? BrowserWindow.getAllWindows()[0];
      if (!win || win.isDestroyed()) return [];
      const printers = await win.webContents.getPrintersAsync();
      return printers.map((printer) => ({ name: printer.name, isDefault: printer.isDefault }));
    },
  };
}

export function registerIpc(handlers: HandlerMap): void {
  ipcMain.removeHandler('pos:call');
  ipcMain.handle('pos:call', async (_event, method: unknown, payload: unknown) => {
    const name = String(method ?? '') as PosMethod;
    const handler = handlers[name];
    if (!handler) {
      return { ok: false, error: { code: 'UNKNOWN_METHOD', message: 'عملية غير معروفة' } };
    }
    try {
      const data = await handler(payload);
      return { ok: true, data };
    } catch (error) {
      const posError = toPosError(error);
      return {
        ok: false,
        error: { code: posError.code, message: posError.message, details: posError.details },
      };
    }
  });
}
