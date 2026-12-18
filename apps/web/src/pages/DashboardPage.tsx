import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Badge, Button, Card, DataTable, EmptyState, PageHeader, StatCard } from '@erp/ui';
import { api } from '../api/client';
import { AsyncBlock, StatusBadge } from '../components/common';
import { formatDateTime, formatMoney, formatNumber, formatQty } from '../lib/format';
import { useUi } from '../store/ui';

interface DashboardSummary {
  generatedAt: string;
  today: { invoicesCount: number; salesMinor: number; grossProfitMinor: number };
  month: {
    invoicesCount: number;
    salesMinor: number;
    taxMinor: number;
    returnsCount: number;
    returnsMinor: number;
    netSalesMinor: number;
    grossProfitMinor: number;
  };
  receivables: { totalMinor: number; customersCount: number };
  payables: { totalMinor: number; suppliersCount: number };
  inventory: { stockValueMinor: number; physicalQty: number; allocatedQty: number; unavailableItems: number };
  counts: {
    products: number;
    customers: number;
    suppliers: number;
    branches: number;
    openShifts: number;
    openConflicts: number;
    pendingGrants: number;
    offlineDevices: number;
    devicesByStatus: Record<string, number>;
  };
  topProducts: Array<{
    variantId: string;
    sku: string;
    productName: string;
    qtySold: number;
    returnedQty: number;
    netQty: number;
    totalMinor: number;
    grossProfitMinor: number;
  }>;
  recentInvoices: Array<{
    id: string;
    invoiceNo: string;
    channel: string;
    customerName: string;
    totalMinor: number;
    status: string;
    occurredAt: string;
  }>;
  salesByDay: Array<{ date: string; totalMinor: number; count: number }>;
}

export function DashboardPage() {
  const branchId = useUi((state) => state.branchId);
  const summaryQuery = useQuery({
    queryKey: ['dashboard-summary', branchId],
    queryFn: () => api.get<DashboardSummary>('/dashboard/summary', { branchId: branchId || undefined }),
  });

  return (
    <div className="page-stack">
      <PageHeader
        title="لوحة المعلومات"
        subtitle="نظرة شاملة على أداء الفروع والمبيعات والمخزون"
        actions={
          <Button variant="secondary" onClick={() => void summaryQuery.refetch()} loading={summaryQuery.isFetching}>
            تحديث البيانات
          </Button>
        }
      />
      <AsyncBlock
        isLoading={summaryQuery.isLoading}
        error={summaryQuery.error}
        onRetry={() => void summaryQuery.refetch()}
      >
        {summaryQuery.data ? <DashboardContent data={summaryQuery.data} /> : null}
      </AsyncBlock>
    </div>
  );
}

