import { Types } from 'mongoose';
import { CustomerModel } from '../customers/models.js';
import { SupplierModel } from '../procurement/models.js';
import { SalesInvoiceModel, SalesReturnModel } from '../sales/models.js';
import { StockBalanceModel } from '../inventory/models.js';
import { BranchModel } from '../organization/models.js';
import { SalesInvoiceModel as Invoice } from '../sales/models.js';
import { SupplierInvoiceModel } from '../procurement/models.js';
import { ShiftModel } from '../cash/models.js';

void Invoice;

export interface ReportRange {
  from: Date;
  to: Date;
  branchId?: string;
}

function branchMatch(branchId?: string): Record<string, unknown> {
  return branchId ? { branchId: new Types.ObjectId(branchId) } : {};
}

export async function salesSummary(range: ReportRange) {
  const match: Record<string, unknown> = {
    ...branchMatch(range.branchId),
    status: { $ne: 'void' },
    occurredAt: { $gte: range.from, $lte: range.to },
  };
  const returnMatch: Record<string, unknown> = {
    ...branchMatch(range.branchId),
    status: { $nin: ['rejected', 'cancelled'] },
    occurredAt: { $gte: range.from, $lte: range.to },
  };
  const [invoiceAgg, dayRows, channelRows, paymentRows, returnAgg, returnDayRows, branchRows] = await Promise.all([
    SalesInvoiceModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          invoicesCount: { $sum: 1 },
          subtotalMinor: { $sum: '$subtotalMinor' },
          discountMinor: { $sum: '$discountMinor' },
          taxMinor: { $sum: '$taxMinor' },
          totalMinor: { $sum: '$totalMinor' },
          cogsMinor: { $sum: '$cogsMinor' },
          receivableMinor: { $sum: '$receivableMinor' },
        },
      },
    ]),
    SalesInvoiceModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$occurredAt', timezone: 'Africa/Cairo' } },
          salesMinor: { $sum: '$totalMinor' },
          taxMinor: { $sum: '$taxMinor' },
          cogsMinor: { $sum: '$cogsMinor' },
          invoicesCount: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    SalesInvoiceModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: { channel: '$channel', branchId: '$branchId' },
          totalMinor: { $sum: '$totalMinor' },
          invoicesCount: { $sum: 1 },
        },
      },
    ]),
    SalesInvoiceModel.aggregate([
      { $match: match },
      { $unwind: '$payments' },
      { $group: { _id: '$payments.method', appliedMinor: { $sum: '$payments.appliedMinor' }, count: { $sum: 1 } } },
    ]),
    SalesReturnModel.aggregate([
      { $match: returnMatch },
      {
        $group: {
          _id: null,
          returnsCount: { $sum: 1 },
          subtotalMinor: { $sum: '$subtotalMinor' },
          taxMinor: { $sum: '$taxMinor' },
          totalMinor: { $sum: '$totalMinor' },
          cogsReversalMinor: { $sum: '$cogsReversalMinor' },
        },
      },
    ]),
    SalesReturnModel.aggregate([
      { $match: returnMatch },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$occurredAt', timezone: 'Africa/Cairo' } },
          returnsMinor: { $sum: '$totalMinor' },
          returnsCount: { $sum: 1 },
        },
      },
    ]),
    SalesInvoiceModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$branchId',
          salesMinor: { $sum: '$totalMinor' },
          cogsMinor: { $sum: '$cogsMinor' },
          invoicesCount: { $sum: 1 },
        },
      },
    ]),
  ]);

  const inv = invoiceAgg[0] ?? {
    invoicesCount: 0,
    subtotalMinor: 0,
    discountMinor: 0,
    taxMinor: 0,
    totalMinor: 0,
    cogsMinor: 0,
    receivableMinor: 0,
  };
  const ret = returnAgg[0] ?? {
    returnsCount: 0,
    subtotalMinor: 0,
    taxMinor: 0,
    totalMinor: 0,
    cogsReversalMinor: 0,
  };

  const dayMap = new Map<string, Record<string, any>>();
  for (const row of dayRows) {
    dayMap.set(row._id, {
      date: row._id,
      salesMinor: row.salesMinor,
      taxMinor: row.taxMinor,
      cogsMinor: row.cogsMinor,
      invoicesCount: row.invoicesCount,
      returnsMinor: 0,
      returnsCount: 0,
    });
  }
  for (const row of returnDayRows) {
    const existing = dayMap.get(row._id) ?? {
      date: row._id,
      salesMinor: 0,
      taxMinor: 0,
      cogsMinor: 0,
      invoicesCount: 0,
      returnsMinor: 0,
      returnsCount: 0,
    };
    existing.returnsMinor = row.returnsMinor;
    existing.returnsCount = row.returnsCount;
    dayMap.set(row._id, existing);
  }
  const byDay = [...dayMap.values()]
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .map((row) => ({ ...row, netSalesMinor: row.salesMinor - row.returnsMinor }));

  const branchIds = [...new Set(branchRows.map((row) => String(row._id)))];
  const branches = await BranchModel.find({ _id: { $in: branchIds } }).select('name').lean();
  const branchNames = new Map(branches.map((b) => [String(b._id), b.name]));
  const channelMap = new Map<string, { channel: string; branchId: string; branchName: string; totalMinor: number; invoicesCount: number }>();
  for (const row of channelRows) {
    const branchId = String(row._id.branchId);
    const channel = String(row._id.channel);
    const key = `${channel}:${branchId}`;
    channelMap.set(key, {
      channel,
      branchId,
      branchName: branchNames.get(branchId) ?? '',
      totalMinor: row.totalMinor,
      invoicesCount: row.invoicesCount,
    });
  }

  return {
    from: range.from,
    to: range.to,
    totals: {
      invoicesCount: inv.invoicesCount,
      subtotalMinor: inv.subtotalMinor,
      discountMinor: inv.discountMinor ?? 0,
      taxMinor: inv.taxMinor ?? 0,
      totalMinor: inv.totalMinor,
      cogsMinor: inv.cogsMinor ?? 0,
      grossProfitMinor: (inv.subtotalMinor ?? 0) - (inv.cogsMinor ?? 0),
      receivableMinor: inv.receivableMinor ?? 0,
      returnsCount: ret.returnsCount,
      returnsSubtotalMinor: ret.subtotalMinor ?? 0,
      returnsTaxMinor: ret.taxMinor ?? 0,
      returnsTotalMinor: ret.totalMinor ?? 0,
      returnsCogsMinor: ret.cogsReversalMinor ?? 0,
      netSalesMinor: (inv.totalMinor ?? 0) - (ret.totalMinor ?? 0),
      netGrossProfitMinor: (inv.subtotalMinor ?? 0) - (inv.cogsMinor ?? 0) - ((ret.subtotalMinor ?? 0) - (ret.cogsReversalMinor ?? 0)),
    },
    byDay,
    byChannel: [...channelMap.values()],
    byPaymentMethod: paymentRows.map((row) => ({
      method: row._id,
      appliedMinor: row.appliedMinor,
      count: row.count,
    })),
    byBranch: branchRows.map((row) => ({
      branchId: String(row._id),
      branchName: branchNames.get(String(row._id)) ?? '',
      salesMinor: row.salesMinor,
      cogsMinor: row.cogsMinor,
      invoicesCount: row.invoicesCount,
    })),
  };
}

