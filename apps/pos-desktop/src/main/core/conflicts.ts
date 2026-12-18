import type { DB } from '../db/database.js';
import type { ConflictView } from '../../shared/types.js';
import { newId, nowIso, parseJson, toInt } from './util.js';

interface ConflictRow {
  id: string;
  op_id: string;
  type: string;
  seq: number;
  code: string;
  message: string;
  payload: string | null;
  status: string;
  created_at: string;
}

export function listConflicts(db: DB, limit = 100): ConflictView[] {
  const rows = db
    .prepare('SELECT * FROM conflicts ORDER BY CASE WHEN status = ? THEN 0 ELSE 1 END, created_at DESC LIMIT ?')
    .all('open', limit) as ConflictRow[];
  return rows.map((row) => ({
    id: row.id,
    opId: row.op_id,
    type: row.type,
    code: row.code,
    message: row.message,
    status: row.status,
    seq: row.seq,
    createdAt: row.created_at,
    occurredAt: null,
    payload: parseJson<Record<string, unknown> | null>(row.payload, null),
  }));
}

/** استيراد التعارضات المفتوحة من الخادم لعرضها في نقطة البيع (بدون حذف التعارضات المحلية) */
export function importServerConflicts(db: DB, serverConflicts: Array<Record<string, unknown>>): number {
  if (!Array.isArray(serverConflicts) || serverConflicts.length === 0) return 0;
  const stmt = db.prepare(
    `INSERT INTO conflicts (id, op_id, type, seq, code, message, payload, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)
     ON CONFLICT(op_id) DO UPDATE SET
       code = excluded.code,
       message = excluded.message,
       payload = excluded.payload
     WHERE conflicts.status = 'open'`,
  );
  let count = 0;
  for (const item of serverConflicts) {
    const opId = typeof item.opId === 'string' ? item.opId : '';
    if (!opId) continue;
    const status = typeof item.status === 'string' ? item.status : 'open';
    if (status !== 'open') continue;
    stmt.run(
      newId(),
      opId,
      String(item.type ?? 'unknown'),
      toInt(item.seq),
      String(item.conflictCode ?? item.code ?? 'SYNC_CONFLICT'),
      String(item.message ?? 'تعارض في المزامنة'),
      item.payload === undefined ? null : JSON.stringify(item.payload),
      typeof item.createdAt === 'string' ? item.createdAt : nowIso(),
    );
    count += 1;
  }
  return count;
}
