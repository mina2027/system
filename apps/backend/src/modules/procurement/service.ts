import type { ClientSession } from 'mongoose';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { nextCounter, nextDocumentNumber } from '../../shared/counters.js';
import { withTransaction } from '../../infrastructure/db/mongo.js';
import { enqueueJob } from '../../infrastructure/queue/job-queue.js';
import { ProductModel, VariantModel } from '../catalog/models.js';
import { BranchModel } from '../organization/models.js';
import { getSettings } from '../organization/service.js';
import { mappedAccount, postJournal } from '../accounting/service.js';
import { applyMovement } from '../inventory/service.js';
import {
  GoodsReceiptModel,
  PurchaseOrderModel,
  SupplierInvoiceModel,
  SupplierModel,
  SupplierPaymentModel,
} from './models.js';

export function serializeSupplier(supplier: Record<string, any>) {
  return {
    id: String(supplier._id),
    code: supplier.code,
    name: supplier.name,
    phone: supplier.phone ?? '',
    email: supplier.email ?? '',
    taxNumber: supplier.taxNumber ?? '',
    address: supplier.address ?? '',
    paymentTermsDays: supplier.paymentTermsDays ?? 30,
    balanceMinor: supplier.balanceMinor ?? 0,
    notes: supplier.notes ?? '',
    isActive: supplier.isActive !== false,
    createdAt: supplier.createdAt,
  };
}

export function serializePurchaseOrder(po: Record<string, any>) {
  return {
    id: String(po._id),
    poNo: po.poNo,
    supplierId: String(po.supplierId),
    branchId: String(po.branchId),
    lines: (po.lines ?? []).map((line: Record<string, any>) => ({
      variantId: String(line.variantId),
      sku: line.sku,
      productName: line.productName ?? '',
      qty: line.qty,
      unitCostMinor: line.unitCostMinor,
      receivedQty: line.receivedQty ?? 0,
      remainingQty: line.qty - (line.receivedQty ?? 0),
    })),
    totalMinor: po.totalMinor,
    status: po.status,
    expectedDate: po.expectedDate,
    notes: po.notes ?? '',
    createdByName: po.createdByName ?? '',
    approvedByName: po.approvedByName ?? '',
    approvedAt: po.approvedAt,
    createdAt: po.createdAt,
  };
}

export async function createSupplier(input: Record<string, any>, userId: string) {
  let code = input.code?.trim() ? String(input.code).trim().toUpperCase() : '';
  if (!code) {
    const seq = await nextCounter('supplier_code');
    code = `SUP-${String(seq).padStart(5, '0')}`;
  }
  const duplicate = await SupplierModel.findOne({ code });
  if (duplicate) throw conflict('رمز المورد مستخدم بالفعل', 'DUPLICATE_KEY');
  const supplier = await SupplierModel.create({
    code,
    name: input.name,
    phone: input.phone || undefined,
    email: input.email || undefined,
    taxNumber: input.taxNumber || undefined,
    address: input.address || undefined,
    paymentTermsDays: input.paymentTermsDays ?? 30,
    notes: input.notes || undefined,
    isActive: input.isActive !== false,
    createdBy: userId,
  });
  return supplier.toObject();
}

