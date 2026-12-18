import { Router } from 'express';
import { salesInvoiceSchema, salesReturnSchema, returnDecisionSchema, voidInvoiceSchema } from '@erp/validation';
import { badRequest, notFound } from '../../shared/errors.js';
import { asyncHandler, assertBranchAccess, ok, paginated, parsePage, toSearchRegex } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import { getSettings } from '../organization/service.js';
import { SalesInvoiceModel, SalesReturnModel } from './models.js';
import {
  createInvoice,
  createReturn,
  decideReturn,
  resolveMaxDiscountBp,
  serializeInvoice,
  serializeReturn,
  voidInvoice,
} from './service.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const salesRouter = Router();
salesRouter.use(authenticate);

function parseDateFilter(value: unknown, endOfDay = false): Date | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest('تاريخ غير صالح', 'INVALID_DATE');
  if (value.length <= 10) {
    if (endOfDay) date.setUTCHours(23, 59, 59, 999);
    else date.setUTCHours(0, 0, 0, 0);
  }
  return date;
}

// ---------------------------------------------------------------------------
// الفواتير
// ---------------------------------------------------------------------------

salesRouter.get(
  '/invoices',
  requirePermission('sales.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    if (typeof req.query.channel === 'string' && req.query.channel) filter.channel = req.query.channel;
    if (typeof req.query.customerId === 'string' && req.query.customerId) filter.customerId = req.query.customerId;
    if (typeof req.query.deviceId === 'string' && req.query.deviceId) filter.deviceId = req.query.deviceId;
    if (typeof req.query.shiftId === 'string' && req.query.shiftId) filter.shiftId = req.query.shiftId;
    const from = parseDateFilter(req.query.from);
    const to = parseDateFilter(req.query.to, true);
    if (from || to) {
      filter.occurredAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
    }
    if (page.branchId) {
      assertBranchAccess(req.user!, page.branchId);
      filter.branchId = page.branchId;
    } else if (!req.user!.roleCodes.includes('admin') && req.user!.branchIds.length > 0) {
      filter.branchId = { $in: req.user!.branchIds };
    }
    if (page.search) {
      const rx = toSearchRegex(page.search);
      filter.$or = [{ invoiceNo: rx }, { customerName: rx }, { localInvoiceNo: rx }, { 'lines.sku': rx }];
    }
    const [invoices, total] = await Promise.all([
      SalesInvoiceModel.find(filter)
        .sort({ occurredAt: -1, createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      SalesInvoiceModel.countDocuments(filter),
    ]);
    ok(res, paginated(invoices.map(serializeInvoice), total, page.page, page.pageSize));
  }),
);

salesRouter.get(
  '/invoices/:id',
  requirePermission('sales.read'),
  asyncHandler(async (req, res) => {
    const invoice = await SalesInvoiceModel.findById(req.params.id).lean();
    if (!invoice) throw notFound('الفاتورة غير موجودة');
    assertBranchAccess(req.user!, String(invoice.branchId));
    const returns = await SalesReturnModel.find({ invoiceId: invoice._id }).sort({ createdAt: -1 }).lean();
    ok(res, { ...serializeInvoice(invoice), returns: returns.map(serializeReturn) });
  }),
);

salesRouter.post(
  '/invoices',
  requirePermission('sales.create'),
  asyncHandler(async (req, res) => {
    const body = salesInvoiceSchema.parse(req.body);
    assertBranchAccess(req.user!, body.branchId);
    const settings = await getSettings();
    const maxDiscountBp = resolveMaxDiscountBp(req.user!, settings.maxCashierDiscountBp ?? 0);
    const result = await createInvoice({
      branchId: body.branchId,
      customerId: body.customerId,
      lines: body.lines.map((line) => ({
        variantId: line.variantId,
        qty: line.qty,
        unitPriceMinor: line.unitPriceMinor,
        discountMinor: line.discountMinor,
      })),
      payments: body.payments,
      note: body.note,
      idempotencyKey: body.idempotencyKey,
      channel: 'backoffice',
      userId: req.user!.id,
      userName: req.user!.fullName,
      maxDiscountBp,
    });
    await auditFromRequest(req, 'sales.invoice.create', 'SalesInvoice', String(result.invoice._id), {
      branchId: body.branchId,
      after: { invoiceNo: result.invoice.invoiceNo, totalMinor: result.invoice.totalMinor, duplicate: result.duplicate },
    });
    ok(res, serializeInvoice(result.invoice), result.duplicate ? 200 : 201);
  }),
);

salesRouter.post(
  '/invoices/:id/void',
  requirePermission('sales.void'),
  asyncHandler(async (req, res) => {
    const body = voidInvoiceSchema.parse(req.body);
    const before = await SalesInvoiceModel.findById(req.params.id).lean();
    if (!before) throw notFound('الفاتورة غير موجودة');
    assertBranchAccess(req.user!, String(before.branchId));
    const invoice = await voidInvoice(req.params.id, body.reason, { id: req.user!.id, fullName: req.user!.fullName });
    await auditFromRequest(req, 'sales.invoice.void', 'SalesInvoice', req.params.id, {
      branchId: String(invoice.branchId),
      after: { invoiceNo: invoice.invoiceNo, reason: body.reason },
    });
    ok(res, serializeInvoice(invoice));
  }),
);

// ---------------------------------------------------------------------------
// المرتجعات
// ---------------------------------------------------------------------------

salesRouter.get(
  '/returns',
  requirePermission('sales.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    if (typeof req.query.invoiceId === 'string' && req.query.invoiceId) filter.invoiceId = req.query.invoiceId;
    if (page.branchId) {
      assertBranchAccess(req.user!, page.branchId);
      filter.branchId = page.branchId;
    } else if (!req.user!.roleCodes.includes('admin') && req.user!.branchIds.length > 0) {
      filter.branchId = { $in: req.user!.branchIds };
    }
    if (page.search) {
      const rx = toSearchRegex(page.search);
      filter.$or = [{ returnNo: rx }, { invoiceNo: rx }, { reason: rx }];
    }
    const [returns, total] = await Promise.all([
      SalesReturnModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      SalesReturnModel.countDocuments(filter),
    ]);
    ok(res, paginated(returns.map(serializeReturn), total, page.page, page.pageSize));
  }),
);