export async function topProducts(range: ReportRange, limit = 20) {
  const match: Record<string, unknown> = {
    ...branchMatch(range.branchId),
    status: { $ne: 'void' },
    occurredAt: { $gte: range.from, $lte: range.to },
  };
  const rows = await SalesInvoiceModel.aggregate([
    { $match: match },
    { $unwind: '$lines' },
    {
      $group: {
        _id: '$lines.variantId',
        sku: { $first: '$lines.sku' },
        productName: { $first: '$lines.productName' },
        qty: { $sum: '$lines.qty' },
        returnedQty: { $sum: '$lines.returnedQty' },
        netMinor: { $sum: '$lines.netMinor' },
        totalMinor: { $sum: '$lines.totalMinor' },
        cogsMinor: { $sum: '$lines.cogsMinor' },
      },
    },
    { $sort: { totalMinor: -1 } },
    { $limit: Math.min(Math.max(limit, 1), 100) },
  ]);
  return rows.map((row) => ({
    variantId: String(row._id),
    sku: row.sku,
    productName: row.productName,
    qtySold: row.qty,
    returnedQty: row.returnedQty,
    netQty: row.qty - row.returnedQty,
    netMinor: row.netMinor,
    totalMinor: row.totalMinor,
    cogsMinor: row.cogsMinor,
    grossProfitMinor: row.netMinor - row.cogsMinor,
  }));
}

