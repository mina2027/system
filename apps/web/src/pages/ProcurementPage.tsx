import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Badge,
  Button,
  Card,
  DataTable,
  Field,
  Input,
  KeyValue,
  Modal,
  PageHeader,
  Pagination,
  Select,
  StatCard,
  Tabs,
  Textarea,
  useToast,
} from '@erp/ui';
import { api, errorMessage } from '../api/client';
import { AsyncBlock, StatusBadge } from '../components/common';
import { VariantSearch, variantLabel, type VariantHit } from '../components/VariantSearch';
import { formatDate, formatDateTime, formatMoney, formatNumber, formatQty, paymentMethodLabel, fromMinor, toMinor } from '../lib/format';
import { useBranchOptions } from '../lib/branches';
import { branchQuery, useUi } from '../store/ui';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface SupplierLite {
  id: string;
  code: string;
  name: string;
  phone: string;
}

interface PoLine {
  variantId: string;
  sku: string;
  productName: string;
  qty: number;
  unitCostMinor: number;
  receivedQty: number;
  remainingQty: number;
}

interface PurchaseOrderRow {
  id: string;
  poNo: string;
  supplierId: string;
  supplierName?: string;
  branchId: string;
  lines: PoLine[];
  totalMinor: number;
  status: string;
  expectedDate: string | null;
  notes: string;
  createdByName: string;
  approvedByName: string;
  approvedAt: string | null;
  createdAt: string;
}

interface PoReceipt {
  id: string;
  receiptNo: string;
  totalMinor: number;
  receivedByName: string;
  createdAt: string;
  lines: Array<{ variantId: string; sku: string; qty: number; unitCostMinor: number }>;
}

interface PurchaseOrderDetail extends PurchaseOrderRow {
  receipts: PoReceipt[];
}

interface GoodsReceiptRow {
  id: string;
  receiptNo: string;
  poId: string;
  poNo: string;
  branchId: string;
  totalMinor: number;
  note: string;
  receivedByName: string;
  createdAt: string;
  lines: Array<{ variantId: string; sku: string; qty: number; unitCostMinor: number }>;
}

interface SupplierInvoiceRow {
  id: string;
  supplierId: string;
  supplierName: string;
  poId: string;
  invoiceNo: string;
  invoiceDate: string;
  amountMinor: number;
  taxMinor: number;
  totalMinor: number;
  paidMinor: number;
  outstandingMinor: number;
  dueDate: string | null;
  status: string;
  notes: string;
  createdByName: string;
}

interface SupplierPaymentRow {
  id: string;
  paymentNo: string;
  supplierId: string;
  supplierName: string;
  amountMinor: number;
  method: string;
  reference: string;
  date: string;
  notes: string;
  createdByName: string;
}

export function ProcurementPage() {
  const [tab, setTab] = useState('orders');
  return (
    <div className="page-stack">
      <PageHeader
        title="المشتريات"
        subtitle="أوامر الشراء واعتمادها، استلام البضاعة للمخزون، فواتير الموردين ومدفوعاتهم"
      />
      <Tabs
        items={[
          { key: 'orders', label: 'أوامر الشراء' },
          { key: 'receipts', label: 'إذون الاستلام' },
          { key: 'invoices', label: 'فواتير الموردين' },
          { key: 'payments', label: 'مدفوعات الموردين' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'orders' ? <OrdersTab /> : null}
      {tab === 'receipts' ? <ReceiptsTab /> : null}
      {tab === 'invoices' ? <InvoicesTab /> : null}
      {tab === 'payments' ? <PaymentsTab /> : null}
    </div>
  );
}

function useSupplierOptions(enabled: boolean) {
  const hasPermission = useAuth((state) => state.hasPermission);
  const query = useQuery({
    queryKey: ['suppliers-options'],
    queryFn: () => api.get<Paginated<SupplierLite>>('/suppliers', { page: 1, pageSize: 100 }),
    enabled: enabled && (hasPermission('suppliers.read') || hasPermission('procurement.write')),
    staleTime: 60_000,
  });
  return (query.data?.items ?? []).map((supplier) => ({ value: supplier.id, label: `${supplier.name} (${supplier.code})` }));
}

function useInvalidateProcurement() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['purchase-orders'] });
    void queryClient.invalidateQueries({ queryKey: ['purchase-order'] });
    void queryClient.invalidateQueries({ queryKey: ['goods-receipts'] });
    void queryClient.invalidateQueries({ queryKey: ['supplier-invoices'] });
    void queryClient.invalidateQueries({ queryKey: ['supplier-payments'] });
    void queryClient.invalidateQueries({ queryKey: ['inventory-balances'] });
    void queryClient.invalidateQueries({ queryKey: ['inventory-movements'] });
    void queryClient.invalidateQueries({ queryKey: ['allocations-grants'] });
    void queryClient.invalidateQueries({ queryKey: ['allocations-summary'] });
    void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
    void queryClient.invalidateQueries({ queryKey: ['supplier-detail'] });
  };
}

