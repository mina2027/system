import { Router } from 'express';
import { z } from 'zod';
import {
  goodsReceiptSchema,
  purchaseOrderSchema,
  supplierInvoiceSchema,
  supplierPaymentSchema,
  supplierSchema,
} from '@erp/validation';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, assertBranchAccess, ok, paginated, parsePage, toSearchRegex } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import {
  GoodsReceiptModel,
  PurchaseOrderModel,
  SupplierInvoiceModel,
  SupplierModel,
  SupplierPaymentModel,
} from './models.js';
import {
  approvePurchaseOrder,
  cancelPurchaseOrder,
  createPurchaseOrder,
  createSupplier,
  paySupplier,
  receiveGoods,
  recordSupplierInvoice,
  serializePurchaseOrder,
  serializeSupplier,
} from './service.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const suppliersRouter = Router();
export const procurementRouter = Router();
suppliersRouter.use(authenticate);
procurementRouter.use(authenticate);

// ---------------------------------------------------------------------------
// الموردون
// ---------------------------------------------------------------------------

suppliersRouter.get(
  '/',
  requirePermission('suppliers.read', 'procurement.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.active === 'string' && req.query.active) filter.isActive = req.query.active === 'true';
    if (page.search) {
      const rx = toSearchRegex(page.search);
      filter.$or = [{ name: rx }, { code: rx }, { phone: rx }, { taxNumber: rx }];
    }
    const [suppliers, total] = await Promise.all([
      SupplierModel.find(filter)
        .sort({ name: 1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      SupplierModel.countDocuments(filter),
    ]);
    ok(res, paginated(suppliers.map(serializeSupplier), total, page.page, page.pageSize));
  }),
);

suppliersRouter.post(
  '/',
  requirePermission('suppliers.write'),
  asyncHandler(async (req, res) => {
    const body = supplierSchema.parse(req.body);
    const supplier = await createSupplier(body, req.user!.id);
    await auditFromRequest(req, 'supplier.create', 'Supplier', String(supplier._id), { after: { name: supplier.name } });
    ok(res, serializeSupplier(supplier), 201);
  }),
);

suppliersRouter.get(
  '/:id',
  requirePermission('suppliers.read', 'procurement.read'),
  asyncHandler(async (req, res) => {
    const supplier = await SupplierModel.findById(req.params.id).lean();
    if (!supplier) throw notFound('المورد غير موجود');
    const invoices = await SupplierInvoiceModel.find({ supplierId: supplier._id }).sort({ createdAt: -1 }).limit(50).lean();
    ok(res, {
      ...serializeSupplier(supplier),
      invoices: invoices.map((invoice) => ({
        id: String(invoice._id),
        invoiceNo: invoice.invoiceNo,
        invoiceDate: invoice.invoiceDate,
        amountMinor: invoice.amountMinor,
        taxMinor: invoice.taxMinor,
        totalMinor: invoice.totalMinor,
        paidMinor: invoice.paidMinor ?? 0,
        status: invoice.status,
        dueDate: invoice.dueDate,
      })),
    });
  }),
);

suppliersRouter.patch(
  '/:id',
  requirePermission('suppliers.write'),
  asyncHandler(async (req, res) => {
    const body = supplierSchema.partial().parse(req.body);
    const supplier = await SupplierModel.findById(req.params.id);
    if (!supplier) throw notFound('المورد غير موجود');
    if (body.name !== undefined) supplier.name = body.name;
    if (body.phone !== undefined) supplier.phone = body.phone;
    if (body.email !== undefined) supplier.email = body.email || undefined;
    if (body.taxNumber !== undefined) supplier.taxNumber = body.taxNumber;
    if (body.address !== undefined) supplier.address = body.address;
    if (body.paymentTermsDays !== undefined) supplier.paymentTermsDays = body.paymentTermsDays;
    if (body.notes !== undefined) supplier.notes = body.notes;
    if (body.isActive !== undefined) supplier.isActive = body.isActive;
    await supplier.save();
    await auditFromRequest(req, 'supplier.update', 'Supplier', String(supplier._id), { after: body });
    ok(res, serializeSupplier(supplier.toObject()));
  }),
);

// ---------------------------------------------------------------------------
// أوامر الشراء
// ---------------------------------------------------------------------------

procurementRouter.get(
  '/purchase-orders',
  requirePermission('procurement.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    if (typeof req.query.supplierId === 'string' && req.query.supplierId) filter.supplierId = req.query.supplierId;
    if (page.branchId) {
      assertBranchAccess(req.user!, page.branchId);
      filter.branchId = page.branchId;
    } else if (!req.user!.roleCodes.includes('admin') && req.user!.branchIds.length > 0) {
      filter.branchId = { $in: req.user!.branchIds };
    }
    if (page.search) {
      const rx = toSearchRegex(page.search);
      filter.$or = [{ poNo: rx }, { 'lines.sku': rx }];
    }
    const [orders, total] = await Promise.all([
      PurchaseOrderModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      PurchaseOrderModel.countDocuments(filter),
    ]);
    const supplierIds = [...new Set(orders.map((o) => String(o.supplierId)))];
    const suppliers = await SupplierModel.find({ _id: { $in: supplierIds } }).lean();
    const supplierMap = new Map(suppliers.map((s) => [String(s._id), s.name]));
    ok(
      res,
      paginated(
        orders.map((po) => ({ ...serializePurchaseOrder(po), supplierName: supplierMap.get(String(po.supplierId)) ?? '' })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

procurementRouter.get(
  '/purchase-orders/:id',
  requirePermission('procurement.read'),
  asyncHandler(async (req, res) => {
    const po = await PurchaseOrderModel.findById(req.params.id).lean();
    if (!po) throw notFound('أمر الشراء غير موجود');
    assertBranchAccess(req.user!, String(po.branchId));
    const [supplier, receipts] = await Promise.all([
      SupplierModel.findById(po.supplierId).lean(),
      GoodsReceiptModel.find({ poId: po._id }).sort({ createdAt: -1 }).lean(),
    ]);
    ok(res, {
      ...serializePurchaseOrder(po),
      supplierName: supplier?.name ?? '',
      receipts: receipts.map((receipt) => ({
        id: String(receipt._id),
        receiptNo: receipt.receiptNo,
        totalMinor: receipt.totalMinor,
        receivedByName: receipt.receivedByName ?? '',
        createdAt: receipt.createdAt,
        lines: receipt.lines.map((line) => ({
          variantId: String(line.variantId),
          sku: line.sku ?? '',
          qty: line.qty,
          unitCostMinor: line.unitCostMinor,
        })),
      })),
    });
  }),
);

procurementRouter.post(
  '/purchase-orders',
  requirePermission('procurement.write'),
  asyncHandler(async (req, res) => {
    const body = purchaseOrderSchema.parse(req.body);
    assertBranchAccess(req.user!, body.branchId);
    const po = await createPurchaseOrder(body, { id: req.user!.id, fullName: req.user!.fullName });
    await auditFromRequest(req, 'purchase_order.create', 'PurchaseOrder', String(po._id), {
      branchId: body.branchId,
      after: { poNo: po.poNo, totalMinor: po.totalMinor },
    });
    ok(res, serializePurchaseOrder(po), 201);
  }),
);

procurementRouter.post(
  '/purchase-orders/:id/approve',
  requirePermission('procurement.approve'),
  asyncHandler(async (req, res) => {
    const before = await PurchaseOrderModel.findById(req.params.id).lean();
    if (!before) throw notFound('أمر الشراء غير موجود');
    assertBranchAccess(req.user!, String(before.branchId));
    const po = await approvePurchaseOrder(req.params.id, req.user!);
    await auditFromRequest(req, 'purchase_order.approve', 'PurchaseOrder', String(po._id), {
      branchId: String(po.branchId),
    });
    ok(res, serializePurchaseOrder(po));
  }),
);

procurementRouter.post(
  '/purchase-orders/:id/cancel',
  requirePermission('procurement.approve'),
  asyncHandler(async (req, res) => {
    const body = z.object({ reason: z.string().trim().min(3, 'سبب الإلغاء مطلوب').max(300) }).parse(req.body);
    const before = await PurchaseOrderModel.findById(req.params.id).lean();
    if (!before) throw notFound('أمر الشراء غير موجود');
    assertBranchAccess(req.user!, String(before.branchId));
    const po = await cancelPurchaseOrder(req.params.id, body.reason);
    await auditFromRequest(req, 'purchase_order.cancel', 'PurchaseOrder', String(po._id), { after: body });
    ok(res, serializePurchaseOrder(po));
  }),
);

procurementRouter.post(
  '/purchase-orders/:id/receive',
  requirePermission('procurement.receive'),
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        lines: z
          .array(
            z.object({
              variantId: z.string().regex(/^[a-f\d]{24}$/i, 'معرّف الصنف غير صالح'),
              qty: z.number().int().positive('الكمية يجب أن تكون أكبر من صفر'),
              unitCostMinor: z.number().int().min(0).optional(),
            }),
          )
          .min(1, 'أضف بنداً واحداً على الأقل'),
        note: z.string().trim().max(300).optional(),
      })
      .parse(req.body);
    const before = await PurchaseOrderModel.findById(req.params.id).lean();
    if (!before) throw notFound('أمر الشراء غير موجود');
    assertBranchAccess(req.user!, String(before.branchId));
    const receipt = await receiveGoods(
      { poId: req.params.id, lines: body.lines, note: body.note },
      { id: req.user!.id, fullName: req.user!.fullName },
    );
    await auditFromRequest(req, 'goods_receipt.create', 'GoodsReceipt', String(receipt._id), {
      branchId: String(receipt.branchId),
      after: { receiptNo: receipt.receiptNo, totalMinor: receipt.totalMinor },
    });
    ok(res, receipt, 201);
  }),
);

procurementRouter.get(
  '/goods-receipts',
  requirePermission('procurement.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.poId === 'string' && req.query.poId) filter.poId = req.query.poId;
    if (page.branchId) {
      assertBranchAccess(req.user!, page.branchId);
      filter.branchId = page.branchId;
    }
    const [receipts, total] = await Promise.all([
      GoodsReceiptModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      GoodsReceiptModel.countDocuments(filter),
    ]);
    ok(
      res,
      paginated(
        receipts.map((r) => ({
          id: String(r._id),
          receiptNo: r.receiptNo,
          poId: String(r.poId),
          poNo: r.poNo ?? '',
          branchId: String(r.branchId),
          totalMinor: r.totalMinor,
          note: r.note ?? '',
          receivedByName: r.receivedByName ?? '',
          createdAt: r.createdAt,
          lines: r.lines.map((line) => ({
            variantId: String(line.variantId),
            sku: line.sku ?? '',
            qty: line.qty,
            unitCostMinor: line.unitCostMinor,
          })),
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

// ---------------------------------------------------------------------------
// فواتير ومدفوعات الموردين
// ---------------------------------------------------------------------------

procurementRouter.get(
  '/supplier-invoices',
  requirePermission('procurement.read', 'suppliers.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.supplierId === 'string' && req.query.supplierId) filter.supplierId = req.query.supplierId;
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    const [invoices, total] = await Promise.all([
      SupplierInvoiceModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      SupplierInvoiceModel.countDocuments(filter),
    ]);
    const suppliers = await SupplierModel.find({ _id: { $in: invoices.map((i) => i.supplierId) } }).lean();
    const supplierMap = new Map(suppliers.map((s) => [String(s._id), s.name]));
    ok(
      res,
      paginated(
        invoices.map((invoice) => ({
          id: String(invoice._id),
          supplierId: String(invoice.supplierId),
          supplierName: supplierMap.get(String(invoice.supplierId)) ?? '',
          poId: invoice.poId ? String(invoice.poId) : '',
          invoiceNo: invoice.invoiceNo,
          invoiceDate: invoice.invoiceDate,
          amountMinor: invoice.amountMinor,
          taxMinor: invoice.taxMinor ?? 0,
          totalMinor: invoice.totalMinor,
          paidMinor: invoice.paidMinor ?? 0,
          outstandingMinor: invoice.totalMinor - (invoice.paidMinor ?? 0),
          dueDate: invoice.dueDate,
          status: invoice.status,
          notes: invoice.notes ?? '',
          createdByName: invoice.createdByName ?? '',
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

procurementRouter.post(
  '/supplier-invoices',
  requirePermission('procurement.write'),
  asyncHandler(async (req, res) => {
    const body = supplierInvoiceSchema.parse(req.body);
    const invoice = await recordSupplierInvoice(body, { id: req.user!.id, fullName: req.user!.fullName });
    await auditFromRequest(req, 'supplier_invoice.create', 'SupplierInvoice', String(invoice._id), {
      after: { invoiceNo: invoice.invoiceNo, totalMinor: invoice.totalMinor },
    });
    ok(res, { id: String(invoice._id), ...invoice }, 201);
  }),
);

procurementRouter.get(
  '/supplier-payments',
  requirePermission('procurement.read', 'suppliers.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.supplierId === 'string' && req.query.supplierId) filter.supplierId = req.query.supplierId;
    const [payments, total] = await Promise.all([
      SupplierPaymentModel.find(filter)
        .sort({ date: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      SupplierPaymentModel.countDocuments(filter),
    ]);
    const suppliers = await SupplierModel.find({ _id: { $in: payments.map((p) => p.supplierId) } }).lean();
    const supplierMap = new Map(suppliers.map((s) => [String(s._id), s.name]));
    ok(
      res,
      paginated(
        payments.map((payment) => ({
          id: String(payment._id),
          paymentNo: payment.paymentNo,
          supplierId: String(payment.supplierId),
          supplierName: supplierMap.get(String(payment.supplierId)) ?? '',
          amountMinor: payment.amountMinor,
          method: payment.method,
          reference: payment.reference ?? '',
          date: payment.date,
          notes: payment.notes ?? '',
          createdByName: payment.createdByName ?? '',
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

procurementRouter.post(
  '/supplier-payments',
  requirePermission('procurement.write'),
  asyncHandler(async (req, res) => {
    const body = supplierPaymentSchema.parse(req.body);
    const result = await paySupplier(body, { id: req.user!.id, fullName: req.user!.fullName });
    await auditFromRequest(req, 'supplier_payment.create', 'SupplierPayment', String(result.payment._id), {
      after: { paymentNo: result.payment.paymentNo, amountMinor: result.payment.amountMinor },
    });
    ok(res, { id: String(result.payment._id), ...result.payment, journalEntry: result.journalEntry }, 201);
  }),
);

void badRequest;
void conflict;
