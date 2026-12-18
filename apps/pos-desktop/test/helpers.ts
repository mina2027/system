import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashSync } from 'bcryptjs';
import { allocationSignaturePayload } from '@erp/synchronization';
import { openDatabase, type DB } from '../src/main/db/database.js';
import { getMeta, setMeta } from '../src/main/db/migrations.js';
import { applyBootstrap, type BootstrapPayload } from '../src/main/core/bootstrap.js';
import type { ServerGrant } from '../src/main/core/grants.js';

export const TEST_DB_KEY = 'pos-test-key-0123456789abcdef';
export const DEVICE_ID = 'dev-1';
export const BRANCH_ID = 'branch-1';
export const VARIANT_SHIRT = 'var-1';
export const VARIANT_SCARF = 'var-2';
export const CASHIER_ID = 'cashier-1';
export const CUSTOMER_ID = 'cust-1';

export function createTestDb(): DB {
  // SQLCipher لا يدعم مفتاح التشفير على قواعد in-memory؛ نستخدم ملفاً مؤقتاً مشفراً
  const dir = mkdtempSync(join(tmpdir(), 'erp-pos-test-'));
  return openDatabase(join(dir, 'pos.db'), { key: TEST_DB_KEY });
}

export function generateAllocationKeys(): { publicKeyPem: string; privateKey: KeyObject } {
  const pair = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey: pair.privateKey,
  };
}

export interface SignedGrantOptions {
  grantId: string;
  deviceId?: string;
  branchId?: string;
  variantId: string;
  qty: number;
  sequence: number;
  issuedAt?: string;
  status?: string;
  remainingQty?: number;
  sourceType?: string;
  privateKey: KeyObject;
}

export function makeSignedGrant(options: SignedGrantOptions): ServerGrant {
  const issuedAt = options.issuedAt ?? '2026-01-01T10:00:00.000Z';
  const grantId = options.grantId;
  const deviceId = options.deviceId ?? DEVICE_ID;
  const branchId = options.branchId ?? BRANCH_ID;
  const contractVersion = 1;
  const payload = allocationSignaturePayload({
    grantId,
    deviceId,
    branchId,
    variantId: options.variantId,
    qty: options.qty,
    contractVersion,
    issuedAt,
    sequence: options.sequence,
  });
  const signature = sign(null, Buffer.from(payload, 'utf8'), options.privateKey).toString('base64');
  return {
    grantId,
    deviceId,
    branchId,
    variantId: options.variantId,
    grantedQty: options.qty,
    consumedQty: 0,
    revokedQty: 0,
    remainingQty: options.remainingQty ?? options.qty,
    status: options.status ?? 'pending',
    sequence: options.sequence,
    contractVersion,
    issuedAt,
    acknowledgedAt: null,
    sourceType: options.sourceType ?? 'enrollment',
    signature,
    qty: options.qty,
  };
}

