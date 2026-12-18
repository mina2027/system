import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Badge,
  Button,
  Card,
  DataTable,
  Input,
  PageHeader,
  Select,
  StatCard,
} from '@erp/ui';
import { api, apiDownload, errorMessage, saveBlob } from '../api/client';
import { AsyncBlock, StatusBadge } from '../components/common';
import { formatDate, formatDateTime, formatMoney, formatNumber, formatQty, monthStartInput, paymentMethodLabel, todayInput } from '../lib/format';
import { useUi } from '../store/ui';
import { useAuth } from '../store/auth';
import { useToast } from '@erp/ui';

interface SalesTotals {
  invoicesCount: number;
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  cogsMinor: number;
  grossProfitMinor: number;
  receivableMinor: number;
  returnsCount: number;
  returnsSubtotalMinor: number;
  returnsTaxMinor: number;
  returnsTotalMinor: number;
  returnsCogsMinor: number;
  netSalesMinor: number;
  netGrossProfitMinor: number;
}

interface SalesReport {
  from: string;
  to: string;
  totals: SalesTotals;
  byDay: Array<{ date: string; salesMinor: number; taxMinor: number; cogsMinor: number; invoicesCount: number; returnsMinor: number; returnsCount: number; netSalesMinor: number }>;
  byChannel: Array<{ channel: string; branchId: string; branchName: string; totalMinor: number; invoicesCount: number }>;
  byPaymentMethod: Array<{ method: string; appliedMinor: number; count: number }>;
  byBranch: Array<{ branchId: string; branchName: string; salesMinor: number; cogsMinor: number; invoicesCount: number }>;
}

interface TopProductRow {
  variantId: string;
  sku: string;
  productName: string;
  qtySold: number;
  returnedQty: number;
  netQty: number;
  totalMinor: number;
  grossProfitMinor: number;
}

interface InventoryReport {
  items: Array<{ branchId: string; branchName: string; physicalQty: number; allocatedQty: number; holdQty: number; otherReservedQty: number; availableQty: number; stockValueMinor: number; skuCount: number }>;
  totals: { physicalQty: number; allocatedQty: number; availableQty: number; stockValueMinor: number };
}

interface CustomerReceivableRow {
  customerId: string;
  code: string;
  name: string;
  phone: string;
  balanceMinor: number;
  creditLimitMinor: number;
  availableCreditMinor: number;
  openInvoices: number;
}

interface SupplierPayableRow {
  code: string;
  name: string;
  phone: string;
  balanceMinor: number;
}

interface VatReport {
  from: string;
  to: string;
  outputTaxMinor: number;
  inputTaxMinor: number;
  netPayableMinor: number;
  sales: { netMinor: number; taxMinor: number; totalMinor: number };
  returns: { netMinor: number; taxMinor: number; totalMinor: number };
  purchases: { netMinor: number; taxMinor: number; totalMinor: number };
}

interface ShiftReportRow {
  shiftNo: string;
  cashierName: string;
  status: string;
  openedAt: string;
  invoiceCount: number;
  totalSalesMinor: number;
  cashSalesMinor: number;
  expectedCashMinor: number;
  countedCashMinor: number | null;
  differenceMinor: number | null;
}

interface ShiftsReport {
  totals: { totalSalesMinor: number; cashSalesMinor: number; cashRefundsMinor: number; differenceMinor: number };
  items: ShiftReportRow[];
}

const REPORTS = [
  { value: 'sales', label: 'تقرير المبيعات' },
  { value: 'top-products', label: 'الأصناف الأكثر مبيعاً' },
  { value: 'inventory', label: 'تقييم المخزون' },
  { value: 'customers', label: 'مديونيات العملاء' },
  { value: 'suppliers', label: 'مستحقات الموردين' },
  { value: 'vat', label: 'الإقرار الضريبي (القيمة المضافة)' },
  { value: 'shifts', label: 'الورديات والصندوق' },
];

