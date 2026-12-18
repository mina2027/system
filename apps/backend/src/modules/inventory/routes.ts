import { Router } from 'express';
import { z } from 'zod';
import {
  qualityHoldSchema,
  stockAdjustmentSchema,
  stockCountSchema,
  stockTransferSchema,
} from '@erp/validation';
import { badRequest, notFound } from '../../shared/errors.js';
import { asyncHandler, assertBranchAccess, ok, paginated, parsePage, toSearchRegex } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import { computeAvailableQty } from '@erp/domain';
import {
  QualityHoldModel,
  StockBalanceModel,
  StockCountModel,
  StockMovementModel,
  StockTransferModel,
} from './models.js';
import {
  adjustStock,
  createQualityHold,
  postStockCount,
  postTransfer,
  releaseQualityHold,
} from './service.js';
import { VariantModel, ProductModel } from '../catalog/models.js';
import { BranchModel } from '../organization/models.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const inventoryRouter = Router();
inventoryRouter.use(authenticate);

function scopedBranchFilter(req: { user?: { roleCodes: string[]; branchIds: string[] } }, requested?: string) {
  if (requested) {
    assertBranchAccess(req.user as never, requested);
    return requested;
  }
  const user = req.user!;
  if (user.roleCodes.includes('admin') || user.branchIds.length === 0) return undefined;
  return user.branchIds.length === 1 ? user.branchIds[0] : { $in: user.branchIds };
}

async function variantInfo(variantIds: unknown[]) {
  const variants = await VariantModel.find({ _id: { $in: variantIds } }).lean();
  const products = await ProductModel.find({ _id: { $in: variants.map((v) => v.productId) } }).lean();
  const productMap = new Map(products.map((p) => [String(p._id), p]));
  return new Map(
    variants.map((v) => {
      const product = productMap.get(String(v.productId));
      return [
        String(v._id),
        {
          sku: v.sku,
          barcode: v.barcode ?? '',
          productName: product?.name ?? '',
          colorName: v.colorName ?? '',
          sizeName: v.sizeName ?? '',
        },
      ];
    }),
  );
}

async function branchNameMap(branchIds: unknown[]) {
  const branches = await BranchModel.find({ _id: { $in: branchIds } }).lean();
  return new Map(branches.map((b) => [String(b._id), b.name]));
}

// ---------------------------------------------------------------------------
// الأرصدة
// ---------------------------------------------------------------------------

