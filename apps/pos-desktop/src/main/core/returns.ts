import type { DB } from '../db/database.js';
import { getMetaInt, setMeta } from '../db/migrations.js';
import type { ReturnInput, ReturnView } from '../../shared/types.js';
import { requireSession } from './auth.js';
import { badRequest, conflict, notFound } from './errors.js';
import { enqueueOutbox } from './outbox.js';
import { requireOpenShift } from './shifts.js';
import { newId, newOpId, nowIso } from './util.js';

interface SaleRow {
  id: string;
  op_id: string;
  local_invoice_no: string;
  server_invoice_id: string | null;
  customer_id: string | null;
  status: string;
  shift_id: string | null;
}

interface SaleLineRow {
  id: string;
  sale_id: string;
  variant_id: string;
  sku: string;
  product_name: string;
  qty: number;
  returned_qty: number;
  returned_net_minor: number;
  returned_tax_minor: number;
  returned_total_minor: number;
  net_minor: number;
  tax_minor: number;
  total_minor: number;
}

const REFUND_METHODS = new Set(['cash', 'card', 'bank_transfer', 'credit']);

function nextLocalReturnNo(db: DB): string {
  // عدّاد مستقل لكل جهاز
  const key = 'return_counter';
  const next = getMetaInt(db, key, 0) + 1;
  setMeta(db, key, String(next));
  return `RET-POS-${String(next).padStart(6, '0')}`;
}

/**
 * إنشاء مرتجع محلي بحالة "بانتظار الفحص" مع قيد حدث return.created.
 * الاسترداد النقدي يُخصم من النقدية المتوقعة للوردية الحالية.
 */