export function ReportsPage() {
  const toast = useToast();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canExport = hasPermission('reports.export');
  const branchId = useUi((state) => state.branchId);
  const [report, setReport] = useState('sales');
  const [from, setFrom] = useState(monthStartInput());
  const [to, setTo] = useState(todayInput());
  const [limit, setLimit] = useState('20');
  const [exporting, setExporting] = useState('');

  const params = { from, to, branchId: branchId || undefined };

  const exportReport = async (format: 'xlsx' | 'pdf') => {
    setExporting(format);
    try {
      const query = new URLSearchParams({ from, to, format });
      if (branchId) query.set('branchId', branchId);
      if (report === 'top-products') query.set('limit', limit);
      const { blob, filename } = await apiDownload(
        `/reports/${report}?${query.toString()}`,
        `${report}-${from}-${to}.${format}`,
      );
      saveBlob(blob, filename);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExporting('');
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="التقارير"
        subtitle="تقارير المبيعات والمخزون والعملاء والموردين والضريبة والورديات مع التصدير إلى Excel و PDF"
        actions={
          canExport ? (
            <>
              <Button variant="secondary" loading={exporting === 'xlsx'} disabled={Boolean(exporting)} onClick={() => void exportReport('xlsx')}>
                تصدير Excel
              </Button>
              <Button variant="secondary" loading={exporting === 'pdf'} disabled={Boolean(exporting)} onClick={() => void exportReport('pdf')}>
                تصدير PDF
              </Button>
            </>
          ) : null
        }
      />
      <Card>
        <div className="toolbar">
          <Select value={report} onChange={(event) => setReport(event.target.value)} options={REPORTS} />
          <Input type="date" value={from} onChange={(event) => setFrom(event.target.value)} aria-label="من تاريخ" style={{ width: 150 }} />
          <Input type="date" value={to} onChange={(event) => setTo(event.target.value)} aria-label="إلى تاريخ" style={{ width: 150 }} />
          {report === 'top-products' ? (
            <Input type="number" min={1} max={100} value={limit} onChange={(event) => setLimit(event.target.value)} aria-label="عدد الأصناف" style={{ width: 90 }} />
          ) : null}
        </div>
      </Card>

      {report === 'sales' ? <SalesReportView params={params} /> : null}
      {report === 'top-products' ? <TopProductsView params={params} limit={limit} /> : null}
      {report === 'inventory' ? <InventoryReportView params={params} /> : null}
      {report === 'customers' ? <CustomersReportView params={params} /> : null}
      {report === 'suppliers' ? <SuppliersReportView params={params} /> : null}
      {report === 'vat' ? <VatReportView params={params} /> : null}
      {report === 'shifts' ? <ShiftsReportView params={params} /> : null}
    </div>
  );
}

interface ReportParams {
  from: string;
  to: string;
  branchId: string | undefined;
}

function SalesReportView({ params }: { params: ReportParams }) {
  const query = useQuery({
    queryKey: ['report-sales', params.from, params.to, params.branchId],
    queryFn: () => api.get<SalesReport>('/reports/sales', { ...params }),
  });
  const data = query.data;
  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      {data ? (
        <div className="page-stack">
          <div className="erp-grid-4">
            <StatCard label="صافي المبيعات" value={formatMoney(data.totals.netSalesMinor)} hint={`${formatNumber(data.totals.invoicesCount)} فاتورة · ${formatNumber(data.totals.returnsCount)} مرتجع`} tone="success" />
            <StatCard label="إجمالي الفواتير" value={formatMoney(data.totals.totalMinor)} hint={`قبل الضريبة: ${formatMoney(data.totals.subtotalMinor)} · الخصم: ${formatMoney(data.totals.discountMinor)}`} />
            <StatCard label="ضريبة القيمة المضافة (صافي)" value={formatMoney(data.totals.taxMinor - data.totals.returnsTaxMinor)} />
            <StatCard label="إجمالي الربح (صافي)" value={formatMoney(data.totals.netGrossProfitMinor)} hint={`تكلفة المبيعات: ${formatMoney(data.totals.cogsMinor)}`} tone="success" />
          </div>
          <Card title="المبيعات اليومية" padded={false}>
            <DataTable<SalesReport['byDay'][number]>
              rows={data.byDay}
              rowKey={(row) => String(row.date)}
              dense
              empty={<div style={{ padding: 16, textAlign: 'center' }}>لا توجد مبيعات في الفترة</div>}
              columns={[
                { key: 'date', header: 'التاريخ', render: (row) => <span className="ltr">{formatDate(String(row.date))}</span> },
                { key: 'invoicesCount', header: 'الفواتير', align: 'end', render: (row) => <span className="num">{formatNumber(row.invoicesCount)}</span> },
                { key: 'salesMinor', header: 'المبيعات', align: 'end', render: (row) => <span className="num">{formatMoney(row.salesMinor)}</span> },
                { key: 'returnsMinor', header: 'المرتجعات', align: 'end', render: (row) => <span className="num" style={{ color: 'var(--erp-danger)' }}>{formatMoney(row.returnsMinor)}</span> },
                { key: 'netSalesMinor', header: 'صافي المبيعات', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.netSalesMinor)}</span> },
                { key: 'taxMinor', header: 'الضريبة', align: 'end', render: (row) => <span className="num">{formatMoney(row.taxMinor)}</span> },
              ]}
            />
          </Card>
          <div className="erp-grid-2">
            <Card title="المبيعات حسب القناة" padded={false}>
              <DataTable<SalesReport['byChannel'][number]>
                rows={data.byChannel}
                rowKey={(row) => `${row.channel}-${row.branchId}`}
                dense
                empty={<div style={{ padding: 16, textAlign: 'center' }}>لا توجد بيانات</div>}
                columns={[
                  { key: 'channel', header: 'القناة', render: (row) => <Badge tone="info">{row.channel === 'pos' ? 'نقطة بيع' : row.channel === 'web' ? 'المكتب' : row.channel}</Badge> },
                  { key: 'branchName', header: 'الفرع', render: (row) => row.branchName || '—' },
                  { key: 'invoicesCount', header: 'الفواتير', align: 'end', render: (row) => <span className="num">{formatNumber(row.invoicesCount)}</span> },
                  { key: 'totalMinor', header: 'الإجمالي', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.totalMinor)}</span> },
                ]}
              />
            </Card>
            <Card title="طرق الدفع" padded={false}>
              <DataTable<SalesReport['byPaymentMethod'][number]>
                rows={data.byPaymentMethod}
                rowKey={(row) => row.method}
                dense
                empty={<div style={{ padding: 16, textAlign: 'center' }}>لا توجد مدفوعات</div>}
                columns={[
                  { key: 'method', header: 'الطريقة', render: (row) => paymentMethodLabel(row.method) },
                  { key: 'count', header: 'عدد الدفعات', align: 'end', render: (row) => <span className="num">{formatNumber(row.count)}</span> },
                  { key: 'appliedMinor', header: 'المبلغ المحصل', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.appliedMinor)}</span> },
                ]}
              />
            </Card>
          </div>
          {data.byBranch.length > 1 ? (
            <Card title="المبيعات حسب الفرع" padded={false}>
              <DataTable<SalesReport['byBranch'][number]>
                rows={data.byBranch}
                rowKey={(row) => row.branchId}
                dense
                columns={[
                  { key: 'branchName', header: 'الفرع', render: (row) => <span style={{ fontWeight: 700 }}>{row.branchName || '—'}</span> },
                  { key: 'invoicesCount', header: 'الفواتير', align: 'end', render: (row) => <span className="num">{formatNumber(row.invoicesCount)}</span> },
                  { key: 'salesMinor', header: 'المبيعات', align: 'end', render: (row) => <span className="num">{formatMoney(row.salesMinor)}</span> },
                  { key: 'cogsMinor', header: 'تكلفة المبيعات', align: 'end', render: (row) => <span className="num">{formatMoney(row.cogsMinor)}</span> },
                  { key: 'profit', header: 'الربح الإجمالي', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.salesMinor - row.cogsMinor)}</span> },
                ]}
              />
            </Card>
          ) : null}
        </div>
      ) : null}
    </AsyncBlock>
  );
}

