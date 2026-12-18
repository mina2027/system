import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Card,
  Checkbox,
  DataTable,
  Field,
  Input,
  KeyValue,
  Modal,
  PageHeader,
  Pagination,
  SearchField,
  Select,
  StatCard,
  Tabs,
  Textarea,
  useToast,
} from '@erp/ui';
import { api, errorMessage } from '../api/client';
import { AsyncBlock, StatusBadge } from '../components/common';
import { VariantSearch, variantLabel, type VariantHit } from '../components/VariantSearch';
import { useDebounced } from '../lib/hooks';
import { formatDateTime, formatMoney, formatNumber, formatQty, movementTypeLabel } from '../lib/format';
import { useBranchOptions } from '../lib/branches';
import { branchQuery, useUi } from '../store/ui';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface BalanceRow {
  id: string;
  branchId: string;
  branchName: string;
  variantId: string;
  sku: string;
  barcode: string;
  productName: string;
  colorName: string;
  sizeName: string;
  physicalQty: number;
  allocatedQty: number;
  holdQty: number;
  otherReservedQty: number;
  availableQty: number;
  avgCostMinor: number;
  stockValueMinor: number;
  lastMovementAt: string | null;
}

interface BalanceSummaryRow {
  branchId: string;
  branchName: string;
  physicalQty: number;
  allocatedQty: number;
  holdQty: number;
  availableQty: number;
  skuCount: number;
  stockValueMinor: number;
}

interface MovementRow {
  id: string;
  branchId: string;
  branchName: string;
  variantId: string;
  sku: string;
  productName: string;
  type: string;
  qtyDelta: number;
  unitCostMinor: number;
  referenceType: string;
  referenceId: string;
  note: string;
  balancePhysicalAfter: number;
  createdAt: string;
}

interface TransferLine {
  variantId: string;
  sku: string;
  productName: string;
  qty: number;
  unitCostMinor: number;
}

interface TransferRow {
  id: string;
  transferNo: string;
  fromBranchId: string;
  fromBranchName: string;
  toBranchId: string;
  toBranchName: string;
  lines: TransferLine[];
  totalQty: number;
  totalCostMinor: number;
  notes: string;
  createdByName: string;
  postedAt: string;
}

interface CountLine {
  variantId: string;
  sku: string;
  productName: string;
  systemQty: number;
  countedQty: number;
  differenceQty: number;
  avgCostMinor: number;
  valueDifferenceMinor: number;
}

interface CountRow {
  id: string;
  countNo: string;
  branchId: string;
  branchName: string;
  lines: CountLine[];
  totalValueDifferenceMinor: number;
  notes: string;
  createdByName: string;
  postedAt: string;
}

interface HoldRow {
  id: string;
  branchId: string;
  branchName: string;
  variantId: string;
  sku: string;
  productName: string;
  qty: number;
  reason: string;
  status: string;
  createdByName: string;
  releasedAt: string | null;
  releaseNote: string;
  createdAt: string;
}

type ModalKind = 'adjust' | 'transfer' | 'count' | 'hold' | null;

export function InventoryPage() {
  const [tab, setTab] = useState('balances');
  const [modal, setModal] = useState<ModalKind>(null);
  const hasPermission = useAuth((state) => state.hasPermission);

  const actions = (
    <>
      {hasPermission('inventory.adjust') ? <Button variant="secondary" onClick={() => setModal('adjust')}>تسوية مخزون</Button> : null}
      {hasPermission('inventory.transfer') ? <Button variant="secondary" onClick={() => setModal('transfer')}>تحويل بين الفروع</Button> : null}
      {hasPermission('inventory.count') ? <Button variant="secondary" onClick={() => setModal('count')}>جرد مخزون</Button> : null}
      {hasPermission('inventory.adjust') ? <Button onClick={() => setModal('hold')}>حجز جودة</Button> : null}
    </>
  );

  return (
    <div className="page-stack">
      <PageHeader title="المخزون" subtitle="أرصدة المخزون حسب الفرع مع المخصصات والحجوزات، والحركات والتحويلات والجرد" actions={actions} />
      <Tabs
        items={[
          { key: 'balances', label: 'الأرصدة' },
          { key: 'movements', label: 'حركات المخزون' },
          { key: 'transfers', label: 'التحويلات' },
          { key: 'counts', label: 'الجرد' },
          { key: 'holds', label: 'حجوزات الجودة' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'balances' ? <BalancesTab /> : null}
      {tab === 'movements' ? <MovementsTab /> : null}
      {tab === 'transfers' ? <TransfersTab /> : null}
      {tab === 'counts' ? <CountsTab /> : null}
      {tab === 'holds' ? <HoldsTab /> : null}

      {modal === 'adjust' ? <AdjustmentModal onClose={() => setModal(null)} /> : null}
      {modal === 'transfer' ? <TransferModal onClose={() => setModal(null)} /> : null}
      {modal === 'count' ? <CountModal onClose={() => setModal(null)} /> : null}
      {modal === 'hold' ? <HoldModal onClose={() => setModal(null)} /> : null}
    </div>
  );
}

function useInvalidateInventory() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['inventory-balances'] });
    void queryClient.invalidateQueries({ queryKey: ['inventory-summary'] });
    void queryClient.invalidateQueries({ queryKey: ['inventory-movements'] });
    void queryClient.invalidateQueries({ queryKey: ['inventory-transfers'] });
    void queryClient.invalidateQueries({ queryKey: ['inventory-counts'] });
    void queryClient.invalidateQueries({ queryKey: ['inventory-holds'] });
    void queryClient.invalidateQueries({ queryKey: ['allocations-grants'] });
    void queryClient.invalidateQueries({ queryKey: ['allocations-summary'] });
  };
}