salesRouter.get(
  '/returns/:id',
  requirePermission('sales.read'),
  asyncHandler(async (req, res) => {
    const doc = await SalesReturnModel.findById(req.params.id).lean();
    if (!doc) throw notFound('المرتجع غير موجود');
    assertBranchAccess(req.user!, String(doc.branchId));
    ok(res, serializeReturn(doc));
  }),
);

salesRouter.post(
  '/returns',
  requirePermission('sales.return'),
  asyncHandler(async (req, res) => {
    const body = salesReturnSchema.parse(req.body);
    const invoice = await SalesInvoiceModel.findById(body.invoiceId).lean();
    if (!invoice) throw notFound('الفاتورة الأصلية غير موجودة');
    assertBranchAccess(req.user!, String(invoice.branchId));
    const result = await createReturn({
      invoiceId: body.invoiceId,
      lines: body.lines,
      reason: body.reason,
      refundMethod: body.refundMethod,
      note: body.note,
      channel: 'backoffice',
      userId: req.user!.id,
      userName: req.user!.fullName,
    });
    await auditFromRequest(req, 'sales.return.create', 'SalesReturn', String(result.salesReturn._id), {
      branchId: String(result.salesReturn.branchId),
      after: { returnNo: result.salesReturn.returnNo, totalMinor: result.salesReturn.totalMinor },
    });
    ok(res, serializeReturn(result.salesReturn), result.duplicate ? 200 : 201);
  }),
);

salesRouter.post(
  '/returns/:id/decide',
  requirePermission('sales.return.approve'),
  asyncHandler(async (req, res) => {
    const body = returnDecisionSchema.parse(req.body);
    const before = await SalesReturnModel.findById(req.params.id).lean();
    if (!before) throw notFound('المرتجع غير موجود');
    assertBranchAccess(req.user!, String(before.branchId));
    const doc = await decideReturn(req.params.id, body, { id: req.user!.id, fullName: req.user!.fullName });
    await auditFromRequest(req, 'sales.return.decide', 'SalesReturn', req.params.id, {
      branchId: String(doc.branchId),
      after: { approve: body.approve, restock: body.restock, status: doc.status, note: body.note },
    });
    ok(res, serializeReturn(doc));
  }),
);