function TopProductsView({ params, limit }: { params: ReportParams; limit: string }) {
  const query = useQuery({
    queryKey: ['report-top-products', params.from, params.to, params.branchId, limit],
    queryFn: () => api.get<TopProductRow[]>('/reports/top-products', { ...params, limit: Number(limit) || 20 }),
  });
  return (
    <Card padded={false}>
      <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
        <DataTable<TopProductRow>
          rows={query.data ?? []}
          rowKey={(row) => row.variantId}
          empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد مبيعات في الفترة</div>}
          columns={[
            { key: 'sku', header: 'الكود', render: (row) => <span className="ltr">{row.sku}</span> },
            { key: 'productName', header: 'المنتج', render: (row) => <span style={{ fontWeight: 700 }}>{row.productName}</span> },
            { key: 'qtySold', header: 'المباع', align: 'end', render: (row) => <span className="num">{formatQty(row.qtySold)}</span> },
            { key: 'returnedQty', header: 'المرتجع', align: 'end', render: (row) => <span className="num">{formatQty(row.returnedQty)}</span> },
            { key: 'netQty', header: 'الصافي', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatQty(row.netQty)}</span> },
            { key: 'totalMinor', header: 'إجمالي البيع', align: 'end', render: (row) => <span className="num">{formatMoney(row.totalMinor)}</span> },
            { key: 'grossProfitMinor', header: 'الربح الإجمالي', align: 'end', render: (row) => <span className="num" style={{ color: row.grossProfitMinor >= 0 ? 'var(--erp-success)' : 'var(--erp-danger)', fontWeight: 700 }}>{formatMoney(row.grossProfitMinor)}</span> },
          ]}
        />
      </AsyncBlock>
    </Card>
  );
}