// ---------------------------------------------------------------------------
// الأرصدة
// ---------------------------------------------------------------------------

function BalancesTab() {
  const branchId = useUi((state) => state.branchId);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search.trim(), 350);
  const [onlyAvailable, setOnlyAvailable] = useState(false);

  const summaryQuery = useQuery({
    queryKey: ['inventory-summary', branchId],
    queryFn: () => api.get<BalanceSummaryRow[]>('/inventory/balances/summary', branchQuery()),
  });
  const query = useQuery({
    queryKey: ['inventory-balances', page, debouncedSearch, onlyAvailable, branchId],
    queryFn: () =>
      api.get<Paginated<BalanceRow>>('/inventory/balances', {
        ...branchQuery({ page, pageSize: 15, search: debouncedSearch || undefined, onlyAvailable: onlyAvailable ? 'true' : undefined }),
      }),
  });

  const summary = summaryQuery.data ?? [];
  const totals = summary.reduce(
    (acc, row) => ({
      physical: acc.physical + row.physicalQty,
      allocated: acc.allocated + row.allocatedQty,
      hold: acc.hold + row.holdQty,
      available: acc.available + row.availableQty,
      value: acc.value + row.stockValueMinor,
    }),
    { physical: 0, allocated: 0, hold: 0, available: 0, value: 0 },
  );

  return (
    <div className="page-stack">
      <div className="erp-grid-4">
        <StatCard label="المخزون الفعلي (كمية)" value={formatQty(totals.physical)} hint={`قيمة المخزون: ${formatMoney(totals.value)}`} />
        <StatCard label="مخصصات الأجهزة" value={formatQty(totals.allocated)} hint="غير متاحة للبيع من الإدارة" tone={totals.allocated > 0 ? 'warning' : 'default'} />
        <StatCard label="حجوزات جودة" value={formatQty(totals.hold)} tone={totals.hold > 0 ? 'warning' : 'default'} />
        <StatCard label="المتاح للبيع فعلياً" value={formatQty(totals.available)} hint="الفعلي − المخصصات − الحجوزات − الحجوزات الأخرى" tone="success" />
      </div>

      {summary.length > 0 ? (
        <Card title="ملخص المخزون حسب الفرع" padded={false}>
          <DataTable<BalanceSummaryRow>
            rows={summary}
            rowKey={(row) => row.branchId}
            dense
            columns={[
              { key: 'branchName', header: 'الفرع', render: (row) => <span style={{ fontWeight: 700 }}>{row.branchName}</span> },
              { key: 'skuCount', header: 'عدد الأصناف', align: 'end', render: (row) => <span className="num">{formatQty(row.skuCount)}</span> },
              { key: 'physicalQty', header: 'فعلي', align: 'end', render: (row) => <span className="num">{formatQty(row.physicalQty)}</span> },
              { key: 'allocatedQty', header: 'مخصص', align: 'end', render: (row) => <span className="num">{formatQty(row.allocatedQty)}</span> },
              { key: 'holdQty', header: 'محجوز', align: 'end', render: (row) => <span className="num">{formatQty(row.holdQty)}</span> },
              { key: 'availableQty', header: 'متاح', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatQty(row.availableQty)}</span> },
              { key: 'stockValueMinor', header: 'قيمة المخزون', align: 'end', render: (row) => <span className="num">{formatMoney(row.stockValueMinor)}</span> },
            ]}
          />
        </Card>
      ) : null}

      <Card>
        <div className="toolbar">
          <SearchField value={search} onChange={(value) => { setSearch(value); setPage(1); }} placeholder="بحث بالمنتج أو SKU أو الباركود…" />
          <Checkbox label="المتاح فقط (أكبر من صفر)" checked={onlyAvailable} onChange={(event) => { setOnlyAvailable(event.target.checked); setPage(1); }} />
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<BalanceRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد أرصدة مطابقة</div>}
            columns={[
              {
                key: 'product',
                header: 'الصنف',
                render: (row) => (
                  <div>
                    <div style={{ fontWeight: 700 }}>{variantLabel(row)}</div>
                    <div className="erp-muted" style={{ fontSize: 12 }}>{row.branchName} · <span className="ltr">{row.sku}</span></div>
                  </div>
                ),
              },
              { key: 'physicalQty', header: 'فعلي', align: 'end', render: (row) => <span className="num">{formatQty(row.physicalQty)}</span> },
              { key: 'allocatedQty', header: 'مخصص', align: 'end', render: (row) => <span className="num">{formatQty(row.allocatedQty)}</span> },
              { key: 'holdQty', header: 'حجز جودة', align: 'end', render: (row) => <span className="num">{formatQty(row.holdQty)}</span> },
              { key: 'otherReservedQty', header: 'حجوزات أخرى', align: 'end', render: (row) => <span className="num">{formatQty(row.otherReservedQty)}</span> },
              {
                key: 'availableQty',
                header: 'المتاح',
                align: 'end',
                render: (row) => <span className="num" style={{ fontWeight: 800, color: row.availableQty > 0 ? 'var(--erp-success)' : 'var(--erp-muted)' }}>{formatQty(row.availableQty)}</span>,
              },
              { key: 'avgCostMinor', header: 'متوسط التكلفة', align: 'end', render: (row) => <span className="num">{formatMoney(row.avgCostMinor)}</span> },
              { key: 'stockValueMinor', header: 'قيمة المخزون', align: 'end', render: (row) => <span className="num">{formatMoney(row.stockValueMinor)}</span> },
              { key: 'lastMovementAt', header: 'آخر حركة', render: (row) => (row.lastMovementAt ? formatDateTime(row.lastMovementAt) : '—') },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// الحركات
// ---------------------------------------------------------------------------

function MovementsTab() {
  const branchId = useUi((state) => state.branchId);
  const [page, setPage] = useState(1);
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const query = useQuery({
    queryKey: ['inventory-movements', page, type, from, to, branchId],
    queryFn: () =>
      api.get<Paginated<MovementRow>>('/inventory/movements', {
        ...branchQuery({
          page,
          pageSize: 20,
          type: type || undefined,
          from: from ? `${from}T00:00:00.000Z` : undefined,
          to: to ? `${to}T23:59:59.999Z` : undefined,
        }),
      }),
  });

  const TYPES = ['purchase_receipt', 'sale', 'sale_return', 'return_restock', 'adjustment', 'transfer_in', 'transfer_out', 'count', 'allocation', 'allocation_release', 'hold', 'hold_release', 'void_sale'];

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <Select
            value={type}
            onChange={(event) => { setType(event.target.value); setPage(1); }}
            placeholder="كل الأنواع"
            options={TYPES.map((value) => ({ value, label: movementTypeLabel(value) }))}
          />
          <Input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} aria-label="من تاريخ" style={{ width: 150 }} />
          <Input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} aria-label="إلى تاريخ" style={{ width: 150 }} />
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<MovementRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد حركات مطابقة</div>}
            columns={[
              { key: 'createdAt', header: 'التاريخ', render: (row) => formatDateTime(row.createdAt) },
              { key: 'branchName', header: 'الفرع', render: (row) => row.branchName || '—' },
              {
                key: 'product',
                header: 'الصنف',
                render: (row) => (
                  <div>
                    <div>{row.productName || '—'}</div>
                    <div className="erp-muted ltr" style={{ fontSize: 12 }}>{row.sku}</div>
                  </div>
                ),
              },
              { key: 'type', header: 'نوع الحركة', render: (row) => <StatusBadge status={row.qtyDelta >= 0 ? 'active' : 'closed'} label={movementTypeLabel(row.type)} /> },
              {
                key: 'qtyDelta',
                header: 'الكمية',
                align: 'end',
                render: (row) => (
                  <span className="num" style={{ fontWeight: 700, color: row.qtyDelta >= 0 ? 'var(--erp-success)' : 'var(--erp-danger)' }}>
                    {row.qtyDelta > 0 ? `+${formatQty(row.qtyDelta)}` : formatQty(row.qtyDelta)}
                  </span>
                ),
              },
              { key: 'balancePhysicalAfter', header: 'الرصيد بعدها', align: 'end', render: (row) => <span className="num">{formatQty(row.balancePhysicalAfter)}</span> },
              { key: 'unitCostMinor', header: 'تكلفة الوحدة', align: 'end', render: (row) => <span className="num">{formatMoney(row.unitCostMinor)}</span> },
              { key: 'reference', header: 'المرجع', render: (row) => row.referenceType ? <span className="ltr" style={{ fontSize: 12 }}>{row.referenceType}{row.referenceId ? ` #${row.referenceId.slice(-8)}` : ''}</span> : (row.note || '—') },
            ]}
          />
          <Pagination page={page} pageSize={20} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// التحويلات
