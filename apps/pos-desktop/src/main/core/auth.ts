import { compareSync } from 'bcryptjs';
import type { DB } from '../db/database.js';
import { deleteMeta, getMetaJson, setMeta } from '../db/migrations.js';
import type { Cashier, CashierSession } from '../../shared/types.js';
import { PosError } from './errors.js';
import { nowIso, parseJson } from './util.js';

interface CashierRow {
  id: string;
  username: string;
  full_name: string;
  role_codes: string;
  pin_hash: string | null;
  last_login_at: string | null;
}

function rowToCashier(row: CashierRow): Cashier {
  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    roleCodes: parseJson<string[]>(row.role_codes, []),
    hasPin: Boolean(row.pin_hash),
  };
}

export function listCashiers(db: DB): Cashier[] {
  const rows = db.prepare('SELECT * FROM cashiers ORDER BY full_name ASC').all() as CashierRow[];
  return rows.map(rowToCashier);
}

interface SessionMeta {
  cashierId: string;
  loggedInAt: string;
}

export function getCurrentSession(db: DB): CashierSession | null {
  const session = getMetaJson<SessionMeta | null>(db, 'session', null);
  if (!session?.cashierId) return null;
  const row = db.prepare('SELECT * FROM cashiers WHERE id = ?').get(session.cashierId) as CashierRow | undefined;
  if (!row) {
    deleteMeta(db, 'session');
    return null;
  }
  return { cashier: rowToCashier(row), loggedInAt: session.loggedInAt };
}

export function requireSession(db: DB): CashierSession {
  const session = getCurrentSession(db);
  if (!session) {
    throw new PosError('NOT_AUTHENTICATED', 'يرجى تسجيل الدخول أولاً');
  }
  return session;
}

/** تسجيل دخول الكاشير محلياً بالتحقق من bcrypt للرمز السري (يعمل دون اتصال) */
export function loginCashier(db: DB, usernameInput: string, pin: string): CashierSession {
  const username = String(usernameInput ?? '').trim().toLowerCase();
  const pinStr = String(pin ?? '').trim();
  if (!username) throw new PosError('INVALID_CREDENTIALS', 'اسم المستخدم مطلوب');
  if (!/^\d{4,6}$/.test(pinStr)) {
    throw new PosError('INVALID_CREDENTIALS', 'رمز الدخول يجب أن يكون من 4 إلى 6 أرقام');
  }
  const row = db.prepare('SELECT * FROM cashiers WHERE username = ?').get(username) as CashierRow | undefined;
  if (!row) throw new PosError('INVALID_CREDENTIALS', 'اسم المستخدم أو رمز الدخول غير صحيح');
  if (!row.pin_hash) {
    throw new PosError('PIN_NOT_SET', 'لم يتم تعيين رمز دخول نقطة البيع لهذا المستخدم على الخادم');
  }
  let ok = false;
  try {
    ok = compareSync(pinStr, row.pin_hash);
  } catch {
    ok = false;
  }
  if (!ok) throw new PosError('INVALID_CREDENTIALS', 'اسم المستخدم أو رمز الدخول غير صحيح');
  const loggedInAt = nowIso();
  setMeta(db, 'session', JSON.stringify({ cashierId: row.id, loggedInAt } satisfies SessionMeta));
  db.prepare('UPDATE cashiers SET last_login_at = ? WHERE id = ?').run(loggedInAt, row.id);
  return { cashier: rowToCashier(row), loggedInAt };
}

export function logoutCashier(db: DB): void {
  deleteMeta(db, 'session');
}