export function createReturn(db: DB, input: ReturnInput): ReturnView {
  const session = requireSession(db);
  const shift = requireOpenShift(db);
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 3) throw badRequest('سبب الإرجاع مطلوب (3 أحرف على الأقل)', 'REASON_REQUIRED');
  if (!REFUND_METHODS.has(input.refundMethod)) {
    throw badRequest('طريقة الاسترداد غير صالحة', 'INVALID_REFUND_METHOD');
  }
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw badRequest('حدد بنداً واحداً على الأقل للإرجاع', 'EMPTY_RETURN');
  }
  const requested = new Map<string, number>();
  for (const line of input.lines) {
    const qty = Number(line.qty);
    if (!Number.isInteger(qty) || qty <= 0) {
      throw badRequest('كمية الإرجاع يجب أن تكون عدداً صحيحاً أكبر من صفر', 'INVALID_QTY');
    }
    requested.set(line.saleLineId, (requested.get(line.saleLineId) ?? 0) + qty);
  }

  const tx = db.transaction((): ReturnView => {
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(input.saleId) as SaleRow | undefined;
    if (!sale) throw notFound('الفاتورة الأصلية غير موجودة', 'INVOICE_NOT_FOUND');
    if (sale.status === 'void') {
      throw conflict('لا يمكن إرجاع بنود فاتورة ملغاة', 'INVOICE_VOID');
    }
    if (sale.status !== 'posted' && sale.status !== 'partially_returned') {
      throw conflict('الفاتورة غير قابلة للإرجاع في حالتها الحالية', 'INVOICE_NOT_RETURNABLE');
    }
    if (input.refundMethod === 'credit' && !sale.customer_id) {
      throw badRequest('الاسترداد كرصيد للعميل يتطلب فاتورة مسجلة على عميل', 'CREDIT_REQUIRES_CUSTOMER');
    }

    const returnId = newId();
    const opId = newOpId();
    const occurredAt = nowIso();
    const localReturnNo = nextLocalReturnNo(db);

    let subtotalMinor = 0;
    let taxMinorTotal = 0;
    let totalMinor = 0;
    const variantQty = new Map<string, number>();
    const computedLines: Array<{
      id: string;
      saleLine: SaleLineRow;
      qty: number;
      netMinor: number;
      taxMinor: number;
      totalMinor: number;
    }> = [];

    for (const [saleLineId, qty] of requested) {
      const line = db
        .prepare('SELECT * FROM sale_lines WHERE id = ? AND sale_id = ?')
        .get(saleLineId, sale.id) as SaleLineRow | undefined;
      if (!line) throw notFound('بند الفاتورة غير موجود', 'SALE_LINE_NOT_FOUND');
      const remainingQty = line.qty - line.returned_qty;
      if (qty > remainingQty) {
        throw conflict(
          `كمية الإرجاع (${qty}) تتجاوز الكمية المتبقية القابلة للإرجاع (${Math.max(0, remainingQty)}) للصنف ${line.sku}`,
          'RETURN_EXCEEDS_SOLD',
          { saleLineId, requestedQty: qty, remainingQty },
        );
      }
      const remainingTotal = line.total_minor - line.returned_total_minor;
      const remainingNet = line.net_minor - line.returned_net_minor;
      const remainingTax = line.tax_minor - line.returned_tax_minor;
      let refundTotal: number;
      let refundNet: number;
      let refundTax: number;
      if (qty === remainingQty) {
        refundTotal = remainingTotal;
        refundNet = remainingNet;
        refundTax = remainingTax;
      } else {
        refundTotal = Math.min(remainingTotal, Math.round((line.total_minor * qty) / line.qty));
        refundNet =
          line.total_minor > 0 ? Math.min(remainingNet, Math.round((refundTotal * line.net_minor) / line.total_minor)) : 0;
        refundTax = Math.max(0, Math.min(remainingTax, refundTotal - refundNet));
        refundNet = refundTotal - refundTax;
      }
      db.prepare(
        `UPDATE sale_lines
         SET returned_qty = returned_qty + ?, returned_net_minor = returned_net_minor + ?,
             returned_tax_minor = returned_tax_minor + ?, returned_total_minor = returned_total_minor + ?
         WHERE id = ? AND returned_qty = ?`,
      ).run(qty, refundNet, refundTax, refundTotal, line.id, line.returned_qty);
      subtotalMinor += refundNet;
      taxMinorTotal += refundTax;
      totalMinor += refundTotal;
      variantQty.set(line.variant_id, (variantQty.get(line.variant_id) ?? 0) + qty);
      computedLines.push({
        id: newId(),
        saleLine: line,
        qty,
        netMinor: refundNet,
        taxMinor: refundTax,
        totalMinor: refundTotal,
      });
    }

    db.prepare(
      `INSERT INTO returns (
        id, op_id, local_return_no, sale_id, shift_id, shift_op_id, reason, refund_method,
        total_minor, subtotal_minor, tax_minor, status, sync_status, note, occurred_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_inspection', 'pending', ?, ?, ?)`,
    ).run(
      returnId,
      opId,
      localReturnNo,
      sale.id,
      shift.id,
      shift.openOpId,
      reason,
      input.refundMethod,
      totalMinor,
      subtotalMinor,
      taxMinorTotal,
      input.note?.trim() || null,
      occurredAt,
      occurredAt,
    );
    const insReturnLine = db.prepare(
      `INSERT INTO return_lines (id, return_id, sale_line_id, variant_id, sku, product_name, qty, net_minor, tax_minor, total_minor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const line of computedLines) {
      insReturnLine.run(
        line.id,
        returnId,
        line.saleLine.id,
        line.saleLine.variant_id,
        line.saleLine.sku,
        line.saleLine.product_name,
        line.qty,
        line.netMinor,
        line.taxMinor,
        line.totalMinor,
      );
    }

    // تحديث حالة الفاتورة المحلية
    const lines = db.prepare('SELECT qty, returned_qty FROM sale_lines WHERE sale_id = ?').all(sale.id) as Array<{
      qty: number;
      returned_qty: number;
    }>;
    const allReturned = lines.every((l) => l.returned_qty >= l.qty);
    db.prepare('UPDATE sales SET status = ? WHERE id = ?').run(
      allReturned ? 'fully_returned' : 'partially_returned',
      sale.id,
    );

    const payload: Record<string, unknown> = {
      invoiceOpId: sale.op_id,
      invoiceId: sale.server_invoice_id ?? undefined,
      localInvoiceNo: sale.local_invoice_no,
      shiftOpId: shift.openOpId,
      lines: Array.from(variantQty.entries()).map(([variantId, qty]) => ({ variantId, qty })),
      reason,
      refundMethod: input.refundMethod,
      note: input.note?.trim() || undefined,
      occurredAt,
      cashierName: session.cashier.fullName,
    };
    enqueueOutbox(db, { type: 'return.created', payload, occurredAt, opId });
    return getReturn(db, returnId);
  });
  return tx.immediate();
}

interface ReturnRow {
  id: string;
  op_id: string;
  local_return_no: string;
  server_return_id: string | null;
  return_no: string | null;
  sale_id: string;
  local_invoice_no?: string | null;
  occurred_at: string;
  status: string;
  sync_status: string;
  reason: string;
  refund_method: string;
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  sync_message: string | null;
}

function listReturnLines(db: DB, returnId: string): ReturnView['lines'] {
  const rows = db
    .prepare('SELECT product_name, sku, qty, total_minor FROM return_lines WHERE return_id = ? ORDER BY rowid ASC')
    .all(returnId) as Array<{ product_name: string; sku: string; qty: number; total_minor: number }>;
  return rows.map((row) => ({
    productName: row.product_name,
    sku: row.sku,
    qty: row.qty,
    totalMinor: row.total_minor,
  }));
}

function rowToReturn(db: DB, row: ReturnRow): ReturnView {
  return {
    id: row.id,
    localReturnNo: row.local_return_no,
    returnNo: row.return_no,
    saleId: row.sale_id,
    localInvoiceNo: row.local_invoice_no ?? null,
    occurredAt: row.occurred_at,
    status: row.status,
    syncStatus: row.sync_status,
    reason: row.reason,
    refundMethod: row.refund_method,
    totalMinor: row.total_minor,
    syncMessage: row.sync_message,
    lines: listReturnLines(db, row.id),
  };
}

export function getReturn(db: DB, id: string): ReturnView {
  const row = db
    .prepare(
      `SELECT r.*, s.local_invoice_no AS local_invoice_no
       FROM returns r LEFT JOIN sales s ON s.id = r.sale_id WHERE r.id = ?`,
    )
    .get(id) as ReturnRow | undefined;
  if (!row) throw notFound('المرتجع غير موجود', 'RETURN_NOT_FOUND');
  return rowToReturn(db, row);
}

export interface ListReturnsFilter {
  from?: string;
  to?: string;
  limit?: number;
  saleId?: string;
}

export function listReturns(db: DB, filter: ListReturnsFilter = {}): ReturnView[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.from) {
    clauses.push('r.occurred_at >= ?');
    params.push(filter.from);
  }
  if (filter.to) {
    clauses.push('r.occurred_at <= ?');
    params.push(filter.to);
  }
  if (filter.saleId) {
    clauses.push('r.sale_id = ?');
    params.push(filter.saleId);
  }
  const limit = Math.max(1, Math.min(500, filter.limit ?? 100));
  params.push(limit);
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT r.*, s.local_invoice_no AS local_invoice_no
       FROM returns r LEFT JOIN sales s ON s.id = r.sale_id
       ${where} ORDER BY r.occurred_at DESC, r.created_at DESC LIMIT ?`,
    )
    .all(...params) as ReturnRow[];
  return rows.map((row) => rowToReturn(db, row));
}
