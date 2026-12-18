import { useMemo, useState } from 'react';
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
  Pagination,
  SearchField,
  Select,
  Tabs,
  Textarea,
  useToast,
} from '@erp/ui';
import { api, errorMessage } from '../api/client';
import { AsyncBlock, StatusBadge } from '../components/common';
import { VariantSearch, variantLabel, type VariantHit } from '../components/VariantSearch';
import { useDebounced } from '../lib/hooks';
import { branchQuery, useUi } from '../store/ui';
import { useAuth } from '../store/auth';
import {
  formatDateTime,
  formatMoney,
  formatQty,
  paymentMethodLabel,
  statusLabel,
  toMinor,
} from '../lib/format';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface InvoiceRow {
  id: string;
  invoiceNo: string;
  branchId: string;
  channel: string;
  customerId: string;
  customerName: string;
  totalMinor: number;
  paidMinor: number;
  receivableMinor: number;
  discountMinor: number;
  taxMinor: number;
  subtotalMinor: number;
  status: string;
  occurredAt: string;
  createdByName: string;
}

interface InvoiceLine {
  lineId: string;
  variantId: string;
  sku: string;
  productName: string;
  colorName: string;
  sizeName: string;
  qty: number;
  listPriceMinor: number;
  unitPriceMinor: number;
  discountMinor: number;
  taxRateBp: number;
  netMinor: number;
  taxMinor: number;
  totalMinor: number;
  returnedQty: number;
  returnableQty: number;
}

interface ReturnRow {
  id: string;
  returnNo: string;
  invoiceId: string;
  invoiceNo: string;
  totalMinor: number;
  reason: string;
  refundMethod: string;
  status: string;
  occurredAt: string;
}

interface InvoiceDetail extends InvoiceRow {
  note: string;
  lines: InvoiceLine[];
  payments: Array<{ method: string; amountMinor: number; appliedMinor: number; reference: string }>;
  changeMinor: number;
  voidReason: string;
  returns: ReturnDetail[];
}

interface ReturnDetail extends ReturnRow {
  channel: string;
  lines: Array<{
    lineId: string;
    variantId: string;
    sku: string;
    productName: string;
    qty: number;
    unitPriceMinor: number;
    totalMinor: number;
  }>;
  subtotalMinor: number;
  taxMinor: number;
  note: string;
  inspectionNote: string;
  decidedByName: string;
  decidedAt: string | null;
  createdByName: string;
}

const CHANNEL_LABELS: Record<string, string> = { backoffice: 'الإدارة', pos: 'نقطة بيع' };

function channelLabel(channel: string): string {
  return CHANNEL_LABELS[channel] ?? channel;
}

export function SalesPage() {
  const [tab, setTab] = useState('invoices');
  return (
    <div className="page-stack">
      <div className="erp-page-header">
        <div>
          <h1 className="erp-page-header__title">المبيعات والمرتجعات</h1>
          <p className="erp-page-header__subtitle">إدارة فواتير البيع من الإدارة ونقاط البيع، ومتابعة المرتجعات واعتمادها</p>
        </div>
      </div>
      <Tabs
        items={[
          { key: 'invoices', label: 'الفواتير' },
          { key: 'returns', label: 'المرتجعات' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'invoices' ? <InvoicesTab /> : <ReturnsTab />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// تبويب الفواتير
// ---------------------------------------------------------------------------

function InvoicesTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const branchId = useUi((state) => state.branchId);
  const hasPermission = useAuth((state) => state.hasPermission);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search.trim(), 350);
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const query = useQuery({
    queryKey: ['sales-invoices', page, debouncedSearch, status, channel, from, to, branchId],
    queryFn: () =>
      api.get<Paginated<InvoiceRow>>('/sales/invoices', {
        ...branchQuery({ page, pageSize: 15, search: debouncedSearch || undefined, status: status || undefined, channel: channel || undefined, from: from || undefined, to: to || undefined }),
      }),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['sales-invoices'] });
    void queryClient.invalidateQueries({ queryKey: ['sales-returns'] });
  };

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <SearchField value={search} onChange={(value) => { setSearch(value); setPage(1); }} placeholder="بحث برقم الفاتورة أو العميل أو الكود…" />
          <Select
            options={[
              { value: 'posted', label: 'مرحّلة' },
              { value: 'partially_returned', label: 'مرتجع جزئياً' },
              { value: 'fully_returned', label: 'مرتجعة بالكامل' },
              { value: 'void', label: 'ملغاة' },
            ]}
            placeholder="كل الحالات"
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
          />
          <Select
            options={[
              { value: 'backoffice', label: 'الإدارة' },
              { value: 'pos', label: 'نقطة بيع' },
            ]}
            placeholder="كل القنوات"
            value={channel}
            onChange={(event) => { setChannel(event.target.value); setPage(1); }}
          />
          <Input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} aria-label="من تاريخ" style={{ width: 150 }} />
          <Input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} aria-label="إلى تاريخ" style={{ width: 150 }} />
          <div className="toolbar__spacer" />
          {hasPermission('sales.create') ? (
            <Button onClick={() => setCreateOpen(true)}>فاتورة بيع جديدة</Button>
          ) : null}
        </div>
      </Card>

      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<InvoiceRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetailId(row.id)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد فواتير مطابقة</div>}
            columns={[
              { key: 'invoiceNo', header: 'رقم الفاتورة', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.invoiceNo}</span> },
              { key: 'occurredAt', header: 'التاريخ', render: (row) => formatDateTime(row.occurredAt) },
              { key: 'channel', header: 'القناة', render: (row) => channelLabel(row.channel) },
              { key: 'customer', header: 'العميل', render: (row) => row.customerName || 'عميل نقدي' },
              { key: 'totalMinor', header: 'الإجمالي', align: 'end', render: (row) => <span className="num">{formatMoney(row.totalMinor)}</span> },
              { key: 'paidMinor', header: 'المدفوع', align: 'end', render: (row) => <span className="num">{formatMoney(row.paidMinor)}</span> },
              { key: 'receivableMinor', header: 'المتبقي', align: 'end', render: (row) => <span className="num">{row.receivableMinor > 0 ? formatMoney(row.receivableMinor) : '—'}</span> },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {detailId ? (
        <InvoiceDetailModal
          invoiceId={detailId}
          onClose={() => setDetailId(null)}
          onChanged={() => {
            invalidate();
            toast.success('تم تحديث الفاتورة');
          }}
        />
      ) : null}

      {createOpen ? (
        <NewInvoiceModal
          onClose={() => setCreateOpen(false)}
          onCreated={(invoiceNo) => {
            setCreateOpen(false);
            invalidate();
            toast.success(`تم إنشاء الفاتورة ${invoiceNo} وترحيلها محاسبياً`);
          }}
        />
      ) : null}
    </div>
  );
}