// ---------------------------------------------------------------------------

function TransfersTab() {
  const branchId = useUi((state) => state.branchId);
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<TransferRow | null>(null);
  const query = useQuery({
    queryKey: ['inventory-transfers', page, branchId],
    queryFn: () => api.get<Paginated<TransferRow>>('/inventory/transfers', branchQuery({ page, pageSize: 15 })),
  });

  return (
    <div className="page-stack">
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<TransferRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetail(row)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد تحويلات مخزنية</div>}
            columns={[
              { key: 'transferNo', header: 'رقم التحويل', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.transferNo}</span> },
              { key: 'fromBranchName', header: 'من فرع', render: (row) => row.fromBranchName || '—' },
              { key: 'toBranchName', header: 'إلى فرع', render: (row) => row.toBranchName || '—' },
              { key: 'lines', header: 'عدد الأصناف', align: 'center', render: (row) => formatNumber(row.lines.length) },
              { key: 'totalQty', header: 'إجمالي الكمية', align: 'end', render: (row) => <span className="num">{formatQty(row.totalQty)}</span> },
              { key: 'totalCostMinor', header: 'قيمة التكلفة', align: 'end', render: (row) => <span className="num">{formatMoney(row.totalCostMinor)}</span> },
              { key: 'createdByName', header: 'أنشأه', render: (row) => row.createdByName || '—' },
              { key: 'postedAt', header: 'تاريخ الترحيل', render: (row) => formatDateTime(row.postedAt) },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>
      {detail ? (
        <Modal open onClose={() => setDetail(null)} title={`تحويل ${detail.transferNo}`} size="lg" footer={<Button variant="secondary" onClick={() => setDetail(null)}>إغلاق</Button>}>
          <div className="page-stack">
            <div className="detail-grid">
              <KeyValue label="من فرع">{detail.fromBranchName}</KeyValue>
              <KeyValue label="إلى فرع">{detail.toBranchName}</KeyValue>
              <KeyValue label="إجمالي الكمية">{formatQty(detail.totalQty)}</KeyValue>
              <KeyValue label="قيمة التكلفة">{formatMoney(detail.totalCostMinor)}</KeyValue>
              <KeyValue label="أنشأه">{detail.createdByName || '—'}</KeyValue>
              <KeyValue label="تاريخ الترحيل">{formatDateTime(detail.postedAt)}</KeyValue>
              {detail.notes ? <KeyValue label="ملاحظات">{detail.notes}</KeyValue> : null}
            </div>
            <DataTable<TransferLine>
              rows={detail.lines}
              rowKey={(row) => row.variantId}
              dense
              columns={[
                { key: 'productName', header: 'الصنف', render: (row) => <span>{row.productName} <span className="erp-muted ltr">({row.sku})</span></span> },
                { key: 'qty', header: 'الكمية', align: 'end', render: (row) => <span className="num">{formatQty(row.qty)}</span> },
                { key: 'unitCostMinor', header: 'تكلفة الوحدة', align: 'end', render: (row) => <span className="num">{formatMoney(row.unitCostMinor)}</span> },
              ]}
            />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// الجرد
// ---------------------------------------------------------------------------

function CountsTab() {
  const branchId = useUi((state) => state.branchId);
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<CountRow | null>(null);
  const query = useQuery({
    queryKey: ['inventory-counts', page, branchId],
    queryFn: () => api.get<Paginated<CountRow>>('/inventory/counts', branchQuery({ page, pageSize: 15 })),
  });

  return (
    <div className="page-stack">
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<CountRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetail(row)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد عمليات جرد</div>}
            columns={[
              { key: 'countNo', header: 'رقم الجرد', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.countNo}</span> },
              { key: 'branchName', header: 'الفرع', render: (row) => row.branchName || '—' },
              { key: 'lines', header: 'عدد الأصناف', align: 'center', render: (row) => formatNumber(row.lines.length) },
              {
                key: 'totalValueDifferenceMinor',
                header: 'فرق القيمة',
                align: 'end',
                render: (row) => (
                  <span className="num" style={{ fontWeight: 700, color: row.totalValueDifferenceMinor < 0 ? 'var(--erp-danger)' : row.totalValueDifferenceMinor > 0 ? 'var(--erp-success)' : undefined }}>
                    {formatMoney(row.totalValueDifferenceMinor)}
                  </span>
                ),
              },
              { key: 'createdByName', header: 'أنشأه', render: (row) => row.createdByName || '—' },
              { key: 'postedAt', header: 'تاريخ الترحيل', render: (row) => formatDateTime(row.postedAt) },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>
      {detail ? (
        <Modal open onClose={() => setDetail(null)} title={`جرد ${detail.countNo}`} size="xl" footer={<Button variant="secondary" onClick={() => setDetail(null)}>إغلاق</Button>}>
          <div className="page-stack">
            <div className="detail-grid">
              <KeyValue label="الفرع">{detail.branchName}</KeyValue>
              <KeyValue label="أنشأه">{detail.createdByName || '—'}</KeyValue>
              <KeyValue label="تاريخ الترحيل">{formatDateTime(detail.postedAt)}</KeyValue>
              <KeyValue label="فرق القيمة الإجمالي">{formatMoney(detail.totalValueDifferenceMinor)}</KeyValue>
              {detail.notes ? <KeyValue label="ملاحظات">{detail.notes}</KeyValue> : null}
            </div>
            <DataTable<CountLine>
              rows={detail.lines}
              rowKey={(row) => row.variantId}
              dense
              columns={[
                { key: 'productName', header: 'الصنف', render: (row) => <span>{row.productName} <span className="erp-muted ltr">({row.sku})</span></span> },
                { key: 'systemQty', header: 'كمية النظام', align: 'end', render: (row) => <span className="num">{formatQty(row.systemQty)}</span> },
                { key: 'countedQty', header: 'الكمية المعدودة', align: 'end', render: (row) => <span className="num">{formatQty(row.countedQty)}</span> },
                { key: 'differenceQty', header: 'الفرق', align: 'end', render: (row) => <span className="num" style={{ color: row.differenceQty < 0 ? 'var(--erp-danger)' : row.differenceQty > 0 ? 'var(--erp-success)' : undefined }}>{row.differenceQty > 0 ? `+${formatQty(row.differenceQty)}` : formatQty(row.differenceQty)}</span> },
                { key: 'avgCostMinor', header: 'متوسط التكلفة', align: 'end', render: (row) => <span className="num">{formatMoney(row.avgCostMinor)}</span> },
                { key: 'valueDifferenceMinor', header: 'فرق القيمة', align: 'end', render: (row) => <span className="num">{formatMoney(row.valueDifferenceMinor)}</span> },
              ]}
            />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// الحجوزات
// ---------------------------------------------------------------------------

function HoldsTab() {
  const toast = useToast();
  const invalidate = useInvalidateInventory();
  const branchId = useUi((state) => state.branchId);
  const hasPermission = useAuth((state) => state.hasPermission);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [releasing, setReleasing] = useState<HoldRow | null>(null);
  const [releaseNote, setReleaseNote] = useState('');

  const query = useQuery({
    queryKey: ['inventory-holds', page, status, branchId],
    queryFn: () => api.get<Paginated<HoldRow>>('/inventory/holds', branchQuery({ page, pageSize: 15, status: status || undefined })),
  });

  const release = useMutation({
    mutationFn: (id: string) => api.post(`/inventory/holds/${id}/release`, { note: releaseNote.trim() || undefined }),
    onSuccess: () => {
      toast.success('تم فك حجز الجودة وإعادة الكمية للمتاح');
      setReleasing(null);
      setReleaseNote('');
      invalidate();
      void query.refetch();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <Select
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
            placeholder="كل الحالات"
            options={[
              { value: 'active', label: 'حجز قائم' },
              { value: 'released', label: 'مُفكوك' },
            ]}
          />
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<HoldRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد حجوزات جودة</div>}
            columns={[
              { key: 'createdAt', header: 'التاريخ', render: (row) => formatDateTime(row.createdAt) },
              { key: 'branchName', header: 'الفرع', render: (row) => row.branchName || '—' },
              { key: 'productName', header: 'الصنف', render: (row) => <span>{row.productName} <span className="erp-muted ltr">({row.sku})</span></span> },
              { key: 'qty', header: 'الكمية المحجوزة', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatQty(row.qty)}</span> },
              { key: 'reason', header: 'سبب الحجز', render: (row) => row.reason },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status === 'released' ? 'approved' : 'pending'} label={row.status === 'released' ? 'مُفكوك' : 'قائم'} /> },
              { key: 'createdByName', header: 'أنشأه', render: (row) => row.createdByName || '—' },
              {
                key: 'actions',
                header: 'إجراء',
                render: (row) =>
                  row.status !== 'released' && hasPermission('inventory.adjust') ? (
                    <Button size="sm" variant="secondary" onClick={() => { setReleaseNote(''); setReleasing(row); }}>فك الحجز</Button>
                  ) : row.releasedAt ? (
                    <span className="erp-muted" style={{ fontSize: 12 }}>{formatDateTime(row.releasedAt)}</span>
                  ) : null,
              },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {releasing ? (
        <Modal
          open
          onClose={() => setReleasing(null)}
          title="فك حجز الجودة"
          size="sm"
          footer={
            <>
              <Button variant="secondary" onClick={() => setReleasing(null)}>تراجع</Button>
              <Button loading={release.isPending} onClick={() => release.mutate(releasing.id)}>تأكيد فك الحجز</Button>
            </>
          }
        >
          <div className="page-stack">
            <p style={{ margin: 0 }}>
              سيُعاد {formatQty(releasing.qty)} من «{releasing.productName}» إلى المخزون المتاح للبيع (أو يُخصَّص تلقائياً لأجهزة الفرع إن وُجدت وفق سياسة التوزيع).
            </p>
            <Field label="ملاحظة الفك (اختياري)">
              <Input value={releaseNote} onChange={(event) => setReleaseNote(event.target.value)} placeholder="مثال: سليمة بعد الفحص" />
            </Field>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// النماذج (تسوية / تحويل / جرد / حجز)
// ---------------------------------------------------------------------------

function PickVariantField({ value, onPick }: { value: VariantHit | null; onPick: (hit: VariantHit | null) => void }) {
  return value ? (
    <div className="pick-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'default' }}>
      <div>
        <div className="pick-card__title">{value.productName}</div>
        <div className="pick-card__meta">{[value.colorName, value.sizeName].filter(Boolean).join(' / ')} — <span className="ltr">{value.sku}</span> · {formatMoney(value.retailPriceMinor)}</div>
      </div>
      <Button size="sm" variant="ghost" onClick={() => onPick(null)}>تغيير</Button>
    </div>
  ) : (
    <VariantSearch onPick={(hit) => onPick(hit)} />
  );
}

function AdjustmentModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateInventory();
  const branchOptions = useBranchOptions();
  const defaultBranch = useUi((state) => state.branchId);
  const [branchId, setBranchId] = useState(defaultBranch || '');
  const [variant, setVariant] = useState<VariantHit | null>(null);
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!branchId && branchOptions.length === 1) setBranchId(branchOptions[0].value);
  }, [branchId, branchOptions]);

  const mutation = useMutation({
    mutationFn: () =>
      api.post('/inventory/adjustments', {
        branchId,
        variantId: variant?.variantId ?? '',
        qty: Number(qty),
        reason: reason.trim(),
      }),
    onSuccess: () => {
      toast.success('تم تسجيل التسوية وترحيل قيدها المحاسبي وفق سياسة التكلفة');
      invalidate();
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="تسوية مخزون"
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!branchId) { setError('اختر الفرع'); return; }
              if (!variant) { setError('اختر الصنف'); return; }
              if (!Number.isInteger(Number(qty)) || Number(qty) === 0) { setError('الكمية يجب أن تكون عدداً صحيحاً غير صفري (سالب للنقص)'); return; }
              if (reason.trim().length < 3) { setError('سبب التسوية مطلوب'); return; }
              mutation.mutate();
            }}
          >
            حفظ التسوية
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <Field label="الفرع" required>
          <Select value={branchId} onChange={(event) => setBranchId(event.target.value)} options={branchOptions} placeholder="اختر الفرع" />
        </Field>
        <Field label="الصنف" required>
          <PickVariantField value={variant} onPick={setVariant} />
        </Field>
        <div className="erp-grid-2">
          <Field label="الكمية (±)" required hint="موجب زيادة في المخزون، سالب نقص/تلف">
            <Input type="number" step={1} value={qty} onChange={(event) => setQty(event.target.value)} placeholder="مثال: -2" />
          </Field>
          <Field label="السبب" required>
            <Input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="مثال: تلف أثناء النقل / جرد فعلي" />
          </Field>
        </div>
        <p className="erp-muted" style={{ margin: 0, fontSize: 12.5 }}>
          لا يمكن أن تؤدي التسوية السالبة إلى رصيد فعلي سالب. تُسجَّل الحركة وقيدها المحاسبي تلقائياً.
        </p>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function TransferModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateInventory();
  const branchOptions = useBranchOptions();
  const defaultBranch = useUi((state) => state.branchId);
  const [fromBranchId, setFromBranchId] = useState(defaultBranch || '');
  const [toBranchId, setToBranchId] = useState('');
  const [lines, setLines] = useState<Array<{ key: string; variant: VariantHit; qty: string }>>([]);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      api.post('/inventory/transfers', {
        fromBranchId,
        toBranchId,
        lines: lines.map((line) => ({ variantId: line.variant.variantId, qty: Number(line.qty) })),
        notes: notes.trim() || undefined,
      }),
    onSuccess: () => {
      toast.success('تم ترحيل التحويل المخزني بين الفرعين');
      invalidate();
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="تحويل مخزون بين الفرعين"
      size="xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!fromBranchId || !toBranchId) { setError('اختر فرع المصدر وفرع الوجهة'); return; }
              if (fromBranchId === toBranchId) { setError('لا يمكن التحويل إلى نفس الفرع'); return; }
              if (lines.length === 0) { setError('أضف صنفاً واحداً على الأقل'); return; }
              if (lines.some((line) => !Number.isInteger(Number(line.qty)) || Number(line.qty) <= 0)) { setError('كميات البنود يجب أن تكون أعداداً صحيحة موجبة'); return; }
              mutation.mutate();
            }}
          >
            ترحيل التحويل
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-2">
          <Field label="من فرع (المصدر)" required>
            <Select value={fromBranchId} onChange={(event) => setFromBranchId(event.target.value)} options={branchOptions} placeholder="اختر الفرع" />
          </Field>
          <Field label="إلى فرع (الوجهة)" required>
            <Select value={toBranchId} onChange={(event) => setToBranchId(event.target.value)} options={branchOptions.filter((option) => option.value !== fromBranchId)} placeholder="اختر الفرع" />
          </Field>
        </div>
        <Field label="إضافة صنف للتحويل">
          <VariantSearch
            onPick={(hit) => {
              setLines((current) => {
                if (current.some((line) => line.variant.variantId === hit.variantId)) return current;
                return [...current, { key: `${hit.variantId}-${Date.now()}`, variant: hit, qty: '1' }];
              });
            }}
          />
        </Field>
        {lines.length > 0 ? (
          <div className="erp-table-wrap">
            <table className="erp-table erp-table--dense">
              <thead>
                <tr>
                  <th>الصنف</th>
                  <th style={{ width: 130 }}>الكمية</th>
                  <th style={{ width: 70 }} />
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={line.key}>
                    <td>{variantLabel(line.variant)}</td>
                    <td>
                      <Input
                        type="number"
                        min={1}
                        step={1}
                        value={line.qty}
                        onChange={(event) =>
                          setLines((current) => current.map((item) => (item.key === line.key ? { ...item, qty: event.target.value } : item)))
                        }
                      />
                    </td>
                    <td>
                      <Button size="sm" variant="ghost" onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}>حذف</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <Field label="ملاحظات"><Textarea value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function CountModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateInventory();
  const branchOptions = useBranchOptions();
  const defaultBranch = useUi((state) => state.branchId);
  const [branchId, setBranchId] = useState(defaultBranch || '');
  const [lines, setLines] = useState<Array<{ key: string; variant: VariantHit; countedQty: string }>>([]);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!branchId && branchOptions.length === 1) setBranchId(branchOptions[0].value);
  }, [branchId, branchOptions]);

  const mutation = useMutation({
    mutationFn: () =>
      api.post('/inventory/counts', {
        branchId,
        lines: lines.map((line) => ({ variantId: line.variant.variantId, countedQty: Number(line.countedQty) })),
        notes: notes.trim() || undefined,
      }),
    onSuccess: () => {
      toast.success('تم ترحيل الجرد وتسوية الفروقات');
      invalidate();
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="جرد مخزون وترحيل الفروقات"
      size="xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!branchId) { setError('اختر الفرع'); return; }
              if (lines.length === 0) { setError('أضف صنفاً واحداً على الأقل للجرد'); return; }
              if (lines.some((line) => !Number.isInteger(Number(line.countedQty)) || Number(line.countedQty) < 0)) { setError('الكميات المعدودة يجب أن تكون أعداداً صحيحة غير سالبة'); return; }
              mutation.mutate();
            }}
          >
            ترحيل الجرد
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <Field label="الفرع" required>
          <Select value={branchId} onChange={(event) => setBranchId(event.target.value)} options={branchOptions} placeholder="اختر الفرع" />
        </Field>
        <Field label="إضافة صنف للجرد">
          <VariantSearch
            onPick={(hit) => {
              setLines((current) => {
                if (current.some((line) => line.variant.variantId === hit.variantId)) return current;
                return [...current, { key: `${hit.variantId}-${Date.now()}`, variant: hit, countedQty: '0' }];
              });
            }}
          />
        </Field>
        {lines.length > 0 ? (
          <div className="erp-table-wrap">
            <table className="erp-table erp-table--dense">
              <thead>
                <tr>
                  <th>الصنف</th>
                  <th style={{ width: 150 }}>الكمية المعدودة فعلياً</th>
                  <th style={{ width: 70 }} />
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={line.key}>
                    <td>{variantLabel(line.variant)}</td>
                    <td>
                      <Input
                        type="number"
                        min={0}
                        step={1}
                        value={line.countedQty}
                        onChange={(event) =>
                          setLines((current) => current.map((item) => (item.key === line.key ? { ...item, countedQty: event.target.value } : item)))
                        }
                      />
                    </td>
                    <td>
                      <Button size="sm" variant="ghost" onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}>حذف</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <Field label="ملاحظات"><Textarea value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
        <p className="erp-muted" style={{ margin: 0, fontSize: 12.5 }}>
          يُسجَّل الفرق بين كمية النظام والكمية المعدودة كتسوية جرد مع قيد محاسبي تلقائي، ولا يمكن أن يصبح الرصيد سالباً.
        </p>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function HoldModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateInventory();
  const branchOptions = useBranchOptions();
  const defaultBranch = useUi((state) => state.branchId);
  const [branchId, setBranchId] = useState(defaultBranch || '');
  const [variant, setVariant] = useState<VariantHit | null>(null);
  const [qty, setQty] = useState('1');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!branchId && branchOptions.length === 1) setBranchId(branchOptions[0].value);
  }, [branchId, branchOptions]);

  const mutation = useMutation({
    mutationFn: () =>
      api.post('/inventory/holds', {
        branchId,
        variantId: variant?.variantId ?? '',
        qty: Number(qty),
        reason: reason.trim(),
      }),
    onSuccess: () => {
      toast.success('تم حجز الكمية من المخزون المتاح لأغراض الجودة');
      invalidate();
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="حجز جودة على صنف"
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!branchId) { setError('اختر الفرع'); return; }
              if (!variant) { setError('اختر الصنف'); return; }
              if (!Number.isInteger(Number(qty)) || Number(qty) <= 0) { setError('الكمية يجب أن تكون عدداً صحيحاً موجباً'); return; }
              if (reason.trim().length < 3) { setError('سبب الحجز مطلوب'); return; }
              mutation.mutate();
            }}
          >
            تسجيل الحجز
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <Field label="الفرع" required>
          <Select value={branchId} onChange={(event) => setBranchId(event.target.value)} options={branchOptions} placeholder="اختر الفرع" />
        </Field>
        <Field label="الصنف" required>
          <PickVariantField value={variant} onPick={setVariant} />
        </Field>
        <div className="erp-grid-2">
          <Field label="الكمية المحجوزة" required>
            <Input type="number" min={1} step={1} value={qty} onChange={(event) => setQty(event.target.value)} />
          </Field>
          <Field label="سبب الحجز" required>
            <Input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="مثال: شكوى جودة / انتظار فحص" />
          </Field>
        </div>
        <p className="erp-muted" style={{ margin: 0, fontSize: 12.5 }}>
          الكميات المحجوزة تُخصم من المتاح للتوزيع على الأجهزة ولا تُباع حتى يُفك الحجز.
        </p>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}