function InventoryReportView({ params }: { params: ReportParams }) {
  const query = useQuery({
    queryKey: ['report-inventory', params.branchId],
    queryFn: () => api.get<InventoryReport>('/reports/inventory', { ...params }),
  });
  const data = query.data;
  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      {data ? (
        <div className="page-stack">
          <div className="erp-grid-4">
            <StatCard label="إجمالي الكمية الفعلية" value={formatQty(data.totals.physicalQty)} />
            <StatCard label="المخصصة للأجهزة" value={formatQty(data.totals.allocatedQty)} tone="warning" />
            <StatCard label="المتاحة للبيع" value={formatQty(data.totals.availableQty)} tone="success" />
            <StatCard label="قيمة المخزون بالتكلفة" value={formatMoney(data.totals.stockValueMinor)} />
          </div>
          <Card padded={false}>
            <DataTable<InventoryReport['items'][number]>
              rows={data.items}
              rowKey={(row) => row.branchId}
              empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد أرصدة مخزون</div>}
              columns={[
                { key: 'branchName', header: 'الفرع', render: (row) => <span style={{ fontWeight: 700 }}>{row.branchName || '—'}</span> },
                { key: 'skuCount', header: 'عدد الأصناف', align: 'end', render: (row) => <span className="num">{formatNumber(row.skuCount)}</span> },
                { key: 'physicalQty', header: 'فعلي', align: 'end', render: (row) => <span className="num">{formatQty(row.physicalQty)}</span> },
                { key: 'allocatedQty', header: 'مخصص', align: 'end', render: (row) => <span className="num">{formatQty(row.allocatedQty)}</span> },
                { key: 'holdQty', header: 'حجز جودة', align: 'end', render: (row) => <span className="num">{formatQty(row.holdQty)}</span> },
                { key: 'availableQty', header: 'متاح', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatQty(row.availableQty)}</span> },
                { key: 'stockValueMinor', header: 'قيمة المخزون', align: 'end', render: (row) => <span className="num">{formatMoney(row.stockValueMinor)}</span> },
              ]}
            />
          </Card>
        </div>
      ) : null}
    </AsyncBlock>
  );
}