export async function inventoryValuation(branchId?: string) {
  const match: Record<string, unknown> = {};
  if (branchId) match.branchId = new Types.ObjectId(branchId);
  const rows = await StockBalanceModel.aggregate([
    { $match: match },
    {
      $group: {
        _id: '$branchId',
        physicalQty: { $sum: '$physicalQty' },
        allocatedQty: { $sum: '$allocatedQty' },
        holdQty: { $sum: '$holdQty' },
        otherReservedQty: { $sum: '$otherReservedQty' },
        stockValueMinor: { $sum: { $multiply: ['$physicalQty', '$avgCostMinor'] } },
        skuCount: { $sum: { $cond: [{ $gt: ['$physicalQty', 0] }, 1, 0] } },
      },
    },
  ]);
  const branches = await BranchModel.find({ _id: { $in: rows.map((row) => row._id) } }).select('name').lean();
  const names = new Map(branches.map((b) => [String(b._id), b.name]));
  const items = rows.map((row) => {
    const availableQty = row.physicalQty - row.allocatedQty - row.holdQty - row.otherReservedQty;
    return {
      branchId: String(row._id),
      branchName: names.get(String(row._id)) ?? '',
      physicalQty: row.physicalQty,
      allocatedQty: row.allocatedQty,
      holdQty: row.holdQty,
      otherReservedQty: row.otherReservedQty,
      availableQty,
      stockValueMinor: row.stockValueMinor,
      skuCount: row.skuCount,
    };
  });
  return {
    items,
    totals: {
      physicalQty: items.reduce((sum, row) => sum + row.physicalQty, 0),
      allocatedQty: items.reduce((sum, row) => sum + row.allocatedQty, 0),
      availableQty: items.reduce((sum, row) => sum + row.availableQty, 0),
      stockValueMinor: items.reduce((sum, row) => sum + row.stockValueMinor, 0),
    },
  };
}

export async function customersReceivables() {
  const customers = await CustomerModel.find({ balanceMinor: { $gt: 0 }, isActive: true })
    .sort({ balanceMinor: -1 })
    .select('code name phone balanceMinor creditLimitMinor loyaltyPoints')
    .lean();
  const invoices = await SalesInvoiceModel.aggregate([
    { $match: { customerId: { $in: customers.map((c) => c._id) }, receivableMinor: { $gt: 0 }, status: { $ne: 'void' } } },
    { $group: { _id: '$customerId', openInvoices: { $sum: 1 } } },
  ]);
  const invMap = new Map(invoices.map((row) => [String(row._id), row.openInvoices as number]));
  return {
    items: customers.map((customer) => ({
      customerId: String(customer._id),
      code: customer.code,
      name: customer.name,
      phone: customer.phone ?? '',
      balanceMinor: customer.balanceMinor,
      creditLimitMinor: customer.creditLimitMinor ?? 0,
      availableCreditMinor: Math.max(0, (customer.creditLimitMinor ?? 0) - customer.balanceMinor),
      openInvoices: invMap.get(String(customer._id)) ?? 0,
    })),
    totalReceivableMinor: customers.reduce((sum, customer) => sum + customer.balanceMinor, 0),
  };
}

export async function suppliersPayables() {
  const suppliers = await SupplierModel.find({ balanceMinor: { $gt: 0 } })
    .sort({ balanceMinor: -1 })
    .select('code name phone balanceMinor')
    .lean();
  return {
    items: suppliers.map((supplier) => ({
      supplierId: String(supplier._id),
      code: supplier.code,
      name: supplier.name,
      phone: supplier.phone ?? '',
      balanceMinor: supplier.balanceMinor,
    })),
    totalPayableMinor: suppliers.reduce((sum, supplier) => sum + supplier.balanceMinor, 0),
  };
}

