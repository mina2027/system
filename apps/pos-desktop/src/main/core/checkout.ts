import { splitInclusiveTax } from '@erp/domain';
import type { DB } from '../db/database.js';
import { getMetaInt, setMeta } from '../db/migrations.js';
import type {
  CheckoutInput,
  CheckoutResult,
  PaymentInput,
  ReceiptPayment,
  SaleDetail,
  SaleSummary,
} from '../../shared/types.js';
import { requireSession } from './auth.js';
import { getConfig } from './bootstrap.js';
import { getCustomerRow } from './customers.js';
import { badRequest, conflict, notFound } from './errors.js';
import { listUsableGrantsForVariant } from './grants.js';
import { enqueueOutbox } from './outbox.js';
import { buildReceipt } from './receipts.js';
import { requireOpenShift } from './shifts.js';
import { newId, newOpId, nowIso } from './util.js';

const ALLOWED_PAYMENT_METHODS = new Set(['cash', 'card', 'bank_transfer', 'wallet']);

interface VariantSaleRow {
  id: string;
  product_id: string;
  sku: string;
  barcode: string | null;
  color_name: string | null;
  size_name: string | null;
  retail_price_minor: number;
  product_name: string;
  tax_rate_bp: number | null;
  product_status: string;
}

interface ComputedLine {
  inputIndex: number;
  variant: VariantSaleRow;
  qty: number;
  listPriceMinor: number;
  unitPriceMinor: number;
  discountMinor: number;
  taxRateBp: number;
  netMinor: number;
  taxMinor: number;
  totalMinor: number;
}

function nextLocalInvoiceNo(db: DB): string {
  const next = getMetaInt(db, 'invoice_counter', 0) + 1;
  setMeta(db, 'invoice_counter', String(next));
  return `POS-${String(next).padStart(6, '0')}`;
}

function computeLine(db: DB, lineInput: CheckoutInput['lines'][number], index: number): ComputedLine {
  const variantId = String(lineInput.variantId ?? '');
  const variant = db
    .prepare(
      `SELECT v.id, v.product_id, v.sku, v.barcode, v.color_name, v.size_name, v.retail_price_minor,
              p.name AS product_name, p.tax_rate_bp AS tax_rate_bp, p.status AS product_status
       FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`,
    )
    .get(variantId) as VariantSaleRow | undefined;
  if (!variant) {
    throw conflict('أحد الأصناف غير موجود في الكتالوج المحلي', 'PRODUCT_UNAVAILABLE', { variantId });
  }
  if (variant.product_status !== 'active') {
    throw conflict(`المنتج ${variant.sku} غير متاح للبيع حالياً`, 'PRODUCT_UNAVAILABLE', { variantId });
  }
  const qty = lineInput.qty;
  if (!Number.isInteger(qty) || qty <= 0) {
    throw badRequest('الكمية يجب أن تكون عدداً صحيحاً أكبر من صفر', 'INVALID_QTY', { index });
  }
  const listPriceMinor = variant.retail_price_minor;
  const unitPriceMinor = lineInput.unitPriceMinor ?? listPriceMinor;
  if (!Number.isInteger(unitPriceMinor) || unitPriceMinor < 0) {
    throw badRequest('سعر الوحدة غير صالح', 'INVALID_PRICE');
  }
  if (unitPriceMinor !== listPriceMinor) {
    throw conflict(
      `السعر المنفذ (${unitPriceMinor}) يخالف السعر المعتمد (${listPriceMinor}) للصنف ${variant.sku}`,
      'PRICE_CHANGE_REQUIRES_APPROVAL',
      { variantId, expectedPriceMinor: listPriceMinor, receivedPriceMinor: unitPriceMinor },
    );
  }
  const discountMinor = lineInput.discountMinor ?? 0;
  if (!Number.isInteger(discountMinor) || discountMinor < 0) {
    throw badRequest('قيمة الخصم غير صالحة', 'INVALID_DISCOUNT');
  }
  const gross = unitPriceMinor * qty;
  if (discountMinor > gross) {
    throw badRequest('الخصم يتجاوز قيمة البند', 'DISCOUNT_EXCEEDS_AMOUNT');
  }
  const config = getConfig(db);
  if (discountMinor > 0 && discountMinor * 10000 > config.maxCashierDiscountBp * gross) {
    throw conflict('نسبة الخصم تتجاوز الحد المسموح لدورك', 'DISCOUNT_LIMIT_EXCEEDED', {
      maxDiscountBp: config.maxCashierDiscountBp,
      variantId,
    });
  }
  const taxRateBp = typeof variant.tax_rate_bp === 'number' ? variant.tax_rate_bp : config.vatRateBp;
  const effectiveTotal = gross - discountMinor;
  let netMinor: number;
  let taxMinor: number;
  let totalMinor: number;
  if (config.pricesIncludeTax) {
    totalMinor = effectiveTotal;
    const split = splitInclusiveTax(effectiveTotal, taxRateBp);
    netMinor = split.netMinor;
    taxMinor = split.taxMinor;
  } else {
    netMinor = effectiveTotal;
    taxMinor = Math.round((effectiveTotal * taxRateBp) / 10000);
    totalMinor = netMinor + taxMinor;
  }
  return {
    inputIndex: index,
    variant,
    qty,
    listPriceMinor,
    unitPriceMinor,
    discountMinor,
    taxRateBp,
    netMinor,
    taxMinor,
    totalMinor,
  };
}

