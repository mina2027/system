import { Router } from 'express';
import { priceChangeSchema, priceDecisionSchema } from '@erp/validation';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { asyncHandler, ok, paginated, parsePage } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import { withTransaction } from '../../infrastructure/db/mongo.js';
import {
  PriceChangeRequestModel,
  PriceHistoryModel,
  ProductModel,
  VariantModel,
} from '../catalog/models.js';
import { bumpCatalogVersion } from '../organization/service.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const pricingRouter = Router();
pricingRouter.use(authenticate);

async function variantInfoMap(variantIds: unknown[]) {
  const variants = await VariantModel.find({ _id: { $in: variantIds } }).lean();
  const products = await ProductModel.find({ _id: { $in: variants.map((v) => v.productId) } }).lean();
  const productMap = new Map(products.map((p) => [String(p._id), p.name]));
  return new Map(
    variants.map((v) => [
      String(v._id),
      {
        sku: v.sku,
        productName: productMap.get(String(v.productId)) ?? '',
        colorName: v.colorName ?? '',
        sizeName: v.sizeName ?? '',
        currentPriceMinor: v.retailPriceMinor,
      },
    ]),
  );
}

pricingRouter.get(
  '/requests',
  requirePermission('pricing.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    const [requests, total] = await Promise.all([
      PriceChangeRequestModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      PriceChangeRequestModel.countDocuments(filter),
    ]);
    const info = await variantInfoMap(requests.map((r) => r.variantId));
    const items = requests.map((request) => {
      const details = info.get(String(request.variantId));
      return {
        id: String(request._id),
        variantId: String(request.variantId),
        sku: details?.sku ?? '',
        productName: details?.productName ?? '',
        colorName: details?.colorName ?? '',
        sizeName: details?.sizeName ?? '',
        oldPriceMinor: request.oldPriceMinor,
        newPriceMinor: request.newPriceMinor,
        currentPriceMinor: details?.currentPriceMinor ?? request.oldPriceMinor,
        reason: request.reason,
        effectiveFrom: request.effectiveFrom,
        status: request.status,
        requestedBy: String(request.requestedBy),
        requestedByName: request.requestedByName ?? '',
        decidedByName: request.decidedByName ?? '',
        decidedAt: request.decidedAt,
        decisionNote: request.decisionNote ?? '',
        createdAt: request.createdAt,
      };
    });
    ok(res, paginated(items, total, page.page, page.pageSize));
  }),
);

pricingRouter.post(
  '/requests',
  requirePermission('pricing.write'),
  asyncHandler(async (req, res) => {
    const body = priceChangeSchema.parse(req.body);
    const variant = await VariantModel.findById(body.variantId).lean();
    if (!variant) throw notFound('المتغير غير موجود');
    if (variant.retailPriceMinor === body.newPriceMinor) {
      throw badRequest('السعر الجديد مطابق للسعر الحالي', 'SAME_PRICE');
    }
    const pending = await PriceChangeRequestModel.exists({ variantId: variant._id, status: 'pending' });
    if (pending) throw conflict('يوجد طلب تعديل سعر معلّق لهذا المتغير', 'PRICE_REQUEST_PENDING');
    const effectiveFrom = body.effectiveFrom ? new Date(body.effectiveFrom) : new Date();
    if (Number.isNaN(effectiveFrom.getTime())) throw badRequest('تاريخ السريان غير صالح', 'INVALID_DATE');
    const request = await PriceChangeRequestModel.create({
      variantId: variant._id,
      oldPriceMinor: variant.retailPriceMinor,
      newPriceMinor: body.newPriceMinor,
      reason: body.reason,
      effectiveFrom,
      status: 'pending',
      requestedBy: req.user!.id,
      requestedByName: req.user!.fullName,
    });
    await auditFromRequest(req, 'pricing.request', 'PriceChangeRequest', String(request._id), {
      after: { variantId: body.variantId, oldPrice: variant.retailPriceMinor, newPrice: body.newPriceMinor },
    });
    ok(res, { id: String(request._id), status: request.status }, 201);
  }),
);

