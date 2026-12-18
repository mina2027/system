import { Types, type ClientSession } from 'mongoose';
import { splitInclusiveTax, validateReturnRequest } from '@erp/domain';
import { SYNC_CONFLICT } from '@erp/synchronization';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { nextDocumentNumber } from '../../shared/counters.js';
import { withTransaction } from '../../infrastructure/db/mongo.js';
import { ProductModel, VariantModel } from '../catalog/models.js';
import { BranchModel } from '../organization/models.js';
import { getSettings } from '../organization/service.js';
import { mappedAccount, postJournal, reverseJournal } from '../accounting/service.js';
import { applyMovement } from '../inventory/service.js';
import { StockMovementModel } from '../inventory/models.js';
import { consumeAllocationWithinTransaction, issueGrantWithinTransaction } from '../allocation/service.js';
import { CustomerModel } from '../customers/models.js';
import {
  addLoyaltyPointsWithinTransaction,
  adjustCustomerBalanceWithinTransaction,
  createCustomer,
} from '../customers/service.js';
import { applyShiftCountersWithinTransaction } from '../cash/service.js';
import { SalesInvoiceModel, SalesReturnModel } from './models.js';

export function serializeInvoice(invoice: Record<string, any>) {
  return {
    id: String(invoice._id),
    invoiceNo: invoice.invoiceNo,
    branchId: String(invoice.branchId),
    channel: invoice.channel,
    deviceId: invoice.deviceId ? String(invoice.deviceId) : '',
    shiftId: invoice.shiftId ? String(invoice.shiftId) : '',
    customerId: invoice.customerId ? String(invoice.customerId) : '',
    customerName: invoice.customerName ?? '',
    lines: (invoice.lines ?? []).map((line: Record<string, any>) => ({
      lineId: String(line.lineId),
      variantId: String(line.variantId),
      sku: line.sku,
      productName: line.productName,
      colorName: line.colorName ?? '',
      sizeName: line.sizeName ?? '',
      qty: line.qty,
      listPriceMinor: line.listPriceMinor,
      unitPriceMinor: line.unitPriceMinor,
      discountMinor: line.discountMinor ?? 0,
      taxRateBp: line.taxRateBp ?? 0,
      netMinor: line.netMinor,
      taxMinor: line.taxMinor,
      totalMinor: line.totalMinor,
      unitCostMinor: line.unitCostMinor ?? 0,
      cogsMinor: line.cogsMinor ?? 0,
      grantId: line.grantId ? String(line.grantId) : '',
      returnedQty: line.returnedQty ?? 0,
      returnableQty: line.qty - (line.returnedQty ?? 0),
    })),
    discountMinor: invoice.discountMinor ?? 0,
    subtotalMinor: invoice.subtotalMinor,
    taxMinor: invoice.taxMinor ?? 0,
    totalMinor: invoice.totalMinor,
    cogsMinor: invoice.cogsMinor ?? 0,
    payments: (invoice.payments ?? []).map((payment: Record<string, any>) => ({
      method: payment.method,
      amountMinor: payment.amountMinor,
      appliedMinor: payment.appliedMinor,
      reference: payment.reference ?? '',
    })),
    paidMinor: invoice.paidMinor ?? 0,
    changeMinor: invoice.changeMinor ?? 0,
    receivableMinor: invoice.receivableMinor ?? 0,
    status: invoice.status,
    note: invoice.note ?? '',
    journalEntryId: invoice.journalEntryId ? String(invoice.journalEntryId) : '',
    createdByName: invoice.createdByName ?? '',
    occurredAt: invoice.occurredAt,
    receivedAt: invoice.receivedAt,
    timestampAdjusted: Boolean(invoice.timestampAdjusted),
    localInvoiceNo: invoice.localInvoiceNo ?? '',
    voidedAt: invoice.voidedAt,
    voidReason: invoice.voidReason ?? '',
    createdAt: invoice.createdAt,
  };
}

export function serializeReturn(doc: Record<string, any>) {
  return {
    id: String(doc._id),
    returnNo: doc.returnNo,
    invoiceId: String(doc.invoiceId),
    invoiceNo: doc.invoiceNo,
    branchId: String(doc.branchId),
    channel: doc.channel,
    deviceId: doc.deviceId ? String(doc.deviceId) : '',
    shiftId: doc.shiftId ? String(doc.shiftId) : '',
    customerId: doc.customerId ? String(doc.customerId) : '',
    lines: (doc.lines ?? []).map((line: Record<string, any>) => ({
      lineId: String(line.lineId),
      variantId: String(line.variantId),
      sku: line.sku,
      productName: line.productName,
      qty: line.qty,
      unitPriceMinor: line.unitPriceMinor,
      netMinor: line.netMinor,
      taxMinor: line.taxMinor,
      totalMinor: line.totalMinor,
      costMinor: line.costMinor ?? 0,
      grantId: line.grantId ? String(line.grantId) : '',
    })),
    subtotalMinor: doc.subtotalMinor,
    taxMinor: doc.taxMinor ?? 0,
    totalMinor: doc.totalMinor,
    cogsReversalMinor: doc.cogsReversalMinor ?? 0,
    reason: doc.reason,
    refundMethod: doc.refundMethod,
    status: doc.status,
    note: doc.note ?? '',
    inspectionNote: doc.inspectionNote ?? '',
    refundJournalEntryId: doc.refundJournalEntryId ? String(doc.refundJournalEntryId) : '',
    restockJournalEntryId: doc.restockJournalEntryId ? String(doc.restockJournalEntryId) : '',
    decidedByName: doc.decidedByName ?? '',
    decidedAt: doc.decidedAt,
    createdByName: doc.createdByName ?? '',
    occurredAt: doc.occurredAt,
    receivedAt: doc.receivedAt,
    createdAt: doc.createdAt,
  };
}

export interface InvoiceLineInput {
  variantId: string;
  qty: number;
  unitPriceMinor?: number;
  discountMinor?: number;
  grantId?: string;
  localLineId?: string;
}

