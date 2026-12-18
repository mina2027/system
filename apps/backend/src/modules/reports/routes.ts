import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { badRequest } from '../../shared/errors.js';
import { asyncHandler, assertBranchAccess, ok, parsePage } from '../../shared/http.js';
import { authenticate, requirePermission } from '../identity/middleware.js';
import {
  customersReceivables,
  inventoryValuation,
  salesSummary,
  shiftsSummary,
  suppliersPayables,
  taxSummary,
  topProducts,
  type ReportRange,
} from './service.js';
import {
  buildExcelReport,
  buildPdfReport,
  formatMinor,
  type ReportTable,
} from './export.js';

export const reportsRouter = Router();
reportsRouter.use(authenticate);

const rangeSchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  branchId: z.string().optional(),
  format: z.enum(['json', 'xlsx', 'pdf']).optional(),
});

function parseBoundary(value: string | undefined, endOfDay: boolean, fallback: Date): Date {
  if (!value) return fallback;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(dateOnly ? `${value}T00:00:00.000Z` : value);
  if (Number.isNaN(date.getTime())) throw badRequest('صيغة التاريخ غير صحيحة', 'INVALID_DATE');
  if (dateOnly && endOfDay) date.setUTCHours(23, 59, 59, 999);
  return date;
}

export function parseRange(req: Request): { range: ReportRange; format: 'json' | 'xlsx' | 'pdf' } {
  const query = rangeSchema.parse(req.query);
  const now = new Date();
  const defaultFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const defaultTo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999));
  const from = parseBoundary(query.from, false, defaultFrom);
  const to = parseBoundary(query.to, true, defaultTo);
  if (from.getTime() > to.getTime()) throw badRequest('تاريخ البداية يجب أن يسبق تاريخ النهاية', 'INVALID_DATE_RANGE');
  const branchId = query.branchId || (req.user!.roleCodes.includes('admin') ? undefined : req.user!.branchIds[0]);
  if (branchId) assertBranchAccess(req.user!, branchId);
  return { range: { from, to, branchId }, format: query.format ?? 'json' };
}

async function sendReport(
  res: Response,
  format: 'json' | 'xlsx' | 'pdf',
  filenameBase: string,
  data: unknown,
  table: ReportTable,
) {
  if (format === 'json') {
    ok(res, data);
    return;
  }
  if (format === 'pdf') {
    const buffer = await buildPdfReport(table);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.pdf"`);
    res.send(buffer);
    return;
  }
  const buffer = await buildExcelReport(table);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.xlsx"`);
  res.send(buffer);
}

function rangeLabel(range: ReportRange): string {
  return `من ${range.from.toISOString().slice(0, 10)} إلى ${range.to.toISOString().slice(0, 10)}`;
}

reportsRouter.get(
  '/sales',
  requirePermission('reports.view'),
  asyncHandler(async (req, res) => {
    const { range, format } = parseRange(req);
    const data = await salesSummary(range);
    const table: ReportTable = {
      title: 'تقرير المبيعات',
      subtitle: rangeLabel(range),
      columns: [
        { key: 'date', header: 'التاريخ', width: 1.2 },
        { key: 'invoicesCount', header: 'عدد الفواتير', type: 'number', width: 1 },
        { key: 'salesMinor', header: 'المبيعات', type: 'money', width: 1.4 },
        { key: 'returnsMinor', header: 'المرتجعات', type: 'money', width: 1.4 },
        { key: 'netSalesMinor', header: 'صافي المبيعات', type: 'money', width: 1.4 },
        { key: 'taxMinor', header: 'الضريبة', type: 'money', width: 1.2 },
      ],
      rows: data.byDay,
      summary: [
        { label: 'إجمالي الفواتير', valueMinor: data.totals.totalMinor },
        { label: 'إجمالي المرتجعات', valueMinor: data.totals.returnsTotalMinor },
        { label: 'صافي المبيعات', valueMinor: data.totals.netSalesMinor },
        { label: 'إجمالي الضريبة', valueMinor: data.totals.taxMinor - data.totals.returnsTaxMinor },
        { label: 'إجمالي الربح الإجمالي', valueMinor: data.totals.netGrossProfitMinor },
      ],
      generatedAt: new Date(),
    };
    await sendReport(res, format, 'sales-report', data, table);
  }),
);