// ---------------------------------------------------------------------------
// أوامر الشراء
// ---------------------------------------------------------------------------

function OrdersTab() {
  const toast = useToast();
  const hasPermission = useAuth((state) => state.hasPermission);
  const branchId = useUi((state) => state.branchId);
  const invalidate = useInvalidateProcurement();
  const canWrite = hasPermission('procurement.write');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['purchase-orders', page, status, branchId],
    queryFn: () =>
      api.get<Paginated<PurchaseOrderRow>>('/procurement/purchase-orders', {
        ...branchQuery({ page, pageSize: 15, status: status || undefined }),
      }),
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
              { value: 'draft', label: 'مسودة' },
              { value: 'pending_approval', label: 'بانتظار الاعتماد' },
              { value: 'approved', label: 'معتمد' },
              { value: 'partially_received', label: 'مستلم جزئياً' },
              { value: 'received', label: 'مستلم بالكامل' },
              { value: 'cancelled', label: 'ملغى' },
            ]}
          />
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setCreateOpen(true)}>أمر شراء جديد</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<PurchaseOrderRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetailId(row.id)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد أوامر شراء</div>}
            columns={[
              { key: 'poNo', header: 'رقم الأمر', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.poNo}</span> },
              { key: 'supplierName', header: 'المورد', render: (row) => row.supplierName || '—' },
              { key: 'lines', header: 'البنود', align: 'center', render: (row) => formatNumber(row.lines.length) },
              { key: 'totalMinor', header: 'الإجمالي', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.totalMinor)}</span> },
              { key: 'expectedDate', header: 'التسليم المتوقع', render: (row) => (row.expectedDate ? formatDate(row.expectedDate) : '—') },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
              { key: 'createdAt', header: 'تاريخ الإنشاء', render: (row) => formatDateTime(row.createdAt) },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {createOpen ? (
        <CreatePoModal
          onClose={() => setCreateOpen(false)}
          onCreated={(po) => {
            setCreateOpen(false);
            invalidate();
            toast.success(`تم إنشاء أمر الشراء ${po.poNo}`);
            setDetailId(po.id);
          }}
        />
      ) : null}

      {detailId ? (
        <PoDetailModal
          poId={detailId}
          onClose={() => setDetailId(null)}
          onChanged={() => {
            invalidate();
          }}
        />
      ) : null}
    </div>
  );
}