export interface PaymentLineInput {
  method: 'cash' | 'card' | 'bank_transfer' | 'credit' | 'wallet';
  amountMinor: number;
  reference?: string;
}

export interface CreateInvoiceInput {
  branchId: string;
  customerId?: string;
  customer?: { name: string; phone?: string };
  lines: InvoiceLineInput[];
  payments: PaymentLineInput[];
  note?: string;
  idempotencyKey?: string;
  channel: 'backoffice' | 'pos';
  deviceId?: string;
  shiftId?: string;
  occurredAt?: Date;
  receivedAt?: Date;
  timestampAdjusted?: boolean;
  userId?: string;
  userName?: string;
  cashierName?: string;
  localInvoiceNo?: string;
  /** يفرض مطابقة سعر البيع للسعر المركزي (لبيع نقطة البيع) */
  enforceListPrice?: boolean;
  /** أقصى نسبة خصم مسموحة بنقاط الأساس */
  maxDiscountBp?: number;
  /** هل يُتجاوز فحص صلاحية المنتج (للمزامنة)؟ */
  productUnavailableAsConflict?: boolean;
}

function normalizeDate(value: Date | string | undefined, fallback: Date): Date {
  if (!value) return fallback;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date;
}

async function resolveCustomer(
  input: { customerId?: string; customer?: { name: string; phone?: string } },
  userId: string | undefined,
  session: ClientSession,
): Promise<{ id?: string; name?: string }> {
  if (input.customerId) {
    const customer = await CustomerModel.findById(input.customerId).session(session).lean();
    if (!customer) throw notFound('العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    if (!customer.isActive) throw badRequest('العميل غير نشط', 'CUSTOMER_INACTIVE');
    return { id: String(customer._id), name: customer.name };
  }
  if (input.customer?.name) {
    const phone = input.customer.phone?.trim();
    if (phone) {
      const existing = await CustomerModel.findOne({ phone }).session(session);
      if (existing) return { id: String(existing._id), name: existing.name };
    }
    const created = await createCustomer(
      { name: input.customer.name, phone: input.customer.phone },
      { userId, session },
    );
    return { id: String(created._id), name: created.name };
  }
  return {};
}

async function refundableLoyaltyPoints(
  customerId: string | undefined,
  amountMinor: number,
  rate: number,
  session: ClientSession,
): Promise<number> {
  if (!customerId || rate <= 0 || amountMinor <= 0) return 0;
  const computed = Math.floor((amountMinor / 100) * rate);
  if (computed <= 0) return 0;
  const customer = await CustomerModel.findById(customerId).session(session).lean();
  if (!customer) return 0;
  return Math.min(customer.loyaltyPoints ?? 0, computed);
}

/**
 * إنشاء فاتورة بيع (مكتب أو نقطة بيع) داخل معاملة.
 * - مكتب: يخصم من المخزون المتاح (الفعلي - المخصصات - الحجوزات) بتكلفة المتوسط المرجح.
 * - نقطة بيع: يستهلك من المخصصات الموقعة للجهاز (لا يمس مخصصات الأجهزة الأخرى).
 */
export async function createInvoiceWithinTransaction(
  input: CreateInvoiceInput,
  session: ClientSession,
): Promise<{ invoice: Record<string, any>; duplicate: boolean }> {
  if (input.idempotencyKey) {
    const existing = await SalesInvoiceModel.findOne({ idempotencyKey: input.idempotencyKey })
      .session(session)
      .lean();
    if (existing) return { invoice: existing, duplicate: true };
  }

  const branch = await BranchModel.findById(input.branchId).session(session).lean();
  if (!branch) throw badRequest('الفرع غير موجود', 'BRANCH_NOT_FOUND');
  if (!branch.isActive) throw badRequest('الفرع غير نشط', 'BRANCH_INACTIVE');

  if (input.lines.length === 0) throw badRequest('الفاتورة لا تحتوي على أصناف', 'EMPTY_INVOICE');
  const settings = await getSettings();
  const customerInfo = await resolveCustomer(input, input.userId, session);
  const now = new Date();
  const occurredAt = normalizeDate(input.occurredAt, now);
  const receivedAt = input.receivedAt ?? now;

  const variantIds = [...new Set(input.lines.map((line) => line.variantId))];
  const variants = await VariantModel.find({ _id: { $in: variantIds } }).session(session).lean();
  const variantMap = new Map(variants.map((v) => [String(v._id), v]));
  const products = await ProductModel.find({ _id: { $in: variants.map((v) => v.productId) } })
    .session(session)
    .lean();
  const productMap = new Map(products.map((p) => [String(p._id), p]));

  const documentDate = receivedAt;
  let invoiceNo: string | null = null;
  const ensureInvoiceNo = async () => {
    if (!invoiceNo) invoiceNo = await nextDocumentNumber('sales_invoice', 'INV', { session, date: documentDate });
    return invoiceNo;
  };

  // تجميع الكميات لكل متغير للتحقق من توفرها قبل الخصم
  const storedLines: Array<Record<string, any>> = [];
  let subtotalMinor = 0;
  let taxMinorTotal = 0;
  let totalMinor = 0;
  let discountTotal = 0;
  let cogsTotal = 0;

  for (const lineInput of input.lines) {
    const variant = variantMap.get(lineInput.variantId);
    if (!variant) {
      throw new AppError(
        input.productUnavailableAsConflict ? SYNC_CONFLICT.PRODUCT_UNAVAILABLE : 'VARIANT_NOT_FOUND',
        'أحد الأصناف في الفاتورة غير موجود',
        409,
        { variantId: lineInput.variantId },
      );
    }
    const product = productMap.get(String(variant.productId));
    if (!product || product.status === 'discontinued' || product.status === 'inactive' || variant.isActive === false) {
      throw new AppError(
        input.productUnavailableAsConflict ? SYNC_CONFLICT.PRODUCT_UNAVAILABLE : 'PRODUCT_UNAVAILABLE',
        `المنتج ${variant.sku} غير متاح للبيع حالياً`,
        409,
        { variantId: lineInput.variantId },
      );
    }
    const listPriceMinor = variant.retailPriceMinor;
    const unitPriceMinor = lineInput.unitPriceMinor ?? listPriceMinor;
    if (!Number.isInteger(unitPriceMinor) || unitPriceMinor < 0) {
      throw badRequest('سعر الوحدة غير صالح', 'INVALID_PRICE');
    }
    if (input.enforceListPrice && unitPriceMinor !== listPriceMinor) {
      throw new AppError(
        SYNC_CONFLICT.INVALID_PRICE,
        `السعر المنفذ (${unitPriceMinor}) يخالف السعر المركزي المعتمد (${listPriceMinor}) للصنف ${variant.sku}`,
        409,
        { variantId: lineInput.variantId, expectedPriceMinor: listPriceMinor, receivedPriceMinor: unitPriceMinor },
      );
    }
    if (!input.enforceListPrice && unitPriceMinor !== listPriceMinor) {
      throw badRequest('تعديل سعر البيع يتطلب اعتماد التسعير؛ استخدم السعر المعتمد', 'PRICE_CHANGE_REQUIRES_APPROVAL');
    }
    const qty = lineInput.qty;
    if (!Number.isInteger(qty) || qty <= 0) throw badRequest('الكمية غير صالحة', 'INVALID_QTY');
    const gross = unitPriceMinor * qty;
    let discountMinor = lineInput.discountMinor ?? 0;
    if (!Number.isInteger(discountMinor) || discountMinor < 0) throw badRequest('الخصم غير صالح', 'INVALID_DISCOUNT');
    if (discountMinor > gross) throw badRequest('الخصم يتجاوز قيمة البند', 'DISCOUNT_EXCEEDS_AMOUNT');
    if (discountMinor > 0 && input.maxDiscountBp !== undefined) {
      if (discountMinor * 10000 > input.maxDiscountBp * gross) {
        throw forbidden('نسبة الخصم تتجاوز الحد المسموح لدورك', 'DISCOUNT_LIMIT_EXCEEDED');
      }
    }
    const effectiveTotal = gross - discountMinor;
    const taxRateBp: number = product.taxRateBp ?? settings.vatRateBp ?? 0;
    let netMinor: number;
    let lineTaxMinor: number;
    let lineTotalMinor: number;
    if (settings.pricesIncludeTax) {
      lineTotalMinor = effectiveTotal;
      const split = splitInclusiveTax(effectiveTotal, taxRateBp);
      netMinor = split.netMinor;
      lineTaxMinor = split.taxMinor;
    } else {
      netMinor = effectiveTotal;
      lineTaxMinor = Math.round((effectiveTotal * taxRateBp) / 10000);
      lineTotalMinor = netMinor + lineTaxMinor;
    }

    const lineId = new Types.ObjectId();

    // خصم المخزون / استهلاك المخصص
    let unitCostMinor = 0;
    let balancePhysicalAfter: number | undefined;
    if (input.channel === 'pos') {
      if (!lineInput.grantId || !input.deviceId) {
        throw new AppError('ALLOCATION_NOT_FOUND', 'بيع نقطة البيع يتطلب مخصصاً موقّعاً للجهاز', 409, {
          variantId: lineInput.variantId,
        });
      }
      const consumption = await consumeAllocationWithinTransaction(
        {
          grantId: lineInput.grantId,
          deviceId: input.deviceId,
          variantId: lineInput.variantId,
          qty,
        },
        session,
      );
      unitCostMinor = consumption.unitCostMinor;
      balancePhysicalAfter = consumption.balanceAfter.physicalQty;
      const grant = consumption.grant;
      await StockMovementModel.create(
        [
          {
            branchId: grant.branchId,
            warehouseId: branch.warehouseId,
            variantId: lineInput.variantId,
            type: 'pos_sale',
            qtyDelta: -qty,
            unitCostMinor,
            referenceType: 'sales_invoice',
            referenceId: await ensureInvoiceNo(),
            deviceId: input.deviceId,
            note: 'بيع نقطة بيع (استهلاك مخصص)',
            idempotencyKey: `pos-sale:${String(grant._id)}:${String(lineId)}`,
            balancePhysicalAfter,
            createdBy: input.userId || undefined,
          },
        ],
        { session },
      );
    } else {
      const movement = await applyMovement(
        {
          branchId: input.branchId,
          variantId: lineInput.variantId,
          type: 'sale',
          qtyDelta: -qty,
          protectAvailable: true,
          referenceType: 'sales_invoice',
          referenceId: await ensureInvoiceNo(),
          note: input.note,
          idempotencyKey: `sale:${await ensureInvoiceNo()}:${String(lineId)}`,
          createdBy: input.userId,
          session,
        },
        session,
      );
      unitCostMinor = movement.unitCostMinor;
      balancePhysicalAfter = movement.balance.physicalQty;
    }
    const cogsMinor = qty * unitCostMinor;
    cogsTotal += cogsMinor;
    subtotalMinor += netMinor;
    taxMinorTotal += lineTaxMinor;
    totalMinor += lineTotalMinor;
    discountTotal += discountMinor;

    storedLines.push({
      lineId,
      variantId: variant._id,
      sku: variant.sku,
      productName: product.name,
      colorName: variant.colorName,
      sizeName: variant.sizeName,
      qty,
      listPriceMinor,
      unitPriceMinor,
      discountMinor,
      taxRateBp,
      netMinor,
      taxMinor: lineTaxMinor,
      totalMinor: lineTotalMinor,
      unitCostMinor,
      cogsMinor,
      grantId: input.channel === 'pos' ? lineInput.grantId : undefined,
      returnedQty: 0,
      returnedNetMinor: 0,
      returnedTaxMinor: 0,
      returnedTotalMinor: 0,
    });
  }

  // المدفوعات: يُطبَّق كل مبلغ على المتبقي؛ الزائد المسموح به نقداً فقط ويُعاد كباقٍ للعميل
  let remaining = totalMinor;
  let changeMinor = 0;
  const appliedPayments = input.payments.map((payment) => {
    if (!Number.isInteger(payment.amountMinor) || payment.amountMinor < 0) {
      throw badRequest('مبلغ الدفعة غير صالح', 'INVALID_AMOUNT');
    }
    const applied = Math.min(payment.amountMinor, remaining);
    remaining -= applied;
    const excess = payment.amountMinor - applied;
    if (excess > 0) {
      if (payment.method !== 'cash') {
        throw badRequest(
          'المبلغ المدفوع يتجاوز إجمالي الفاتورة (الباقي يُرد نقداً فقط)',
          'OVERPAYMENT_NOT_ALLOWED',
        );
      }
      changeMinor += excess;
    }
    return { ...payment, appliedMinor: applied };
  });
  const appliedTotal = totalMinor - remaining;
  const cashApplied = appliedPayments
    .filter((payment) => payment.method === 'cash')
    .reduce((sum, payment) => sum + payment.appliedMinor, 0);
  const receivableMinor = remaining;
  if (receivableMinor > 0 && !customerInfo.id) {
    throw badRequest('البيع الآجل يتطلب اختيار عميل', 'CREDIT_REQUIRES_CUSTOMER');
  }

  // النقدية الصافية المحصّلة: المطبَّق من الدفعات النقدية فقط (الباقي عُزل بالفعل ضمن appliedMinor)
  const cashNetMinor = cashApplied;
  const cardApplied = appliedPayments
    .filter((payment) => payment.method === 'card')
    .reduce((sum, payment) => sum + payment.appliedMinor, 0);
  const bankApplied = appliedPayments
    .filter((payment) => payment.method === 'bank_transfer')
    .reduce((sum, payment) => sum + payment.appliedMinor, 0);
  const walletApplied = appliedPayments
    .filter((payment) => payment.method === 'wallet')
    .reduce((sum, payment) => sum + payment.appliedMinor, 0);

  // القيد المحاسبي
  let journalEntryId: unknown;
  const journalLines: Array<{ accountId: string; debitMinor: number; creditMinor: number; description?: string }> = [];
  if (cashNetMinor > 0) {
    journalLines.push({ accountId: String((await mappedAccount(settings, 'cash', session))._id), debitMinor: cashNetMinor, creditMinor: 0, description: 'نقدية' });
  }
  if (cardApplied + bankApplied + walletApplied > 0) {
    journalLines.push({ accountId: String((await mappedAccount(settings, 'bank', session))._id), debitMinor: cardApplied + bankApplied + walletApplied, creditMinor: 0, description: 'تحصيل بنكي/إلكتروني' });
  }
  if (receivableMinor > 0) {
    journalLines.push({ accountId: String((await mappedAccount(settings, 'accountsReceivable', session))._id), debitMinor: receivableMinor, creditMinor: 0, description: 'مديونية عميل' });
  }
  if (discountTotal > 0) {
    journalLines.push({ accountId: String((await mappedAccount(settings, 'salesDiscounts', session))._id), debitMinor: discountTotal, creditMinor: 0, description: 'خصم مبيعات' });
  }
  if (subtotalMinor + discountTotal > 0) {
    journalLines.push({ accountId: String((await mappedAccount(settings, 'salesRevenue', session))._id), debitMinor: 0, creditMinor: subtotalMinor + discountTotal, description: 'إيراد المبيعات' });
  }
  if (taxMinorTotal > 0) {
    journalLines.push({ accountId: String((await mappedAccount(settings, 'vatPayable', session))._id), debitMinor: 0, creditMinor: taxMinorTotal, description: 'ضريبة قيمة مضافة مستحقة' });
  }
  if (cogsTotal > 0) {
    journalLines.push({ accountId: String((await mappedAccount(settings, 'costOfGoodsSold', session))._id), debitMinor: cogsTotal, creditMinor: 0, description: 'تكلفة المبيعات' });
    journalLines.push({ accountId: String((await mappedAccount(settings, 'inventory', session))._id), debitMinor: 0, creditMinor: cogsTotal, description: 'خفض المخزون' });
  }
  if (journalLines.length >= 2) {
    const journal = await postJournal(
      {
        date: occurredAt,
        description: `فاتورة بيع ${invoiceNo}${customerInfo.name ? ` - ${customerInfo.name}` : ''}`,
        branchId: input.branchId,
        lines: journalLines,
        sourceType: input.channel === 'pos' ? 'pos_sale' : 'sale',
        sourceId: invoiceNo!,
        idempotencyKey: `invoice-journal:${invoiceNo}`,
        userId: input.userId,
        userName: input.userName || input.cashierName,
      },
      { session },
    );
    journalEntryId = journal.entry._id;
  }

  if (receivableMinor > 0 && customerInfo.id) {
    await adjustCustomerBalanceWithinTransaction(customerInfo.id, receivableMinor, session, {
      checkCreditLimit: true,
    });
  }

  if (customerInfo.id) {
    const rate = settings.loyaltyPointsPerCurrencyUnit ?? 0;
    const points = Math.floor((totalMinor / 100) * rate);
    if (points > 0) {
      await addLoyaltyPointsWithinTransaction(
        {
          customerId: customerInfo.id,
          points,
          type: 'accrual',
          referenceType: 'sales_invoice',
          referenceId: invoiceNo!,
          reason: `نقاط فاتورة ${invoiceNo}`,
          idempotencyKey: `loyalty:invoice:${invoiceNo}`,
          branchId: input.branchId,
          userId: input.userId,
        },
        session,
      );
    }
  }

  const [invoice] = await SalesInvoiceModel.create(
    [
      {
        invoiceNo: await ensureInvoiceNo(),
        branchId: input.branchId,
        channel: input.channel,
        deviceId: input.deviceId || undefined,
        shiftId: input.shiftId || undefined,
        customerId: customerInfo.id || undefined,
        customerName: customerInfo.name,
        lines: storedLines,
        discountMinor: discountTotal,
        subtotalMinor,
        taxMinor: taxMinorTotal,
        totalMinor,
        cogsMinor: cogsTotal,
        payments: appliedPayments,
        paidMinor: appliedTotal,
        changeMinor,
        receivableMinor,
        status: 'posted',
        note: input.note,
        idempotencyKey: input.idempotencyKey,
        journalEntryId,
        createdBy: input.userId || undefined,
        createdByName: input.userName || input.cashierName,
        occurredAt,
        receivedAt,
        timestampAdjusted: Boolean(input.timestampAdjusted),
        localInvoiceNo: input.localInvoiceNo,
      },
    ],
    { session },
  );

  if (input.shiftId) {
    await applyShiftCountersWithinTransaction(
      input.shiftId,
      {
        cashSalesMinor: Math.max(0, cashNetMinor),
        cardSalesMinor: cardApplied + bankApplied,
        otherSalesMinor: walletApplied,
        totalSalesMinor: totalMinor,
        invoiceCount: 1,
      },
      session,
    );
  }

  return { invoice: invoice!.toObject(), duplicate: false };
}

export async function createInvoice(
  input: CreateInvoiceInput,
): Promise<{ invoice: Record<string, any>; duplicate: boolean }> {
  try {
    return await withTransaction((session) => createInvoiceWithinTransaction(input, session));
  } catch (error: any) {
    // تسابق مفتاح عدم التكرار: أعِد الفاتورة الموجودة
    if (input.idempotencyKey && (error?.code === 11000 || error?.code === 112)) {
      const existing = await SalesInvoiceModel.findOne({ idempotencyKey: input.idempotencyKey }).lean();
      if (existing) return { invoice: existing, duplicate: true };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// المرتجعات
// ---------------------------------------------------------------------------

export interface CreateReturnInput {
  invoiceId: string;
  lines: Array<{ lineId: string; qty: number }>;
  reason: string;
  refundMethod: 'cash' | 'card' | 'bank_transfer' | 'credit';
  note?: string;
  channel: 'backoffice' | 'pos';
  deviceId?: string;
  shiftId?: string;
  occurredAt?: Date;
  receivedAt?: Date;
  userId?: string;
  userName?: string;
  idempotencyKey?: string;
}

export async function createReturnWithinTransaction(
  input: CreateReturnInput,
  session: ClientSession,
): Promise<{ salesReturn: Record<string, any>; duplicate: boolean }> {
  if (input.idempotencyKey) {
    const existing = await SalesReturnModel.findOne({ idempotencyKey: input.idempotencyKey })
      .session(session)
      .lean();
    if (existing) return { salesReturn: existing, duplicate: true };
  }

  const invoice = await SalesInvoiceModel.findById(input.invoiceId).session(session);
  if (!invoice) {
    throw new AppError(SYNC_CONFLICT.INVOICE_NOT_FOUND, 'الفاتورة الأصلية غير موجودة', 409);
  }
  if (invoice.status === 'void') {
    throw new AppError('INVOICE_VOID', 'لا يمكن إرجاع بنود فاتورة ملغاة', 409);
  }
  if (invoice.status !== 'posted' && invoice.status !== 'partially_returned') {
    throw new AppError('INVOICE_NOT_RETURNABLE', 'الفاتورة غير قابلة للإرجاع في حالتها الحالية', 409);
  }
  if (input.refundMethod === 'credit' && !invoice.customerId) {
    throw badRequest('الاسترداد كرصيد للعميل يتطلب فاتورة مسجلة على عميل', 'CREDIT_REQUIRES_CUSTOMER');
  }

  const validation = validateReturnRequest(
    invoice.lines.map((line) => ({ lineId: String(line.lineId), qty: line.qty })),
    invoice.lines
      .filter((line) => (line.returnedQty ?? 0) > 0)
      .map((line) => ({ lineId: String(line.lineId), qty: line.returnedQty })),
    input.lines.map((line) => ({ lineId: line.lineId, qty: line.qty })),
  );
  if (!validation.valid) {
    const code = validation.errors.includes('RETURN_EXCEEDS_SOLD')
      ? SYNC_CONFLICT.RETURN_EXCEEDS_SOLD
      : 'INVALID_RETURN';
    throw new AppError(code, 'طلب الإرجاع غير صالح: الكمية تتجاوز المباع أو البند غير موجود', 409, {
      errors: validation.errors,
    });
  }

  const settings = await getSettings();
  const now = new Date();
  const occurredAt = normalizeDate(input.occurredAt, now);
  const receivedAt = input.receivedAt ?? now;
  const returnNo = await nextDocumentNumber('sales_return', 'RET', { session, date: receivedAt });

  const returnLines: Array<Record<string, any>> = [];
  let subtotalMinor = 0;
  let taxMinorTotal = 0;
  let totalMinor = 0;
  let cogsReversalMinor = 0;

  for (const requested of validation.normalized) {
    const line = invoice.lines.find((candidate) => String(candidate.lineId) === requested.lineId)!;
    const alreadyReturnedQty = line.returnedQty ?? 0;
    const remainingQty = line.qty - alreadyReturnedQty;
    const remainingTotal = line.totalMinor - (line.returnedTotalMinor ?? 0);
    const remainingNet = line.netMinor - (line.returnedNetMinor ?? 0);
    const remainingTax = line.taxMinor - (line.returnedTaxMinor ?? 0);
    let refundTotal: number;
    let refundNet: number;
    let refundTax: number;
    if (requested.qty === remainingQty) {
      refundTotal = remainingTotal;
      refundNet = remainingNet;
      refundTax = remainingTax;
    } else {
      refundTotal = Math.min(remainingTotal, Math.round((line.totalMinor * requested.qty) / line.qty));
      refundNet = line.totalMinor > 0 ? Math.min(remainingNet, Math.round((refundTotal * line.netMinor) / line.totalMinor)) : 0;
      refundTax = Math.max(0, Math.min(remainingTax, refundTotal - refundNet));
      refundNet = refundTotal - refundTax;
    }

    // تحديث ذرّي مشروط بعدم تغيّر returnedQty (حارس ضد الإرجاع المزدوج المتزامن)
    const updated = await SalesInvoiceModel.findOneAndUpdate(
      {
        _id: invoice._id,
        status: { $in: ['posted', 'partially_returned'] },
        lines: { $elemMatch: { lineId: line.lineId, returnedQty: alreadyReturnedQty } },
      },
      {
        $inc: {
          'lines.$[l].returnedQty': requested.qty,
          'lines.$[l].returnedNetMinor': refundNet,
          'lines.$[l].returnedTaxMinor': refundTax,
          'lines.$[l].returnedTotalMinor': refundTotal,
        },
      },
      {
        arrayFilters: [{ 'l.lineId': line.lineId }],
        new: true,
        session,
      },
    );
    if (!updated) {
      throw new AppError(SYNC_CONFLICT.RETURN_EXCEEDS_SOLD, 'تعذر تسجيل الإرجاع: تم تعديل الفاتورة بالتزامن', 409);
    }

    const lineCogs = requested.qty * (line.unitCostMinor ?? 0);
    cogsReversalMinor += lineCogs;
    subtotalMinor += refundNet;
    taxMinorTotal += refundTax;
    totalMinor += refundTotal;
    returnLines.push({
      lineId: line.lineId,
      variantId: line.variantId,
      sku: line.sku,
      productName: line.productName,
      qty: requested.qty,
      unitPriceMinor: line.unitPriceMinor,
      netMinor: refundNet,
      taxMinor: refundTax,
      totalMinor: refundTotal,
      costMinor: line.unitCostMinor ?? 0,
      grantId: input.channel === 'pos' ? line.grantId : undefined,
    });
  }

  const freshInvoice = await SalesInvoiceModel.findById(invoice._id).session(session);
  if (freshInvoice) {
    const allReturned = freshInvoice.lines.every((line) => (line.returnedQty ?? 0) >= line.qty);
    freshInvoice.status = allReturned ? 'fully_returned' : 'partially_returned';
    await freshInvoice.save({ session });
  }

  // قيد الاسترداد يُرحّل عند الإنشاء
  let refundJournalEntryId: unknown;
  const journalLines: Array<{ accountId: string; debitMinor: number; creditMinor: number; description?: string }> = [];
  if (subtotalMinor > 0) {
    journalLines.push({ accountId: String((await mappedAccount(settings, 'salesReturns', session))._id), debitMinor: subtotalMinor, creditMinor: 0, description: 'مردودات مبيعات' });
  }
  if (taxMinorTotal > 0) {
    journalLines.push({ accountId: String((await mappedAccount(settings, 'vatPayable', session))._id), debitMinor: taxMinorTotal, creditMinor: 0, description: 'تخفيض ضريبة مستحقة' });
  }
  if (totalMinor > 0) {
    const creditKey =
      input.refundMethod === 'cash'
        ? 'cash'
        : input.refundMethod === 'credit'
          ? 'accountsReceivable'
          : 'bank';
    journalLines.push({ accountId: String((await mappedAccount(settings, creditKey, session))._id), debitMinor: 0, creditMinor: totalMinor, description: 'استرداد قيمة المرتجع' });
  }
  if (journalLines.length >= 2) {
    const journal = await postJournal(
      {
        date: occurredAt,
        description: `استرداد مرتجع ${returnNo} عن الفاتورة ${invoice.invoiceNo}: ${input.reason}`,
        branchId: String(invoice.branchId),
        lines: journalLines,
        sourceType: 'sales_return',
        sourceId: returnNo,
        idempotencyKey: `return-refund-journal:${returnNo}`,
        userId: input.userId,
        userName: input.userName,
      },
      { session },
    );
    refundJournalEntryId = journal.entry._id;
  }

  if (input.refundMethod === 'credit' && invoice.customerId && totalMinor > 0) {
    await adjustCustomerBalanceWithinTransaction(String(invoice.customerId), -totalMinor, session);
  }

  let loyaltyPointsReversed = 0;
  if (invoice.customerId) {
    const rate = settings.loyaltyPointsPerCurrencyUnit ?? 0;
    loyaltyPointsReversed = await refundableLoyaltyPoints(String(invoice.customerId), totalMinor, rate, session);
    if (loyaltyPointsReversed > 0) {
      await addLoyaltyPointsWithinTransaction(
        {
          customerId: String(invoice.customerId),
          points: -loyaltyPointsReversed,
          type: 'return_reversal',
          referenceType: 'sales_return',
          referenceId: returnNo,
          reason: `خصم نقاط مقابل مرتجع ${returnNo}`,
          idempotencyKey: `loyalty:return:${returnNo}`,
          branchId: String(invoice.branchId),
          userId: input.userId,
        },
        session,
      );
    }
  }

  const [salesReturn] = await SalesReturnModel.create(
    [
      {
        returnNo,
        invoiceId: invoice._id,
        invoiceNo: invoice.invoiceNo,
        branchId: invoice.branchId,
        channel: input.channel,
        deviceId: input.deviceId || (input.channel === 'pos' ? invoice.deviceId : undefined),
        shiftId: input.shiftId || (input.channel === 'pos' ? invoice.shiftId : undefined),
        customerId: invoice.customerId,
        lines: returnLines,
        subtotalMinor,
        taxMinor: taxMinorTotal,
        totalMinor,
        cogsReversalMinor,
        reason: input.reason,
        refundMethod: input.refundMethod,
        status: 'pending_inspection',
        note: input.note,
        loyaltyPointsReversed,
        idempotencyKey: input.idempotencyKey,
        refundJournalEntryId,
        createdBy: input.userId || undefined,
        createdByName: input.userName,
        occurredAt,
        receivedAt,
        createdAt: now,
      },
    ],
    { session },
  );

  const shiftId = input.shiftId || (input.channel === 'pos' ? invoice.shiftId : undefined);
  if (shiftId) {
    await applyShiftCountersWithinTransaction(
      String(shiftId),
      {
        totalReturnsMinor: totalMinor,
        cashRefundsMinor: input.refundMethod === 'cash' ? totalMinor : 0,
        returnCount: 1,
      },
      session,
    );
  }

  return { salesReturn: salesReturn!.toObject(), duplicate: false };
}

export async function createReturn(
  input: CreateReturnInput,
): Promise<{ salesReturn: Record<string, any>; duplicate: boolean }> {
  return withTransaction((session) => createReturnWithinTransaction(input, session));
}

/**
 * البت في المرتجع: فحص واعتماد (مع/بدون إعادة للمخزون) أو رفض.
 * لا يعود الصنف قابلاً للبيع إلا بعد الاعتماد وإعادة الإدخال للمخزون.
 */
export async function decideReturn(
  returnId: string,
  input: { approve: boolean; restock: boolean; note?: string },
  user: { id: string; fullName: string },
): Promise<Record<string, any>> {
  return withTransaction(async (session) => {
    const salesReturn = await SalesReturnModel.findById(returnId).session(session);
    if (!salesReturn) throw notFound('المرتجع غير موجود');
    if (salesReturn.status !== 'pending_inspection') {
      throw conflict('تم البت في هذا المرتجع مسبقاً', 'RETURN_ALREADY_DECIDED');
    }
    const settings = await getSettings();
    const now = new Date();

    if (!input.approve) {
      if (salesReturn.refundJournalEntryId) {
        const reversal = await reverseJournal(String(salesReturn.refundJournalEntryId), `رفض المرتجع ${salesReturn.returnNo}: ${input.note || 'لم يجتز الفحص'}`, {
          userId: user.id,
          userName: user.fullName,
          date: now,
          session,
        });
        salesReturn.rejectionJournalEntryId = reversal.reversal._id as never;
      }
      if (salesReturn.refundMethod === 'credit' && salesReturn.customerId) {
        await adjustCustomerBalanceWithinTransaction(String(salesReturn.customerId), salesReturn.totalMinor, session);
      }
      if (salesReturn.loyaltyPointsReversed > 0 && salesReturn.customerId) {
        await addLoyaltyPointsWithinTransaction(
          {
            customerId: String(salesReturn.customerId),
            points: salesReturn.loyaltyPointsReversed,
            type: 'return_reversal',
            referenceType: 'sales_return',
            referenceId: salesReturn.returnNo,
            reason: `إعادة نقاط بعد رفض المرتجع ${salesReturn.returnNo}`,
            idempotencyKey: `loyalty:return-reject:${salesReturn.returnNo}`,
            userId: user.id,
          },
          session,
        );
      }
      if (salesReturn.shiftId) {
        await applyShiftCountersWithinTransaction(
          String(salesReturn.shiftId),
          {
            totalReturnsMinor: -salesReturn.totalMinor,
            cashRefundsMinor: salesReturn.refundMethod === 'cash' ? -salesReturn.totalMinor : 0,
            returnCount: -1,
          },
          session,
        );
      }
      // إعادة كميات المرتجع المرفوض إلى الفاتورة الأصلية حتى تصبح قابلة للإرجاع مجدداً
      const originalInvoice = await SalesInvoiceModel.findById(salesReturn.invoiceId).session(session);
      if (originalInvoice && originalInvoice.status !== 'void') {
        for (const line of salesReturn.lines) {
          const invoiceLine = originalInvoice.lines.find((candidate) => String(candidate.lineId) === String(line.lineId));
          if (!invoiceLine) continue;
          invoiceLine.returnedQty = Math.max(0, (invoiceLine.returnedQty ?? 0) - line.qty);
          invoiceLine.returnedNetMinor = Math.max(0, (invoiceLine.returnedNetMinor ?? 0) - line.netMinor);
          invoiceLine.returnedTaxMinor = Math.max(0, (invoiceLine.returnedTaxMinor ?? 0) - line.taxMinor);
          invoiceLine.returnedTotalMinor = Math.max(0, (invoiceLine.returnedTotalMinor ?? 0) - line.totalMinor);
        }
        const anyReturned = originalInvoice.lines.some((line) => (line.returnedQty ?? 0) > 0);
        originalInvoice.status = anyReturned ? 'partially_returned' : 'posted';
        await originalInvoice.save({ session });
      }
      salesReturn.status = 'rejected';
      salesReturn.decidedBy = user.id as never;
      salesReturn.decidedByName = user.fullName;
      salesReturn.decidedAt = now;
      salesReturn.inspectionNote = input.note;
      await salesReturn.save({ session });
      return salesReturn.toObject();
    }

    if (!input.restock) {
      salesReturn.status = 'approved';
      salesReturn.decidedBy = user.id as never;
      salesReturn.decidedByName = user.fullName;
      salesReturn.decidedAt = now;
      salesReturn.inspectionNote = input.note;
      await salesReturn.save({ session });
      return salesReturn.toObject();
    }

    // اعتماد + إعادة إدخال للمخزون (قابل للبيع)
    let cogsReversal = 0;
    for (const line of salesReturn.lines) {
      const cost = line.costMinor ?? 0;
      await applyMovement(
        {
          branchId: String(salesReturn.branchId),
          variantId: String(line.variantId),
          type: 'return_restock',
          qtyDelta: line.qty,
          unitCostMinor: cost,
          protectAvailable: false,
          referenceType: 'sales_return',
          referenceId: salesReturn.returnNo,
          note: `إعادة إدخال مرتجع ${salesReturn.returnNo}`,
          idempotencyKey: `return-restock:${salesReturn.returnNo}:${String(line.variantId)}`,
          createdBy: user.id,
          session,
        },
        session,
      );
      cogsReversal += line.qty * cost;
    }

    if (cogsReversal > 0) {
      const inventoryAccount = await mappedAccount(settings, 'inventory', session);
      const cogsAccount = await mappedAccount(settings, 'costOfGoodsSold', session);
      const journal = await postJournal(
        {
          date: now,
          description: `إعادة تكلفة المرتجع ${salesReturn.returnNo} إلى المخزون`,
          branchId: String(salesReturn.branchId),
          lines: [
            { accountId: String(inventoryAccount._id), debitMinor: cogsReversal, creditMinor: 0, description: 'زيادة المخزون' },
            { accountId: String(cogsAccount._id), debitMinor: 0, creditMinor: cogsReversal, description: 'تخفيض تكلفة المبيعات' },
          ],
          sourceType: 'sales_return_restock',
          sourceId: salesReturn.returnNo,
          idempotencyKey: `return-restock-journal:${salesReturn.returnNo}`,
          userId: user.id,
          userName: user.fullName,
        },
        { session },
      );
      salesReturn.restockJournalEntryId = journal.entry._id as never;
    }

    // إذا كان المرتجع من جهاز: تُصدر منحة جديدة للجهاز بالكميات المُعادة (بعد الإدخال)
    if (salesReturn.deviceId) {
      for (const line of salesReturn.lines) {
        await issueGrantWithinTransaction(
          {
            deviceId: String(salesReturn.deviceId),
            branchId: String(salesReturn.branchId),
            variantId: String(line.variantId),
            qty: line.qty,
            sourceType: 'return_restock',
            sourceId: salesReturn.returnNo,
            note: `مخصص بديل عن مرتجع ${salesReturn.returnNo}`,
            issuedBy: user.id,
          },
          session,
        );
      }
    }

    salesReturn.cogsReversalMinor = cogsReversal;
    salesReturn.status = 'restocked';
    salesReturn.decidedBy = user.id as never;
    salesReturn.decidedByName = user.fullName;
    salesReturn.decidedAt = now;
    salesReturn.inspectionNote = input.note;
    await salesReturn.save({ session });
    return salesReturn.toObject();
  });
}

// ---------------------------------------------------------------------------
// إلغاء فاتورة
// ---------------------------------------------------------------------------

export async function voidInvoice(
  invoiceId: string,
  reason: string,
  user: { id: string; fullName: string },
): Promise<Record<string, any>> {
  return withTransaction(async (session) => {
    const invoice = await SalesInvoiceModel.findById(invoiceId).session(session);
    if (!invoice) throw notFound('الفاتورة غير موجودة');
    if (invoice.status === 'void') throw conflict('الفاتورة ملغاة مسبقاً', 'INVOICE_ALREADY_VOID');
    if (invoice.status !== 'posted' || invoice.lines.some((line) => (line.returnedQty ?? 0) > 0)) {
      throw conflict('لا يمكن إلغاء فاتورة عليها مرتجعات', 'INVOICE_HAS_RETURNS');
    }
    const settings = await getSettings();
    const now = new Date();

    for (const line of invoice.lines) {
      await applyMovement(
        {
          branchId: String(invoice.branchId),
          variantId: String(line.variantId),
          type: 'invoice_void',
          qtyDelta: line.qty,
          unitCostMinor: line.unitCostMinor ?? 0,
          protectAvailable: false,
          referenceType: 'invoice_void',
          referenceId: invoice.invoiceNo,
          note: `إلغاء الفاتورة ${invoice.invoiceNo}: ${reason}`,
          idempotencyKey: `void-restock:${invoice.invoiceNo}:${String(line.lineId)}`,
          createdBy: user.id,
          session,
        },
        session,
      );
      if (invoice.deviceId) {
        await issueGrantWithinTransaction(
          {
            deviceId: String(invoice.deviceId),
            branchId: String(invoice.branchId),
            variantId: String(line.variantId),
            qty: line.qty,
            sourceType: 'return_restock',
            sourceId: invoice.invoiceNo,
            note: `إعادة مخصص بعد إلغاء الفاتورة ${invoice.invoiceNo}`,
            issuedBy: user.id,
          },
          session,
        );
      }
    }

    let voidJournalEntryId: unknown;
    if (invoice.journalEntryId) {
      const reversal = await reverseJournal(String(invoice.journalEntryId), `إلغاء الفاتورة ${invoice.invoiceNo}: ${reason}`, {
        userId: user.id,
        userName: user.fullName,
        date: now,
        session,
      });
      voidJournalEntryId = reversal.reversal._id;
    }

    if (invoice.receivableMinor > 0 && invoice.customerId) {
      await adjustCustomerBalanceWithinTransaction(String(invoice.customerId), -invoice.receivableMinor, session);
    }

    if (invoice.customerId) {
      const rate = settings.loyaltyPointsPerCurrencyUnit ?? 0;
      const points = await refundableLoyaltyPoints(String(invoice.customerId), invoice.totalMinor, rate, session);
      if (points > 0) {
        await addLoyaltyPointsWithinTransaction(
          {
            customerId: String(invoice.customerId),
            points: -points,
            type: 'return_reversal',
            referenceType: 'invoice_void',
            referenceId: invoice.invoiceNo,
            reason: `عكس نقاط الفاتورة الملغاة ${invoice.invoiceNo}`,
            idempotencyKey: `loyalty:void:${invoice.invoiceNo}`,
            userId: user.id,
          },
          session,
        );
      }
    }

    invoice.status = 'void';
    invoice.voidedAt = now;
    invoice.voidedBy = user.id as never;
    invoice.voidedByName = user.fullName;
    invoice.voidReason = reason;
    if (voidJournalEntryId) invoice.voidJournalEntryId = voidJournalEntryId as never;
    await invoice.save({ session });
    return invoice.toObject();
  });
}

export function resolveMaxDiscountBp(user: { roleCodes: string[]; permissions: string[] }, settingsMax: number): number {
  if (user.roleCodes.includes('admin') || user.permissions.includes('pricing.approve')) return 10000;
  return settingsMax;
}