reportsRouter.get(
  '/top-products',
  requirePermission('reports.view'),
  asyncHandler(async (req, res) => {
    const { range, format } = parseRange(req);
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const rows = await topProducts(range, limit);
    const table: ReportTable = {
      title: 'الأصناف الأكثر مبيعاً',
      subtitle: rangeLabel(range),
      columns: [
        { key: 'sku', header: 'الكود', width: 1 },
        { key: 'productName', header: 'المنتج', width: 2 },
        { key: 'qtySold', header: 'الكمية المباعة', type: 'number', width: 1 },
        { key: 'returnedQty', header: 'المرتجع', type: 'number', width: 1 },
        { key: 'netQty', header: 'الصافي', type: 'number', width: 1 },
        { key: 'totalMinor', header: 'إجمالي البيع', type: 'money', width: 1.4 },
        { key: 'grossProfitMinor', header: 'الربح الإجمالي', type: 'money', width: 1.4 },
      ],
      rows,
      generatedAt: new Date(),
    };
    await sendReport(res, format, 'top-products', rows, table);
  }),
);

reportsRouter.get(
  '/inventory',
  requirePermission('reports.view', 'inventory.read'),
  asyncHandler(async (req, res) => {
    const { range, format } = parseRange(req);
    const data = await inventoryValuation(range.branchId);
    const table: ReportTable = {
      title: 'تقرير تقييم المخزون',
      subtitle: rangeLabel(range),
      columns: [
        { key: 'branchName', header: 'الفرع', width: 1.6 },
        { key: 'skuCount', header: 'عدد الأصناف', type: 'number', width: 1 },
        { key: 'physicalQty', header: 'الكمية الفعلية', type: 'number', width: 1 },
        { key: 'allocatedQty', header: 'المخصصة للأجهزة', type: 'number', width: 1.2 },
        { key: 'availableQty', header: 'المتاحة', type: 'number', width: 1 },
        { key: 'stockValueMinor', header: 'قيمة المخزون', type: 'money', width: 1.5 },
      ],
      rows: data.items,
      summary: [
        { label: 'إجمالي الكمية الفعلية', valueText: data.totals.physicalQty.toLocaleString('en-US') },
        { label: 'إجمالي الكمية المتاحة', valueText: data.totals.availableQty.toLocaleString('en-US') },
        { label: 'إجمالي قيمة المخزون', valueMinor: data.totals.stockValueMinor },
      ],
      generatedAt: new Date(),
    };
    await sendReport(res, format, 'inventory-valuation', data, table);
  }),
);

reportsRouter.get(
  '/customers',
  requirePermission('reports.view', 'customers.read'),
  asyncHandler(async (req, res) => {
    const { range, format } = parseRange(req);
    const data = await customersReceivables();
    const table: ReportTable = {
      title: 'تقرير مديونيات العملاء',
      subtitle: rangeLabel(range),
      columns: [
        { key: 'code', header: 'الكود', width: 1 },
        { key: 'name', header: 'العميل', width: 2 },
        { key: 'phone', header: 'الهاتف', width: 1.2 },
        { key: 'balanceMinor', header: 'المستحق', type: 'money', width: 1.4 },
        { key: 'creditLimitMinor', header: 'حد الائتمان', type: 'money', width: 1.4 },
        { key: 'availableCreditMinor', header: 'الائتمان المتاح', type: 'money', width: 1.4 },
      ],
      rows: data.items,
      summary: [{ label: 'إجمالي المديونيات', valueMinor: data.totalReceivableMinor }],
      generatedAt: new Date(),
    };
    await sendReport(res, format, 'customers-receivables', data, table);
  }),
);

reportsRouter.get(
  '/suppliers',
  requirePermission('reports.view', 'suppliers.read'),
  asyncHandler(async (req, res) => {
    const { range, format } = parseRange(req);
    const data = await suppliersPayables();
    const table: ReportTable = {
      title: 'تقرير مستحقات الموردين',
      subtitle: rangeLabel(range),
      columns: [
        { key: 'code', header: 'الكود', width: 1 },
        { key: 'name', header: 'المورد', width: 2 },
        { key: 'phone', header: 'الهاتف', width: 1.2 },
        { key: 'balanceMinor', header: 'المستحق للمورد', type: 'money', width: 1.4 },
      ],
      rows: data.items,
      summary: [{ label: 'إجمالي المستحقات', valueMinor: data.totalPayableMinor }],
      generatedAt: new Date(),
    };
    await sendReport(res, format, 'suppliers-payables', data, table);
  }),
);