export async function createPurchaseOrder(
  input: {
    supplierId: string;
    branchId: string;
    lines: Array<{ variantId: string; qty: number; unitCostMinor: number }>;
    expectedDate?: string;
    notes?: string;
  },
  user: { id: string; fullName: string },
) {
  return withTransaction(async (session) => {
    const supplier = await SupplierModel.findById(input.supplierId).session(session).lean();
    if (!supplier) throw notFound('المورد غير موجود', 'SUPPLIER_NOT_FOUND');
    if (!supplier.isActive) throw badRequest('المورد غير نشط', 'SUPPLIER_INACTIVE');
    const branch = await BranchModel.findById(input.branchId).session(session).lean();
    if (!branch) throw badRequest('الفرع غير موجود', 'BRANCH_NOT_FOUND');
    if (!branch.isActive) throw badRequest('الفرع غير نشط', 'BRANCH_INACTIVE');

    const variantIds = [...new Set(input.lines.map((line) => line.variantId))];
    const variants = await VariantModel.find({ _id: { $in: variantIds } }).session(session).lean();
    if (variants.length !== variantIds.length) throw badRequest('أحد المتغيرات المحددة غير موجود', 'VARIANT_NOT_FOUND');
    const products = await ProductModel.find({ _id: { $in: variants.map((v) => v.productId) } }).lean();
    const productMap = new Map(products.map((p) => [String(p._id), p.name]));
    const variantMap = new Map(variants.map((v) => [String(v._id), v]));

    const seen = new Set<string>();
    const lines = input.lines.map((line) => {
      if (seen.has(line.variantId)) throw badRequest('لا يمكن تكرار نفس المتغير في أمر الشراء', 'DUPLICATE_LINE');
      seen.add(line.variantId);
      const variant = variantMap.get(line.variantId)!;
      return {
        variantId: variant._id,
        sku: variant.sku,
        productName: productMap.get(String(variant.productId)) ?? '',
        qty: line.qty,
        unitCostMinor: line.unitCostMinor,
        receivedQty: 0,
      };
    });
    const totalMinor = lines.reduce((sum, line) => sum + line.qty * line.unitCostMinor, 0);
    const poNo = await nextDocumentNumber('purchase_order', 'PO', { session });
    const [po] = await PurchaseOrderModel.create(
      [
        {
          poNo,
          supplierId: supplier._id,
          branchId: branch._id,
          lines,
          totalMinor,
          status: 'pending_approval',
          expectedDate: input.expectedDate ? new Date(input.expectedDate) : undefined,
          notes: input.notes,
          createdBy: user.id,
          createdByName: user.fullName,
        },
      ],
      { session },
    );
    return po!.toObject();
  });
}

export async function approvePurchaseOrder(
  poId: string,
  user: { id: string; fullName: string; roleCodes: string[]; permissions: string[] },
) {
  const po = await PurchaseOrderModel.findById(poId);
  if (!po) throw notFound('أمر الشراء غير موجود');
  if (po.status !== 'pending_approval') throw conflict('أمر الشراء ليس بانتظار الاعتماد', 'PO_NOT_PENDING');
  const canSelfApprove = user.roleCodes.includes('admin');
  if (!canSelfApprove && String(po.createdBy) === user.id) {
    throw forbidden('لا يمكن اعتماد أمر شراء أنشأته بنفسك (فصل المهام)', 'SOD_SELF_APPROVAL');
  }
  po.status = 'approved';
  po.approvedBy = user.id as never;
  po.approvedByName = user.fullName;
  po.approvedAt = new Date();
  await po.save();
  return po.toObject();
}

export async function cancelPurchaseOrder(poId: string, reason: string) {
  const po = await PurchaseOrderModel.findById(poId);
  if (!po) throw notFound('أمر الشراء غير موجود');
  if (!['pending_approval', 'approved'].includes(po.status)) {
    throw conflict('لا يمكن إلغاء أمر شراء بدأ استلامه أو أُلغي مسبقاً', 'PO_NOT_CANCELLABLE');
  }
  if (po.lines.some((line) => (line.receivedQty ?? 0) > 0)) {
    throw conflict('لا يمكن إلغاء أمر شراء تم استلام جزء منه', 'PO_PARTIALLY_RECEIVED');
  }
  po.status = 'cancelled';
  po.cancelledAt = new Date();
  po.cancelReason = reason;
  await po.save();
  return po.toObject();
}

/**
 * استلام بضاعة من أمر شراء (كلي أو جزئي) داخل معاملة:
 * - حركة مخزون receipt بتكلفة الشراء
 * - قيد: مدين المخزون / دائن الموردون
 * - تحديث كميات المستلم في أمر الشراء
 * - جدولة توزيع المخزون الجديد على أجهزة الفرع
 */