function CreatePoModal({ onClose, onCreated }: { onClose: () => void; onCreated: (po: PurchaseOrderRow) => void }) {
  const hasPermission = useAuth((state) => state.hasPermission);
  const supplierOptions = useSupplierOptions(true);
  const branchOptions = useBranchOptions();
  const defaultBranch = useUi((state) => state.branchId);
  const [supplierId, setSupplierId] = useState('');
  const [branchId, setBranchId] = useState(defaultBranch || '');
  const [expectedDate, setExpectedDate] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Array<{ key: string; variant: VariantHit; qty: string; cost: string }>>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!branchId && branchOptions.length === 1) setBranchId(branchOptions[0].value);
  }, [branchId, branchOptions]);

  const mutation = useMutation({
    mutationFn: () =>
      api.post<PurchaseOrderRow>('/procurement/purchase-orders', {
        supplierId,
        branchId,
        lines: lines.map((line) => ({ variantId: line.variant.variantId, qty: Number(line.qty), unitCostMinor: toMinor(line.cost) })),
        expectedDate: expectedDate || undefined,
        notes: notes.trim() || undefined,
      }),
    onSuccess: onCreated,
    onError: (err) => setError(errorMessage(err)),
  });

  const submit = () => {
    setError('');
    if (!hasPermission('suppliers.read') && supplierOptions.length === 0) { setError('لا يمكنك تحميل قائمة الموردين (تتطلب صلاحية قراءة الموردين)'); return; }
    if (!supplierId) { setError('اختر المورد'); return; }
    if (!branchId) { setError('اختر الفرع المستلم'); return; }
    if (lines.length === 0) { setError('أضف بنداً واحداً على الأقل'); return; }
    if (lines.some((line) => !Number.isInteger(Number(line.qty)) || Number(line.qty) <= 0)) { setError('الكميات يجب أن تكون أعداداً صحيحة موجبة'); return; }
    if (lines.some((line) => toMinor(line.cost) <= 0)) { setError('تكلفة الوحدة مطلوبة لكل بند ويجب أن تكون أكبر من صفر'); return; }
    mutation.mutate();
  };

  const total = lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * toMinor(line.cost), 0);

  return (
    <Modal
      open
      onClose={onClose}
      title="أمر شراء جديد"
      size="xl"
      closeOnOverlay={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button loading={mutation.isPending} onClick={submit}>إنشاء أمر الشراء</Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-3">
          <Field label="المورد" required>
            <Select value={supplierId} onChange={(event) => setSupplierId(event.target.value)} options={supplierOptions} placeholder="اختر المورد" />
          </Field>
          <Field label="فرع الاستلام" required>
            <Select value={branchId} onChange={(event) => setBranchId(event.target.value)} options={branchOptions} placeholder="اختر الفرع" />
          </Field>
          <Field label="تاريخ التسليم المتوقع">
            <Input type="date" value={expectedDate} onChange={(event) => setExpectedDate(event.target.value)} />
          </Field>
        </div>

        <Field label="إضافة صنف">
          <VariantSearch
            onPick={(hit) => {
              setLines((current) => {
                if (current.some((line) => line.variant.variantId === hit.variantId)) return current;
                return [...current, { key: `${hit.variantId}-${Date.now()}`, variant: hit, qty: '1', cost: '' }];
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
                  <th style={{ width: 110 }}>الكمية</th>
                  <th style={{ width: 150 }}>تكلفة الوحدة (ج.م)</th>
                  <th style={{ width: 130 }}>الإجمالي</th>
                  <th style={{ width: 70 }} />
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={line.key}>
                    <td>{variantLabel(line.variant)}</td>
                    <td>
                      <Input type="number" min={1} step={1} value={line.qty} onChange={(event) => setLines((current) => current.map((item) => (item.key === line.key ? { ...item, qty: event.target.value } : item)))} />
                    </td>
                    <td>
                      <Input type="number" min={0} step="0.01" value={line.cost} onChange={(event) => setLines((current) => current.map((item) => (item.key === line.key ? { ...item, cost: event.target.value } : item)))} />
                    </td>
                    <td className="num">{formatMoney((Number(line.qty) || 0) * toMinor(line.cost))}</td>
                    <td>
                      <Button size="sm" variant="ghost" onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}>حذف</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        <div className="totals-panel" style={{ marginInlineStart: 'auto', width: 320, maxWidth: '100%' }}>
          <div className="totals-panel__row totals-panel__row--grand"><span>إجمالي أمر الشراء</span><span className="num">{formatMoney(total)}</span></div>
        </div>

        <Field label="ملاحظات"><Textarea value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
        <p className="erp-muted" style={{ margin: 0, fontSize: 12.5 }}>
          يُنشأ الأمر كمسودة ثم يُعتمد من مسؤول المشتريات، ولا يؤثر على المخزون إلا عند استلام البضاعة.
        </p>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function PoDetailModal({ poId, onClose, onChanged }: { poId: string; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canApprove = hasPermission('procurement.approve');
  const canReceive = hasPermission('procurement.receive');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);

  const query = useQuery({
    queryKey: ['purchase-order', poId],
    queryFn: () => api.get<PurchaseOrderDetail>(`/procurement/purchase-orders/${poId}`),
  });
  const po = query.data;

  const approve = useMutation({
    mutationFn: () => api.post(`/procurement/purchase-orders/${poId}/approve`),
    onSuccess: () => {
      toast.success('تم اعتماد أمر الشراء');
      void query.refetch();
      onChanged();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={po ? `أمر الشراء ${po.poNo}` : 'تفاصيل أمر الشراء'}
      size="xl"
      footer={
        <>
          {po && canApprove && (po.status === 'draft' || po.status === 'pending_approval') ? (
            <Button loading={approve.isPending} onClick={() => approve.mutate()}>اعتماد الأمر</Button>
          ) : null}
          {po && canReceive && ['approved', 'partially_received'].includes(po.status) ? (
            <Button onClick={() => setReceiveOpen(true)}>استلام بضاعة</Button>
          ) : null}
          {po && canApprove && ['draft', 'pending_approval', 'approved'].includes(po.status) ? (
            <Button variant="danger" onClick={() => setCancelOpen(true)}>إلغاء الأمر</Button>
          ) : null}
          <Button variant="secondary" onClick={onClose}>إغلاق</Button>
        </>
      }
    >
      <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} compact>
        {po ? (
          <div className="page-stack">
            <div className="detail-grid">
              <KeyValue label="الحالة"><StatusBadge status={po.status} /></KeyValue>
              <KeyValue label="المورد">{po.supplierName || '—'}</KeyValue>
              <KeyValue label="الإجمالي"><span className="num" style={{ fontWeight: 800 }}>{formatMoney(po.totalMinor)}</span></KeyValue>
              <KeyValue label="التسليم المتوقع">{po.expectedDate ? formatDate(po.expectedDate) : '—'}</KeyValue>
              <KeyValue label="أنشأه">{po.createdByName || '—'}</KeyValue>
              <KeyValue label="تاريخ الإنشاء">{formatDateTime(po.createdAt)}</KeyValue>
              <KeyValue label="اعتمده">{po.approvedByName ? `${po.approvedByName} — ${po.approvedAt ? formatDateTime(po.approvedAt) : ''}` : '—'}</KeyValue>
              {po.notes ? <KeyValue label="ملاحظات">{po.notes}</KeyValue> : null}
            </div>

            <DataTable<PoLine>
              rows={po.lines}
              rowKey={(row) => row.variantId}
              dense
              columns={[
                { key: 'product', header: 'الصنف', render: (row) => <span>{row.productName || '—'} <span className="erp-muted ltr">({row.sku})</span></span> },
                { key: 'qty', header: 'المطلوب', align: 'end', render: (row) => <span className="num">{formatQty(row.qty)}</span> },
                { key: 'receivedQty', header: 'المستلم', align: 'end', render: (row) => <span className="num">{formatQty(row.receivedQty)}</span> },
                { key: 'remainingQty', header: 'المتبقي', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatQty(row.remainingQty)}</span> },
                { key: 'unitCostMinor', header: 'تكلفة الوحدة', align: 'end', render: (row) => <span className="num">{formatMoney(row.unitCostMinor)}</span> },
                { key: 'lineTotal', header: 'الإجمالي', align: 'end', render: (row) => <span className="num">{formatMoney(row.qty * row.unitCostMinor)}</span> },
              ]}
            />

            {po.receipts.length > 0 ? (
              <div>
                <h4 style={{ margin: '0 0 8px' }}>إذون الاستلام</h4>
                <DataTable<PoReceipt>
                  rows={po.receipts}
                  rowKey={(row) => row.id}
                  dense
                  columns={[
                    { key: 'receiptNo', header: 'رقم الإذن', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.receiptNo}</span> },
                    { key: 'createdAt', header: 'التاريخ', render: (row) => formatDateTime(row.createdAt) },
                    { key: 'lines', header: 'الأصناف', align: 'center', render: (row) => formatNumber(row.lines.length) },
                    { key: 'totalMinor', header: 'القيمة', align: 'end', render: (row) => <span className="num">{formatMoney(row.totalMinor)}</span> },
                    { key: 'receivedByName', header: 'استلمه', render: (row) => row.receivedByName || '—' },
                  ]}
                />
              </div>
            ) : null}

            {cancelOpen ? (
              <CancelPoModal poId={poId} onClose={() => setCancelOpen(false)} onDone={() => { setCancelOpen(false); void query.refetch(); onChanged(); }} />
            ) : null}

            {receiveOpen ? (
              <ReceiveModal
                po={po}
                onClose={() => setReceiveOpen(false)}
                onDone={() => {
                  setReceiveOpen(false);
                  void query.refetch();
                  onChanged();
                }}
              />
            ) : null}
          </div>
        ) : null}
      </AsyncBlock>
    </Modal>
  );
}

function CancelPoModal({ poId, onClose, onDone }: { poId: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: () => api.post(`/procurement/purchase-orders/${poId}/cancel`, { reason: reason.trim() }),
    onSuccess: () => { toast.success('تم إلغاء أمر الشراء'); onDone(); },
    onError: (err) => setError(errorMessage(err)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="إلغاء أمر الشراء"
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>تراجع</Button>
          <Button
            variant="danger"
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (reason.trim().length < 3) { setError('سبب الإلغاء مطلوب'); return; }
              mutation.mutate();
            }}
          >
            تأكيد الإلغاء
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <p style={{ margin: 0 }}>لن يمكن استلام أي كميات من أمر الشراء بعد إلغائه.</p>
        <Field label="سبب الإلغاء" required><Textarea value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function ReceiveModal({ po, onClose, onDone }: { po: PurchaseOrderDetail; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [qtys, setQtys] = useState<Record<string, string>>(() =>
    Object.fromEntries(po.lines.map((line) => [line.variantId, String(line.remainingQty)])),
  );
  const [costs, setCosts] = useState<Record<string, string>>(() =>
    Object.fromEntries(po.lines.map((line) => [line.variantId, fromMinor(line.unitCostMinor)])),
  );
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const activeLines = po.lines.filter((line) => line.remainingQty > 0);

  const mutation = useMutation({
    mutationFn: () =>
      api.post(`/procurement/purchase-orders/${po.id}/receive`, {
        lines: activeLines.map((line) => ({
          variantId: line.variantId,
          qty: Number(qtys[line.variantId] ?? 0),
          unitCostMinor: toMinor(costs[line.variantId] ?? '0'),
        })),
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      toast.success('تم استلام البضاعة وتحديث المخزون وتوزيع المخصصات على الأجهزة');
      onDone();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const submit = () => {
    setError('');
    const chosen = activeLines.filter((line) => Number(qtys[line.variantId] ?? 0) > 0);
    if (chosen.length === 0) { setError('أدخل كمية مستلمة أكبر من صفر لبند واحد على الأقل'); return; }
    for (const line of activeLines) {
      const q = Number(qtys[line.variantId] ?? 0);
      if (!Number.isInteger(q) || q < 0) { setError('الكميات المستلمة يجب أن تكون أعداداً صحيحة غير سالبة'); return; }
      if (q > line.remainingQty) { setError(`كمية ${line.sku} تتجاوز المتبقي (${line.remainingQty})`); return; }
      if (q > 0 && toMinor(costs[line.variantId] ?? '0') <= 0) { setError('تكلفة الوحدة يجب أن تكون أكبر من صفر'); return; }
    }
    mutation.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`استلام بضاعة — ${po.poNo}`}
      size="xl"
      closeOnOverlay={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button loading={mutation.isPending} onClick={submit}>ترحيل الاستلام</Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-table-wrap">
          <table className="erp-table erp-table--dense">
            <thead>
              <tr>
                <th>الصنف</th>
                <th>المتبقي</th>
                <th style={{ width: 120 }}>الكمية المستلمة</th>
                <th style={{ width: 150 }}>تكلفة الوحدة (ج.م)</th>
              </tr>
            </thead>
            <tbody>
              {activeLines.map((line) => (
                <tr key={line.variantId}>
                  <td>{line.productName || '—'} <span className="erp-muted ltr">({line.sku})</span></td>
                  <td className="num">{formatQty(line.remainingQty)}</td>
                  <td>
                    <Input
                      type="number"
                      min={0}
                      max={line.remainingQty}
                      step={1}
                      value={qtys[line.variantId] ?? ''}
                      onChange={(event) => setQtys((current) => ({ ...current, [line.variantId]: event.target.value }))}
                    />
                  </td>
                  <td>
                    <Input
                      type="number"
                      min={0}
                      step="0.01"
                      value={costs[line.variantId] ?? ''}
                      onChange={(event) => setCosts((current) => ({ ...current, [line.variantId]: event.target.value }))}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Field label="ملاحظة الاستلام"><Input value={note} onChange={(event) => setNote(event.target.value)} /></Field>
        <p className="erp-muted" style={{ margin: 0, fontSize: 12.5 }}>
          يُحدَّث المخزون ومتوسط التكلفة ويُرحَّل قيد الاستلام تلقائياً، وتُوزَّع الكميات الجديدة على أجهزة نقاط البيع في الفرع بالتساوي.
        </p>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// إذون الاستلام
// ---------------------------------------------------------------------------

function ReceiptsTab() {
  const branchId = useUi((state) => state.branchId);
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<GoodsReceiptRow | null>(null);
  const query = useQuery({
    queryKey: ['goods-receipts', page, branchId],
    queryFn: () => api.get<Paginated<GoodsReceiptRow>>('/procurement/goods-receipts', branchQuery({ page, pageSize: 15 })),
  });

  return (
    <div className="page-stack">
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<GoodsReceiptRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetail(row)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد إذون استلام</div>}
            columns={[
              { key: 'receiptNo', header: 'رقم الإذن', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.receiptNo}</span> },
              { key: 'poNo', header: 'أمر الشراء', render: (row) => <span className="ltr">{row.poNo || '—'}</span> },
              { key: 'createdAt', header: 'تاريخ الاستلام', render: (row) => formatDateTime(row.createdAt) },
              { key: 'lines', header: 'عدد الأصناف', align: 'center', render: (row) => formatNumber(row.lines.length) },
              { key: 'totalMinor', header: 'القيمة', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.totalMinor)}</span> },
              { key: 'receivedByName', header: 'استلمه', render: (row) => row.receivedByName || '—' },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>
      {detail ? (
        <Modal open onClose={() => setDetail(null)} title={`إذن الاستلام ${detail.receiptNo}`} size="lg" footer={<Button variant="secondary" onClick={() => setDetail(null)}>إغلاق</Button>}>
          <div className="page-stack">
            <div className="detail-grid">
              <KeyValue label="أمر الشراء"><span className="ltr">{detail.poNo || '—'}</span></KeyValue>
              <KeyValue label="التاريخ">{formatDateTime(detail.createdAt)}</KeyValue>
              <KeyValue label="القيمة"><span className="num">{formatMoney(detail.totalMinor)}</span></KeyValue>
              <KeyValue label="استلمه">{detail.receivedByName || '—'}</KeyValue>
              {detail.note ? <KeyValue label="ملاحظة">{detail.note}</KeyValue> : null}
            </div>
            <DataTable<GoodsReceiptRow['lines'][number]>
              rows={detail.lines}
              rowKey={(row) => row.variantId}
              dense
              columns={[
                { key: 'sku', header: 'SKU', render: (row) => <span className="ltr">{row.sku}</span> },
                { key: 'qty', header: 'الكمية', align: 'end', render: (row) => <span className="num">{formatQty(row.qty)}</span> },
                { key: 'unitCostMinor', header: 'تكلفة الوحدة', align: 'end', render: (row) => <span className="num">{formatMoney(row.unitCostMinor)}</span> },
                { key: 'total', header: 'الإجمالي', align: 'end', render: (row) => <span className="num">{formatMoney(row.qty * row.unitCostMinor)}</span> },
              ]}
            />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// فواتير الموردين
// ---------------------------------------------------------------------------

function InvoicesTab() {
  const toast = useToast();
  const hasPermission = useAuth((state) => state.hasPermission);
  const invalidate = useInvalidateProcurement();
  const canWrite = hasPermission('procurement.write');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const supplierOptions = useSupplierOptions(true);

  const query = useQuery({
    queryKey: ['supplier-invoices', page, status, supplierId],
    queryFn: () =>
      api.get<Paginated<SupplierInvoiceRow>>('/procurement/supplier-invoices', {
        page,
        pageSize: 15,
        status: status || undefined,
        supplierId: supplierId || undefined,
      }),
  });
  const rows = query.data?.items ?? [];

  return (
    <div className="page-stack">
      <div className="erp-grid-3">
        <StatCard label="إجمالي الفواتير بالصفحة" value={formatMoney(rows.reduce((sum, row) => sum + row.totalMinor, 0))} />
        <StatCard label="المدفوع بالصفحة" value={formatMoney(rows.reduce((sum, row) => sum + row.paidMinor, 0))} tone="success" />
        <StatCard label="المتبقي بالصفحة" value={formatMoney(rows.reduce((sum, row) => sum + row.outstandingMinor, 0))} tone={rows.some((row) => row.outstandingMinor > 0) ? 'warning' : 'default'} />
      </div>
      <Card>
        <div className="toolbar">
          <Select
            value={supplierId}
            onChange={(event) => { setSupplierId(event.target.value); setPage(1); }}
            options={supplierOptions}
            placeholder="كل الموردين"
          />
          <Select
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
            placeholder="كل الحالات"
            options={[
              { value: 'unpaid', label: 'غير مدفوعة' },
              { value: 'partially_paid', label: 'مدفوعة جزئياً' },
              { value: 'paid', label: 'مدفوعة' },
              { value: 'cancelled', label: 'ملغاة' },
            ]}
          />
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setCreateOpen(true)}>تسجيل فاتورة مورد</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<SupplierInvoiceRow>
            rows={rows}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد فواتير موردين</div>}
            columns={[
              { key: 'invoiceNo', header: 'رقم الفاتورة', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.invoiceNo}</span> },
              { key: 'supplierName', header: 'المورد', render: (row) => row.supplierName || '—' },
              { key: 'invoiceDate', header: 'تاريخ الفاتورة', render: (row) => formatDate(row.invoiceDate) },
              { key: 'totalMinor', header: 'الإجمالي', align: 'end', render: (row) => <span className="num">{formatMoney(row.totalMinor)}</span> },
              { key: 'paidMinor', header: 'المدفوع', align: 'end', render: (row) => <span className="num" style={{ color: 'var(--erp-success)' }}>{formatMoney(row.paidMinor)}</span> },
              { key: 'outstandingMinor', header: 'المتبقي', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700, color: row.outstandingMinor > 0 ? 'var(--erp-danger)' : undefined }}>{formatMoney(row.outstandingMinor)}</span> },
              { key: 'dueDate', header: 'الاستحقاق', render: (row) => (row.dueDate ? formatDate(row.dueDate) : '—') },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {createOpen ? (
        <SupplierInvoiceModal
          supplierOptions={supplierOptions}
          onClose={() => setCreateOpen(false)}
          onDone={() => {
            setCreateOpen(false);
            invalidate();
            toast.success('تم تسجيل فاتورة المورد وترحيل قيدها المحاسبي');
          }}
        />
      ) : null}
    </div>
  );
}

function SupplierInvoiceModal({
  supplierOptions,
  onClose,
  onDone,
}: {
  supplierOptions: Array<{ value: string; label: string }>;
  onClose: () => void;
  onDone: () => void;
}) {
  const [supplierId, setSupplierId] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [amount, setAmount] = useState('');
  const [tax, setTax] = useState('0');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      api.post('/procurement/supplier-invoices', {
        supplierId,
        invoiceNo: invoiceNo.trim(),
        amountMinor: toMinor(amount),
        taxMinor: toMinor(tax),
        dueDate: dueDate || undefined,
        notes: notes.trim() || undefined,
      }),
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });

  const submit = () => {
    setError('');
    if (!supplierId) { setError('اختر المورد'); return; }
    if (invoiceNo.trim().length === 0) { setError('رقم فاتورة المورد مطلوب'); return; }
    if (toMinor(amount) <= 0) { setError('قيمة الفاتورة (قبل الضريبة) يجب أن تكون أكبر من صفر'); return; }
    if (toMinor(tax) < 0) { setError('قيمة الضريبة لا يمكن أن تكون سالبة'); return; }
    mutation.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="تسجيل فاتورة مورد"
      size="lg"
      closeOnOverlay={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button loading={mutation.isPending} onClick={submit}>حفظ الفاتورة</Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-2">
          <Field label="المورد" required>
            <Select value={supplierId} onChange={(event) => setSupplierId(event.target.value)} options={supplierOptions} placeholder="اختر المورد" />
          </Field>
          <Field label="رقم فاتورة المورد" required>
            <Input value={invoiceNo} onChange={(event) => setInvoiceNo(event.target.value)} dir="ltr" />
          </Field>
          <Field label="القيمة قبل الضريبة (ج.م)" required>
            <Input type="number" min={0} step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} />
          </Field>
          <Field label="قيمة الضريبة (ج.م)">
            <Input type="number" min={0} step="0.01" value={tax} onChange={(event) => setTax(event.target.value)} />
          </Field>
          <Field label="تاريخ الاستحقاق">
            <Input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
          </Field>
          <Field label="الإجمالي">
            <Input value={fromMinor(toMinor(amount) + toMinor(tax))} disabled dir="ltr" />
          </Field>
        </div>
        <Field label="ملاحظات"><Textarea value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// مدفوعات الموردين
// ---------------------------------------------------------------------------

function PaymentsTab() {
  const toast = useToast();
  const hasPermission = useAuth((state) => state.hasPermission);
  const invalidate = useInvalidateProcurement();
  const canWrite = hasPermission('procurement.write');
  const [page, setPage] = useState(1);
  const [supplierId, setSupplierId] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const supplierOptions = useSupplierOptions(true);

  const query = useQuery({
    queryKey: ['supplier-payments', page, supplierId],
    queryFn: () =>
      api.get<Paginated<SupplierPaymentRow>>('/procurement/supplier-payments', {
        page,
        pageSize: 15,
        supplierId: supplierId || undefined,
      }),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <Select value={supplierId} onChange={(event) => { setSupplierId(event.target.value); setPage(1); }} options={supplierOptions} placeholder="كل الموردين" />
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setCreateOpen(true)}>تسجيل دفعة لمورد</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<SupplierPaymentRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد مدفوعات موردين</div>}
            columns={[
              { key: 'paymentNo', header: 'رقم السند', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.paymentNo}</span> },
              { key: 'supplierName', header: 'المورد', render: (row) => row.supplierName || '—' },
              { key: 'date', header: 'التاريخ', render: (row) => formatDate(row.date) },
              { key: 'amountMinor', header: 'المبلغ', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.amountMinor)}</span> },
              { key: 'method', header: 'طريقة الدفع', render: (row) => <Badge tone="info">{paymentMethodLabel(row.method)}</Badge> },
              { key: 'reference', header: 'المرجع', render: (row) => <span className="ltr">{row.reference || '—'}</span> },
              { key: 'createdByName', header: 'سجّلها', render: (row) => row.createdByName || '—' },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {createOpen ? (
        <SupplierPaymentModal
          supplierOptions={supplierOptions}
          onClose={() => setCreateOpen(false)}
          onDone={() => {
            setCreateOpen(false);
            invalidate();
            toast.success('تم تسجيل الدفعة وترحيل قيد الصرف');
          }}
        />
      ) : null}
    </div>
  );
}

function SupplierPaymentModal({
  supplierOptions,
  onClose,
  onDone,
}: {
  supplierOptions: Array<{ value: string; label: string }>;
  onClose: () => void;
  onDone: () => void;
}) {
  const [supplierId, setSupplierId] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'bank_transfer' | 'card'>('bank_transfer');
  const [reference, setReference] = useState('');
  const [date, setDate] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      api.post('/procurement/supplier-payments', {
        supplierId,
        amountMinor: toMinor(amount),
        method,
        reference: reference.trim() || undefined,
        date: date || undefined,
        notes: notes.trim() || undefined,
      }),
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="تسجيل دفعة لمورد"
      size="lg"
      closeOnOverlay={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!supplierId) { setError('اختر المورد'); return; }
              if (toMinor(amount) <= 0) { setError('مبلغ الدفعة يجب أن يكون أكبر من صفر'); return; }
              mutation.mutate();
            }}
          >
            حفظ الدفعة
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-2">
          <Field label="المورد" required>
            <Select value={supplierId} onChange={(event) => setSupplierId(event.target.value)} options={supplierOptions} placeholder="اختر المورد" />
          </Field>
          <Field label="المبلغ (ج.م)" required>
            <Input type="number" min={0} step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} />
          </Field>
          <Field label="طريقة الدفع" required>
            <Select
              value={method}
              onChange={(event) => setMethod(event.target.value as 'cash' | 'bank_transfer' | 'card')}
              options={[
                { value: 'bank_transfer', label: 'تحويل بنكي' },
                { value: 'cash', label: 'نقدي' },
                { value: 'card', label: 'بطاقة' },
              ]}
            />
          </Field>
          <Field label="المرجع (رقم التحويل / الشيك)">
            <Input value={reference} onChange={(event) => setReference(event.target.value)} dir="ltr" />
          </Field>
          <Field label="تاريخ الدفع">
            <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </Field>
        </div>
        <Field label="ملاحظات"><Textarea value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}