function DashboardContent({ data }: { data: DashboardSummary }) {
  const { today, month, inventory, counts, receivables, payables } = data;
  const chartData = data.salesByDay.map((day) => ({
    ...day,
    label: day.date.slice(5),
    value: day.totalMinor / 100,
  }));
  const totalDevices = Object.values(counts.devicesByStatus).reduce((sum, value) => sum + value, 0);

  return (
    <div className="page-stack">
      <div className="erp-grid-4">
        <StatCard
          label="مبيعات اليوم"
          value={formatMoney(today.salesMinor)}
          hint={`${formatNumber(today.invoicesCount)} فاتورة · ربح إجمالي ${formatMoney(today.grossProfitMinor)}`}
          tone="success"
        />
        <StatCard
          label="صافي مبيعات الشهر"
          value={formatMoney(month.netSalesMinor)}
          hint={`${formatNumber(month.invoicesCount)} فاتورة · مرتجعات ${formatMoney(month.returnsMinor)}`}
        />
        <StatCard
          label="قيمة المخزون"
          value={formatMoney(inventory.stockValueMinor)}
          hint={`${formatQty(inventory.physicalQty)} قطعة · مخصص ${formatQty(inventory.allocatedQty)}`}
        />
        <StatCard
          label="ربح الشهر الإجمالي"
          value={formatMoney(month.grossProfitMinor)}
          hint={`ضريبة المبيعات ${formatMoney(month.taxMinor)}`}
          tone={month.grossProfitMinor >= 0 ? 'success' : 'danger'}
        />
      </div>

      <div className="erp-grid-4">
        <StatCard
          label="مديونيات العملاء"
          value={formatMoney(receivables.totalMinor)}
          hint={`${formatNumber(receivables.customersCount)} عميل مدين`}
        />
        <StatCard
          label="مستحقات الموردين"
          value={formatMoney(payables.totalMinor)}
          hint={`${formatNumber(payables.suppliersCount)} مورد دائن`}
        />
        <StatCard
          label="الورديات المفتوحة"
          value={formatNumber(counts.openShifts)}
          hint={`${formatNumber(counts.branches)} فرع · ${formatNumber(counts.products)} منتج نشط`}
        />
        <StatCard
          label="أجهزة نقاط البيع"
          value={formatNumber(totalDevices)}
          hint={`${formatNumber(counts.offlineDevices)} دون اتصال · ${formatNumber(counts.openConflicts)} تعارض`}
          tone={counts.openConflicts > 0 ? 'warning' : 'default'}
        />
      </div>

      {(counts.openConflicts > 0 || counts.pendingGrants > 0 || inventory.unavailableItems > 0) && (
        <Card title="تنبيهات تشغيلية">
          <div className="erp-stack" style={{ gap: 8 }}>
            {counts.openConflicts > 0 ? (
              <div className="erp-note erp-note--danger">
                توجد {formatNumber(counts.openConflicts)} عمليات مزامنة متعارضة تحتاج إلى مراجعة.{' '}
                <Link to="/devices" style={{ fontWeight: 700, textDecoration: 'underline' }}>الانتقال إلى الأجهزة والمزامنة</Link>
              </div>
            ) : null}
            {counts.pendingGrants > 0 ? (
              <div className="erp-note erp-note--info">
                توجد {formatNumber(counts.pendingGrants)} مخصصات بانتظار إقرار الأجهزة ولن تكون قابلة للاستخدام قبل الإقرار.{' '}
                <Link to="/allocations" style={{ fontWeight: 700, textDecoration: 'underline' }}>عرض المخصصات</Link>
              </div>
            ) : null}
            {inventory.unavailableItems > 0 ? (
              <div className="erp-note">
                يوجد {formatNumber(inventory.unavailableItems)} صنفاً دوّن رصيد متاح للبيع (محجوز أو مخصص بالكامل).{' '}
                <Link to="/inventory" style={{ fontWeight: 700, textDecoration: 'underline' }}>عرض المخزون</Link>
              </div>
            ) : null}
          </div>
        </Card>
      )}

      <div className="erp-grid-2">
        <Card title="اتجاه المبيعات — آخر ١٤ يوماً">
          <div dir="ltr" style={{ height: 270 }}>
            {chartData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="salesFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0f5f56" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#0f5f56" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e3dccf" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} reversed />
                  <YAxis tick={{ fontSize: 11 }} width={70} />
                  <Tooltip
                    formatter={(value: number) => [formatMoney(Math.round(value * 100)), 'المبيعات']}
                    labelFormatter={(label: string) => `اليوم ${label}`}
                  />
                  <Area type="monotone" dataKey="value" stroke="#0f5f56" strokeWidth={2.5} fill="url(#salesFill)" />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <EmptyState title="لا توجد مبيعات خلال الفترة" />
            )}
          </div>
        </Card>

        <Card title="أحدث الفواتير" padded={false} actions={<Link to="/sales" className="erp-btn erp-btn--ghost erp-btn--sm">عرض الكل</Link>}>
          <DataTable
            rows={data.recentInvoices}
            rowKey={(row) => row.id}
            empty={<EmptyState title="لا توجد فواتير بعد" description="ستظهر أحدث الفواتير هنا فور إصدارها" />}
            columns={[
              { key: 'invoiceNo', header: 'رقم الفاتورة', render: (row) => <span className="erp-mono">{row.invoiceNo}</span> },
              { key: 'customerName', header: 'العميل' },
              {
                key: 'channel',
                header: 'القناة',
                render: (row) => <Badge tone={row.channel === 'pos' ? 'gold' : 'info'}>{row.channel === 'pos' ? 'نقطة بيع' : 'إدارة'}</Badge>,
              },
              { key: 'totalMinor', header: 'الإجمالي', align: 'end', render: (row) => formatMoney(row.totalMinor) },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
              { key: 'occurredAt', header: 'التاريخ', render: (row) => formatDateTime(row.occurredAt) },
            ]}
          />
        </Card>
      </div>

      <Card title="الأصناف الأكثر مبيعاً هذا الشهر" padded={false}>
        <DataTable
          rows={data.topProducts}
          rowKey={(row) => row.variantId}
          empty={<EmptyState title="لا توجد مبيعات هذا الشهر" />}
          columns={[
            { key: 'sku', header: 'الكود', render: (row) => <span className="erp-mono">{row.sku}</span> },
            { key: 'productName', header: 'المنتج' },
            { key: 'qtySold', header: 'المباع', align: 'end', render: (row) => formatQty(row.qtySold) },
            { key: 'returnedQty', header: 'المرتجع', align: 'end', render: (row) => formatQty(row.returnedQty) },
            { key: 'netQty', header: 'الصافي', align: 'end', render: (row) => formatQty(row.netQty) },
            { key: 'totalMinor', header: 'إجمالي البيع', align: 'end', render: (row) => formatMoney(row.totalMinor) },
            { key: 'grossProfitMinor', header: 'الربح الإجمالي', align: 'end', render: (row) => formatMoney(row.grossProfitMinor) },
          ]}
        />
      </Card>

      <div className="erp-muted" style={{ fontSize: 12, textAlign: 'left' }}>
        تم إنشاء اللوحة في {formatDateTime(data.generatedAt)}
      </div>
    </div>
  );
}