export async function receiveGoods(
  input: {
    poId: string;
    lines: Array<{ variantId: string; qty: number; unitCostMinor?: number }>;
    note?: string;
  },
  user: { id: string; fullName: string },
) {
  return withTransaction(async (session) => {
    const po = await PurchaseOrderModel.findById(input.poId).session(session);
    if (!po) throw notFound('أمر الشراء غير موجود');
    if (po.status !== 'approved' && po.status !== 'partially_received') {
      throw new AppError('PO_NOT_RECEIVABLE', 'أمر الشراء يجب أن يكون معتمداً وغير مكتمل الاستلام', 409);
    }
    const settings = await getSettings();
    const receiptNo = await nextDocumentNumber('goods_receipt', 'GRN', { session });
    const receiptLines: Array<{ variantId: unknown; sku: string; qty: number; unitCostMinor: number }> = [];
    let totalMinor = 0;

    for (const inputLine of input.lines) {
      const poLine = po.lines.find((line) => String(line.variantId) === inputLine.variantId);
      if (!poLine) throw badRequest('الصنف لا يخص أمر الشراء المحدد', 'LINE_NOT_IN_PO');
      const remaining = poLine.qty - (poLine.receivedQty ?? 0);
      if (inputLine.qty > remaining) {
        throw new AppError(
          'RECEIPT_EXCEEDS_ORDER',
          `الكمية المستلمة (${inputLine.qty}) تتجاوز المتبقي من أمر الشراء (${remaining}) للصنف ${poLine.sku}`,
          409,
        );
      }
      const unitCostMinor = inputLine.unitCostMinor ?? poLine.unitCostMinor;
      await applyMovement(
        {
          branchId: String(po.branchId),
          variantId: inputLine.variantId,
          type: 'receipt',
          qtyDelta: inputLine.qty,
          unitCostMinor,
          protectAvailable: false,
          referenceType: 'goods_receipt',
          referenceId: receiptNo,
          note: input.note || `استلام من أمر الشراء ${po.poNo}`,
          idempotencyKey: `grn:${receiptNo}:${inputLine.variantId}`,
          createdBy: user.id,
          session,
        },
        session,
      );
      const updatedLine = await PurchaseOrderModel.findOneAndUpdate(
        {
          _id: po._id,
          status: { $in: ['approved', 'partially_received'] },
          lines: {
            $elemMatch: {
              variantId: poLine.variantId,
              receivedQty: poLine.receivedQty ?? 0,
            },
          },
        },
        { $inc: { 'lines.$[l].receivedQty': inputLine.qty } },
        { arrayFilters: [{ 'l.variantId': poLine.variantId }], new: true, session },
      );
      if (!updatedLine) throw conflict('تعذر تحديث أمر الشراء بالتزامن؛ أعد المحاولة', 'PO_CONCURRENT_UPDATE');
      totalMinor += inputLine.qty * unitCostMinor;
      receiptLines.push({ variantId: poLine.variantId, sku: poLine.sku, qty: inputLine.qty, unitCostMinor });
    }

    const freshPo = await PurchaseOrderModel.findById(po._id).session(session);
    if (freshPo) {
      const fully = freshPo.lines.every((line) => (line.receivedQty ?? 0) >= line.qty);
      freshPo.status = fully ? 'received' : 'partially_received';
      await freshPo.save({ session });
    }

    let journalEntryId: unknown;
    if (totalMinor > 0) {
      const inventoryAccount = await mappedAccount(settings, 'inventory', session);
      const payableAccount = await mappedAccount(settings, 'accountsPayable', session);
      const journal = await postJournal(
        {
          date: new Date(),
          description: `استلام بضاعة ${receiptNo} عن أمر الشراء ${po.poNo}`,
          branchId: String(po.branchId),
          lines: [
            { accountId: String(inventoryAccount._id), debitMinor: totalMinor, creditMinor: 0, description: 'زيادة المخزون' },
            { accountId: String(payableAccount._id), debitMinor: 0, creditMinor: totalMinor, description: 'مستحق للمورد' },
          ],
          sourceType: 'goods_receipt',
          sourceId: receiptNo,
          idempotencyKey: `grn-journal:${receiptNo}`,
          userId: user.id,
          userName: user.fullName,
        },
        { session },
      );
      journalEntryId = journal.entry._id;
    }

    const [receipt] = await GoodsReceiptModel.create(
      [
        {
          receiptNo,
          poId: po._id,
          poNo: po.poNo,
          supplierId: po.supplierId,
          branchId: po.branchId,
          lines: receiptLines,
          totalMinor,
          note: input.note,
          journalEntryId,
          receivedBy: user.id,
          receivedByName: user.fullName,
        },
      ],
      { session },
    );

    if (totalMinor > 0) {
      await SupplierModel.updateOne({ _id: po.supplierId }, { $inc: { balanceMinor: totalMinor } }, { session });
    }

    await enqueueJob(
      'allocation.distribute-new-stock',
      {
        branchId: String(po.branchId),
        lines: receiptLines.map((line) => ({ variantId: String(line.variantId), qty: line.qty })),
        sourceType: 'receipt',
        sourceId: receiptNo,
      },
      { idempotencyKey: `distribute:grn:${receiptNo}`, session },
    );

    return receipt!.toObject();
  });
}

