import type { DB } from '../db/database.js';
import type {
  CashMovementInput,
  CashMovementView,
  ClosingShiftInput,
  OpeningShiftInput,
  ShiftView,
} from '../../shared/types.js';
import { conflict, notFound, badRequest } from './errors.js';
import { enqueueOutbox } from './outbox.js';
import { newId, nowIso, toInt } from './util.js';
import { getDeviceInfo } from './bootstrap.js';

interface ShiftRow {
  id: string;
  server_id: string | null;
  open_op_id: string;
  cashier_id: string;
  cashier_name: string;
  register_name: string | null;
  opening_float_minor: number;
  counted_cash_minor: number | null;
  expected_cash_minor: number | null;
  difference_minor: number | null;
  status: 'open' | 'closed';
  opened_at: string;
  closed_at: string | null;
  notes: string | null;
  close_note: string | null;
  close_op_id: string | null;
  sync_status: string;
  created_at: string;
}

export interface ShiftTotals {
  invoiceCount: number;
  totalSalesMinor: number;
  cashSalesMinor: number;
  cardSalesMinor: number;
  otherSalesMinor: number;
  cashRefundsMinor: number;
  cashInMinor: number;
  cashOutMinor: number;
}

export function computeShiftTotals(db: DB, shiftId: string): ShiftTotals {
  const sales = db
    .prepare(
      `SELECT COUNT(*) AS invoice_count,
              COALESCE(SUM(total_minor), 0) AS total_sales,
              COALESCE(SUM(cash_net_minor), 0) AS cash_sales,
              COALESCE(SUM(card_net_minor), 0) AS card_sales,
              COALESCE(SUM(other_net_minor), 0) AS other_sales
       FROM sales WHERE shift_id = ? AND status != 'void'`,
    )
    .get(shiftId) as {
    invoice_count: number;
    total_sales: number;
    cash_sales: number;
    card_sales: number;
    other_sales: number;
  };
  const refunds = db
    .prepare(
      `SELECT COALESCE(SUM(total_minor), 0) AS cash_refunds
       FROM returns
       WHERE shift_id = ? AND refund_method = 'cash'
         AND status NOT IN ('rejected', 'cancelled')`,
    )
    .get(shiftId) as { cash_refunds: number };
  const movements = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN direction = 'in' THEN amount_minor ELSE 0 END), 0) AS cash_in,
         COALESCE(SUM(CASE WHEN direction = 'out' THEN amount_minor ELSE 0 END), 0) AS cash_out
       FROM cash_movements WHERE shift_id = ?`,
    )
    .get(shiftId) as { cash_in: number; cash_out: number };
  return {
    invoiceCount: Number(sales.invoice_count) || 0,
    totalSalesMinor: Number(sales.total_sales) || 0,
    cashSalesMinor: Number(sales.cash_sales) || 0,
    cardSalesMinor: Number(sales.card_sales) || 0,
    otherSalesMinor: Number(sales.other_sales) || 0,
    cashRefundsMinor: Number(refunds.cash_refunds) || 0,
    cashInMinor: Number(movements.cash_in) || 0,
    cashOutMinor: Number(movements.cash_out) || 0,
  };
}

export function expectedCashForShift(db: DB, shiftId: string): number {
  const row = db.prepare('SELECT opening_float_minor FROM shifts WHERE id = ?').get(shiftId) as
    | { opening_float_minor: number }
    | undefined;
  if (!row) throw notFound('الوردية غير موجودة', 'SHIFT_NOT_FOUND');
  const totals = computeShiftTotals(db, shiftId);
  return (
    row.opening_float_minor +
    totals.cashSalesMinor -
    totals.cashRefundsMinor +
    totals.cashInMinor -
    totals.cashOutMinor
  );
}

function rowToShiftView(db: DB, row: ShiftRow): ShiftView {
  const totals = computeShiftTotals(db, row.id);
  const expectedNow = expectedCashForShift(db, row.id);
  return {
    id: row.id,
    serverId: row.server_id,
    openOpId: row.open_op_id,
    cashierId: row.cashier_id,
    cashierName: row.cashier_name,
    registerName: row.register_name ?? '',
    openingFloatMinor: row.opening_float_minor,
    countedCashMinor: row.counted_cash_minor,
    expectedCashMinor: row.expected_cash_minor,
    differenceMinor: row.difference_minor,
    status: row.status,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    cashSalesMinor: totals.cashSalesMinor,
    cardSalesMinor: totals.cardSalesMinor,
    otherSalesMinor: totals.otherSalesMinor,
    totalSalesMinor: totals.totalSalesMinor,
    cashRefundsMinor: totals.cashRefundsMinor,
    cashInMinor: totals.cashInMinor,
    cashOutMinor: totals.cashOutMinor,
    invoiceCount: totals.invoiceCount,
    syncStatus: row.sync_status,
    note: row.close_note ?? row.notes ?? null,
    expectedCashNowMinor: row.status === 'open' ? expectedNow : row.expected_cash_minor ?? expectedNow,
  };
}

export function getOpenShift(db: DB): ShiftView | null {
  const row = db.prepare(`SELECT * FROM shifts WHERE status = 'open' ORDER BY opened_at DESC LIMIT 1`).get() as
    | ShiftRow
    | undefined;
  return row ? rowToShiftView(db, row) : null;
}

export function requireOpenShift(db: DB): ShiftView {
  const shift = getOpenShift(db);
  if (!shift) throw conflict('لا توجد وردية مفتوحة؛ افتح وردية أولاً', 'SHIFT_NOT_OPEN');
  return shift;
}

export function getShiftById(db: DB, id: string): ShiftView {
  const row = db.prepare('SELECT * FROM shifts WHERE id = ?').get(id) as ShiftRow | undefined;
  if (!row) throw notFound('الوردية غير موجودة', 'SHIFT_NOT_FOUND');
  return rowToShiftView(db, row);
}

export interface ShiftActor {
  id: string;
  username: string;
  fullName: string;
}

export function openShift(db: DB, actor: ShiftActor, input: OpeningShiftInput): ShiftView {
  const float = input.openingFloatMinor;
  if (!Number.isInteger(float) || float < 0) {
    throw badRequest('مبلغ النقدية الافتتاحية غير صالح', 'INVALID_AMOUNT');
  }
  const registerName =
    typeof input.registerName === 'string' && input.registerName.trim()
      ? input.registerName.trim()
      : getDeviceInfo(db)?.name ?? 'نقطة البيع';
  const tx = db.transaction((): ShiftView => {
    const existing = db.prepare(`SELECT id FROM shifts WHERE status = 'open' LIMIT 1`).get();
    if (existing) throw conflict('توجد وردية مفتوحة بالفعل؛ أغلقها قبل فتح وردية جديدة', 'SHIFT_ALREADY_OPEN');
    const shiftId = newId();
    const openedAt = nowIso();
    const enqueued = enqueueOutbox(db, {
      type: 'shift.opened',
      occurredAt: openedAt,
      payload: {
        localShiftId: shiftId,
        cashierId: actor.id,
        cashierUsername: actor.username,
        cashierName: actor.fullName,
        openingFloatMinor: float,
        registerName,
        openedAt,
        notes: input.notes?.trim() || undefined,
      },
    });
    db.prepare(
      `INSERT INTO shifts (id, open_op_id, cashier_id, cashier_name, register_name, opening_float_minor,
         status, opened_at, notes, sync_status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, 'pending', ?)`,
    ).run(
      shiftId,
      enqueued.opId,
      actor.id,
      actor.fullName,
      registerName,
      float,
      openedAt,
      input.notes?.trim() || null,
      openedAt,
    );
    return getShiftById(db, shiftId);
  });
  return tx();
}

export function closeShift(db: DB, input: ClosingShiftInput): ShiftView {
  if (!Number.isInteger(input.countedCashMinor) || input.countedCashMinor < 0) {
    throw badRequest('مبلغ النقدية المعدود غير صالح', 'INVALID_AMOUNT');
  }
  const tx = db.transaction((): ShiftView => {
    const row = db.prepare(`SELECT * FROM shifts WHERE status = 'open' ORDER BY opened_at DESC LIMIT 1`).get() as
      | ShiftRow
      | undefined;
    if (!row) throw conflict('لا توجد وردية مفتوحة لإغلاقها', 'SHIFT_NOT_OPEN');
    const expected = expectedCashForShift(db, row.id);
    const difference = input.countedCashMinor - expected;
    const closedAt = nowIso();
    const enqueued = enqueueOutbox(db, {
      type: 'shift.closed',
      occurredAt: closedAt,
      payload: {
        shiftOpId: row.open_op_id,
        shiftId: row.server_id ?? undefined,
        countedCashMinor: input.countedCashMinor,
        note: input.note?.trim() || undefined,
        closedAt,
      },
    });
    db.prepare(
      `UPDATE shifts SET status = 'closed', closed_at = ?, counted_cash_minor = ?, expected_cash_minor = ?,
         difference_minor = ?, close_note = ?, close_op_id = ?, sync_status = 'pending'
       WHERE id = ?`,
    ).run(
      closedAt,
      input.countedCashMinor,
      expected,
      difference,
      input.note?.trim() || null,
      enqueued.opId,
      row.id,
    );
    return getShiftById(db, row.id);
  });
  return tx();
}

export function addCashMovement(db: DB, input: CashMovementInput): CashMovementView {
  if (input.direction !== 'in' && input.direction !== 'out') {
    throw badRequest('اتجاه الحركة النقدية غير صالح', 'INVALID_DIRECTION');
  }
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw badRequest('مبلغ الحركة النقدية يجب أن يكون أكبر من صفر', 'INVALID_AMOUNT');
  }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 2) throw badRequest('سبب الحركة النقدية مطلوب', 'REASON_REQUIRED');
  const tx = db.transaction((): CashMovementView => {
    const shift = db.prepare(`SELECT * FROM shifts WHERE status = 'open' ORDER BY opened_at DESC LIMIT 1`).get() as
      | ShiftRow
      | undefined;
    if (!shift) throw conflict('لا توجد وردية مفتوحة لتسجيل الحركة النقدية', 'SHIFT_NOT_OPEN');
    const id = newId();
    const occurredAt = nowIso();
    const enqueued = enqueueOutbox(db, {
      type: 'cash.movement',
      occurredAt,
      payload: {
        shiftOpId: shift.open_op_id,
        shiftId: shift.server_id ?? undefined,
        direction: input.direction,
        amountMinor: input.amountMinor,
        reason,
        occurredAt,
      },
    });
    db.prepare(
      `INSERT INTO cash_movements (id, op_id, shift_id, direction, amount_minor, reason, occurred_at, sync_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
    ).run(id, enqueued.opId, shift.id, input.direction, input.amountMinor, reason, occurredAt);
    return {
      id,
      shiftId: shift.id,
      direction: input.direction,
      amountMinor: input.amountMinor,
      reason,
      occurredAt,
      syncStatus: 'pending',
      opId: enqueued.opId,
      syncMessage: null,
    };
  });
  return tx();
}

export function listCashMovements(db: DB, shiftId: string): CashMovementView[] {
  const rows = db
    .prepare('SELECT * FROM cash_movements WHERE shift_id = ? ORDER BY occurred_at DESC, op_id DESC')
    .all(shiftId) as Array<{
    id: string;
    op_id: string;
    shift_id: string;
    direction: 'in' | 'out';
    amount_minor: number;
    reason: string;
    occurred_at: string;
    sync_status: string;
    sync_message: string | null;
  }>;
  return rows.map((row) => ({
    id: row.id,
    shiftId: row.shift_id,
    direction: row.direction,
    amountMinor: row.amount_minor,
    reason: row.reason,
    occurredAt: row.occurred_at,
    syncStatus: row.sync_status,
    opId: row.op_id,
    syncMessage: row.sync_message,
  }));
}

export function listShiftHistory(db: DB, limit = 50): ShiftView[] {
  const rows = db.prepare('SELECT * FROM shifts ORDER BY opened_at DESC LIMIT ?').all(limit) as ShiftRow[];
  return rows.map((row) => rowToShiftView(db, row));
}

export function toIntAmount(value: unknown): number {
  return toInt(value);
}