function CustomersReportView({ params }: { params: ReportParams }) {
  const query = useQuery({
    queryKey: ['report-customers', params.from, params.to],
    queryFn: () => api.get<{ items: CustomerReceivableRow[]; totalReceivableMinor: number }>('/reports/customers', { ...params }),
  });
  const data = query.data;
  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      {data ? (
        <div className="page-stack">
          <div className="erp-grid-3">
            <StatCard label="إجمالي مديونيات العملاء" value={formatMoney(data.totalReceivableMinor)} tone={data.totalReceivableMinor > 0 ? 'warning' : 'success'} />
            <StatCard label="عدد العملاء المدينين" value={formatNumber(data.items.length)} />
          </div>
          <Card padded={false}>
            <DataTable<CustomerReceivableRow>
              rows={data.items}
              rowKey={(row) => row.customerId}
              empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد مديونيات على العملاء</div>}
              columns={[
                { key: 'code', header: 'الكود', render: (row) => <span className="ltr">{row.code}</span> },
                { key: 'name', header: 'العميل', render: (row) => <span style={{ fontWeight: 700 }}>{row.name}</span> },
                { key: 'phone', header: 'الهاتف', render: (row) => <span className="ltr">{row.phone || '—'}</span> },
                { key: 'openInvoices', header: 'فواتير مفتوحة', align: 'end', render: (row) => <span className="num">{formatNumber(row.openInvoices)}</span> },
                { key: 'balanceMinor', header: 'المستحق', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700, color: 'var(--erp-danger)' }}>{formatMoney(row.balanceMinor)}</span> },
                { key: 'creditLimitMinor', header: 'حد الائتمان', align: 'end', render: (row) => <span className="num">{formatMoney(row.creditLimitMinor)}</span> },
                { key: 'availableCreditMinor', header: 'الائتمان المتاح', align: 'end', render: (row) => <span className="num">{formatMoney(row.availableCreditMinor)}</span> },
              ]}
            />
          </Card>
        </div>
      ) : null}
    </AsyncBlock>
  );
}

function SuppliersReportView({ params }: { params: ReportParams }) {
  const query = useQuery({
    queryKey: ['report-suppliers', params.from, params.to],
    queryFn: () => api.get<{ items: SupplierPayableRow[]; totalPayableMinor: number }>('/reports/suppliers', { ...params }),
  });
  const data = query.data;
  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      {data ? (
        <div className="page-stack">
          <div className="erp-grid-3">
            <StatCard label="إجمالي مستحقات الموردين" value={formatMoney(data.totalPayableMinor)} tone={data.totalPayableMinor > 0 ? 'warning' : 'success'} />
            <StatCard label="عدد الموردين المدينين لهم" value={formatNumber(data.items.length)} />
          </div>
          <Card padded={false}>
            <DataTable<SupplierPayableRow>
              rows={data.items}
              rowKey={(row) => `${row.code}-${row.name}`}
              empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد مستحقات للموردين</div>}
              columns={[
                { key: 'code', header: 'الكود', render: (row) => <span className="ltr">{row.code}</span> },
                { key: 'name', header: 'المورد', render: (row) => <span style={{ fontWeight: 700 }}>{row.name}</span> },
                { key: 'phone', header: 'الهاتف', render: (row) => <span className="ltr">{row.phone || '—'}</span> },
                { key: 'balanceMinor', header: 'المستحق للمورد', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.balanceMinor)}</span> },
              ]}
            />
          </Card>
        </div>
      ) : null}
    </AsyncBlock>
  );
}

function VatReportView({ params }: { params: ReportParams }) {
  const query = useQuery({
    queryKey: ['report-vat', params.from, params.to, params.branchId],
    queryFn: () => api.get<VatReport>('/reports/vat', { ...params }),
  });
  const data = query.data;
  const rows = data
    ? [
        { key: 'sales', label: 'المبيعات', ...data.sales },
        { key: 'returns', label: 'المرتجعات', ...data.returns },
        { key: 'purchases', label: 'المشتريات (فواتير الموردين)', ...data.purchases },
      ]
    : [];
  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      {data ? (
        <div className="page-stack">
          <div className="erp-grid-3">
            <StatCard label="ضريبة المخرجات (المبيعات − المرتجعات)" value={formatMoney(data.outputTaxMinor)} />
            <StatCard label="ضريبة المدخلات (المشتريات)" value={formatMoney(data.inputTaxMinor)} />
            <StatCard label="صافي الضريبة المستحقة" value={formatMoney(data.netPayableMinor)} tone={data.netPayableMinor > 0 ? 'warning' : 'success'} hint={data.netPayableMinor >= 0 ? 'مستحقة للمصلحة' : 'رصيد دائن لصالح المنشأة'} />
          </div>
          <Card title="ملخص الإقرار" padded={false}>
            <DataTable<{ key: string; label: string; netMinor: number; taxMinor: number; totalMinor: number }>
              rows={rows}
              rowKey={(row) => row.key}
              dense
              columns={[
                { key: 'label', header: 'البيان', render: (row) => <span style={{ fontWeight: 700 }}>{row.label}</span> },
                { key: 'netMinor', header: 'صافي القيمة', align: 'end', render: (row) => <span className="num">{formatMoney(row.netMinor)}</span> },
                { key: 'taxMinor', header: 'الضريبة', align: 'end', render: (row) => <span className="num">{formatMoney(row.taxMinor)}</span> },
                { key: 'totalMinor', header: 'الإجمالي', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.totalMinor)}</span> },
              ]}
            />
          </Card>
          <p className="erp-muted" style={{ fontSize: 12.5, margin: 0 }}>
            الفترة: من {formatDate(data.from)} إلى {formatDate(data.to)}. تُحسب المبيعات والمرتجعات على أساس الفواتير والمرتجعات غير الملغاة، والمشتريات من فواتير الموردين المسجلة.
          </p>
        </div>
      ) : null}
    </AsyncBlock>
  );
}