export async function recordSupplierInvoice(
  input: {
    supplierId: string;
    poId?: string;
    invoiceNo: string;
    amountMinor: number;
    taxMinor: number;
    dueDate?: string;
    notes?: string;
  },
  user: { id: string; fullName: string },
) {
  return withTransaction(async (session) => {
    const supplier = await SupplierModel.findById(input.supplierId).session(session);
    if (!supplier) throw notFound('المورد غير موجود', 'SUPPLIER_NOT_FOUND');
    const duplicate = await SupplierInvoiceModel.findOne({
      supplierId: supplier._id,
      invoiceNo: input.invoiceNo,
    })
      .session(session)
      .lean();
    if (duplicate) throw conflict('رقم فاتورة المورد مسجل مسبقاً لنفس المورد', 'DUPLICATE_KEY');
    const settings = await getSettings();
    const taxMinor = input.taxMinor ?? 0;
    const totalMinor = input.amountMinor + taxMinor;

    let journalEntryId: unknown;
    if (totalMinor > 0) {
      const payableAccount = await mappedAccount(settings, 'accountsPayable', session);
      const vatAccount = await mappedAccount(settings, 'vatPayable', session);
      const inventoryAccount = await mappedAccount(settings, 'inventory', session);
      const lines = [];
      if (!input.poId) {
        if (input.amountMinor > 0) {
          lines.push({ accountId: String(inventoryAccount._id), debitMinor: input.amountMinor, creditMinor: 0, description: 'مخزون' });
        }
      }
      if (taxMinor > 0) {
        lines.push({ accountId: String(vatAccount._id), debitMinor: taxMinor, creditMinor: 0, description: 'ضريبة مدخلات' });
      }
      if (!input.poId) {
        lines.push({ accountId: String(payableAccount._id), debitMinor: 0, creditMinor: totalMinor, description: 'مستحق للمورد' });
      } else if (taxMinor > 0) {
        lines.push({ accountId: String(payableAccount._id), debitMinor: 0, creditMinor: taxMinor, description: 'مستحق ضريبة للمورد' });
      }
      // إذا كان مرتبطاً بأمر شراء: قيمة البضاعة الصافية سُجلت عند الاستلام؛ الضريبة فقط تُسجل هنا
      if (lines.length >= 2) {
        const journal = await postJournal(
          {
            date: new Date(),
            description: `فاتورة مورد ${input.invoiceNo} - ${supplier.name}`,
            branchId: null,
            lines,
            sourceType: 'supplier_invoice',
            sourceId: input.invoiceNo,
            idempotencyKey: `supplier-invoice-journal:${String(supplier._id)}:${input.invoiceNo}`,
            userId: user.id,
            userName: user.fullName,
          },
          { session },
        );
        journalEntryId = journal.entry._id;
      }
    }

    const [invoice] = await SupplierInvoiceModel.create(
      [
        {
          supplierId: supplier._id,
          poId: input.poId || undefined,
          invoiceNo: input.invoiceNo,
          amountMinor: input.amountMinor,
          taxMinor,
          totalMinor,
          dueDate: input.dueDate ? new Date(input.dueDate) : undefined,
          notes: input.notes,
          journalEntryId,
          createdBy: user.id,
          createdByName: user.fullName,
        },
      ],
      { session },
    );

    // رصيد المورد: عند وجود أمر شراء سبق إضافة قيمة الاستلام؛ نضيف فقط الضريبة إن وجدت
    const balanceDelta = input.poId ? taxMinor : totalMinor;
    if (balanceDelta !== 0) {
      await SupplierModel.updateOne({ _id: supplier._id }, { $inc: { balanceMinor: balanceDelta } }, { session });
    }
    return invoice!.toObject();
  });
}

