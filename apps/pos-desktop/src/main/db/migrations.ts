import type Database from 'better-sqlite3-multiple-ciphers';

type DB = Database.Database;

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_pos_schema',
    sql: `
      CREATE TABLE meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) WITHOUT ROWID;

      CREATE TABLE categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL
      );

      CREATE TABLE brands (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL
      );

      CREATE TABLE products (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        category_id TEXT,
        brand_id TEXT,
        tax_rate_bp INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        image_file_id TEXT
      );

      CREATE TABLE variants (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        sku TEXT NOT NULL,
        barcode TEXT,
        color_name TEXT,
        size_name TEXT,
        retail_price_minor INTEGER NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX idx_variants_product ON variants(product_id);
      CREATE INDEX idx_variants_sku ON variants(sku);
      CREATE INDEX idx_variants_barcode ON variants(barcode);

      CREATE TABLE customers (
        id TEXT PRIMARY KEY,
        server_id TEXT,
        code TEXT,
        name TEXT NOT NULL,
        phone TEXT,
        credit_limit_minor INTEGER NOT NULL DEFAULT 0,
        balance_minor INTEGER NOT NULL DEFAULT 0,
        loyalty_points INTEGER NOT NULL DEFAULT 0,
        pending_sync INTEGER NOT NULL DEFAULT 0,
        create_op_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_customers_phone ON customers(phone);
      CREATE INDEX idx_customers_name ON customers(name);

      CREATE TABLE cashiers (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        full_name TEXT NOT NULL,
        role_codes TEXT NOT NULL DEFAULT '[]',
        pin_hash TEXT,
        last_login_at TEXT
      );

      CREATE TABLE grants (
        grant_id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        variant_id TEXT NOT NULL,
        granted_qty INTEGER NOT NULL,
        consumed_qty INTEGER NOT NULL DEFAULT 0,
        revoked_qty INTEGER NOT NULL DEFAULT 0,
        server_remaining_qty INTEGER NOT NULL,
        server_status TEXT NOT NULL,
        local_status TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        contract_version INTEGER NOT NULL DEFAULT 1,
        issued_at TEXT NOT NULL,
        acknowledged_at TEXT,
        source_type TEXT,
        signature TEXT NOT NULL,
        verified INTEGER NOT NULL DEFAULT 0,
        qty INTEGER NOT NULL,
        synced_at TEXT NOT NULL
      );
      CREATE INDEX idx_grants_variant ON grants(variant_id);
      CREATE INDEX idx_grants_status ON grants(local_status, server_status);

      CREATE TABLE shifts (
        id TEXT PRIMARY KEY,
        server_id TEXT,
        open_op_id TEXT NOT NULL UNIQUE,
        cashier_id TEXT NOT NULL,
        cashier_name TEXT NOT NULL,
        register_name TEXT,
        opening_float_minor INTEGER NOT NULL,
        counted_cash_minor INTEGER,
        expected_cash_minor INTEGER,
        difference_minor INTEGER,
        status TEXT NOT NULL DEFAULT 'open',
        opened_at TEXT NOT NULL,
        closed_at TEXT,
        notes TEXT,
        close_note TEXT,
        close_op_id TEXT,
        sync_status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_shifts_status ON shifts(status);

      CREATE TABLE cash_movements (
        id TEXT PRIMARY KEY,
        op_id TEXT NOT NULL UNIQUE,
        shift_id TEXT NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
        direction TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        reason TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        sync_status TEXT NOT NULL DEFAULT 'pending',
        sync_message TEXT
      );
      CREATE INDEX idx_cash_movements_shift ON cash_movements(shift_id);

      CREATE TABLE sales (
        id TEXT PRIMARY KEY,
        op_id TEXT NOT NULL UNIQUE,
        local_invoice_no TEXT NOT NULL UNIQUE,
        server_invoice_id TEXT,
        invoice_no TEXT,
        device_id TEXT,
        branch_id TEXT,
        shift_id TEXT,
        shift_op_id TEXT,
        cashier_id TEXT,
        cashier_name TEXT,
        customer_id TEXT,
        customer_name TEXT,
        customer_op_id TEXT,
        customer_phone TEXT,
        customer_address TEXT,
        subtotal_minor INTEGER NOT NULL,
        discount_minor INTEGER NOT NULL,
        tax_minor INTEGER NOT NULL,
        total_minor INTEGER NOT NULL,
        paid_minor INTEGER NOT NULL,
        change_minor INTEGER NOT NULL,
        receivable_minor INTEGER NOT NULL,
        cash_net_minor INTEGER NOT NULL,
        card_net_minor INTEGER NOT NULL,
        other_net_minor INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'posted',
        sync_status TEXT NOT NULL DEFAULT 'pending',
        sync_message TEXT,
        sync_conflict_code TEXT,
        note TEXT,
        occurred_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_sales_occurred ON sales(occurred_at);
      CREATE INDEX idx_sales_shift ON sales(shift_id);
      CREATE INDEX idx_sales_sync ON sales(sync_status);

      CREATE TABLE sale_lines (
        id TEXT PRIMARY KEY,
        sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        variant_id TEXT NOT NULL,
        sku TEXT NOT NULL,
        product_name TEXT NOT NULL,
        color_name TEXT,
        size_name TEXT,
        qty INTEGER NOT NULL,
        returned_qty INTEGER NOT NULL DEFAULT 0,
        returned_net_minor INTEGER NOT NULL DEFAULT 0,
        returned_tax_minor INTEGER NOT NULL DEFAULT 0,
        returned_total_minor INTEGER NOT NULL DEFAULT 0,
        list_price_minor INTEGER NOT NULL,
        unit_price_minor INTEGER NOT NULL,
        discount_minor INTEGER NOT NULL DEFAULT 0,
        tax_rate_bp INTEGER NOT NULL,
        net_minor INTEGER NOT NULL,
        tax_minor INTEGER NOT NULL,
        total_minor INTEGER NOT NULL,
        grant_id TEXT
      );
      CREATE INDEX idx_sale_lines_sale ON sale_lines(sale_id);
      CREATE INDEX idx_sale_lines_grant ON sale_lines(grant_id);

      CREATE TABLE sale_payments (
        id TEXT PRIMARY KEY,
        sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        method TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        reference TEXT
      );
      CREATE INDEX idx_sale_payments_sale ON sale_payments(sale_id);

      CREATE TABLE returns (
        id TEXT PRIMARY KEY,
        op_id TEXT NOT NULL UNIQUE,
        local_return_no TEXT NOT NULL UNIQUE,
        server_return_id TEXT,
        return_no TEXT,
        sale_id TEXT NOT NULL REFERENCES sales(id),
        shift_id TEXT,
        shift_op_id TEXT,
        reason TEXT NOT NULL,
        refund_method TEXT NOT NULL,
        total_minor INTEGER NOT NULL,
        subtotal_minor INTEGER NOT NULL,
        tax_minor INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_inspection',
        sync_status TEXT NOT NULL DEFAULT 'pending',
        sync_message TEXT,
        note TEXT,
        occurred_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_returns_sale ON returns(sale_id);
      CREATE INDEX idx_returns_shift ON returns(shift_id);

      CREATE TABLE return_lines (
        id TEXT PRIMARY KEY,
        return_id TEXT NOT NULL REFERENCES returns(id) ON DELETE CASCADE,
        sale_line_id TEXT NOT NULL,
        variant_id TEXT NOT NULL,
        sku TEXT NOT NULL,
        product_name TEXT NOT NULL,
        qty INTEGER NOT NULL,
        net_minor INTEGER NOT NULL,
        tax_minor INTEGER NOT NULL,
        total_minor INTEGER NOT NULL
      );
      CREATE INDEX idx_return_lines_return ON return_lines(return_id);

      CREATE TABLE outbox (
        op_id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL UNIQUE,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT,
        last_error TEXT,
        server_id TEXT,
        server_reference TEXT,
        result TEXT,
        conflict_code TEXT,
        conflict_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_outbox_status ON outbox(status, seq);

      CREATE TABLE conflicts (
        id TEXT PRIMARY KEY,
        op_id TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL,
        seq INTEGER NOT NULL,
        code TEXT NOT NULL,
        message TEXT NOT NULL,
        payload TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        resolved_at TEXT,
        resolution TEXT
      );
      CREATE INDEX idx_conflicts_status ON conflicts(status);

      CREATE TABLE sync_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        direction TEXT NOT NULL,
        status TEXT NOT NULL,
        detail TEXT
      );
    `,
  },
];

export function runMigrations(db: DB): void {
  const current = Number(db.pragma('user_version', { simple: true }) ?? 0);
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    const migrate = db.transaction(() => {
      db.exec(migration.sql);
      db.pragma(`user_version = ${migration.version}`);
    });
    migrate();
  }
}

export function getMeta(db: DB, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function setMeta(db: DB, key: string, value: string): void {
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}

export function deleteMeta(db: DB, key: string): void {
  db.prepare('DELETE FROM meta WHERE key = ?').run(key);
}

export function getMetaJson<T>(db: DB, key: string, fallback: T): T {
  const raw = getMeta(db, key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getMetaInt(db: DB, key: string, fallback = 0): number {
  const raw = getMeta(db, key);
  if (raw === null) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}