function ShiftsReportView({ params }: { params: ReportParams }) {
  const query = useQuery({
    queryKey: ['report-shifts', params.from, params.to, params.branchId],
    queryFn: () => api.get<ShiftsReport>('/reports/shifts', { ...params }),
  });
  const data = query.data;
  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      {data ? (
        <div className="page-stack">
          <div className="erp-grid-4">
            <StatCard label="إجمالي المبيعات بالورديات" value={formatMoney(data.totals.totalSalesMinor)} />
            <StatCard label="المبيعات النقدية" value={formatMoney(data.totals.cashSalesMinor)} />
            <StatCard label="المرتجعات النقدية" value={formatMoney(data.totals.cashRefundsMinor)} tone="warning" />
            <StatCard label="إجمالي فروقات الصندوق" value={formatMoney(data.totals.differenceMinor)} tone={data.totals.differenceMinor !== 0 ? 'danger' : 'success'} />
          </div>
          <Card padded={false}>
            <DataTable<ShiftReportRow>
              rows={data.items}
              rowKey={(row) => row.shiftNo}
              empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد ورديات في الفترة</div>}
              columns={[
                { key: 'shiftNo', header: 'رقم الوردية', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.shiftNo}</span> },
                { key: 'cashierName', header: 'الكاشير', render: (row) => row.cashierName || '—' },
                { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
                { key: 'openedAt', header: 'الفتح', render: (row) => formatDateTime(row.openedAt) },
                { key: 'invoiceCount', header: 'الفواتير', align: 'end', render: (row) => <span className="num">{formatNumber(row.invoiceCount)}</span> },
                { key: 'totalSalesMinor', header: 'المبيعات', align: 'end', render: (row) => <span className="num">{formatMoney(row.totalSalesMinor)}</span> },
                { key: 'cashSalesMinor', header: 'نقدي', align: 'end', render: (row) => <span className="num">{formatMoney(row.cashSalesMinor)}</span> },
                { key: 'expectedCashMinor', header: 'المتوقع', align: 'end', render: (row) => <span className="num">{formatMoney(row.expectedCashMinor)}</span> },
                { key: 'countedCashMinor', header: 'المعدود', align: 'end', render: (row) => <span className="num">{row.countedCashMinor === null ? '—' : formatMoney(row.countedCashMinor)}</span> },
                {
                  key: 'differenceMinor',
                  header: 'الفرق',
                  align: 'end',
                  render: (row) =>
                    row.differenceMinor === null || row.differenceMinor === undefined ? (
                      <span>—</span>
                    ) : (
                      <span className="num" style={{ fontWeight: 700, color: row.differenceMinor < 0 ? 'var(--erp-danger)' : row.differenceMinor > 0 ? 'var(--erp-warning)' : 'var(--erp-success)' }}>{formatMoney(row.differenceMinor)}</span>
                    ),
                },
              ]}
            />
          </Card>
        </div>
      ) : null}
    </AsyncBlock>
  );
}