inventoryRouter.get(
  '/balances',
  requirePermission('inventory.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const match: Record<string, unknown> = {};
    const branchFilter = scopedBranchFilter(req, page.branchId);
    if (branchFilter) match.branchId = typeof branchFilter === 'string' ? branchFilter : branchFilter;
    if (typeof req.query.variantId === 'string' && req.query.variantId) match.variantId = req.query.variantId;
    if (typeof req.query.onlyAvailable === 'string' && req.query.onlyAvailable === 'true') {
      match.$expr = {
        $gt: [
          {
            $subtract: [
              { $subtract: [{ $subtract: [{ $subtract: ['$physicalQty', '$allocatedQty'] }, '$holdQty'] }, '$otherReservedQty'] },
              0,
            ],
          },
          0,
        ],
      };
    }
    if (page.search) {
      const rx = toSearchRegex(page.search);
      const variantIds = await VariantModel.find({ $or: [{ sku: rx }, { barcode: rx }] }).distinct('_id');
      const productIds = await ProductModel.find({ name: rx }).distinct('_id');
      const productVariantIds = await VariantModel.find({ productId: { $in: productIds } }).distinct('_id');
      match.variantId = match.variantId
        ? match.variantId
        : { $in: [...variantIds, ...productVariantIds] };
    }
    const [rows, total] = await Promise.all([
      StockBalanceModel.find(match)
        .sort({ physicalQty: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      StockBalanceModel.countDocuments(match),
    ]);
    const [info, branchMap] = await Promise.all([
      variantInfo(rows.map((r) => r.variantId)),
      branchNameMap(rows.map((r) => r.branchId)),
    ]);
    const items = rows.map((row) => {
      const details = info.get(String(row.variantId));
      return {
        id: String(row._id),
        branchId: String(row.branchId),
        branchName: branchMap.get(String(row.branchId)) ?? '',
        variantId: String(row.variantId),
        sku: details?.sku ?? '',
        barcode: details?.barcode ?? '',
        productName: details?.productName ?? '',
        colorName: details?.colorName ?? '',
        sizeName: details?.sizeName ?? '',
        physicalQty: row.physicalQty,
        allocatedQty: row.allocatedQty,
        holdQty: row.holdQty,
        otherReservedQty: row.otherReservedQty,
        availableQty: computeAvailableQty({
          physicalQty: row.physicalQty,
          allocatedQty: row.allocatedQty,
          holdQty: row.holdQty,
          otherReservedQty: row.otherReservedQty,
        }),
        avgCostMinor: row.avgCostMinor,
        stockValueMinor: row.physicalQty * row.avgCostMinor,
        lastMovementAt: row.lastMovementAt,
      };
    });
    ok(res, paginated(items, total, page.page, page.pageSize));
  }),
);

inventoryRouter.get(
  '/balances/summary',
  requirePermission('inventory.read', 'dashboard.view'),
  asyncHandler(async (req, res) => {
    const branchId = typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : undefined;
    if (branchId) assertBranchAccess(req.user!, branchId);
    const match: Record<string, unknown> = {};
    const scope = scopedBranchFilter(req, branchId);
    if (scope) match.branchId = scope;
    const rows = await StockBalanceModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$branchId',
          physicalQty: { $sum: '$physicalQty' },
          allocatedQty: { $sum: '$allocatedQty' },
          holdQty: { $sum: '$holdQty' },
          skuCount: { $sum: { $cond: [{ $gt: ['$physicalQty', 0] }, 1, 0] } },
          stockValueMinor: { $sum: { $multiply: ['$physicalQty', '$avgCostMinor'] } },
        },
      },
    ]);
    const branchMap = await branchNameMap(rows.map((r) => r._id));
    ok(
      res,
      rows.map((row) => ({
        branchId: String(row._id),
        branchName: branchMap.get(String(row._id)) ?? '',
        physicalQty: row.physicalQty,
        allocatedQty: row.allocatedQty,
        holdQty: row.holdQty,
        availableQty: row.physicalQty - row.allocatedQty - row.holdQty,
        skuCount: row.skuCount,
        stockValueMinor: row.stockValueMinor,
      })),
    );
  }),
);

// ---------------------------------------------------------------------------
// حركات المخزون
// ---------------------------------------------------------------------------

