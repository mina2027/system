import { Router } from 'express';
import { Types } from 'mongoose';
import { asyncHandler, assertBranchAccess, ok } from '../../shared/http.js';
import { authenticate, requirePermission } from '../identity/middleware.js';
import { SalesInvoiceModel, SalesReturnModel } from '../sales/models.js';
import { CustomerModel } from '../customers/models.js';
import { SupplierModel } from '../procurement/models.js';
import { BranchModel, PosDeviceModel } from '../organization/models.js';
import { ProductModel } from '../catalog/models.js';
import { StockBalanceModel } from '../inventory/models.js';
import { SyncConflictModel } from '../allocation/models.js';
import { ShiftModel } from '../cash/models.js';
import { AllocationGrantModel } from '../allocation/models.js';
import { topProducts } from '../reports/service.js';

export const dashboardRouter = Router();
dashboardRouter.use(authenticate);

const CAIRO_TZ = 'Africa/Cairo';

function cairoParts(date: Date): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: CAIRO_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  };
}

function cairoOffsetMs(date: Date): number {
  const p = cairoParts(date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

export function cairoStartOfDay(date = new Date()): Date {
  const p = cairoParts(date);
  const guess = new Date(Date.UTC(p.year, p.month - 1, p.day, 0, 0, 0) - cairoOffsetMs(date));
  // تصحيح مرة واحدة إذا وقع منتصف اليوم على الجانب الآخر من تغيير التوقيت الصيفي
  const p2 = cairoParts(guess);
  if (p2.day !== p.day || p2.hour !== 0) {
    return new Date(Date.UTC(p.year, p.month - 1, p.day, 0, 0, 0) - cairoOffsetMs(guess));
  }
  return guess;
}

export function cairoStartOfMonth(date = new Date()): Date {
  const p = cairoParts(date);
  const first = new Date(Date.UTC(p.year, p.month - 1, 1, 12, 0, 0));
  const firstParts = cairoParts(first);
  return new Date(Date.UTC(p.year, p.month - 1, 1, 0, 0, 0) - cairoOffsetMs(first) + (firstParts.day === 1 ? 0 : 0));
}

dashboardRouter.get(
  '/summary',
  requirePermission('dashboard.view'),
  asyncHandler(async (req, res) => {
    const requestedBranch =
      typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : undefined;
    if (requestedBranch) assertBranchAccess(req.user!, requestedBranch);
    const scopedBranch =
      requestedBranch ??
      (req.user!.roleCodes.includes('admin') || req.user!.branchIds.length === 0
        ? undefined
        : req.user!.branchIds.length === 1
          ? req.user!.branchIds[0]
          : undefined);
    const scopedBranchIds: string[] | null = requestedBranch
      ? [requestedBranch]
      : req.user!.roleCodes.includes('admin') || req.user!.branchIds.length === 0
        ? null
        : req.user!.branchIds;

    const now = new Date();
    const todayStart = cairoStartOfDay(now);
    const monthStart = cairoStartOfMonth(now);
    const fourteenDaysAgo = cairoStartOfDay(new Date(now.getTime() - 13 * 24 * 60 * 60 * 1000));
    const offlineBefore = new Date(now.getTime() - 15 * 60 * 1000);

    const branchFilter = (field = 'branchId'): Record<string, unknown> => {
      if (scopedBranch) return { [field]: new Types.ObjectId(scopedBranch) };
      if (scopedBranchIds) return { [field]: { $in: scopedBranchIds.map((id) => new Types.ObjectId(id)) } };
      return {};
    };

    const [
      todayAgg,
      monthAgg,
      monthReturnAgg,
      receivablesAgg,
      payablesAgg,
      stockAgg,
      productCount,
      customerCount,
      supplierCount,
      branchCount,
      deviceStatus,
      offlineDevices,
      openConflicts,
      pendingGrants,
      openShifts,
      recentInvoices,
      salesByDayAgg,
      zeroAvailableCount,
    ] = await Promise.all([
      SalesInvoiceModel.aggregate([
        { $match: { ...branchFilter(), status: { $ne: 'void' }, occurredAt: { $gte: todayStart } } },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            totalMinor: { $sum: '$totalMinor' },
            subtotalMinor: { $sum: '$subtotalMinor' },
            cogsMinor: { $sum: '$cogsMinor' },
          },
        },
      ]),
      SalesInvoiceModel.aggregate([
        { $match: { ...branchFilter(), status: { $ne: 'void' }, occurredAt: { $gte: monthStart } } },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            totalMinor: { $sum: '$totalMinor' },
            subtotalMinor: { $sum: '$subtotalMinor' },
            taxMinor: { $sum: '$taxMinor' },
            cogsMinor: { $sum: '$cogsMinor' },
          },
        },
      ]),
      SalesReturnModel.aggregate([
        {
          $match: {
            ...branchFilter(),
            status: { $nin: ['rejected', 'cancelled'] },
            occurredAt: { $gte: monthStart },
          },
        },
        { $group: { _id: null, count: { $sum: 1 }, totalMinor: { $sum: '$totalMinor' } } },
      ]),
      CustomerModel.aggregate([
        { $match: { balanceMinor: { $gt: 0 } } },
        { $group: { _id: null, total: { $sum: '$balanceMinor' }, count: { $sum: 1 } } },
      ]),
      SupplierModel.aggregate([
        { $match: { balanceMinor: { $gt: 0 } } },
        { $group: { _id: null, total: { $sum: '$balanceMinor' }, count: { $sum: 1 } } },
      ]),
      StockBalanceModel.aggregate([
        { $match: branchFilter() },
        {
          $group: {
            _id: null,
            valueMinor: { $sum: { $multiply: ['$physicalQty', '$avgCostMinor'] } },
            physicalQty: { $sum: '$physicalQty' },
            allocatedQty: { $sum: '$allocatedQty' },
          },
        },
      ]),
      ProductModel.countDocuments({ status: 'active' }),
      CustomerModel.countDocuments({ isActive: true }),
      SupplierModel.countDocuments({ isActive: true }),
      BranchModel.countDocuments({ isActive: true }),
      PosDeviceModel.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      PosDeviceModel.countDocuments({
        status: 'active',
        $or: [{ lastSeenAt: { $lt: offlineBefore } }, { lastSeenAt: { $exists: false } }],
      }),
      SyncConflictModel.countDocuments({ status: 'open' }),
      AllocationGrantModel.countDocuments({ status: 'pending' }),
      ShiftModel.countDocuments({ status: 'open' }),
      SalesInvoiceModel.find({ ...branchFilter() })
        .sort({ occurredAt: -1 })
        .limit(8)
        .select('invoiceNo channel customerName totalMinor status occurredAt')
        .lean(),
      SalesInvoiceModel.aggregate([
        { $match: { ...branchFilter(), status: { $ne: 'void' }, occurredAt: { $gte: fourteenDaysAgo } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$occurredAt', timezone: CAIRO_TZ } },
            totalMinor: { $sum: '$totalMinor' },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      StockBalanceModel.countDocuments({
        ...branchFilter(),
        $expr: {
          $lte: [
            {
              $subtract: [
                '$physicalQty',
                { $add: ['$allocatedQty', { $ifNull: ['$holdQty', 0] }, { $ifNull: ['$otherReservedQty', 0] }] },
              ],
            },
            0,
          ],
        },
      }),
    ]);

    const today = todayAgg[0] ?? { count: 0, totalMinor: 0, subtotalMinor: 0, cogsMinor: 0 };
    const month = monthAgg[0] ?? { count: 0, totalMinor: 0, subtotalMinor: 0, taxMinor: 0, cogsMinor: 0 };
    const monthReturns = monthReturnAgg[0] ?? { count: 0, totalMinor: 0 };
    const receivables = receivablesAgg[0] ?? { total: 0, count: 0 };
    const payables = payablesAgg[0] ?? { total: 0, count: 0 };
    const stock = stockAgg[0] ?? { valueMinor: 0, physicalQty: 0, allocatedQty: 0 };

    const top = scopedBranch
      ? await topProducts({ from: monthStart, to: now, branchId: scopedBranch }, 5)
      : await topProducts({ from: monthStart, to: now }, 5);

    const devicesByStatus: Record<string, number> = { pending: 0, active: 0, suspended: 0, revoked: 0, lost: 0 };
    for (const row of deviceStatus) devicesByStatus[row._id] = row.count;

    // استكمال الأيام الناقصة في سلسلة آخر 14 يوماً
    const byDayMap = new Map(salesByDayAgg.map((row) => [row._id as string, row]));
    const salesByDay: Array<{ date: string; totalMinor: number; count: number }> = [];
    for (let i = 13; i >= 0; i -= 1) {
      const day = new Date(cairoStartOfDay(new Date(now.getTime() - i * 24 * 60 * 60 * 1000)).getTime() + 12 * 60 * 60 * 1000);
      const key = new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(day);
      const row = byDayMap.get(key);
      salesByDay.push({ date: key, totalMinor: row?.totalMinor ?? 0, count: row?.count ?? 0 });
    }

    ok(res, {
      generatedAt: now,
      today: {
        invoicesCount: today.count,
        salesMinor: today.totalMinor,
        grossProfitMinor: (today.subtotalMinor ?? 0) - (today.cogsMinor ?? 0),
      },
      month: {
        invoicesCount: month.count,
        salesMinor: month.totalMinor,
        taxMinor: month.taxMinor ?? 0,
        returnsCount: monthReturns.count,
        returnsMinor: monthReturns.totalMinor,
        netSalesMinor: month.totalMinor - monthReturns.totalMinor,
        grossProfitMinor: (month.subtotalMinor ?? 0) - (month.cogsMinor ?? 0),
      },
      receivables: { totalMinor: receivables.total, customersCount: receivables.count },
      payables: { totalMinor: payables.total, suppliersCount: payables.count },
      inventory: {
        stockValueMinor: stock.valueMinor,
        physicalQty: stock.physicalQty,
        allocatedQty: stock.allocatedQty,
        unavailableItems: zeroAvailableCount,
      },
      counts: {
        products: productCount,
        customers: customerCount,
        suppliers: supplierCount,
        branches: branchCount,
        openShifts,
        openConflicts,
        pendingGrants,
        offlineDevices,
        devicesByStatus,
      },
      topProducts: top,
      recentInvoices: recentInvoices.map((invoice) => ({
        id: String(invoice._id),
        invoiceNo: invoice.invoiceNo,
        channel: invoice.channel,
        customerName: invoice.customerName ?? 'عميل نقدي',
        totalMinor: invoice.totalMinor,
        status: invoice.status,
        occurredAt: invoice.occurredAt,
      })),
      salesByDay,
    });
  }),
);
