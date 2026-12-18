import type { DB } from '../db/database.js';
import { getMeta, getMetaInt, getMetaJson, setMeta } from '../db/migrations.js';
import { DEFAULT_CONFIG, type PosConfig } from '../../shared/types.js';
import { importGrantSnapshot, type ServerGrant } from './grants.js';
import { nowIso, toInt } from './util.js';

export interface BootstrapPayload {
  serverTime?: string;
  publicKey?: string;
  contractVersion?: number;
  schemaVersion?: number;
  device?: {
    id?: string;
    code?: string;
    name?: string;
    branchId?: string;
    branchName?: string;
    registrationSeq?: number;
    lastSyncSeq?: number;
    expectedSeq?: number;
  };
  config?: Record<string, unknown>;
  catalog?: {
    catalogVersion?: number;
    categories?: Array<{ id: string; name: string }>;
    brands?: Array<{ id: string; name: string }>;
    products?: Array<{
      id: string;
      code?: string;
      name: string;
      categoryId?: string;
      brandId?: string;
      taxRateBp?: number | null;
      imageFileId?: string;
      variants?: Array<{
        id: string;
        sku: string;
        barcode?: string;
        colorName?: string;
        sizeName?: string;
        retailPriceMinor: number;
      }>;
    }>;
  };
  customers?: Array<{
    id: string;
    code?: string;
    name: string;
    phone?: string;
    creditLimitMinor?: number;
    balanceMinor?: number;
    loyaltyPoints?: number;
  }>;
  cashiers?: Array<{
    id: string;
    username: string;
    fullName: string;
    roleCodes?: string[];
    pinHash?: string | null;
  }>;
  pendingGrants?: ServerGrant[];
  activeGrants?: ServerGrant[];
  expectedSeq?: number;
}

export function getConfig(db: DB): PosConfig {
  const raw = getMetaJson<Partial<PosConfig>>(db, 'config', {});
  return {
    ...DEFAULT_CONFIG,
    ...raw,
    catalogVersion: getMetaInt(db, 'catalog_version', raw?.catalogVersion ?? 0),
  };
}

export function saveConfig(db: DB, patch: Partial<PosConfig>): PosConfig {
  const current = getConfig(db);
  const next: PosConfig = {
    ...current,
    ...patch,
    // لا يُسمح بتعديل إصدار الكتالوج يدوياً من الإعدادات
    catalogVersion: current.catalogVersion,
  };
  setMeta(db, 'config', JSON.stringify(next));
  return next;
}

export function normalizeConfig(raw: Record<string, unknown> | undefined): PosConfig {
  const base = { ...DEFAULT_CONFIG };
  if (!raw) return base;
  const out: PosConfig = {
    companyName: typeof raw.companyName === 'string' && raw.companyName ? raw.companyName : base.companyName,
    legalName: typeof raw.legalName === 'string' ? raw.legalName : undefined,
    taxNumber: typeof raw.taxNumber === 'string' ? raw.taxNumber : undefined,
    phone: typeof raw.phone === 'string' ? raw.phone : undefined,
    address: typeof raw.address === 'string' ? raw.address : undefined,
    currency: typeof raw.currency === 'string' && raw.currency ? raw.currency : base.currency,
    currencyFractionDigits:
      typeof raw.currencyFractionDigits === 'number' && Number.isInteger(raw.currencyFractionDigits)
        ? raw.currencyFractionDigits
        : base.currencyFractionDigits,
    vatRateBp: typeof raw.vatRateBp === 'number' && Number.isInteger(raw.vatRateBp) ? raw.vatRateBp : base.vatRateBp,
    pricesIncludeTax: typeof raw.pricesIncludeTax === 'boolean' ? raw.pricesIncludeTax : base.pricesIncludeTax,
    numberingSystem: raw.numberingSystem === 'arab' ? 'arab' : 'latn',
    timezone: typeof raw.timezone === 'string' && raw.timezone ? raw.timezone : base.timezone,
    receiptFooter: typeof raw.receiptFooter === 'string' ? raw.receiptFooter : base.receiptFooter,
    invoiceFooter: typeof raw.invoiceFooter === 'string' ? raw.invoiceFooter : undefined,
    maxCashierDiscountBp:
      typeof raw.maxCashierDiscountBp === 'number' && Number.isInteger(raw.maxCashierDiscountBp)
        ? raw.maxCashierDiscountBp
        : base.maxCashierDiscountBp,
    loyaltyPointsPerCurrencyUnit:
      typeof raw.loyaltyPointsPerCurrencyUnit === 'number' ? raw.loyaltyPointsPerCurrencyUnit : 0,
    catalogVersion: typeof raw.catalogVersion === 'number' ? raw.catalogVersion : 0,
  };
  return out;
}

export interface ApplyCatalogInput {
  categories?: Array<{ id: string; name: string }>;
  brands?: Array<{ id: string; name: string }>;
  products?: BootstrapPayload['catalog'] extends infer C
    ? C extends { products?: infer P }
      ? P
      : never
    : never;
  catalogVersion?: number;
}

