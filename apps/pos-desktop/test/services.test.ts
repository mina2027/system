import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getMeta, getMetaInt, setMeta } from '../src/main/db/migrations.js';
import { openDatabase, verifyKey } from '../src/main/db/database.js';
import { loginCashier } from '../src/main/core/auth.js';
import { getDeviceInfo } from '../src/main/core/bootstrap.js';
import { checkout, getSaleDetail } from '../src/main/core/checkout.js';
import { getGrantAvailableForVariant } from '../src/main/core/grants.js';
import { createBackup, listBackups } from '../src/main/services/backup.js';
import { enrollDevice, getEnrollmentStatus } from '../src/main/services/enrollment.js';
import { SyncEngine } from '../src/main/services/sync-engine.js';
import {
  DEVICE_ID,
  TEST_DB_KEY,
  VARIANT_SHIRT,
  baseBootstrapPayload,
  createTestDb,
  generateAllocationKeys,
  makeSignedGrant,
} from './helpers.js';
import { setupPos } from './utils.js';

interface FakeServer {
  url: string;
  requests: Array<{ method: string; path: string; auth: string | undefined; body: unknown }>;
  close: () => Promise<void>;
}

async function startFakeServer(
  handler: (req: IncomingMessage, body: unknown) => { status?: number; data?: unknown },
): Promise<FakeServer> {
  const requests: FakeServer['requests'] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      const path = (req.url ?? '').split('?')[0]!;
      requests.push({
        method: req.method ?? 'GET',
        path,
        auth: req.headers.authorization,
        body,
      });
      const result = handler(req, body);
      res.statusCode = result.status ?? 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(result.data ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

describe('نقطة البيع — النسخ الاحتياطي المحلي', () => {
  it('ينشئ نسخة احتياطية مشفرة متسقة قابلة للفتح بنفس المفتاح ويرفض المفتاح الخاطئ', async () => {
    const { db } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }],
      openingFloatMinor: 10000,
    });
    const sale = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 50000 }],
    });
    const backupDir = mkdtempSync(join(tmpdir(), 'erp-pos-backup-test-'));
    try {
      const info = await createBackup(db, backupDir);
      expect(info.fileName).toMatch(/^pos-backup-.*\.db$/);
      expect(info.sizeBytes).toBeGreaterThan(0);
      expect(info.path).toBe(join(backupDir, info.fileName));

      // قائمة النسخ تعرض النسخة الجديدة
      const list = await listBackups(backupDir);
      expect(list.map((b) => b.fileName)).toContain(info.fileName);
      expect(list[0]!.sizeBytes).toBe(info.sizeBytes);
      // مجلد غير موجود لا يُفشل القائمة
      expect(await listBackups(join(backupDir, 'missing-dir'))).toEqual([]);

      // فتح النسخة بنفس المفتاح: سلامة التكامل والبيانات مطابقة
      const restored = openDatabase(info.path, { key: TEST_DB_KEY, readonly: true });
      try {
        expect(() => verifyKey(restored)).not.toThrow();
        const integrity = restored.pragma('integrity_check', { simple: true });
        expect(integrity).toBe('ok');
        const sales = restored.prepare('SELECT id, local_invoice_no, total_minor, change_minor FROM sales').all() as Array<{
          id: string;
          local_invoice_no: string;
          total_minor: number;
          change_minor: number;
        }>;
        expect(sales).toEqual([
          {
            id: sale.saleId,
            local_invoice_no: sale.localInvoiceNo,
            total_minor: 46000,
            change_minor: 4000,
          },
        ]);
        const detail = getSaleDetail(db, sale.saleId);
        expect(detail.syncStatus).toBe('pending');
      } finally {
        restored.close();
      }

      // المفتاح الخاطئ لا يستطيع قراءة النسخة
      let wrongDb: ReturnType<typeof openDatabase> | null = null;
      let wrongError: unknown = null;
      try {
        wrongDb = openDatabase(info.path, { key: 'not-the-right-key-000000000', readonly: true });
        verifyKey(wrongDb);
      } catch (error) {
        wrongError = error;
      } finally {
        wrongDb?.close();
      }
      expect(wrongError).toBeTruthy();
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
    }
  });
});