function InvoiceDetailModal({
  invoiceId,
  onClose,
  onChanged,
  onData,
}: {
  invoiceId: string;
  onClose: () => void;
  onChanged: () => void;
  onData?: (invoice: InvoiceDetail) => void;
}) {
  const toast = useToast();
  const hasPermission = useAuth((state) => state.hasPermission);
  const [returnOpen, setReturnOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState('');

  const query = useQuery({
    queryKey: ['sales-invoice-detail', invoiceId],
    queryFn: async () => {
      const data = await api.get<InvoiceDetail>(`/sales/invoices/${invoiceId}`);
      onData?.(data);
      return data;
    },
  });

  const voidMutation = useMutation({
    mutationFn: () => api.post(`/sales/invoices/${invoiceId}/void`, { reason: voidReason.trim() }),
    onSuccess: () => {
      setVoidOpen(false);
      setVoidReason('');
      onChanged();
    },
    onError: (error) => setVoidError(errorMessage(error)),
  });

  const invoice = query.data;

  return (
    <>
      <Modal open onClose={onClose} title={invoice ? `فاتورة ${invoice.invoiceNo}` : 'تفاصيل الفاتورة'} size="xl" footer={<Button variant="secondary" onClick={onClose}>إغلاق</Button>}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} compact>
          {invoice ? (
            <div className="page-stack">
              <div className="detail-grid">
                <KeyValue label="رقم الفاتورة"><span className="ltr">{invoice.invoiceNo}</span></KeyValue>
                <KeyValue label="التاريخ">{formatDateTime(invoice.occurredAt)}</KeyValue>
                <KeyValue label="القناة">{channelLabel(invoice.channel)}</KeyValue>
                <KeyValue label="العميل">{invoice.customerName || 'عميل نقدي'}</KeyValue>
                <KeyValue label="الحالة"><StatusBadge status={invoice.status} /></KeyValue>
                <KeyValue label="أنشأها">{invoice.createdByName || '—'}</KeyValue>
                {invoice.note ? <KeyValue label="ملاحظات">{invoice.note}</KeyValue> : null}
                {invoice.status === 'void' ? <KeyValue label="سبب الإلغاء">{invoice.voidReason || '—'}</KeyValue> : null}
              </div>

              <div className="erp-table-wrap">
                <table className="erp-table erp-table--dense">
                  <thead>
                    <tr>
                      <th>الصنف</th>
                      <th>الكمية</th>
                      <th>سعر الوحدة</th>
                      <th>الخصم</th>
                      <th>الضريبة</th>
                      <th>الإجمالي</th>
                      <th>المرتجع</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoice.lines.map((line) => (
                      <tr key={line.lineId}>
                        <td>
                          <div style={{ fontWeight: 600 }}>
                            {variantLabel({ productName: line.productName, colorName: line.colorName, sizeName: line.sizeName })}
                          </div>
                          <div className="erp-muted ltr" style={{ fontSize: 12 }}>{line.sku}</div>
                        </td>
                        <td className="num">{formatQty(line.qty)}</td>
                        <td className="num">{formatMoney(line.unitPriceMinor)}</td>
                        <td className="num">{line.discountMinor > 0 ? formatMoney(line.discountMinor) : '—'}</td>
                        <td className="num">{formatMoney(line.taxMinor)}</td>
                        <td className="num">{formatMoney(line.totalMinor)}</td>
                        <td className="num">{line.returnedQty > 0 ? formatQty(line.returnedQty) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="totals-panel">
                <div className="totals-panel__row"><span>الإجمالي قبل الضريبة</span><span className="num">{formatMoney(invoice.subtotalMinor)}</span></div>
                <div className="totals-panel__row"><span>الخصم</span><span className="num">{formatMoney(invoice.discountMinor)}</span></div>
                <div className="totals-panel__row"><span>الضريبة</span><span className="num">{formatMoney(invoice.taxMinor)}</span></div>
                <div className="totals-panel__row totals-panel__row--grand"><span>الإجمالي المستحق</span><span className="num">{formatMoney(invoice.totalMinor)}</span></div>
                <div className="totals-panel__row"><span>المدفوع</span><span className="num">{formatMoney(invoice.paidMinor)}</span></div>
                {invoice.receivableMinor > 0 ? (
                  <div className="totals-panel__row"><span>المتبقي على العميل (آجل)</span><span className="num">{formatMoney(invoice.receivableMinor)}</span></div>
                ) : null}
                {invoice.changeMinor > 0 ? (
                  <div className="totals-panel__row"><span>الباقي للعميل</span><span className="num">{formatMoney(invoice.changeMinor)}</span></div>
                ) : null}
              </div>

              {invoice.payments.length > 0 ? (
                <div>
                  <h4 style={{ margin: '0 0 8px' }}>المدفوعات</h4>
                  <div className="tag-list">
                    {invoice.payments.map((payment, index) => (
                      <span key={index} className="erp-badge erp-badge--neutral">
                        {paymentMethodLabel(payment.method)}: {formatMoney(payment.appliedMinor)}
                        {payment.reference ? ` — ${payment.reference}` : ''}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}

              {invoice.returns.length > 0 ? (
                <div>
                  <h4 style={{ margin: '0 0 8px' }}>المرتجعات المرتبطة</h4>
                  <div className="tag-list">
                    {invoice.returns.map((ret) => (
                      <span key={ret.id} className="erp-badge erp-badge--neutral">
                        {ret.returnNo} — {formatMoney(ret.totalMinor)} — {statusLabel(ret.status)}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="inline-actions">
                {hasPermission('sales.return') && !['void', 'fully_returned'].includes(invoice.status) && invoice.lines.some((l) => l.returnableQty > 0) ? (
                  <Button variant="secondary" onClick={() => setReturnOpen(true)}>إنشاء مرتجع</Button>
                ) : null}
                {hasPermission('sales.void') && invoice.status !== 'void' ? (
                  <Button variant="danger" onClick={() => { setVoidError(''); setVoidOpen(true); }}>إلغاء الفاتورة</Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </AsyncBlock>
      </Modal>

      {returnOpen && invoice ? (
        <ReturnCreateModal invoice={invoice} onClose={() => setReturnOpen(false)} onCreated={onChanged} />
      ) : null}

      <Modal
        open={voidOpen}
        onClose={() => setVoidOpen(false)}
        title="إلغاء الفاتورة"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setVoidOpen(false)}>تراجع</Button>
            <Button
              variant="danger"
              loading={voidMutation.isPending}
              disabled={voidReason.trim().length < 3}
              onClick={() => voidMutation.mutate()}
            >
              تأكيد الإلغاء
            </Button>
          </>
        }
      >
        <div className="page-stack">
          <p style={{ margin: 0 }}>
            سيتم إلغاء الفاتورة وإرجاع الكميات إلى المخزون وعكس القيد المحاسبي. لا يمكن التراجع عن هذا الإجراء، ولن تُقبل الفواتير التي لها مرتجعات.
          </p>
          <Field label="سبب الإلغاء" required error={voidError}>
            <Textarea value={voidReason} onChange={(event) => setVoidReason(event.target.value)} placeholder="اذكر سبب إلغاء الفاتورة" />
          </Field>
        </div>
      </Modal>
    </>
  );
}

function ReturnCreateModal({
  invoice,
  onClose,
  onCreated,
}: {
  invoice: InvoiceDetail;
  onClose: () => void;
  onCreated: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [refundMethod, setRefundMethod] = useState('cash');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState('');

  const mutation = useMutation({
    mutationFn: () => {
      const lines = Object.entries(qtys)
        .map(([lineId, value]) => ({ lineId, qty: Number(value) }))
        .filter((line) => Number.isInteger(line.qty) && line.qty > 0);
      return api.post<ReturnDetail>('/sales/returns', {
        invoiceId: invoice.id,
        lines,
        reason: reason.trim(),
        refundMethod,
        note: note.trim() || undefined,
      });
    },
    onSuccess: (created) => {
      toast.success(`تم تسجيل المرتجع ${created.returnNo} وهو بانتظار الفحص والاعتماد`);
      void queryClient.invalidateQueries({ queryKey: ['sales-returns'] });
      onCreated();
      onClose();
    },
    onError: (error) => setFormError(errorMessage(error)),
  });

  const submit = () => {
    setFormError('');
    const selected = Object.values(qtys).some((value) => Number(value) > 0);
    if (!selected) {
      setFormError('حدد كمية مرتجعة لبند واحد على الأقل');
      return;
    }
    if (reason.trim().length < 3) {
      setFormError('سبب الإرجاع مطلوب (3 أحرف على الأقل)');
      return;
    }
    for (const line of invoice.lines) {
      const value = Number(qtys[line.lineId] ?? 0);
      if (value > line.returnableQty) {
        setFormError(`الكمية المرتجعة للصنف ${line.sku} تتجاوز المتاح (${line.returnableQty})`);
        return;
      }
    }
    mutation.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`مرتجع للفاتورة ${invoice.invoiceNo}`}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button loading={mutation.isPending} onClick={submit}>تسجيل المرتجع</Button>
        </>
      }
    >
      <div className="page-stack">
        <p className="erp-muted" style={{ margin: 0, fontSize: 12.5 }}>
          يُسجَّل المرتجع كطلب قيد الفحص؛ لا تدخل الكميات إلى المخزون المتاح إلا بعد الاعتماد مع إعادة التخزين.
        </p>
        <div className="erp-table-wrap">
          <table className="erp-table erp-table--dense">
            <thead>
              <tr>
                <th>الصنف</th>
                <th>المباع</th>
                <th>المتاح للإرجاع</th>
                <th>السعر</th>
                <th style={{ width: 110 }}>الكمية المرتجعة</th>
              </tr>
            </thead>
            <tbody>
              {invoice.lines.map((line) => (
                <tr key={line.lineId}>
                  <td>
                    {variantLabel({ productName: line.productName, colorName: line.colorName, sizeName: line.sizeName })}
                    <span className="erp-muted ltr" style={{ fontSize: 12 }}> {line.sku}</span>
                  </td>
                  <td className="num">{formatQty(line.qty)}</td>
                  <td className="num">{formatQty(line.returnableQty)}</td>
                  <td className="num">{formatMoney(line.unitPriceMinor)}</td>
                  <td>
                    <Input
                      type="number"
                      min={0}
                      max={line.returnableQty}
                      step={1}
                      disabled={line.returnableQty <= 0}
                      value={qtys[line.lineId] ?? ''}
                      onChange={(event) => setQtys((current) => ({ ...current, [line.lineId]: event.target.value }))}
                      aria-label={`كمية مرتجعة ${line.sku}`}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="erp-grid-2">
          <Field label="سبب الإرجاع" required>
            <Textarea value={reason} onChange={(event) => setReason(event.target.value)} placeholder="مثال: مقاس غير مناسب" />
          </Field>
          <div>
            <Field label="طريقة رد المبلغ">
              <Select
                value={refundMethod}
                onChange={(event) => setRefundMethod(event.target.value)}
                options={[
                  { value: 'cash', label: 'نقدي' },
                  { value: 'card', label: 'بطاقة' },
                  { value: 'bank_transfer', label: 'تحويل بنكي' },
                  { value: 'credit', label: 'خصم من حساب العميل (آجل)' },
                ]}
              />
            </Field>
            <Field label="ملاحظات">
              <Input value={note} onChange={(event) => setNote(event.target.value)} />
            </Field>
          </div>
        </div>
        {formError ? <div className="form-error">{formError}</div> : null}
      </div>
    </Modal>
  );
}

interface DraftLine {
  key: string;
  variantId: string;
  productName: string;
  sku: string;
  colorName: string;
  sizeName: string;
  listPriceMinor: number;
  qty: string;
  price: string;
  discount: string;
}

interface DraftPayment {
  key: string;
  method: string;
  amount: string;
  reference: string;
}

const PAYMENT_METHOD_OPTIONS = [
  { value: 'cash', label: 'نقدي' },
  { value: 'card', label: 'بطاقة' },
  { value: 'bank_transfer', label: 'تحويل بنكي' },
  { value: 'credit', label: 'آجل (على حساب العميل)' },
  { value: 'wallet', label: 'محفظة إلكترونية' },
];

interface CustomerOption {
  id: string;
  name: string;
  phone: string;
  balanceMinor: number;
}

function NewInvoiceModal({ onClose, onCreated }: { onClose: () => void; onCreated: (invoiceNo: string) => void }) {
  const branchId = useUi((state) => state.branchId);
  const user = useAuth((state) => state.user);
  const hasPermission = useAuth((state) => state.hasPermission);
  const canOverridePrice = hasPermission('pricing.approve');
  const hasCustomersRead = hasPermission('customers.read');
  const [branch, setBranch] = useState(branchId || user?.branchIds[0] || '');
  const [customerId, setCustomerId] = useState('');
  const [customerFilter, setCustomerFilter] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [payments, setPayments] = useState<DraftPayment[]>([]);
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState('');
  const [key, setKey] = useState(() => `web-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);

  const branchesQuery = useBranchesLite();
  const customersQuery = useQuery({
    queryKey: ['customers-select'],
    queryFn: () => api.get<Paginated<CustomerOption & { code: string }>>('/customers', { pageSize: 200, active: true }),
    enabled: hasCustomersRead,
    staleTime: 60_000,
  });
  const customers = useMemo(() => {
    const list = customersQuery.data?.items ?? [];
    const term = customerFilter.trim();
    if (!term) return list;
    return list.filter((c) => c.name.includes(term) || (c.phone ?? '').includes(term));
  }, [customersQuery.data, customerFilter]);

  const grossMinor = lines.reduce((sum, line) => sum + toMinor(line.price) * Math.max(0, Number(line.qty) || 0), 0);
  const discountMinor = lines.reduce((sum, line) => sum + toMinor(line.discount), 0);
  const estimatedTotal = Math.max(0, grossMinor - discountMinor);

  const addVariant = (hit: VariantHit) => {
    setLines((current) => {
      if (current.some((line) => line.variantId === hit.variantId)) return current;
      return [
        ...current,
        {
          key: `${hit.variantId}-${Date.now()}`,
          variantId: hit.variantId,
          productName: hit.productName,
          sku: hit.sku,
          colorName: hit.colorName,
          sizeName: hit.sizeName,
          listPriceMinor: hit.retailPriceMinor,
          qty: '1',
          price: (hit.retailPriceMinor / 100).toFixed(2),
          discount: '0',
        },
      ];
    });
  };

  const mutation = useMutation({
    mutationFn: () => {
      const payloadLines = lines.map((line) => ({
        variantId: line.variantId,
        qty: Number(line.qty),
        discountMinor: toMinor(line.discount),
        ...(canOverridePrice && toMinor(line.price) !== line.listPriceMinor
          ? { unitPriceMinor: toMinor(line.price) }
          : {}),
      }));
      let payloadPayments: Array<{ method: string; amountMinor: number; reference?: string }> = payments
        .filter((payment) => toMinor(payment.amount) > 0 || payment.method !== 'cash')
        .map((payment) => ({
          method: payment.method,
          amountMinor: toMinor(payment.amount),
          reference: payment.reference.trim() || undefined,
        }));
      if (payloadPayments.length === 0) {
        payloadPayments = [{ method: 'cash', amountMinor: estimatedTotal }];
      }
      return api.post<InvoiceRow>('/sales/invoices', {
        branchId: branch,
        customerId: customerId || undefined,
        lines: payloadLines,
        payments: payloadPayments,
        note: note.trim() || undefined,
        idempotencyKey: key,
      });
    },
    onSuccess: (invoice) => onCreated(invoice.invoiceNo),
    onError: (error) => setFormError(errorMessage(error)),
  });

  const submit = () => {
    setFormError('');
    if (!branch) {
      setFormError('اختر الفرع');
      return;
    }
    if (lines.length === 0) {
      setFormError('أضف صنفاً واحداً على الأقل');
      return;
    }
    for (const line of lines) {
      const qty = Number(line.qty);
      if (!Number.isInteger(qty) || qty <= 0) {
        setFormError(`الكمية غير صالحة للصنف ${line.sku}`);
        return;
      }
      if (toMinor(line.price) <= 0) {
        setFormError(`سعر البيع غير صالح للصنف ${line.sku}`);
        return;
      }
      if (toMinor(line.discount) < 0 || toMinor(line.discount) > toMinor(line.price) * qty) {
        setFormError(`الخصم يتجاوز قيمة البند ${line.sku}`);
        return;
      }
    }
    mutation.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="فاتورة بيع جديدة"
      size="xl"
      closeOnOverlay={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button loading={mutation.isPending} onClick={submit}>حفظ وترحيل الفاتورة</Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-2">
          <Field label="الفرع" required>
            <Select
              value={branch}
              onChange={(event) => setBranch(event.target.value)}
              options={branchesQuery.options}
              placeholder="اختر الفرع"
            />
          </Field>
          <Field label="العميل (اختياري للبيع النقدي)">
            <div className="page-stack" style={{ gap: 6 }}>
              {customers.length > 20 ? (
                <Input
                  placeholder="تصفية العملاء بالاسم أو الهاتف…"
                  value={customerFilter}
                  onChange={(event) => setCustomerFilter(event.target.value)}
                />
              ) : null}
              <Select
                value={customerId}
                onChange={(event) => setCustomerId(event.target.value)}
                placeholder="عميل نقدي"
                options={customers.map((customer) => ({
                  value: customer.id,
                  label: `${customer.name}${customer.phone ? ` — ${customer.phone}` : ''}${customer.balanceMinor > 0 ? ` (مديونية: ${(customer.balanceMinor / 100).toFixed(2)})` : ''}`,
                }))}
              />
            </div>
          </Field>
        </div>

        <div>
          <label className="erp-field__label" style={{ display: 'block', marginBottom: 6 }}>إضافة صنف</label>
          <VariantSearch onPick={addVariant} />
        </div>

        {lines.length === 0 ? (
          <div className="erp-muted" style={{ textAlign: 'center', padding: 16, border: '1px dashed var(--erp-border-strong)', borderRadius: 10 }}>
            ابحث عن المنتج بالاسم أو الكود أو الباركود ثم اختره لإضافته إلى الفاتورة
          </div>
        ) : (
          <div className="erp-table-wrap">
            <table className="erp-table erp-table--dense">
              <thead>
                <tr>
                  <th>الصنف</th>
                  <th style={{ width: 90 }}>الكمية</th>
                  <th style={{ width: 130 }}>سعر الوحدة (ج.م)</th>
                  <th style={{ width: 120 }}>الخصم (ج.م)</th>
                  <th style={{ width: 110 }}>الإجمالي</th>
                  <th style={{ width: 50 }} />
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => {
                  const lineTotal = Math.max(0, toMinor(line.price) * (Number(line.qty) || 0) - toMinor(line.discount));
                  return (
                    <tr key={line.key}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{line.productName}</div>
                        <div className="erp-muted" style={{ fontSize: 12 }}>
                          {[line.colorName, line.sizeName].filter(Boolean).join(' / ')} <span className="ltr">{line.sku}</span>
                          {' · '}السعر المعتمد: {formatMoney(line.listPriceMinor)}
                        </div>
                      </td>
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
                        <Input
                          type="number"
                          min={0}
                          step="0.01"
                          value={line.price}
                          disabled={!canOverridePrice}
                          title={canOverridePrice ? 'يمكنك تعديل السعر لاختلافه عن السعر المعتمد' : 'تعديل السعر يتطلب صلاحية اعتماد التسعير'}
                          onChange={(event) =>
                            setLines((current) => current.map((item) => (item.key === line.key ? { ...item, price: event.target.value } : item)))
                          }
                        />
                      </td>
                      <td>
                        <Input
                          type="number"
                          min={0}
                          step="0.01"
                          value={line.discount}
                          onChange={(event) =>
                            setLines((current) => current.map((item) => (item.key === line.key ? { ...item, discount: event.target.value } : item)))
                          }
                        />
                      </td>
                      <td className="num" style={{ fontWeight: 700 }}>{formatMoney(lineTotal)}</td>
                      <td>
                        <Button size="sm" variant="ghost" onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}>
                          حذف
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="erp-grid-2">
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span className="erp-field__label">المدفوعات</span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  setPayments((current) => [
                    ...current,
                    { key: `p-${Date.now()}`, method: 'cash', amount: (Math.max(0, estimatedTotal - current.reduce((sum, p) => sum + toMinor(p.amount), 0)) / 100).toFixed(2), reference: '' },
                  ])
                }
              >
                إضافة دفعة
              </Button>
            </div>
            {payments.length === 0 ? (
              <div className="erp-muted" style={{ fontSize: 12.5, padding: 10, border: '1px dashed var(--erp-border-strong)', borderRadius: 10 }}>
                سيُسجَّل كامل المبلغ نقداً تلقائياً. أضف دفعات لتقسيم المبلغ بين طرق الدفع (وللبيع الآجل اختر «آجل» بمبلغ أقل من الإجمالي مع تحديد عميل).
              </div>
            ) : (
              <div className="page-stack" style={{ gap: 8 }}>
                {payments.map((payment) => (
                  <div key={payment.key} style={{ display: 'grid', gridTemplateColumns: '1.1fr 1fr 1fr auto', gap: 8, alignItems: 'center' }}>
                    <Select
                      value={payment.method}
                      onChange={(event) =>
                        setPayments((current) => current.map((item) => (item.key === payment.key ? { ...item, method: event.target.value } : item)))
                      }
                      options={PAYMENT_METHOD_OPTIONS}
                    />
                    <Input
                      type="number"
                      min={0}
                      step="0.01"
                      placeholder="المبلغ (ج.م)"
                      value={payment.amount}
                      onChange={(event) =>
                        setPayments((current) => current.map((item) => (item.key === payment.key ? { ...item, amount: event.target.value } : item)))
                      }
                    />
                    <Input
                      placeholder="مرجع (اختياري)"
                      value={payment.reference}
                      onChange={(event) =>
                        setPayments((current) => current.map((item) => (item.key === payment.key ? { ...item, reference: event.target.value } : item)))
                      }
                    />
                    <Button size="sm" variant="ghost" onClick={() => setPayments((current) => current.filter((item) => item.key !== payment.key))}>
                      حذف
                    </Button>
                  </div>
                ))}
              </div>
            )}
            <Field label="ملاحظات">
              <Input value={note} onChange={(event) => setNote(event.target.value)} style={{ marginTop: 10 }} />
            </Field>
          </div>

          <div className="totals-panel">
            <div className="totals-panel__row"><span>إجمالي البنود</span><span className="num">{formatMoney(grossMinor)}</span></div>
            <div className="totals-panel__row"><span>الخصم</span><span className="num">{formatMoney(discountMinor)}</span></div>
            <div className="totals-panel__row totals-panel__row--grand"><span>الإجمالي التقديري</span><span className="num">{formatMoney(estimatedTotal)}</span></div>
            <div className="erp-muted" style={{ fontSize: 12 }}>
              يُحسب مبلغ الضريبة النهائي على الخادم وفق إعدادات المنشأة (الأسعار شاملة الضريبة أو غير شاملة).
            </div>
          </div>
        </div>

        {formError ? <div className="form-error">{formError}</div> : null}
      </div>
    </Modal>
  );
}

function useBranchesLite() {
  // نستخدم نفس خطاف الفروع المشترك دون استيراد دائري
  const branchId = useUi((state) => state.branchId);
  const user = useAuth((state) => state.user);
  const canRead = Boolean(user?.permissions.includes('branches.read') || user?.roleCodes.includes('admin'));
  const query = useQuery({
    queryKey: ['branches-all'],
    queryFn: () => api.get<Array<{ id: string; code: string; name: string; isActive: boolean }>>('/branches'),
    enabled: canRead,
    staleTime: 5 * 60 * 1000,
  });
  const options = useMemo(() => {
    if (canRead) {
      const all = query.data ?? [];
      const allowed = user && user.branchIds.length > 0 && !user.roleCodes.includes('admin')
        ? all.filter((b) => user.branchIds.includes(b.id))
        : all;
      return allowed.filter((b) => b.isActive !== false).map((b) => ({ value: b.id, label: `${b.name} (${b.code})` }));
    }
    const ids = user?.branchIds ?? [];
    return ids.map((id) => ({ value: id, label: id === branchId ? 'الفرع المحدد' : 'الفرع المخصص' }));
  }, [canRead, query.data, user, branchId]);
  return { options };
}

// ---------------------------------------------------------------------------
// تبويب المرتجعات
// ---------------------------------------------------------------------------

function ReturnsTab() {
  const branchId = useUi((state) => state.branchId);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search.trim(), 350);
  const [status, setStatus] = useState('');
  const [detailId, setDetailId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['sales-returns', page, debouncedSearch, status, branchId],
    queryFn: () =>
      api.get<Paginated<ReturnRow>>('/sales/returns', {
        ...branchQuery({ page, pageSize: 15, search: debouncedSearch || undefined, status: status || undefined }),
      }),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <SearchField value={search} onChange={(value) => { setSearch(value); setPage(1); }} placeholder="بحث برقم المرتجع أو الفاتورة أو السبب…" />
          <Select
            options={[
              { value: 'pending_inspection', label: 'بانتظار الفحص' },
              { value: 'restocked', label: 'معتمد ومُعاد للمخزون' },
              { value: 'approved', label: 'معتمد' },
              { value: 'rejected', label: 'مرفوض' },
            ]}
            placeholder="كل الحالات"
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
          />
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<ReturnRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetailId(row.id)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد مرتجعات مطابقة</div>}
            columns={[
              { key: 'returnNo', header: 'رقم المرتجع', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.returnNo}</span> },
              { key: 'invoiceNo', header: 'الفاتورة الأصلية', render: (row) => <span className="ltr">{row.invoiceNo}</span> },
              { key: 'occurredAt', header: 'التاريخ', render: (row) => formatDateTime(row.occurredAt) },
              { key: 'reason', header: 'السبب' },
              { key: 'refundMethod', header: 'طريقة الرد', render: (row) => paymentMethodLabel(row.refundMethod) },
              { key: 'totalMinor', header: 'المبلغ', align: 'end', render: (row) => <span className="num">{formatMoney(row.totalMinor)}</span> },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>
      {detailId ? <ReturnDetailModal returnId={detailId} onClose={() => setDetailId(null)} /> : null}
    </div>
  );
}

function ReturnDetailModal({ returnId, onClose }: { returnId: string; onClose: () => void }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const [note, setNote] = useState('');
  const [restock, setRestock] = useState(true);

  const query = useQuery({
    queryKey: ['sales-return-detail', returnId],
    queryFn: () => api.get<ReturnDetail>(`/sales/returns/${returnId}`),
  });

  const decision = useMutation({
    mutationFn: (approve: boolean) =>
      api.post(`/sales/returns/${returnId}/decide`, { approve, restock: approve ? restock : false, note: note.trim() || undefined }),
    onSuccess: (_data, approve) => {
      toast.success(approve ? (restock ? 'تم اعتماد المرتجع وإعادة الكميات إلى المخزون' : 'تم اعتماد المرتجع') : 'تم رفض المرتجع');
      void queryClient.invalidateQueries({ queryKey: ['sales-return-detail', returnId] });
      void queryClient.invalidateQueries({ queryKey: ['sales-returns'] });
      void queryClient.invalidateQueries({ queryKey: ['sales-invoices'] });
      onClose();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const data = query.data;
  const pending = data?.status === 'pending_inspection';

  return (
    <Modal open onClose={onClose} title={data ? `مرتجع ${data.returnNo}` : 'تفاصيل المرتجع'} size="lg" footer={<Button variant="secondary" onClick={onClose}>إغلاق</Button>}>
      <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} compact>
        {data ? (
          <div className="page-stack">
            <div className="detail-grid">
              <KeyValue label="رقم المرتجع"><span className="ltr">{data.returnNo}</span></KeyValue>
              <KeyValue label="الفاتورة الأصلية"><span className="ltr">{data.invoiceNo}</span></KeyValue>
              <KeyValue label="التاريخ">{formatDateTime(data.occurredAt)}</KeyValue>
              <KeyValue label="الحالة"><StatusBadge status={data.status} /></KeyValue>
              <KeyValue label="طريقة رد المبلغ">{paymentMethodLabel(data.refundMethod)}</KeyValue>
              <KeyValue label="أنشأه">{data.createdByName || '—'}</KeyValue>
              <KeyValue label="السبب">{data.reason}</KeyValue>
              {data.note ? <KeyValue label="ملاحظات">{data.note}</KeyValue> : null}
              {data.decidedByName ? <KeyValue label="بتّ فيه">{data.decidedByName} — {data.decidedAt ? formatDateTime(data.decidedAt) : ''}</KeyValue> : null}
              {data.inspectionNote ? <KeyValue label="ملاحظة الفحص">{data.inspectionNote}</KeyValue> : null}
            </div>
            <div className="erp-table-wrap">
              <table className="erp-table erp-table--dense">
                <thead>
                  <tr>
                    <th>الصنف</th>
                    <th>الكمية</th>
                    <th>سعر الوحدة</th>
                    <th>الإجمالي</th>
                  </tr>
                </thead>
                <tbody>
                  {data.lines.map((line, index) => (
                    <tr key={index}>
                      <td>{line.productName} <span className="erp-muted ltr" style={{ fontSize: 12 }}>{line.sku}</span></td>
                      <td className="num">{formatQty(line.qty)}</td>
                      <td className="num">{formatMoney(line.unitPriceMinor)}</td>
                      <td className="num">{formatMoney(line.totalMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="totals-panel">
              <div className="totals-panel__row"><span>الإجمالي قبل الضريبة</span><span className="num">{formatMoney(data.subtotalMinor)}</span></div>
              <div className="totals-panel__row"><span>الضريبة</span><span className="num">{formatMoney(data.taxMinor)}</span></div>
              <div className="totals-panel__row totals-panel__row--grand"><span>إجمالي المرتجع</span><span className="num">{formatMoney(data.totalMinor)}</span></div>
            </div>
            {pending && hasPermission('sales.return.approve') ? (
              <div className="page-stack" style={{ gap: 10 }}>
                <Field label="ملاحظة الفحص / قرار البت">
                  <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="نتيجة فحص الأصناف المرتجعة…" />
                </Field>
                <Checkbox
                  label="إعادة الأصناف الصالحة إلى المخزون المتاح (مع عكس تكلفة المبيعات)"
                  checked={restock}
                  onChange={(event) => setRestock(event.target.checked)}
                />
                <div className="inline-actions">
                  <Button loading={decision.isPending} onClick={() => decision.mutate(true)}>اعتماد المرتجع</Button>
                  <Button variant="danger" loading={decision.isPending} onClick={() => decision.mutate(false)}>رفض المرتجع</Button>
                </div>
                <p className="erp-muted" style={{ margin: 0, fontSize: 12.5 }}>
                  الرفض يعيد الكميات إلى حالة الفاتورة الأصلية دون إدخالها للمخزون. الاعتماد مع إعادة التخزين ينشئ مخصصاً جديداً للجهاز الذي باع الصنف.
                </p>
              </div>
            ) : pending ? (
              <div className="form-success">المرتجع بانتظار الفحص والاعتماد من مسؤول مخوّل.</div>
            ) : null}
          </div>
        ) : null}
      </AsyncBlock>
    </Modal>
  );
}