/** استبدال الكتالوج المحلي بالكامل (داخل معاملة) */
export function replaceCatalog(db: DB, catalog: NonNullable<BootstrapPayload['catalog']>, fallbackVatBp: number): {
  products: number;
  variants: number;
  catalogVersion: number;
} {
  const delSaleLinesGrants = db.prepare('SELECT count(*) AS c FROM grants');
  void delSaleLinesGrants;
  db.prepare('DELETE FROM variants').run();
  db.prepare('DELETE FROM products').run();
  db.prepare('DELETE FROM categories').run();
  db.prepare('DELETE FROM brands').run();

  const insCategory = db.prepare('INSERT OR REPLACE INTO categories (id, name) VALUES (?, ?)');
  for (const category of catalog.categories ?? []) {
    insCategory.run(String(category.id), String(category.name ?? ''));
  }
  const insBrand = db.prepare('INSERT OR REPLACE INTO brands (id, name) VALUES (?, ?)');
  for (const brand of catalog.brands ?? []) {
    insBrand.run(String(brand.id), String(brand.name ?? ''));
  }
  const insProduct = db.prepare(`
    INSERT INTO products (id, code, name, category_id, brand_id, tax_rate_bp, status, image_file_id)
    VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
  `);
  const insVariant = db.prepare(`
    INSERT INTO variants (id, product_id, sku, barcode, color_name, size_name, retail_price_minor, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `);
  let productCount = 0;
  let variantCount = 0;
  for (const product of catalog.products ?? []) {
    const id = String(product.id);
    const taxRateBp =
      typeof product.taxRateBp === 'number' && Number.isInteger(product.taxRateBp)
        ? product.taxRateBp
        : fallbackVatBp;
    insProduct.run(
      id,
      String(product.code ?? ''),
      String(product.name ?? ''),
      product.categoryId ? String(product.categoryId) : null,
      product.brandId ? String(product.brandId) : null,
      taxRateBp,
      product.imageFileId ? String(product.imageFileId) : null,
    );
    productCount += 1;
    for (const variant of product.variants ?? []) {
      insVariant.run(
        String(variant.id),
        id,
        String(variant.sku ?? ''),
        variant.barcode ? String(variant.barcode) : null,
        variant.colorName ? String(variant.colorName) : null,
        variant.sizeName ? String(variant.sizeName) : null,
        toInt(variant.retailPriceMinor),
      );
      variantCount += 1;
    }
  }
  const version = toInt(catalog.catalogVersion, 0);
  return { products: productCount, variants: variantCount, catalogVersion: version };
}

export function applyCatalogReplace(
  db: DB,
  catalog: NonNullable<BootstrapPayload['catalog']>,
  config: PosConfig,
): { products: number; variants: number; catalogVersion: number } {
  const tx = db.transaction(() => {
    const result = replaceCatalog(db, catalog, config.vatRateBp);
    if (result.catalogVersion > 0) {
      config.catalogVersion = result.catalogVersion;
      setMeta(db, 'catalog_version', String(result.catalogVersion));
      setMeta(db, 'config', JSON.stringify(config));
    }
    setMeta(db, 'last_pull_at', nowIso());
    return result;
  });
  return tx();
}

export interface ApplyBootstrapResult {
  products: number;
  variants: number;
  customers: number;
  cashiers: number;
  grantsImported: number;
  grantsInvalid: number;
  catalogVersion: number;
}