/**
 * تنفيذ بيع محلي بالكامل داخل معاملة ذرية:
 * - يتحقق من الوردية والكاشير والكتالوج والأسعار وحد الخصم
 * - يخصم من المخصصات الموقعة والمُقرّة فقط (لا يُستخدم أي مخصص معلّق)
 * - يسجل البيع ويدرج sale.created في صندوق الصادر بنفس التسلسل
 */
export function checkout(db: DB, input: CheckoutInput): CheckoutResult {
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw badRequest('السلة فارغة؛ أضف صنفاً واحداً على الأقل', 'EMPTY_CART');
  }
  const session = requireSession(db);
  const shift = requireOpenShift(db);
  const config = getConfig(db);
  const device = db.prepare(`SELECT value FROM meta WHERE key = 'device'`).get() as { value: string } | undefined;
  let deviceId: string | null = null;
  let branchId: string | null = null;
  try {
    const parsed = device ? (JSON.parse(device.value) as { id?: string; branchId?: string }) : null;
    deviceId = parsed?.id ?? null;
    branchId = parsed?.branchId ?? null;
  } catch {
    deviceId = null;
    branchId = null;
  }

  const tx = db.transaction((): CheckoutResult => {
    const computed: ComputedLine[] = input.lines.map((line, index) => computeLine(db, line, index));

    // توزيع الكميات على المخصصات المتاحة مع حجز داخلي للأسطر المتعددة لنفس الصنف
    const extraReserved = new Map<string, number>();
    const saleLines: Array<{
      id: string;
      computed: ComputedLine;
      grantId: string;
      qty: number;
      discountMinor: number;
      netMinor: number;
      taxMinor: number;
      totalMinor: number;
    }> = [];
    for (const line of computed) {
      const usable = listUsableGrantsForVariant(db, line.variant.id);
      const totalAvailable = usable.reduce(
        (sum, g) => sum + Math.max(0, g.availableQty - (extraReserved.get(g.grantId) ?? 0)),
        0,
      );
      if (totalAvailable < line.qty) {
        throw conflict(
          `الكمية المتاحة على الجهاز غير كافية للصنف ${line.variant.sku} (المطلوب ${line.qty}، المتاح ${totalAvailable})`,
          'INSUFFICIENT_ALLOCATION',
          { variantId: line.variant.id, requested: line.qty, available: totalAvailable },
        );
      }
      let remaining = line.qty;
      const parts: Array<{ grantId: string; qty: number }> = [];
      for (const grant of usable) {
        if (remaining <= 0) break;
        const already = extraReserved.get(grant.grantId) ?? 0;
        const free = Math.max(0, grant.availableQty - already);
        if (free <= 0) continue;
        const take = Math.min(remaining, free);
        parts.push({ grantId: grant.grantId, qty: take });
        extraReserved.set(grant.grantId, already + take);
        remaining -= take;
      }
      if (remaining > 0) {
        throw conflict('تعذر تخصيص الكمية المطلوبة من المخصصات المتاحة', 'INSUFFICIENT_ALLOCATION', {
          variantId: line.variant.id,
        });
      }
      let discountAssigned = 0;
      parts.forEach((part, idx) => {
        const isLast = idx === parts.length - 1;
        const partDiscount = isLast
          ? line.discountMinor - discountAssigned
          : Math.round((line.discountMinor * part.qty) / line.qty);
        discountAssigned += partDiscount;
        // نفس معادلة الخادم لكل بند على حدة لضمان تطابق الإيصال مع الفاتورة المركزية
        const effectiveTotal = line.unitPriceMinor * part.qty - partDiscount;
        let partNet: number;
        let partTax: number;
        let partTotal: number;
        if (config.pricesIncludeTax) {
          partTotal = effectiveTotal;
          const split = splitInclusiveTax(effectiveTotal, line.taxRateBp);
          partNet = split.netMinor;
          partTax = split.taxMinor;
        } else {
          partNet = effectiveTotal;
          partTax = Math.round((effectiveTotal * line.taxRateBp) / 10000);
          partTotal = partNet + partTax;
        }
        saleLines.push({
          id: newId(),
          computed: line,
          grantId: part.grantId,
          qty: part.qty,
          discountMinor: partDiscount,
          netMinor: partNet,
          taxMinor: partTax,
          totalMinor: partTotal,
        });
      });
    }

    let subtotalMinor = 0;
    let taxMinorTotal = 0;
    let totalMinor = 0;
    let discountTotal = 0;
    for (const line of saleLines) {
      subtotalMinor += line.netMinor;
      taxMinorTotal += line.taxMinor;
      totalMinor += line.totalMinor;
      discountTotal += line.discountMinor;
    }

    // المدفوعات: يُطبَّق كل مبلغ على المتبقي؛ الزائد المسموح به نقداً فقط ويُعاد كباقٍ للعميل
    const rawPayments: PaymentInput[] = Array.isArray(input.payments) ? input.payments : [];
    let remaining = totalMinor;
    let changeMinor = 0;
    const appliedPayments = rawPayments.map((payment) => {
      const method = String(payment.method ?? '');
      if (!ALLOWED_PAYMENT_METHODS.has(method)) {
        throw badRequest('طريقة الدفع غير مدعومة في نقطة البيع', 'INVALID_PAYMENT_METHOD', { method });
      }
      if (!Number.isInteger(payment.amountMinor) || payment.amountMinor < 0) {
        throw badRequest('مبلغ الدفعة غير صالح', 'INVALID_AMOUNT');
      }
      const applied = Math.min(payment.amountMinor, Math.max(0, remaining));
      remaining -= applied;
      const excess = payment.amountMinor - applied;
      if (excess > 0) {
        if (method !== 'cash') {
          throw badRequest('المبلغ الزائد يمكن رده نقداً فقط', 'OVERPAYMENT_NOT_ALLOWED');
        }
        changeMinor += excess;
      }
      return {
        method,
        amountMinor: payment.amountMinor,
        appliedMinor: applied,
        reference: payment.reference?.trim() || undefined,
      };
    });
    const appliedTotal = totalMinor - Math.max(0, remaining);
    if (totalMinor > 0 && appliedPayments.length === 0 && !input.customerId) {
      throw badRequest('يجب إضافة دفعة واحدة على الأقل', 'PAYMENT_REQUIRED');
    }
    const receivableMinor = remaining;
    const customerRow = input.customerId ? getCustomerRow(db, input.customerId) : undefined;
    if (input.customerId && !customerRow) {
      throw notFound('العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    }
    if (receivableMinor > 0 && !customerRow) {
      throw badRequest('البيع الآجل يتطلب اختيار عميل', 'CREDIT_REQUIRES_CUSTOMER');
    }
    if (receivableMinor > 0 && customerRow) {
      // الحد الائتماني المتاح = الحد - الرصيد المستحق - المبالغ الآجلة غير المزامنة بعد
      const pendingCredit = db
        .prepare(
          `SELECT COALESCE(SUM(receivable_minor), 0) AS total FROM sales
           WHERE customer_id = ? AND status != 'void' AND sync_status != 'synced'`,
        )
        .get(customerRow.id) as { total: number };
      const availableCredit =
        customerRow.credit_limit_minor - customerRow.balance_minor - (Number(pendingCredit.total) || 0);
      if (receivableMinor > availableCredit) {
        throw conflict(
          `المبلغ الآجل يتجاوز الحد الائتماني المتاح للعميل ${customerRow.name}`,
          'CREDIT_LIMIT_EXCEEDED',
          { availableMinor: Math.max(0, availableCredit), requestedMinor: receivableMinor },
        );
      }
    }

    const cashApplied = appliedPayments
      .filter((p) => p.method === 'cash')
      .reduce((sum, p) => sum + p.appliedMinor, 0);
    // النقدية الصافية المحصّلة: المطبَّق من الدفعات النقدية (الباقي عُزل بالفعل ضمن appliedMinor)
    const cashNetMinor = cashApplied;
    const cardApplied = appliedPayments
      .filter((p) => p.method === 'card')
      .reduce((sum, p) => sum + p.appliedMinor, 0);
    const bankApplied = appliedPayments
      .filter((p) => p.method === 'bank_transfer')
      .reduce((sum, p) => sum + p.appliedMinor, 0);
    const walletApplied = appliedPayments
      .filter((p) => p.method === 'wallet')
      .reduce((sum, p) => sum + p.appliedMinor, 0);
    const cardNetMinor = cardApplied + bankApplied;
    const otherNetMinor = walletApplied;
    const paidMinor = appliedTotal;

    // العميل: العميل الوارد من الخادم أو المُزامَن سابقاً له معرّف خادم؛ العميل المحلي غير المُزامَن يُرسَل بمعرّف عمليته
    const unsyncedLocalCustomer = Boolean(customerRow && customerRow.pending_sync === 1 && !customerRow.server_id);
    const serverCustomerId = customerRow && !unsyncedLocalCustomer ? customerRow.server_id ?? customerRow.id : null;

    const saleId = newId();
    const opId = newOpId();
    const occurredAt = nowIso();
    const localInvoiceNo = nextLocalInvoiceNo(db);

    db.prepare(
      `INSERT INTO sales (
        id, op_id, local_invoice_no, device_id, branch_id, shift_id, shift_op_id, cashier_id, cashier_name,
        customer_id, customer_name, customer_op_id, customer_phone, customer_address,
        subtotal_minor, discount_minor, tax_minor, total_minor, paid_minor, change_minor, receivable_minor,
        cash_net_minor, card_net_minor, other_net_minor, status, sync_status, note, occurred_at, created_at
      ) VALUES (
        @id, @op_id, @local_invoice_no, @device_id, @branch_id, @shift_id, @shift_op_id, @cashier_id, @cashier_name,
        @customer_id, @customer_name, @customer_op_id, @customer_phone, @customer_address,
        @subtotal_minor, @discount_minor, @tax_minor, @total_minor, @paid_minor, @change_minor, @receivable_minor,
        @cash_net_minor, @card_net_minor, @other_net_minor, 'posted', 'pending', @note, @occurred_at, @created_at
      )`,
    ).run({
      id: saleId,
      op_id: opId,
      local_invoice_no: localInvoiceNo,
      device_id: deviceId,
      branch_id: branchId,
      shift_id: shift.id,
      shift_op_id: shift.openOpId,
      cashier_id: session.cashier.id,
      cashier_name: session.cashier.fullName,
      customer_id: customerRow?.id ?? null,
      customer_name: customerRow?.name ?? null,
      customer_op_id: unsyncedLocalCustomer ? customerRow?.create_op_id ?? null : null,
      customer_phone: customerRow?.phone ?? null,
      customer_address: null,
      subtotal_minor: subtotalMinor,
      discount_minor: discountTotal,
      tax_minor: taxMinorTotal,
      total_minor: totalMinor,
      paid_minor: paidMinor,
      change_minor: changeMinor,
      receivable_minor: receivableMinor,
      cash_net_minor: cashNetMinor,
      card_net_minor: cardNetMinor,
      other_net_minor: otherNetMinor,
      note: input.note?.trim() || null,
      occurred_at: occurredAt,
      created_at: occurredAt,
    });

    const insLine = db.prepare(
      `INSERT INTO sale_lines (
        id, sale_id, variant_id, sku, product_name, color_name, size_name, qty, list_price_minor,
        unit_price_minor, discount_minor, tax_rate_bp, net_minor, tax_minor, total_minor, grant_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const line of saleLines) {
      insLine.run(
        line.id,
        saleId,
        line.computed.variant.id,
        line.computed.variant.sku,
        line.computed.variant.product_name,
        line.computed.variant.color_name,
        line.computed.variant.size_name,
        line.qty,
        line.computed.listPriceMinor,
        line.computed.unitPriceMinor,
        line.discountMinor,
        line.computed.taxRateBp,
        line.netMinor,
        line.taxMinor,
        line.totalMinor,
        line.grantId,
      );
    }

    const insPayment = db.prepare(
      'INSERT INTO sale_payments (id, sale_id, method, amount_minor, reference) VALUES (?, ?, ?, ?, ?)',
    );
    for (const payment of appliedPayments) {
      insPayment.run(newId(), saleId, payment.method, payment.amountMinor, payment.reference ?? null);
    }

    // حدث sale.created — يُسجَّل بعد إنشاء الفاتورة وبنفس المعرّف opId
    const payloadLines = saleLines.map((line) => ({
      variantId: line.computed.variant.id,
      qty: line.qty,
      unitPriceMinor: line.computed.unitPriceMinor,
      discountMinor: line.discountMinor,
      grantId: line.grantId,
    }));
    const payloadPayments = appliedPayments.map((p) => ({
      method: p.method,
      amountMinor: p.amountMinor,
      reference: p.reference,
    }));
    const payload: Record<string, unknown> = {
      localInvoiceNo,
      shiftOpId: shift.openOpId,
      shiftId: shift.serverId ?? undefined,
      occurredAt,
      lines: payloadLines,
      payments: payloadPayments,
      cashierName: session.cashier.fullName,
      note: input.note?.trim() || undefined,
      customerId: serverCustomerId ?? undefined,
      customerOpId: unsyncedLocalCustomer ? customerRow?.create_op_id ?? undefined : undefined,
      customer: unsyncedLocalCustomer
        ? { name: customerRow!.name, phone: customerRow!.phone ?? undefined }
        : undefined,
    };
    enqueueOutbox(db, { type: 'sale.created', payload, occurredAt, opId });

    return {
      saleId,
      opId,
      localInvoiceNo,
      totalMinor,
      subtotalMinor,
      taxMinor: taxMinorTotal,
      discountMinor: discountTotal,
      paidMinor,
      changeMinor,
      receivableMinor,
      occurredAt,
      receipt: buildReceipt(db, saleId),
    };
  });
  return tx.immediate();
}

interface SaleListRow {
  id: string;
  local_invoice_no: string;
  invoice_no: string | null;
  occurred_at: string;
  total_minor: number;
  paid_minor: number;
  status: string;
  sync_status: string;
  sync_conflict_code: string | null;
  sync_message: string | null;
  cashier_name: string | null;
  customer_name: string | null;
  shift_id: string | null;
}

function mapSaleSummary(row: SaleListRow & { item_count?: number }): SaleSummary {
  return {
    id: row.id,
    localInvoiceNo: row.local_invoice_no,
    invoiceNo: row.invoice_no,
    occurredAt: row.occurred_at,
    totalMinor: row.total_minor,
    paidMinor: row.paid_minor,
    status: row.status,
    syncStatus: row.sync_status,
    syncConflictCode: row.sync_conflict_code,
    syncMessage: row.sync_message,
    cashierName: row.cashier_name,
    customerName: row.customer_name,
    itemCount: row.item_count ?? 0,
    shiftId: row.shift_id,
  };
}

export interface ListSalesFilter {
  from?: string;
  to?: string;
  limit?: number;
  shiftId?: string;
  query?: string;
}

/** قائمة المبيعات المحلية (الأحدث أولاً) */
export function listSales(db: DB, filter: ListSalesFilter = {}): SaleSummary[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.from) {
    clauses.push('s.occurred_at >= ?');
    params.push(filter.from);
  }
  if (filter.to) {
    clauses.push('s.occurred_at <= ?');
    params.push(filter.to);
  }
  if (filter.shiftId) {
    clauses.push('s.shift_id = ?');
    params.push(filter.shiftId);
  }
  if (filter.query) {
    clauses.push('(s.local_invoice_no LIKE ? OR s.invoice_no LIKE ? OR s.customer_name LIKE ?)');
    const like = `%${filter.query.trim()}%`;
    params.push(like, like, like);
  }
  const limit = Math.max(1, Math.min(500, filter.limit ?? 100));
  params.push(limit);
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT s.*, COALESCE((SELECT SUM(sl.qty) FROM sale_lines sl WHERE sl.sale_id = s.id), 0) AS item_count
       FROM sales s ${where}
       ORDER BY s.occurred_at DESC, s.created_at DESC LIMIT ?`,
    )
    .all(...params) as Array<SaleListRow & { item_count: number }>;
  return rows.map(mapSaleSummary);
}

export function getSaleDetail(db: DB, saleId: string): SaleDetail {
  const row = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId) as
    | (SaleListRow & {
        subtotal_minor: number;
        tax_minor: number;
        discount_minor: number;
        change_minor: number;
        receivable_minor: number;
        note: string | null;
        server_invoice_id: string | null;
        shift_id: string | null;
      })
    | undefined;
  if (!row) throw notFound('الفاتورة غير موجودة', 'SALE_NOT_FOUND');
  const lineRows = db.prepare('SELECT * FROM sale_lines WHERE sale_id = ? ORDER BY rowid ASC').all(saleId) as Array<{
    id: string;
    variant_id: string;
    sku: string;
    product_name: string;
    color_name: string | null;
    size_name: string | null;
    qty: number;
    returned_qty: number;
    returned_net_minor: number | null;
    returned_tax_minor: number | null;
    returned_total_minor: number | null;
    unit_price_minor: number;
    discount_minor: number;
    total_minor: number;
    tax_minor: number;
    net_minor: number;
    grant_id: string | null;
  }>;
  const paymentRows = db
    .prepare('SELECT method, amount_minor, reference FROM sale_payments WHERE sale_id = ? ORDER BY rowid ASC')
    .all(saleId) as Array<{ method: string; amount_minor: number; reference: string | null }>;
  const itemCount = lineRows.reduce((sum, l) => sum + l.qty, 0);
  const payments: ReceiptPayment[] = paymentRows.map((p) => ({
    method: p.method,
    amountMinor: p.amount_minor,
    reference: p.reference ?? undefined,
  }));
  return {
    ...mapSaleSummary({ ...row, item_count: itemCount }),
    subtotalMinor: row.subtotal_minor,
    taxMinor: row.tax_minor,
    discountMinor: row.discount_minor,
    changeMinor: row.change_minor,
    receivableMinor: row.receivable_minor,
    note: row.note,
    deviceId: null,
    serverInvoiceId: row.server_invoice_id,
    lines: lineRows.map((line) => ({
      id: line.id,
      variantId: line.variant_id,
      sku: line.sku,
      productName: line.product_name,
      colorName: line.color_name,
      sizeName: line.size_name,
      qty: line.qty,
      returnedQty: line.returned_qty,
      returnedNetMinor: line.returned_net_minor ?? 0,
      returnedTaxMinor: line.returned_tax_minor ?? 0,
      returnedTotalMinor: line.returned_total_minor ?? 0,
      unitPriceMinor: line.unit_price_minor,
      discountMinor: line.discount_minor,
      totalMinor: line.total_minor,
      taxMinor: line.tax_minor,
      netMinor: line.net_minor,
      grantId: line.grant_id,
    })),
    payments,
  };
}

export function getSaleReceipt(db: DB, saleId: string, copyLabel?: string) {
  return buildReceipt(db, saleId, copyLabel);
}
