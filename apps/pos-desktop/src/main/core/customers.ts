import type { DB } from '../db/database.js';
import type { CustomerView } from '../../shared/types.js';
import { badRequest, conflict, notFound } from './errors.js';
import { enqueueOutbox } from './outbox.js';
import { newId, nowIso } from './util.js';

interface CustomerRow {
  id: string;
  server_id: string | null;
  code: string | null;
  name: string;
  phone: string | null;
  credit_limit_minor: number;
  balance_minor: number;
  loyalty_points: number;
  pending_sync: number;
  create_op_id: string | null;
  created_at: string;
}

function rowToView(row: CustomerRow): CustomerView {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    phone: row.phone,
    creditLimitMinor: row.credit_limit_minor,
    balanceMinor: row.balance_minor,
    loyaltyPoints: row.loyalty_points,
    serverId: row.server_id,
    pendingSync: row.pending_sync === 1,
  };
}

export function getCustomerRow(db: DB, id: string): CustomerRow | undefined {
  return db.prepare('SELECT * FROM customers WHERE id = ?').get(id) as CustomerRow | undefined;
}

export function getCustomer(db: DB, id: string): CustomerView {
  const row = getCustomerRow(db, id);
  if (!row) throw notFound('العميل غير موجود', 'CUSTOMER_NOT_FOUND');
  return rowToView(row);
}

export function searchCustomers(db: DB, queryInput: string, limit = 30): CustomerView[] {
  const query = String(queryInput ?? '').trim();
  if (!query) {
    const rows = db
      .prepare('SELECT * FROM customers ORDER BY name ASC LIMIT ?')
      .all(limit) as CustomerRow[];
    return rows.map(rowToView);
  }
  const like = `%${query.replace(/[%_]/g, (m) => `\\${m}`)}%`;
  const rows = db
    .prepare(
      `SELECT * FROM customers
       WHERE name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR code LIKE ? ESCAPE '\\'
       ORDER BY CASE WHEN phone = ? THEN 0 ELSE 1 END, name ASC
       LIMIT ?`,
    )
    .all(like, like, like, query, limit) as CustomerRow[];
  return rows.map(rowToView);
}

export interface CreateCustomerInput {
  name: string;
  phone?: string;
  creditLimitMinor?: number;
  address?: string;
  notes?: string;
}

/** إنشاء عميل محلياً مع إدراج عملية customer.created في صندوق الصادر */
export function createCustomerOffline(db: DB, input: CreateCustomerInput): CustomerView {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 2) throw badRequest('اسم العميل مطلوب (حرفان على الأقل)', 'CUSTOMER_NAME_REQUIRED');
  const phone = typeof input.phone === 'string' ? input.phone.trim() : '';
  if (phone && !/^[0-9+\-\s]{7,20}$/.test(phone)) {
    throw badRequest('رقم الهاتف غير صالح', 'INVALID_PHONE');
  }
  const creditLimitMinor = Number.isInteger(input.creditLimitMinor) ? Math.max(0, input.creditLimitMinor!) : 0;
  const tx = db.transaction((): CustomerView => {
    if (phone) {
      const existing = db.prepare('SELECT id FROM customers WHERE phone = ?').get(phone) as
        | { id: string }
        | undefined;
      if (existing) {
        throw conflict('يوجد عميل مسجل بنفس رقم الهاتف', 'CUSTOMER_PHONE_EXISTS', { customerId: existing.id });
      }
    }
    const id = newId();
    const createdAt = nowIso();
    const enqueued = enqueueOutbox(db, {
      type: 'customer.created',
      occurredAt: createdAt,
      payload: {
        localId: id,
        name,
        phone: phone || undefined,
        creditLimitMinor: creditLimitMinor || undefined,
        address: input.address?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
      },
    });
    db.prepare(
      `INSERT INTO customers (id, server_id, code, name, phone, credit_limit_minor, balance_minor,
         loyalty_points, pending_sync, create_op_id, created_at)
       VALUES (?, NULL, NULL, ?, ?, ?, 0, 0, 1, ?, ?)`,
    ).run(id, name, phone || null, creditLimitMinor, enqueued.opId, createdAt);
    return getCustomer(db, id);
  });
  return tx.immediate();
}