/** تطبيق حمولة bootstrap الواردة من الخادم على قاعدة البيانات المحلية */
export function applyBootstrap(db: DB, payload: BootstrapPayload): ApplyBootstrapResult {
  const now = nowIso();
  const tx = db.transaction((): ApplyBootstrapResult => {
    const config = normalizeConfig(payload.config);
    if (payload.catalog?.catalogVersion !== undefined) {
      config.catalogVersion = toInt(payload.catalog.catalogVersion);
    }
    setMeta(db, 'config', JSON.stringify(config));
    setMeta(db, 'catalog_version', String(config.catalogVersion));
    if (payload.publicKey) setMeta(db, 'public_key', payload.publicKey);
    if (payload.contractVersion !== undefined) setMeta(db, 'contract_version', String(payload.contractVersion));
    if (payload.schemaVersion !== undefined) setMeta(db, 'schema_version', String(payload.schemaVersion));
    if (payload.device) {
      setMeta(
        db,
        'device',
        JSON.stringify({
          id: String(payload.device.id ?? ''),
          code: String(payload.device.code ?? ''),
          name: String(payload.device.name ?? ''),
          branchId: String(payload.device.branchId ?? ''),
          branchName: String(payload.device.branchName ?? ''),
          registrationSeq: toInt(payload.device.registrationSeq),
        }),
      );
      const lastSyncSeq = toInt(payload.device.lastSyncSeq, 0);
      const maxOutbox = db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM outbox').get() as { m: number };
      const nextSeq = Math.max(
        getMetaInt(db, 'next_outbox_seq', 1),
        lastSyncSeq + 1,
        toInt(payload.device.expectedSeq, lastSyncSeq + 1),
        toInt(maxOutbox.m, 0) + 1,
      );
      setMeta(db, 'next_outbox_seq', String(nextSeq));
      setMeta(db, 'last_server_seq', String(lastSyncSeq));
    }

    let products = 0;
    let variants = 0;
    if (payload.catalog) {
      const res = replaceCatalog(db, payload.catalog, config.vatRateBp);
      products = res.products;
      variants = res.variants;
    }

    // العملاء الواردة من الخادم (مع عدم تكرار العملاء المحليين المرتبطين بخادم)
    const findLocalByServerId = db.prepare('SELECT id FROM customers WHERE server_id = ?');
    const upsertCustomer = db.prepare(`
      INSERT INTO customers (id, server_id, code, name, phone, credit_limit_minor, balance_minor, loyalty_points, pending_sync, created_at)
      VALUES (@id, NULL, @code, @name, @phone, @credit_limit_minor, @balance_minor, @loyalty_points, 0, @created_at)
      ON CONFLICT(id) DO UPDATE SET
        code = excluded.code,
        name = excluded.name,
        phone = excluded.phone,
        credit_limit_minor = excluded.credit_limit_minor,
        balance_minor = excluded.balance_minor,
        loyalty_points = excluded.loyalty_points,
        pending_sync = 0
    `);
    const updateLinkedLocal = db.prepare(`
      UPDATE customers SET
        code = @code, name = @name, phone = @phone,
        credit_limit_minor = @credit_limit_minor, balance_minor = @balance_minor,
        loyalty_points = @loyalty_points
      WHERE id = @id
    `);
    let customers = 0;
    for (const customer of payload.customers ?? []) {
      const serverId = String(customer.id);
      const params = {
        id: serverId,
        code: customer.code ? String(customer.code) : null,
        name: String(customer.name ?? ''),
        phone: customer.phone ? String(customer.phone) : null,
        credit_limit_minor: toInt(customer.creditLimitMinor),
        balance_minor: toInt(customer.balanceMinor),
        loyalty_points: toInt(customer.loyaltyPoints),
        created_at: now,
      };
      const linked = findLocalByServerId.get(serverId) as { id: string } | undefined;
      if (linked) {
        updateLinkedLocal.run({
          id: linked.id,
          code: params.code,
          name: params.name,
          phone: params.phone,
          credit_limit_minor: params.credit_limit_minor,
          balance_minor: params.balance_minor,
          loyalty_points: params.loyalty_points,
        });
        // إزالة النسخة المكررة إن وُجدت بنفس معرّف الخادم
        if (linked.id !== serverId) {
          db.prepare('DELETE FROM customers WHERE id = ? AND pending_sync = 0').run(serverId);
        }
      } else {
        upsertCustomer.run(params);
      }
      customers += 1;
    }

    // أمناء الصناديق
    const upsertCashier = db.prepare(`
      INSERT INTO cashiers (id, username, full_name, role_codes, pin_hash)
      VALUES (@id, @username, @full_name, @role_codes, @pin_hash)
      ON CONFLICT(id) DO UPDATE SET
        username = excluded.username,
        full_name = excluded.full_name,
        role_codes = excluded.role_codes,
        pin_hash = COALESCE(excluded.pin_hash, cashiers.pin_hash)
    `);
    for (const cashier of payload.cashiers ?? []) {
      upsertCashier.run({
        id: String(cashier.id),
        username: String(cashier.username ?? '').toLowerCase(),
        full_name: String(cashier.fullName ?? ''),
        role_codes: JSON.stringify(Array.isArray(cashier.roleCodes) ? cashier.roleCodes : []),
        pin_hash: cashier.pinHash ? String(cashier.pinHash) : null,
      });
    }

    // المخصصات: pending + active
    const publicKey = getMeta(db, 'public_key');
    const grants: ServerGrant[] = [
      ...(payload.pendingGrants ?? []),
      ...(payload.activeGrants ?? []),
    ];
    const grantResult = importGrantSnapshot(db, grants, publicKey, { fullSnapshot: true, now });
    setMeta(db, 'last_pull_at', now);
    setMeta(db, 'last_bootstrap_at', now);

    return {
      products,
      variants,
      customers,
      cashiers: payload.cashiers?.length ?? 0,
      grantsImported: grantResult.imported,
      grantsInvalid: grantResult.invalid,
      catalogVersion: config.catalogVersion,
    };
  });
  return tx();
}

export function getDeviceInfo(db: DB): import('../../shared/types.js').DeviceInfo | null {
  const raw = getMetaJson<Record<string, unknown> | null>(db, 'device', null);
  if (!raw || !raw.id) return null;
  return {
    id: String(raw.id),
    code: String(raw.code ?? ''),
    name: String(raw.name ?? ''),
    branchId: String(raw.branchId ?? ''),
    branchName: String(raw.branchName ?? ''),
    registrationSeq: toInt(raw.registrationSeq),
  };
}