inventoryRouter.get(
  '/movements',
  requirePermission('inventory.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    const scope = scopedBranchFilter(req, page.branchId);
    if (scope) filter.branchId = scope;
    if (typeof req.query.variantId === 'string' && req.query.variantId) filter.variantId = req.query.variantId;
    if (typeof req.query.type === 'string' && req.query.type) filter.type = req.query.type;
    if (typeof req.query.from === 'string' && req.query.from) filter.createdAt = { $gte: new Date(req.query.from) };
    if (typeof req.query.to === 'string' && req.query.to) {
      filter.createdAt = { ...(filter.createdAt as object), $lte: new Date(req.query.to) };
    }
    const [movements, total] = await Promise.all([
      StockMovementModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      StockMovementModel.countDocuments(filter),
    ]);
    const [info, branchMap] = await Promise.all([
      variantInfo(movements.map((m) => m.variantId)),
      branchNameMap(movements.map((m) => m.branchId)),
    ]);
    ok(
      res,
      paginated(
        movements.map((movement) => {
          const details = info.get(String(movement.variantId));
          return {
            id: String(movement._id),
            branchId: String(movement.branchId),
            branchName: branchMap.get(String(movement.branchId)) ?? '',
            variantId: String(movement.variantId),
            sku: details?.sku ?? '',
            productName: details?.productName ?? '',
            type: movement.type,
            qtyDelta: movement.qtyDelta,
            unitCostMinor: movement.unitCostMinor ?? 0,
            referenceType: movement.referenceType ?? '',
            referenceId: movement.referenceId ?? '',
            note: movement.note ?? '',
            balancePhysicalAfter: movement.balancePhysicalAfter,
            createdAt: (movement as Record<string, any>).createdAt,
          };
        }),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

// ---------------------------------------------------------------------------
// التسويات
// ---------------------------------------------------------------------------

inventoryRouter.post(
  '/adjustments',
  requirePermission('inventory.adjust'),
  asyncHandler(async (req, res) => {
    const body = stockAdjustmentSchema.parse(req.body);
    assertBranchAccess(req.user!, body.branchId);
    const result = await adjustStock(body, { id: req.user!.id, fullName: req.user!.fullName });
    await auditFromRequest(req, 'inventory.adjust', 'StockMovement', result.documentNo, {
      branchId: body.branchId,
      after: body,
    });
    ok(res, result, 201);
  }),
);

// ---------------------------------------------------------------------------
// التحويلات
// ---------------------------------------------------------------------------

inventoryRouter.get(
  '/transfers',
  requirePermission('inventory.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const scope = scopedBranchFilter(req, page.branchId);
    const filter: Record<string, unknown> = scope
      ? { $or: [{ fromBranchId: scope }, { toBranchId: scope }] }
      : {};
    const [transfers, total] = await Promise.all([
      StockTransferModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      StockTransferModel.countDocuments(filter),
    ]);
    const branchIds = [...new Set(transfers.flatMap((t) => [String(t.fromBranchId), String(t.toBranchId)]))];
    const branchMap = await branchNameMap(branchIds);
    const info = await variantInfo(transfers.flatMap((t) => t.lines.map((l) => l.variantId)));
    ok(
      res,
      paginated(
        transfers.map((transfer) => ({
          id: String(transfer._id),
          transferNo: transfer.transferNo,
          fromBranchId: String(transfer.fromBranchId),
          fromBranchName: branchMap.get(String(transfer.fromBranchId)) ?? '',
          toBranchId: String(transfer.toBranchId),
          toBranchName: branchMap.get(String(transfer.toBranchId)) ?? '',
          lines: transfer.lines.map((line) => ({
            variantId: String(line.variantId),
            sku: info.get(String(line.variantId))?.sku ?? '',
            productName: info.get(String(line.variantId))?.productName ?? '',
            qty: line.qty,
            unitCostMinor: line.unitCostMinor,
          })),
          totalQty: transfer.totalQty,
          totalCostMinor: transfer.totalCostMinor,
          notes: transfer.notes ?? '',
          createdByName: transfer.createdByName ?? '',
          postedAt: transfer.postedAt,
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

inventoryRouter.post(
  '/transfers',
  requirePermission('inventory.transfer'),
  asyncHandler(async (req, res) => {
    const body = stockTransferSchema.parse(req.body);
    assertBranchAccess(req.user!, body.fromBranchId);
    assertBranchAccess(req.user!, body.toBranchId);
    const transfer = await postTransfer(body, { id: req.user!.id, fullName: req.user!.fullName });
    await auditFromRequest(req, 'inventory.transfer', 'StockTransfer', String(transfer._id), {
      after: { transferNo: transfer.transferNo, from: body.fromBranchId, to: body.toBranchId, totalQty: transfer.totalQty },
    });
    ok(res, transfer, 201);
  }),
);

// ---------------------------------------------------------------------------
// الجرد
// ---------------------------------------------------------------------------

inventoryRouter.get(
  '/counts',
  requirePermission('inventory.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const scope = scopedBranchFilter(req, page.branchId);
    const filter: Record<string, unknown> = scope ? { branchId: scope } : {};
    const [counts, total] = await Promise.all([
      StockCountModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      StockCountModel.countDocuments(filter),
    ]);
    const branchMap = await branchNameMap(counts.map((c) => c.branchId));
    const info = await variantInfo(counts.flatMap((c) => c.lines.map((l) => l.variantId)));
    ok(
      res,
      paginated(
        counts.map((count) => ({
          id: String(count._id),
          countNo: count.countNo,
          branchId: String(count.branchId),
          branchName: branchMap.get(String(count.branchId)) ?? '',
          lines: count.lines.map((line) => ({
            variantId: String(line.variantId),
            sku: info.get(String(line.variantId))?.sku ?? '',
            productName: info.get(String(line.variantId))?.productName ?? '',
            systemQty: line.systemQty,
            countedQty: line.countedQty,
            differenceQty: line.differenceQty,
            avgCostMinor: line.avgCostMinor,
            valueDifferenceMinor: line.valueDifferenceMinor,
          })),
          totalValueDifferenceMinor: count.totalValueDifferenceMinor,
          notes: count.notes ?? '',
          createdByName: count.createdByName ?? '',
          postedAt: count.postedAt,
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

inventoryRouter.post(
  '/counts',
  requirePermission('inventory.count'),
  asyncHandler(async (req, res) => {
    const body = stockCountSchema.parse(req.body);
    assertBranchAccess(req.user!, body.branchId);
    const count = await postStockCount(body, { id: req.user!.id, fullName: req.user!.fullName });
    await auditFromRequest(req, 'inventory.count', 'StockCount', String(count._id), {
      branchId: body.branchId,
      after: { countNo: count.countNo, totalValueDifferenceMinor: count.totalValueDifferenceMinor },
    });
    ok(res, count, 201);
  }),
);

// ---------------------------------------------------------------------------
// حجوزات الجودة
// ---------------------------------------------------------------------------

inventoryRouter.get(
  '/holds',
  requirePermission('inventory.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const scope = scopedBranchFilter(req, page.branchId);
    const filter: Record<string, unknown> = scope ? { branchId: scope } : {};
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    const [holds, total] = await Promise.all([
      QualityHoldModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      QualityHoldModel.countDocuments(filter),
    ]);
    const [info, branchMap] = await Promise.all([
      variantInfo(holds.map((h) => h.variantId)),
      branchNameMap(holds.map((h) => h.branchId)),
    ]);
    ok(
      res,
      paginated(
        holds.map((hold) => ({
          id: String(hold._id),
          branchId: String(hold.branchId),
          branchName: branchMap.get(String(hold.branchId)) ?? '',
          variantId: String(hold.variantId),
          sku: info.get(String(hold.variantId))?.sku ?? '',
          productName: info.get(String(hold.variantId))?.productName ?? '',
          qty: hold.qty,
          reason: hold.reason,
          status: hold.status,
          createdByName: hold.createdByName ?? '',
          releasedAt: hold.releasedAt,
          releaseNote: hold.releaseNote ?? '',
          createdAt: hold.createdAt,
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

inventoryRouter.post(
  '/holds',
  requirePermission('inventory.adjust'),
  asyncHandler(async (req, res) => {
    const body = qualityHoldSchema.parse(req.body);
    assertBranchAccess(req.user!, body.branchId);
    const hold = await createQualityHold(body, { id: req.user!.id, fullName: req.user!.fullName });
    await auditFromRequest(req, 'inventory.hold', 'QualityHold', String(hold._id), { after: body });
    ok(res, hold, 201);
  }),
);

inventoryRouter.post(
  '/holds/:id/release',
  requirePermission('inventory.adjust'),
  asyncHandler(async (req, res) => {
    const body = z.object({ note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
    const before = await QualityHoldModel.findById(req.params.id).lean();
    if (!before) throw notFound('حجز الجودة غير موجود');
    assertBranchAccess(req.user!, String(before.branchId));
    const hold = await releaseQualityHold(req.params.id, { id: req.user!.id, fullName: req.user!.fullName }, body.note);
    await auditFromRequest(req, 'inventory.hold_release', 'QualityHold', String(hold._id), { after: body });
    ok(res, hold);
  }),
);

void badRequest;