describe('نقطة البيع — تسجيل الجهاز (Enrollment)', () => {
  it('يرفض رمز تسجيل غير صالح ويسجل الجهاز بنجاح ويستورد النسخة الأولية والمخصصات', async () => {
    const keys = generateAllocationKeys();
    const signedGrant = makeSignedGrant({
      grantId: 'g-enroll-1',
      variantId: VARIANT_SHIRT,
      qty: 5,
      sequence: 1,
      status: 'acknowledged',
      privateKey: keys.privateKey,
    });
    const bootstrap = baseBootstrapPayload(keys.publicKeyPem, [signedGrant]);
    // الخادم الحقيقي يعيد اسم الجهاز المسجل في bootstrap
    bootstrap.device = { ...bootstrap.device, name: 'كاشير الفرع' };
    const enrollment = {
      device: {
        id: DEVICE_ID,
        code: 'DEV-001',
        name: 'كاشير الفرع',
        branchId: 'branch-1',
        branchName: 'الفرع الرئيسي',
        registrationSeq: 1,
      },
      token: 'dev_dev-1.1.supersecret',
      publicKey: keys.publicKeyPem,
      contractVersion: 1,
      schemaVersion: 1,
      serverTime: '2026-01-01T10:00:00.000Z',
    };
    const server = await startFakeServer((req, body) => {
      const path = (req.url ?? '').split('?')[0]!;
      if (path === '/api/sync/enroll' && req.method === 'POST') {
        const code = (body as { enrollmentCode?: string }).enrollmentCode;
        if (code !== 'ABCD-EFGH-IJKL') {
          return {
            status: 400,
            data: { error: { code: 'ENROLLMENT_CODE_INVALID', message: 'Invalid enrollment code' } },
          };
        }
        return { data: enrollment };
      }
      if (path === '/api/sync/bootstrap' && req.method === 'GET') {
        return { data: bootstrap };
      }
      if (path === '/api/sync/state' && req.method === 'GET') {
        return {
          data: {
            serverTime: new Date().toISOString(),
            device: {
              id: DEVICE_ID,
              code: 'DEV-001',
              name: 'كاشير الفرع',
              branchId: 'branch-1',
              lastSyncSeq: 0,
              status: 'active',
            },
            expectedSeq: 1,
            pendingGrants: 0,
            openConflicts: 0,
            catalogVersion: 1,
          },
        };
      }
      if (path === '/api/sync/grants' && req.method === 'GET') {
        return {
          data: {
            serverTime: new Date().toISOString(),
            pendingGrants: [],
            activeGrants: [signedGrant],
            openConflicts: [],
            expectedSeq: 1,
          },
        };
      }
      return { status: 404, data: { error: { code: 'NOT_FOUND', message: 'غير موجود' } } };
    });

    try {
      const db = createTestDb();
      const engine = new SyncEngine({
        db,
        appVersion: '1.0.0',
        baseUrl: () => getMeta(db, 'base_url') ?? server.url,
        token: () => getMeta(db, 'device_token'),
      });
      const ctx = { appVersion: '1.0.0', platform: 'test', engine };
      expect(getEnrollmentStatus(db).enrolled).toBe(false);

      // تحقق من المدخلات قبل أي اتصال
      await expect(
        enrollDevice(db, { baseUrl: 'ftp://bad', code: 'ABCD-EFGH-IJKL' }, ctx),
      ).rejects.toMatchObject({ code: 'INVALID_BASE_URL' });
      await expect(
        enrollDevice(db, { baseUrl: server.url, code: '   ' }, ctx),
      ).rejects.toMatchObject({ code: 'ENROLLMENT_CODE_REQUIRED' });

      // رمز خاطئ من الخادم → رسالة عربية واضحة ولا حفظ لأي بيانات
      const bad = await enrollDevice(db, { baseUrl: server.url, code: '0000-0000-0000' }, ctx).catch(
        (error) => error,
      );
      expect(bad).toMatchObject({ code: 'ENROLLMENT_CODE_INVALID', message: 'رمز التسجيل غير صحيح' });
      expect(getEnrollmentStatus(db).enrolled).toBe(false);
      expect(getMeta(db, 'device_token')).toBeNull();

      // تسجيل ناجح مع لقطة bootstrap الأولى
      const result = await enrollDevice(
        db,
        { baseUrl: server.url, code: 'abcd-efgh-ijkl', deviceName: 'كاشير الفرع' },
        ctx,
      );
      expect(result).toMatchObject({
        device: { id: DEVICE_ID, code: 'DEV-001', branchId: 'branch-1', branchName: 'الفرع الرئيسي' },
        contractVersion: 1,
        schemaVersion: 1,
        cashierCount: 2,
      });
      expect(result.publicKey).toBe(keys.publicKeyPem);

      // الحالة المحلية بعد التسجيل
      const status = getEnrollmentStatus(db);
      expect(status.enrolled).toBe(true);
      expect(status.device).toMatchObject({ id: DEVICE_ID, name: 'كاشير الفرع' });
      expect(status.baseUrl).toBe(server.url);
      expect(getMeta(db, 'device_token')).toBe(enrollment.token);
      expect(getMeta(db, 'public_key')).toBe(keys.publicKeyPem);
      expect(getDeviceInfo(db)).toMatchObject({ id: DEVICE_ID, code: 'DEV-001' });
      expect(getMetaInt(db, 'last_server_seq')).toBe(0);

      // الكتالوج والعملاء والكاشير والمخصصات المستوردة من bootstrap
      const products = db.prepare('SELECT COUNT(*) AS c FROM products').get() as { c: number };
      const variants = db.prepare('SELECT COUNT(*) AS c FROM variants').get() as { c: number };
      expect(products.c).toBe(2);
      expect(variants.c).toBe(3);
      expect(getGrantAvailableForVariant(db, VARIANT_SHIRT)).toBe(5);
      const cashier = loginCashier(db, 'ahmed', '1234');
      expect(cashier.cashier.fullName).toBe('أحمد الكاشير');

      // طلبات التسجيل وإعادة المزامنة الأولى
      const enrollReq = server.requests.find(
        (r) =>
          r.path === '/api/sync/enroll' &&
          (r.body as { enrollmentCode?: string }).enrollmentCode === 'ABCD-EFGH-IJKL',
      )!;
      expect(enrollReq).toMatchObject({
        method: 'POST',
        path: '/api/sync/enroll',
        auth: undefined,
        body: { enrollmentCode: 'ABCD-EFGH-IJKL' },
      });
      const bootstrapReq = server.requests.find((r) => r.path === '/api/sync/bootstrap')!;
      expect(bootstrapReq.auth).toBe(`Bearer ${enrollment.token}`);
      expect(server.requests.some((r) => r.path === '/api/sync/grants')).toBe(true);

      // إعادة التسجيل لجهاز مسجل مرفوضة
      await expect(
        enrollDevice(db, { baseUrl: server.url, code: 'ABCD-EFGH-IJKL' }, ctx),
      ).rejects.toMatchObject({ code: 'DEVICE_ALREADY_ENROLLED' });

      // تغيير عنوان الخادم محلياً
      const { setBaseUrl } = await import('../src/main/services/enrollment.js');
      expect(setBaseUrl(db, `${server.url}/`)).toBe(server.url);
      expect(() => setBaseUrl(db, 'not-a-url')).toThrowError(
        expect.objectContaining({ code: 'INVALID_BASE_URL' }),
      );
      setMeta(db, 'base_url', server.url);
    } finally {
      await server.close();
    }
  });
});