export async function paySupplier(
  input: {
    supplierId: string;
    amountMinor: number;
    method: 'cash' | 'bank_transfer' | 'card';
    reference?: string;
    date?: string;
    notes?: string;
  },
  user: { id: string; fullName: string },
) {
  return withTransaction(async (session) => {
    const supplier = await SupplierModel.findById(input.supplierId).session(session);
    if (!supplier) throw notFound('المورد غير موجود', 'SUPPLIER_NOT_FOUND');
    const settings = await getSettings();
    const cashAccount = await mappedAccount(settings, 'cash', session);
    const bankAccount = await mappedAccount(settings, 'bank', session);
    const payableAccount = await mappedAccount(settings, 'accountsPayable', session);
    const creditAccount = input.method === 'cash' ? cashAccount : bankAccount;
    const paymentDate = input.date ? new Date(input.date) : new Date();
    const paymentNo = await nextDocumentNumber('supplier_payment', 'SP', { session, date: paymentDate });

    const journal = await postJournal(
      {
        date: paymentDate,
        description: `سداد للمورد ${supplier.name} - ${paymentNo}`,
        branchId: null,
        lines: [
          { accountId: String(payableAccount._id), debitMinor: input.amountMinor, creditMinor: 0, description: 'سداد مستحق مورد' },
          { accountId: String(creditAccount._id), debitMinor: 0, creditMinor: input.amountMinor, description: input.method === 'cash' ? 'نقدية' : 'بنك' },
        ],
        sourceType: 'supplier_payment',
        sourceId: paymentNo,
        idempotencyKey: `supplier-payment-journal:${paymentNo}`,
        userId: user.id,
        userName: user.fullName,
      },
      { session },
    );

    const [payment] = await SupplierPaymentModel.create(
      [
        {
          paymentNo,
          supplierId: supplier._id,
          amountMinor: input.amountMinor,
          method: input.method,
          reference: input.reference,
          date: paymentDate,
          notes: input.notes,
          journalEntryId: journal.entry._id,
          createdBy: user.id,
          createdByName: user.fullName,
        },
      ],
      { session },
    );

    // تخصيص الدفعة على الفواتير المفتوحة (الأقدم أولاً)
    let remaining = input.amountMinor;
    const openInvoices = await SupplierInvoiceModel.find({
      supplierId: supplier._id,
      status: { $in: ['open', 'partially_paid'] },
    })
      .sort({ invoiceDate: 1, createdAt: 1 })
      .session(session);
    for (const invoice of openInvoices) {
      if (remaining <= 0) break;
      const outstanding = invoice.totalMinor - (invoice.paidMinor ?? 0);
      if (outstanding <= 0) continue;
      const applied = Math.min(outstanding, remaining);
      invoice.paidMinor = (invoice.paidMinor ?? 0) + applied;
      invoice.status = invoice.paidMinor >= invoice.totalMinor ? 'paid' : 'partially_paid';
      await invoice.save({ session });
      remaining -= applied;
    }

    supplier.balanceMinor = (supplier.balanceMinor ?? 0) - input.amountMinor;
    await supplier.save({ session });

    return { payment: payment!.toObject(), journalEntry: journal.entry };
  });
}