export async function taxSummary(range: ReportRange) {
  const invMatch: Record<string, unknown> = {
    ...branchMatch(range.branchId),
    status: { $ne: 'void' },
    occurredAt: { $gte: range.from, $lte: range.to },
  };
  const retMatch: Record<string, unknown> = {
    ...branchMatch(range.branchId),
    status: { $nin: ['rejected', 'cancelled'] },
    occurredAt: { $gte: range.from, $lte: range.to },
  };
  const [salesTax, returnsTax, purchaseTax] = await Promise.all([
    SalesInvoiceModel.aggregate([
      { $match: invMatch },
      { $group: { _id: null, netMinor: { $sum: '$subtotalMinor' }, taxMinor: { $sum: '$taxMinor' }, totalMinor: { $sum: '$totalMinor' } } },
    ]),
    SalesReturnModel.aggregate([
      { $match: retMatch },
      { $group: { _id: null, netMinor: { $sum: '$subtotalMinor' }, taxMinor: { $sum: '$taxMinor' }, totalMinor: { $sum: '$totalMinor' } } },
    ]),
    SupplierInvoiceModel.aggregate([
      { $match: { invoiceDate: { $gte: range.from, $lte: range.to } } },
      { $group: { _id: null, netMinor: { $sum: '$amountMinor' }, taxMinor: { $sum: '$taxMinor' }, totalMinor: { $sum: '$totalMinor' } } },
    ]),
  ]);
  const sales = salesTax[0] ?? { netMinor: 0, taxMinor: 0, totalMinor: 0 };
  const returns = returnsTax[0] ?? { netMinor: 0, taxMinor: 0, totalMinor: 0 };
  const purchases = purchaseTax[0] ?? { netMinor: 0, taxMinor: 0, totalMinor: 0 };
  const outputTaxMinor = (sales.taxMinor ?? 0) - (returns.taxMinor ?? 0);
  const inputTaxMinor = purchases.taxMinor ?? 0;
  return {
    from: range.from,
    to: range.to,
    outputTaxMinor,
    inputTaxMinor,
    netPayableMinor: outputTaxMinor - inputTaxMinor,
    sales: { netMinor: sales.netMinor ?? 0, taxMinor: sales.taxMinor ?? 0, totalMinor: sales.totalMinor ?? 0 },
    returns: { netMinor: returns.netMinor ?? 0, taxMinor: returns.taxMinor ?? 0, totalMinor: returns.totalMinor ?? 0 },
    purchases: { netMinor: purchases.netMinor ?? 0, taxMinor: purchases.taxMinor ?? 0, totalMinor: purchases.totalMinor ?? 0 },
  };
}

export async function shiftsSummary(range: ReportRange) {
  const match: Record<string, unknown> = { openedAt: { $gte: range.from, $lte: range.to } };
  if (range.branchId) match.branchId = new Types.ObjectId(range.branchId);
  const shifts = await ShiftModel.find(match).sort({ openedAt: -1 }).limit(500).lean();
  const totals = shifts.reduce(
    (acc, shift) => {
      acc.openingFloatMinor += shift.openingFloatMinor ?? 0;
      acc.cashSalesMinor += shift.cashSalesMinor ?? 0;
      acc.cardSalesMinor += shift.cardSalesMinor ?? 0;
      acc.otherSalesMinor += shift.otherSalesMinor ?? 0;
      acc.totalSalesMinor += shift.totalSalesMinor ?? 0;
      acc.cashRefundsMinor += shift.cashRefundsMinor ?? 0;
      acc.cashInMinor += shift.cashInMinor ?? 0;
      acc.cashOutMinor += shift.cashOutMinor ?? 0;
      acc.differenceMinor += shift.differenceMinor ?? 0;
      acc.invoiceCount += shift.invoiceCount ?? 0;
      if (shift.status === 'open') acc.openShifts += 1;
      return acc;
    },
    {
      openingFloatMinor: 0,
      cashSalesMinor: 0,
      cardSalesMinor: 0,
      otherSalesMinor: 0,
      totalSalesMinor: 0,
      cashRefundsMinor: 0,
      cashInMinor: 0,
      cashOutMinor: 0,
      differenceMinor: 0,
      invoiceCount: 0,
      openShifts: 0,
    },
  );
  return {
    totals,
    items: shifts.map((shift) => ({
      id: String(shift._id),
      shiftNo: shift.shiftNo,
      branchId: String(shift.branchId),
      cashierName: shift.cashierName,
      status: shift.status,
      openedAt: shift.openedAt,
      closedAt: shift.closedAt,
      openingFloatMinor: shift.openingFloatMinor,
      totalSalesMinor: shift.totalSalesMinor ?? 0,
      cashSalesMinor: shift.cashSalesMinor ?? 0,
      cashRefundsMinor: shift.cashRefundsMinor ?? 0,
      expectedCashMinor: shift.expectedCashMinor,
      countedCashMinor: shift.countedCashMinor,
      differenceMinor: shift.differenceMinor,
      invoiceCount: shift.invoiceCount ?? 0,
    })),
  };
}
