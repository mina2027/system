import {
  SYNC_SCHEMA_VERSION,
  retryDelayMs,
  type SyncBatchRequest,
  type SyncBatchResponse,
  type SyncEventAck,
  type SyncEventEnvelope,
  type SyncEventType,
} from '@erp/synchronization';
import type { DB } from '../db/database.js';
import { getMetaInt, setMeta } from '../db/migrations.js';
import type { OutboxEventView, SyncRunResult } from '../../shared/types.js';
import { applyServerConsumption } from './grants.js';
import { newId, newOpId, nowIso, parseJson, toInt } from './util.js';

interface OutboxRow {
  op_id: string;
  seq: number;
  type: SyncEventType;
  payload: string;
  occurred_at: string;
  status: string;
  attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
  server_id: string | null;
  server_reference: string | null;
  result: string | null;
  conflict_code: string | null;
  conflict_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface EnqueueOutboxInput {
  type: SyncEventType;
  payload: Record<string, unknown>;
  occurredAt?: string;
  /** معرّف مُعد مسبقاً عند الحاجة لربطه بصفوف أُدرجت قبل استدعاء الإدراج */
  opId?: string;
}

/** يجب استدعاؤها داخل معاملة عند ربطها بعملية محلية (بيع، وردية، ...) */
export function enqueueOutbox(
  db: DB,
  input: EnqueueOutboxInput,
): { opId: string; seq: number; occurredAt: string } {
  const now = nowIso();
  const occurredAt = input.occurredAt ?? now;
  const seq = getMetaInt(db, 'next_outbox_seq', 1);
  const opId = input.opId ?? newOpId();
  db.prepare(
    `INSERT INTO outbox (op_id, seq, type, payload, occurred_at, status, attempts, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
  ).run(opId, seq, input.type, JSON.stringify(input.payload ?? {}), occurredAt, now, now);
  setMeta(db, 'next_outbox_seq', String(seq + 1));
  return { opId, seq, occurredAt };
}

function rowToEnvelope(row: OutboxRow): SyncEventEnvelope {
  return {
    opId: row.op_id,
    seq: row.seq,
    type: row.type,
    occurredAt: row.occurred_at,
    schemaVersion: SYNC_SCHEMA_VERSION,
    payload: parseJson<Record<string, unknown>>(row.payload, {}),
  };
}

/** يبني دفعة صادرة بالترتيب الصارم مع احترام تأخير إعادة المحاولة */
export function buildOutboxBatch(
  db: DB,
  limit = 50,
): { envelopes: SyncEventEnvelope[]; rows: OutboxRow[]; blockedByRetry: boolean } {
  const rows = db
    .prepare(
      `SELECT * FROM outbox
       WHERE status IN ('pending', 'failed', 'sending')
       ORDER BY seq ASC`,
    )
    .all() as OutboxRow[];
  const now = Date.now();
  const picked: OutboxRow[] = [];
  let blockedByRetry = false;
  for (const row of rows) {
    if (picked.length >= limit) break;
    if (row.next_attempt_at) {
      const at = Date.parse(row.next_attempt_at);
      if (Number.isFinite(at) && at > now) {
        blockedByRetry = true;
        break;
      }
    }
    picked.push(row);
  }
  return {
    envelopes: picked.map(rowToEnvelope),
    rows: picked,
    blockedByRetry,
  };
}

export function buildBatchRequest(
  envelopes: SyncEventEnvelope[],
  deviceState: { catalogVersion: number; appVersion: string; pendingOutbox: number },
): SyncBatchRequest {
  return {
    events: envelopes,
    deviceState,
  };
}

/** تسجيل تعارض محلياً (داخل معاملة) */
export function recordLocalConflict(
  db: DB,
  input: {
    opId: string;
    type: string;
    seq: number;
    code: string;
    message: string;
    payload?: unknown;
    occurredAt?: string | null;
  },
): string {
  const now = nowIso();
  const id = newId();
  db.prepare(
    `INSERT INTO conflicts (id, op_id, type, seq, code, message, payload, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)
     ON CONFLICT(op_id) DO UPDATE SET
       code = excluded.code,
       message = excluded.message,
       payload = excluded.payload
     WHERE conflicts.status = 'open'`,
  ).run(
    id,
    input.opId,
    input.type,
    input.seq,
    input.code,
    input.message,
    input.payload === undefined ? null : JSON.stringify(input.payload),
    now,
  );
  return id;
}

function updateLinkedEntityOnSuccess(db: DB, row: OutboxRow, ack: SyncEventAck): void {
  const result = (ack.result ?? {}) as Record<string, unknown>;
  switch (row.type) {
    case 'sale.created': {
      const serverInvoiceId = ack.serverId ?? (typeof result.invoiceId === 'string' ? result.invoiceId : null);
      const invoiceNo = ack.serverReference ?? (typeof result.invoiceNo === 'string' ? result.invoiceNo : null);
      db.prepare(
        `UPDATE outbox SET server_id = ?, server_reference = ?, result = ? WHERE op_id = ?`,
      ).run(ack.serverId ?? null, ack.serverReference ?? null, JSON.stringify(ack.result ?? null), row.op_id);
      // العميل السابق (قبل التحديث) لتعديل رصيده الآجل مرة واحدة فقط
      const previousSale = db
        .prepare('SELECT customer_id, receivable_minor, sync_status FROM sales WHERE op_id = ?')
        .get(row.op_id) as
        | { customer_id: string | null; receivable_minor: number; sync_status: string }
        | undefined;
      db.prepare(
        `UPDATE sales SET server_invoice_id = ?, invoice_no = ?, sync_status = 'synced',
                sync_message = NULL, sync_conflict_code = NULL
         WHERE op_id = ?`,
      ).run(serverInvoiceId, invoiceNo, row.op_id);
      if (
        previousSale &&
        previousSale.sync_status !== 'synced' &&
        previousSale.customer_id &&
        previousSale.receivable_minor > 0
      ) {
        db.prepare('UPDATE customers SET balance_minor = balance_minor + ? WHERE id = ?').run(
          previousSale.receivable_minor,
          previousSale.customer_id,
        );
      }
      // خصم الاستهلاك من رصيد المخصصات المخزن (ستُحدَّث اللقطة من الخادم فوراً بعد الدفعة)
      const payload = parseJson<Record<string, unknown>>(row.payload, {});
      const lines = Array.isArray(payload.lines) ? (payload.lines as Array<Record<string, unknown>>) : [];
      const consumed = lines
        .filter((line) => typeof line.grantId === 'string' && line.grantId)
        .map((line) => ({ grantId: String(line.grantId), qty: toInt(line.qty) }));
      applyServerConsumption(db, consumed);
      break;
    }
    case 'return.created': {
      const previousReturn = db
        .prepare(
          `SELECT r.refund_method, r.total_minor, r.sync_status, s.customer_id AS customer_id
           FROM returns r LEFT JOIN sales s ON s.id = r.sale_id WHERE r.op_id = ?`,
        )
        .get(row.op_id) as
        | { refund_method: string; total_minor: number; sync_status: string; customer_id: string | null }
        | undefined;
      db.prepare(
        `UPDATE outbox SET server_id = ?, server_reference = ?, result = ? WHERE op_id = ?`,
      ).run(ack.serverId ?? null, ack.serverReference ?? null, JSON.stringify(ack.result ?? null), row.op_id);
      db.prepare(
        `UPDATE returns SET server_return_id = ?, return_no = ?, sync_status = 'synced', sync_message = NULL
         WHERE op_id = ?`,
      ).run(
        ack.serverId ?? (typeof result.returnId === 'string' ? result.returnId : null),
        ack.serverReference ?? (typeof result.returnNo === 'string' ? result.returnNo : null),
        row.op_id,
      );
      // الاسترداد كرصيد للعميل يخفض رصيده المستحق على الخادم (قد يصبح سالباً = رصيد لصالح العميل)
      if (
        previousReturn &&
        previousReturn.sync_status !== 'synced' &&
        previousReturn.refund_method === 'credit' &&
        previousReturn.customer_id &&
        previousReturn.total_minor > 0
      ) {
        db.prepare('UPDATE customers SET balance_minor = balance_minor - ? WHERE id = ?').run(
          previousReturn.total_minor,
          previousReturn.customer_id,
        );
      }
      break;
    }
    case 'shift.opened': {
      db.prepare(
        `UPDATE outbox SET server_id = ?, server_reference = ?, result = ? WHERE op_id = ?`,
      ).run(ack.serverId ?? null, ack.serverReference ?? null, JSON.stringify(ack.result ?? null), row.op_id);
      const shiftId = ack.serverId ?? (typeof result.shiftId === 'string' ? result.shiftId : null);
      if (shiftId) {
        db.prepare(`UPDATE shifts SET server_id = ? WHERE open_op_id = ?`).run(shiftId, row.op_id);
      }
      break;
    }
    case 'shift.closed': {
      db.prepare(
        `UPDATE outbox SET server_id = ?, server_reference = ?, result = ? WHERE op_id = ?`,
      ).run(ack.serverId ?? null, ack.serverReference ?? null, JSON.stringify(ack.result ?? null), row.op_id);
      const expected = typeof result.expectedCashMinor === 'number' ? result.expectedCashMinor : null;
      const counted = typeof result.countedCashMinor === 'number' ? result.countedCashMinor : null;
      const difference = typeof result.differenceMinor === 'number' ? result.differenceMinor : null;
      db.prepare(
        `UPDATE shifts SET sync_status = 'synced',
           expected_cash_minor = COALESCE(?, expected_cash_minor),
           counted_cash_minor = COALESCE(?, counted_cash_minor),
           difference_minor = COALESCE(?, difference_minor)
         WHERE close_op_id = ?`,
      ).run(expected, counted, difference, row.op_id);
      break;
    }
    case 'cash.movement': {
      db.prepare(
        `UPDATE outbox SET server_id = ?, server_reference = ?, result = ? WHERE op_id = ?`,
      ).run(ack.serverId ?? null, ack.serverReference ?? null, JSON.stringify(ack.result ?? null), row.op_id);
      db.prepare(
        `UPDATE cash_movements SET sync_status = 'synced', sync_message = NULL WHERE op_id = ?`,
      ).run(row.op_id);
      break;
    }
    case 'customer.created': {
      db.prepare(
        `UPDATE outbox SET server_id = ?, server_reference = ?, result = ? WHERE op_id = ?`,
      ).run(ack.serverId ?? null, ack.serverReference ?? null, JSON.stringify(ack.result ?? null), row.op_id);
      const customerId = typeof result.customerId === 'string' ? result.customerId : ack.serverId ?? null;
      const code = typeof result.code === 'string' ? result.code : ack.serverReference ?? null;
      const payload = parseJson<Record<string, unknown>>(row.payload, {});
      const localId = typeof payload.localId === 'string' ? payload.localId : null;
      if (customerId && localId) {
        // إزالة النسخة المكررة التي قد يكون bootstrap أدخلها بنفس معرّف الخادم
        db.prepare(`DELETE FROM customers WHERE id = ? AND id <> ?`).run(customerId, localId);
        db.prepare(
          `UPDATE customers SET server_id = ?, code = COALESCE(?, code), pending_sync = 0 WHERE id = ?`,
        ).run(customerId, code, localId);
      }
      break;
    }
    default: {
      db.prepare(
        `UPDATE outbox SET server_id = ?, server_reference = ?, result = ? WHERE op_id = ?`,
      ).run(ack.serverId ?? null, ack.serverReference ?? null, JSON.stringify(ack.result ?? null), row.op_id);
    }
  }
}

function markLinkedEntityConflict(db: DB, row: OutboxRow, code: string, message: string): void {
  switch (row.type) {
    case 'sale.created':
      db.prepare(
        `UPDATE sales SET sync_status = 'conflict', sync_conflict_code = ?, sync_message = ? WHERE op_id = ?`,
      ).run(code, message, row.op_id);
      break;
    case 'return.created':
      db.prepare(`UPDATE returns SET sync_status = 'conflict', sync_message = ? WHERE op_id = ?`).run(
        message,
        row.op_id,
      );
      break;
    case 'shift.opened':
    case 'shift.closed':
      db.prepare(
        `UPDATE shifts SET sync_status = 'conflict' WHERE open_op_id = ? OR close_op_id = ?`,
      ).run(row.op_id, row.op_id);
      break;
    case 'cash.movement':
      db.prepare(`UPDATE cash_movements SET sync_status = 'conflict', sync_message = ? WHERE op_id = ?`).run(
        message,
        row.op_id,
      );
      break;
    default:
      break;
  }
}

export interface ApplyBatchOutcome extends SyncRunResult {
  needsGrantRefresh: boolean;
  catalogChanged: boolean;
  sequenceGapBlocked: boolean;
}

/**
 * يطبّق استجابات دفعة المزامنة على قاعدة البيانات المحلية داخل معاملة واحدة.
 */
export function applySyncResponse(
  db: DB,
  request: SyncBatchRequest,
  response: SyncBatchResponse,
): ApplyBatchOutcome {
  const now = nowIso();
  const outcome: ApplyBatchOutcome = {
    ok: true,
    pushed: request.events.length,
    processed: 0,
    duplicates: 0,
    conflicts: 0,
    failed: 0,
    pulledGrants: 0,
    acknowledgedGrants: 0,
    catalogUpdated: false,
    needsGrantRefresh: false,
    catalogChanged: false,
    sequenceGapBlocked: false,
  };
  const eventByOpId = new Map(request.events.map((event) => [event.opId, event]));
  const selectOutbox = db.prepare('SELECT * FROM outbox WHERE op_id = ?');

  const tx = db.transaction(() => {
    for (const ack of response.acks ?? []) {
      const row = selectOutbox.get(ack.opId) as OutboxRow | undefined;
      const event = eventByOpId.get(ack.opId);
      if (!row || row.status === 'done') continue;
      const seq = Number.isFinite(ack.seq) ? ack.seq : row.seq;

      if (ack.status === 'processed' || ack.status === 'duplicate') {
        if (ack.status === 'processed') outcome.processed += 1;
        else outcome.duplicates += 1;
        db.prepare(
          `UPDATE outbox SET status = 'done', server_id = ?, server_reference = ?, result = ?,
             last_error = NULL, conflict_code = NULL, conflict_message = NULL, updated_at = ?
           WHERE op_id = ?`,
        ).run(ack.serverId ?? null, ack.serverReference ?? null, JSON.stringify(ack.result ?? null), now, row.op_id);
        updateLinkedEntityOnSuccess(db, row, ack);
        if (row.type === 'sale.created' || row.type === 'return.created') {
          outcome.needsGrantRefresh = true;
        }
        setMeta(db, 'last_server_seq', String(Math.max(getMetaInt(db, 'last_server_seq', 0), seq)));
        setMeta(db, 'next_outbox_seq', String(Math.max(getMetaInt(db, 'next_outbox_seq', 1), seq + 1)));
        continue;
      }

      if (ack.status === 'conflict') {
        const code = ack.conflictCode || 'SYNC_CONFLICT';
        const message = ack.message || 'تعارض في مزامنة العملية';
        const isGap = code === 'SYNC_SEQUENCE_GAP';
        outcome.conflicts += 1;
        if (isGap) outcome.sequenceGapBlocked = true;
        db.prepare(
          `UPDATE outbox SET status = 'conflict', conflict_code = ?, conflict_message = ?,
             server_reference = COALESCE(?, server_reference), result = ?, updated_at = ?
           WHERE op_id = ?`,
        ).run(code, message, ack.serverReference ?? null, JSON.stringify(ack.result ?? null), now, row.op_id);
        recordLocalConflict(db, {
          opId: row.op_id,
          type: row.type,
          seq,
          code,
          message,
          payload: parseJson<Record<string, unknown>>(row.payload, {}),
          occurredAt: event?.occurredAt ?? row.occurred_at,
        });
        markLinkedEntityConflict(db, row, code, message);
        if (!isGap) {
          // الخادم يتقدم بالتسلسل عند التعارضات التجارية (وليس عند فجوة التسلسل)
          setMeta(db, 'last_server_seq', String(Math.max(getMetaInt(db, 'last_server_seq', 0), seq)));
          setMeta(db, 'next_outbox_seq', String(Math.max(getMetaInt(db, 'next_outbox_seq', 1), seq + 1)));
        } else {
          // فجوة تسلسل: لا يتقدم الخادم ولا يمكن متابعة الإرسال تلقائياً؛ يتطلب تدخلاً إدارياً
          setMeta(db, 'sync_blocked_reason', 'SYNC_SEQUENCE_GAP');
        }
        continue;
      }

      // failed
      outcome.failed += 1;
      const attempts = row.attempts + 1;
      const delay = retryDelayMs(attempts);
      const nextAttempt = new Date(Date.now() + delay).toISOString();
      db.prepare(
        `UPDATE outbox SET status = 'failed', attempts = ?, last_error = ?, next_attempt_at = ?, updated_at = ?
         WHERE op_id = ?`,
      ).run(attempts, ack.message ?? 'فشل في المزامنة', nextAttempt, now, row.op_id);
    }

    const respLastSeq =
      typeof (response as unknown as { lastSeq?: number }).lastSeq === 'number'
        ? (response as unknown as { lastSeq: number }).lastSeq
        : 0;
    if (!outcome.sequenceGapBlocked) {
      setMeta(db, 'last_server_seq', String(Math.max(getMetaInt(db, 'last_server_seq', 0), respLastSeq)));
    }
    if (typeof response.catalogVersion === 'number') {
      const localCatalog = getMetaInt(db, 'catalog_version', 0);
      if (response.catalogVersion > localCatalog) {
        outcome.catalogChanged = true;
        setMeta(db, 'catalog_changed_remote', String(response.catalogVersion));
      }
    }
    setMeta(db, 'last_outbox_push_at', now);
    db.prepare(`INSERT INTO sync_log (at, direction, status, detail) VALUES (?, 'push', ?, ?)`).run(
      now,
      outcome.failed > 0 ? 'partial' : outcome.conflicts > 0 ? 'conflict' : 'ok',
      `processed=${outcome.processed} duplicate=${outcome.duplicates} conflict=${outcome.conflicts} failed=${outcome.failed}`,
    );
  });
  tx();

  outcome.ok = outcome.failed === 0 && !outcome.sequenceGapBlocked;
  if (outcome.failed > 0) {
    outcome.message = 'تعذرت مزامنة بعض العمليات؛ ستُعاد المحاولة تلقائياً';
  } else if (outcome.sequenceGapBlocked) {
    outcome.message = 'فجوة في تسلسل المزامنة: يلزم تدخل إداري لإعادة الضبط';
  } else if (outcome.conflicts > 0) {
    outcome.message = 'تمت مزامنة الدفعة مع وجود تعارضات تحتاج مراجعة';
  }
  return outcome;
}

export function listOutboxViews(db: DB, limit = 100): OutboxEventView[] {
  const rows = db
    .prepare(
      `SELECT op_id, seq, type, status, attempts, last_error, conflict_code, conflict_message, created_at, occurred_at
       FROM outbox ORDER BY seq DESC LIMIT ?`,
    )
    .all(limit) as Array<{
    op_id: string;
    seq: number;
    type: string;
    status: string;
    attempts: number;
    last_error: string | null;
    conflict_code: string | null;
    conflict_message: string | null;
    created_at: string;
    occurred_at: string;
  }>;
  return rows.map((row) => ({
    opId: row.op_id,
    seq: row.seq,
    type: row.type,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error ?? row.conflict_message ?? null,
    conflictCode: row.conflict_code,
    createdAt: row.created_at,
    occurredAt: row.occurred_at,
  }));
}

export function countOutboxByStatus(db: DB): { pending: number; failed: number; conflict: number } {
  const rows = db.prepare(`SELECT status, COUNT(*) AS c FROM outbox GROUP BY status`).all() as Array<{
    status: string;
    c: number;
  }>;
  const map = new Map(rows.map((r) => [r.status, Number(r.c)]));
  return {
    pending: (map.get('pending') ?? 0) + (map.get('sending') ?? 0),
    failed: map.get('failed') ?? 0,
    conflict: map.get('conflict') ?? 0,
  };
}

export function countOpenConflicts(db: DB): number {
  const row = db.prepare(`SELECT COUNT(*) AS c FROM conflicts WHERE status = 'open'`).get() as { c: number };
  return Number(row.c) || 0;
}

/** هل توجد أحداث غير منتهية تسبق هذا الحدث؟ يُستخدم للتسلسل الصارم */
export function hasUnfinishedBefore(db: DB, seq: number): boolean {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c FROM outbox
       WHERE seq < ? AND status IN ('pending','sending','failed')`,
    )
    .get(seq) as { c: number };
  return Number(row.c) > 0;
}
