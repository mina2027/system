import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import request from 'supertest';

/**
 * أدوات مساعدة للاختبارات التكاملية: تشغيل MongoDB في الذاكرة كـ Replica Set
 * (ضروري للمعاملات)، الاتصال بقاعدتي النظام والملفات، ثم تهيئة البيانات الأولية.
 */

let replSet: { stop: () => Promise<unknown>; getUri: (db?: string) => string } | undefined;
let currentApp: Express | undefined;

function locateMongoBinary(): string | undefined {
  if (process.env.MONGOMS_SYSTEM_BINARY && existsSync(process.env.MONGOMS_SYSTEM_BINARY)) {
    return process.env.MONGOMS_SYSTEM_BINARY;
  }
  const cacheDir = path.join(os.homedir(), '.cache', 'mongodb-binaries');
  if (existsSync(cacheDir)) {
    const candidates = readdirSync(cacheDir).filter(
      (name) => /^mongod/.test(name) && !name.endsWith('.md5') && !name.endsWith('.lock'),
    );
    if (candidates.length > 0) return path.join(cacheDir, candidates[0]!);
  }
  return undefined;
}

export async function startTestApp(): Promise<Express> {
  const binary = locateMongoBinary();
  if (binary) process.env.MONGOMS_SYSTEM_BINARY = binary;
  const { MongoMemoryReplSet } = await import('mongodb-memory-server');
  replSet = (await MongoMemoryReplSet.create({
    replSet: {
      count: 1,
      storageEngine: 'wiredTiger',
      args: ['--setParameter', 'enableTestCommands=1'],
    },
    ...(binary ? { binary: { systemBinary: binary } } : {}),
  } as Parameters<typeof MongoMemoryReplSet.create>[0])) as unknown as typeof replSet;

  const { connectMongo } = await import('../src/infrastructure/db/mongo.js');
  const { connectFileDb } = await import('../src/infrastructure/db/file-db.js');
  await connectMongo(replSet!.getUri('retail_erp_test'));
  await connectFileDb(replSet!.getUri('erp_file_storage'));

  const { seedDatabase } = await import('../src/bootstrap/seed.js');
  await seedDatabase();

  const { createApp } = await import('../src/app.js');
  currentApp = createApp();
  return currentApp;
}

export function getTestApp(): Express {
  if (!currentApp) throw new Error('TEST_APP_NOT_STARTED');
  return currentApp;
}

export async function stopTestApp(): Promise<void> {
  try {
    const { stopJobWorkers } = await import('../src/infrastructure/queue/job-queue.js');
    await stopJobWorkers(2000);
  } catch {
    // تجاهل
  }
  try {
    const { closeFileDb } = await import('../src/infrastructure/db/file-db.js');
    await closeFileDb();
  } catch {
    // تجاهل
  }
  try {
    const { disconnectMongo } = await import('../src/infrastructure/db/mongo.js');
    await disconnectMongo();
  } catch {
    // تجاهل
  }
  if (replSet) {
    await replSet.stop();
    replSet = undefined;
  }
  currentApp = undefined;
}

export interface AuthSession {
  token: string;
  csrf: string;
  refreshCookie: string;
  user: Record<string, any>;
  setCookies: string[];
}

function parseCookies(setCookies: string[] | undefined): { csrf: string; refresh: string } {
  let csrf = '';
  let refresh = '';
  for (const raw of setCookies ?? []) {
    const [pair] = raw.split(';');
    if (!pair) continue;
    const index = pair.indexOf('=');
    if (index < 0) continue;
    const name = pair.slice(0, index).trim();
    const value = decodeURIComponent(pair.slice(index + 1).trim());
    if (name === 'erp_csrf') csrf = value;
    if (name === 'erp_rt') refresh = value;
  }
  return { csrf, refresh };
}

export async function login(
  app: Express,
  username = 'admin',
  password = 'ChangeMe123!',
): Promise<AuthSession> {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  if (res.status !== 200) {
    throw new Error(`LOGIN_FAILED ${res.status}: ${JSON.stringify(res.body)}`);
  }
  const setCookies = (res.headers['set-cookie'] as unknown as string[]) ?? [];
  const { csrf, refresh } = parseCookies(setCookies);
  return {
    token: res.body.data.accessToken,
    csrf: csrf || res.body.data.csrfToken,
    refreshCookie: refresh,
    user: res.body.data.user,
    setCookies,
  };
}

export function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

export async function getDefaultBranch(): Promise<{ id: string; name: string }> {
  const { BranchModel } = await import('../src/modules/organization/models.js');
  const branch = await BranchModel.findOne({ code: 'MAIN' }).lean();
  if (!branch) throw new Error('DEFAULT_BRANCH_NOT_FOUND');
  return { id: String(branch._id), name: branch.name };
}

let seq = 0;
export function uniqueSuffix(prefix = 'T'): string {
  seq += 1;
  return `${prefix}${Date.now().toString(36)}${seq}`.toUpperCase();
}