reportsRouter.get(
  '/vat',
  requirePermission('reports.view', 'accounting.read'),
  asyncHandler(async (req, res) => {
    const { range, format } = parseRange(req);
    const data = await taxSummary(range);
    const table: ReportTable = {
      title: 'الإقرار الضريبي (ضريبة القيمة المضافة)',
      subtitle: rangeLabel(range),
      columns: [
        { key: 'label', header: 'البيان', width: 2 },
        { key: 'net', header: 'صافي القيمة', width: 1.4 },
        { key: 'tax', header: 'الضريبة', width: 1.4 },
        { key: 'total', header: 'الإجمالي', width: 1.4 },
      ],
      rows: [
        {
          label: 'المبيعات',
          net: formatMinor(data.sales.netMinor),
          tax: formatMinor(data.sales.taxMinor),
          total: formatMinor(data.sales.totalMinor),
        },
        {
          label: 'المرتجعات',
          net: formatMinor(data.returns.netMinor),
          tax: formatMinor(data.returns.taxMinor),
          total: formatMinor(data.returns.totalMinor),
        },
        {
          label: 'المشتريات',
          net: formatMinor(data.purchases.netMinor),
          tax: formatMinor(data.purchases.taxMinor),
          total: formatMinor(data.purchases.totalMinor),
        },
      ],
      summary: [
        { label: 'ضريبة المخرجات', valueMinor: data.outputTaxMinor },
        { label: 'ضريبة المدخلات', valueMinor: data.inputTaxMinor },
        { label: 'صافي الضريبة المستحقة', valueMinor: data.netPayableMinor },
      ],
      generatedAt: new Date(),
    };
    await sendReport(res, format, 'vat-return', data, table);
  }),
);

reportsRouter.get(
  '/shifts',
  requirePermission('reports.view', 'cash.read'),
  asyncHandler(async (req, res) => {
    const { range, format } = parseRange(req);
    const data = await shiftsSummary(range);
    const table: ReportTable = {
      title: 'تقرير الورديات والصندوق',
      subtitle: rangeLabel(range),
      columns: [
        { key: 'shiftNo', header: 'رقم الوردية', width: 1.2 },
        { key: 'cashierName', header: 'الكاشير', width: 1.4 },
        { key: 'status', header: 'الحالة', width: 0.8 },
        { key: 'openedAt', header: 'الفتح', type: 'date', width: 1 },
        { key: 'invoiceCount', header: 'الفواتير', type: 'number', width: 0.8 },
        { key: 'totalSalesMinor', header: 'المبيعات', type: 'money', width: 1.3 },
        { key: 'cashSalesMinor', header: 'مبيعات نقدية', type: 'money', width: 1.3 },
        { key: 'expectedCashMinor', header: 'النقد المتوقع', type: 'money', width: 1.3 },
        { key: 'countedCashMinor', header: 'النقد المعدود', type: 'money', width: 1.3 },
        { key: 'differenceMinor', header: 'الفرق', type: 'money', width: 1.1 },
      ],
      rows: data.items,
      summary: [
        { label: 'إجمالي المبيعات', valueMinor: data.totals.totalSalesMinor },
        { label: 'مبيعات نقدية', valueMinor: data.totals.cashSalesMinor },
        { label: 'مرتجعات نقدية', valueMinor: data.totals.cashRefundsMinor },
        { label: 'إجمالي الفروقات', valueMinor: data.totals.differenceMinor },
      ],
      generatedAt: new Date(),
    };
    await sendReport(res, format, 'shifts-report', data, table);
  }),
);

reportsRouter.get(
  '/meta',
  asyncHandler(async (_req, res) => {
    ok(res, {
      reports: [
        { key: 'sales', name: 'تقرير المبيعات' },
        { key: 'top-products', name: 'الأصناف الأكثر مبيعاً' },
        { key: 'inventory', name: 'تقييم المخزون' },
        { key: 'customers', name: 'مديونيات العملاء' },
        { key: 'suppliers', name: 'مستحقات الموردين' },
        { key: 'vat', name: 'الإقرار الضريبي' },
        { key: 'shifts', name: 'الورديات والصندوق' },
      ],
      formats: ['json', 'xlsx', 'pdf'],
    });
  }),
);

void parsePage;