export function baseBootstrapPayload(
  publicKeyPem: string,
  grants: ServerGrant[] = [],
): BootstrapPayload {
  return {
    serverTime: '2026-01-01T10:00:00.000Z',
    publicKey: publicKeyPem,
    contractVersion: 1,
    schemaVersion: 1,
    device: {
      id: DEVICE_ID,
      code: 'DEV-001',
      name: 'كاشير 1',
      branchId: BRANCH_ID,
      branchName: 'الفرع الرئيسي',
      registrationSeq: 1,
      lastSyncSeq: 0,
      expectedSeq: 1,
    },
    config: {
      companyName: 'متجر الاختبار',
      legalName: 'شركة الاختبار',
      taxNumber: '123456789',
      phone: '0222222222',
      address: 'القاهرة',
      currency: 'EGP',
      currencyFractionDigits: 2,
      vatRateBp: 1400,
      pricesIncludeTax: true,
      numberingSystem: 'latn',
      timezone: 'Africa/Cairo',
      receiptFooter: 'شكراً لتسوقكم معنا',
      invoiceFooter: '',
      maxCashierDiscountBp: 500,
      loyaltyPointsPerCurrencyUnit: 0,
      catalogVersion: 1,
    },
    catalog: {
      catalogVersion: 1,
      categories: [{ id: 'cat-1', name: 'ملابس' }],
      brands: [{ id: 'brand-1', name: 'براند' }],
      products: [
        {
          id: 'prod-1',
          code: 'P-001',
          name: 'قميص قطني',
          categoryId: 'cat-1',
          brandId: 'brand-1',
          taxRateBp: 1400,
          imageFileId: '',
          variants: [
            {
              id: VARIANT_SHIRT,
              sku: 'SKU-SHIRT-M',
              barcode: '100000000001',
              colorName: 'أبيض',
              sizeName: 'M',
              retailPriceMinor: 23000,
            },
            {
              id: 'var-3',
              sku: 'SKU-SHIRT-L',
              barcode: '100000000003',
              colorName: 'أبيض',
              sizeName: 'L',
              retailPriceMinor: 23000,
            },
          ],
        },
        {
          id: 'prod-2',
          code: 'P-002',
          name: 'وشاح حرير',
          categoryId: 'cat-1',
          brandId: 'brand-1',
          taxRateBp: 1400,
          imageFileId: '',
          variants: [
            {
              id: VARIANT_SCARF,
              sku: 'SKU-SCARF',
              barcode: '100000000002',
              colorName: 'أحمر',
              sizeName: 'واحد',
              retailPriceMinor: 11500,
            },
          ],
        },
      ],
    },
    customers: [
      { id: CUSTOMER_ID, code: 'C-001', name: 'عميل نقدي', phone: '01000000000', creditLimitMinor: 0, balanceMinor: 0, loyaltyPoints: 0 },
      { id: 'cust-2', code: 'C-002', name: 'سارة أحمد', phone: '01000000002', creditLimitMinor: 1000000, balanceMinor: 0, loyaltyPoints: 10 },
    ],
    cashiers: [
      {
        id: CASHIER_ID,
        username: 'ahmed',
        fullName: 'أحمد الكاشير',
        roleCodes: ['cashier'],
        pinHash: hashSync('1234', 4),
      },
      {
        id: 'cashier-2',
        username: 'mona',
        fullName: 'منى البائعة',
        roleCodes: ['cashier'],
        pinHash: hashSync('567890', 4),
      },
    ],
    pendingGrants: grants.filter((grant) => grant.status === 'pending'),
    activeGrants: grants.filter((grant) => grant.status === 'acknowledged' || grant.status === 'active'),
    expectedSeq: 1,
  };
}

export interface SeededContext {
  db: DB;
  publicKeyPem: string;
  privateKey: KeyObject;
  payload: BootstrapPayload;
}

export function describeGrantResult(grant: ServerGrant) {
  return { id: grant.grantId, status: grant.status, remaining: grant.remainingQty };
}

export function seedBootstrap(
  grants: ServerGrant[],
  options: { publicKeyPem?: string; privateKey?: KeyObject; markBootstrapped?: boolean } = {},
): SeededContext {
  const db = createTestDb();
  const keys =
    options.publicKeyPem && options.privateKey
      ? { publicKeyPem: options.publicKeyPem, privateKey: options.privateKey }
      : generateAllocationKeys();
  const payload = baseBootstrapPayload(keys.publicKeyPem, grants);
  applyBootstrap(db, payload);
  setMeta(db, 'base_url', 'http://127.0.0.1:9');
  setMeta(db, 'device_token', 'dev_test.token.secret');
  if (options.markBootstrapped !== false) {
    setMeta(db, 'last_bootstrap_at', new Date().toISOString());
  }
  return { db, publicKeyPem: keys.publicKeyPem, privateKey: keys.privateKey, payload };
}

export function metaValue(db: DB, key: string): string | null {
  return getMeta(db, key);
}