/** إنشاء منتج ومتغير بسيط للاختبارات (بالسعر والتكلفة بالوحدة الصغرى) */
export async function createTestVariant(options: {
  priceMinor: number;
  costMinor?: number;
  taxRateBp?: number;
  status?: 'active' | 'inactive' | 'discontinued';
  productId?: string;
  suffix?: string;
}): Promise<{ productId: string; variantId: string; sku: string; barcode: string }> {
  const { ProductModel, VariantModel } = await import('../src/modules/catalog/models.js');
  const suffix = options.suffix ?? uniqueSuffix('V');
  let productId = options.productId;
  if (!productId) {
    const product = await ProductModel.create({
      code: `P-${suffix}`,
      name: `منتج اختبار ${suffix}`,
      status: options.status ?? 'active',
      taxRateBp: options.taxRateBp,
    });
    productId = String(product._id);
  }
  const sku = `SKU-${suffix}`;
  const barcode = `BC${Date.now().toString().slice(-8)}${seq}`;
  const variant = await VariantModel.create({
    productId,
    sku,
    barcode,
    colorName: 'أسود',
    sizeName: 'M',
    retailPriceMinor: options.priceMinor,
    costPriceMinor: options.costMinor ?? 0,
    isActive: true,
  });
  return { productId, variantId: String(variant._id), sku, barcode };
}

/** إدخال مخزون بتكلفة محددة عبر حركة استلام (لتغذية التكلفة المتوسطة) */
export async function stockIn(
  branchId: string,
  variantId: string,
  qty: number,
  unitCostMinor: number,
): Promise<void> {
  const { withTransaction } = await import('../src/infrastructure/db/mongo.js');
  const { applyMovement } = await import('../src/modules/inventory/service.js');
  await withTransaction((session) =>
    applyMovement(
      {
        branchId,
        variantId,
        type: 'receipt',
        qtyDelta: qty,
        unitCostMinor,
        session,
        note: 'إدخال مخزون اختباري',
      },
      session,
    ),
  );
}

export async function getBalance(branchId: string, variantId: string) {
  const { StockBalanceModel } = await import('../src/modules/inventory/models.js');
  const balance = await StockBalanceModel.findOne({ branchId, variantId }).lean();
  return {
    physicalQty: balance?.physicalQty ?? 0,
    allocatedQty: balance?.allocatedQty ?? 0,
    holdQty: balance?.holdQty ?? 0,
    otherReservedQty: balance?.otherReservedQty ?? 0,
    avgCostMinor: balance?.avgCostMinor ?? 0,
    available:
      (balance?.physicalQty ?? 0) -
      (balance?.allocatedQty ?? 0) -
      (balance?.holdQty ?? 0) -
      (balance?.otherReservedQty ?? 0),
  };
}

export async function registerAndEnrollDevice(
  app: Express,
  adminToken: string,
  branchId: string,
  code: string,
  name = `جهاز ${code}`,
): Promise<{
  deviceId: string;
  deviceToken: string;
  publicKey: string;
  enrollmentCode: string;
  registrationSeq: number;
}> {
  const created = await request(app)
    .post('/api/devices')
    .set(bearer(adminToken))
    .send({ code, name, branchId });
  if (created.status !== 201) {
    throw new Error(`DEVICE_CREATE_FAILED ${created.status}: ${JSON.stringify(created.body)}`);
  }
  const deviceId = created.body.data.id as string;
  const enrollmentCode = created.body.data.enrollmentCode as string;
  const enrolled = await request(app).post('/api/sync/enroll').send({ enrollmentCode, appVersion: 'test-1.0' });
  if (enrolled.status !== 200) {
    throw new Error(`ENROLL_FAILED ${enrolled.status}: ${JSON.stringify(enrolled.body)}`);
  }
  return {
    deviceId,
    deviceToken: enrolled.body.data.token as string,
    publicKey: enrolled.body.data.publicKey as string,
    enrollmentCode,
    registrationSeq: created.body.data.registrationSeq as number,
  };
}

/** تسجيل معالجات المهام الخلفية ثم تنفيذ كل المهام الجاهزة فوراً */
export async function runPendingJobs(): Promise<void> {
  const { registerBackgroundHandlers } = await import('../src/background/handlers.js');
  const { drainJobs } = await import('../src/infrastructure/queue/job-queue.js');
  registerBackgroundHandlers();
  await drainJobs();
}

export async function expectAppError(
  promise: Promise<unknown>,
  expectedCode: string,
  expectedStatus?: number,
): Promise<any> {
  const { AppError } = await import('../src/shared/errors.js');
  try {
    await promise;
  } catch (error: any) {
    if (!(error instanceof AppError)) {
      throw new Error(`EXPECTED_APP_ERROR ${expectedCode} BUT GOT: ${error?.stack ?? error}`);
    }
    if (error.code !== expectedCode) {
      throw new Error(`EXPECTED_ERROR_CODE ${expectedCode} BUT GOT ${error.code}: ${error.message}`);
    }
    if (expectedStatus !== undefined && error.statusCode !== expectedStatus) {
      throw new Error(`EXPECTED_STATUS ${expectedStatus} BUT GOT ${error.statusCode}`);
    }
    return error;
  }
  throw new Error(`EXPECTED_APP_ERROR_NOT_THROWN ${expectedCode}`);
}

export function expectOk(res: request.Response, expectedStatus = 200): any {
  if (res.status !== expectedStatus) {
    throw new Error(`UNEXPECTED_STATUS ${res.status} (expected ${expectedStatus}): ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
}

export function expectError(res: request.Response, expectedStatus: number, expectedCode?: string): any {
  if (res.status !== expectedStatus) {
    throw new Error(`UNEXPECTED_ERROR_STATUS ${res.status} (expected ${expectedStatus}): ${JSON.stringify(res.body)}`);
  }
  const error = res.body?.error;
  if (!error || typeof error.message !== 'string') {
    throw new Error(`MISSING_ERROR_ENVELOPE: ${JSON.stringify(res.body)}`);
  }
  if (expectedCode && error.code !== expectedCode) {
    throw new Error(`UNEXPECTED_ERROR_CODE ${error.code} (expected ${expectedCode}): ${JSON.stringify(res.body)}`);
  }
  return error;
}