pricingRouter.post(
  '/requests/:id/decide',
  requirePermission('pricing.approve'),
  asyncHandler(async (req, res) => {
    const body = priceDecisionSchema.parse(req.body);
    const request = await PriceChangeRequestModel.findById(req.params.id);
    if (!request) throw notFound('طلب تعديل السعر غير موجود');
    if (request.status !== 'pending') throw conflict('تم البت في هذا الطلب مسبقاً', 'REQUEST_ALREADY_DECIDED');
    if (String(request.requestedBy) === req.user!.id && !req.user!.roleCodes.includes('admin')) {
      throw forbidden('لا يمكن اعتماد طلب سعر قدمته بنفسك (فصل المهام)', 'SOD_SELF_APPROVAL');
    }

    if (!body.approve) {
      request.status = 'rejected';
      request.decidedBy = req.user!.id as never;
      request.decidedByName = req.user!.fullName;
      request.decidedAt = new Date();
      request.decisionNote = body.note;
      await request.save();
      await auditFromRequest(req, 'pricing.reject', 'PriceChangeRequest', String(request._id), { after: { note: body.note } });
      return ok(res, { id: String(request._id), status: request.status });
    }

    if (request.effectiveFrom.getTime() > Date.now() + 60_000) {
      throw badRequest('لا يمكن اعتماد سعر بتاريخ سريان مستقبلي؛ عدّل تاريخ السريان أو انتظر موعده', 'FUTURE_EFFECTIVE_DATE');
    }

    await withTransaction(async (session) => {
      const variant = await VariantModel.findById(request.variantId).session(session);
      if (!variant) throw notFound('المتغير غير موجود');
      if (variant.retailPriceMinor !== request.oldPriceMinor) {
        throw conflict('تغير سعر المتغير منذ تقديم الطلب. ارفض الطلب واطلب طلباً جديداً', 'STALE_PRICE_REQUEST');
      }
      variant.retailPriceMinor = request.newPriceMinor;
      await variant.save({ session });
      await PriceHistoryModel.create(
        [
          {
            variantId: variant._id,
            oldPriceMinor: request.oldPriceMinor,
            newPriceMinor: request.newPriceMinor,
            effectiveFrom: request.effectiveFrom,
            approvedBy: req.user!.id,
            approvedByName: req.user!.fullName,
            requestedBy: request.requestedBy,
            reason: request.reason,
            requestId: request._id,
          },
        ],
        { session },
      );
      request.status = 'approved';
      request.decidedBy = req.user!.id as never;
      request.decidedByName = req.user!.fullName;
      request.decidedAt = new Date();
      request.decisionNote = body.note;
      await request.save({ session });
      await bumpCatalogVersion(session);
      return { approved: true };
    });

    await auditFromRequest(req, 'pricing.approve', 'PriceChangeRequest', String(request._id), {
      after: { variantId: String(request.variantId), newPriceMinor: request.newPriceMinor },
    });
    ok(res, { id: String(request._id), status: 'approved' });
  }),
);

pricingRouter.get(
  '/history',
  requirePermission('pricing.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.variantId === 'string' && req.query.variantId) filter.variantId = req.query.variantId;
    const [history, total] = await Promise.all([
      PriceHistoryModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      PriceHistoryModel.countDocuments(filter),
    ]);
    const info = await variantInfoMap(history.map((h) => h.variantId));
    const items = history.map((entry) => {
      const details = info.get(String(entry.variantId));
      return {
        id: String(entry._id),
        variantId: String(entry.variantId),
        sku: details?.sku ?? '',
        productName: details?.productName ?? '',
        oldPriceMinor: entry.oldPriceMinor,
        newPriceMinor: entry.newPriceMinor,
        effectiveFrom: entry.effectiveFrom,
        approvedByName: entry.approvedByName ?? '',
        reason: entry.reason,
        createdAt: entry.createdAt,
      };
    });
    ok(res, paginated(items, total, page.page, page.pageSize));
  }),
);
