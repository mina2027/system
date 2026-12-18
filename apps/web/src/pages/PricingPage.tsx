import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Card,
  DataTable,
  Field,
  Input,
  Modal,
  PageHeader,
  Pagination,
  Select,
  Tabs,
  Textarea,
  useToast,
} from '@erp/ui';
import { api, errorMessage } from '../api/client';
import { AsyncBlock, StatusBadge } from '../components/common';
import { VariantSearch, type VariantHit } from '../components/VariantSearch';
import { formatDateTime, formatMoney, fromMinor, toMinor } from '../lib/format';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface PriceRequestRow {
  id: string;
  variantId: string;
  sku: string;
  productName: string;
  colorName: string;
  sizeName: string;
  oldPriceMinor: number;
  newPriceMinor: number;
  currentPriceMinor: number;
  reason: string;
  effectiveFrom: string;
  status: string;
  requestedBy: string;
  requestedByName: string;
  decidedByName: string;
  decidedAt: string | null;
  decisionNote: string;
  createdAt: string;
}

interface PriceHistoryRow {
  id: string;
  variantId: string;
  sku: string;
  productName: string;
  oldPriceMinor: number;
  newPriceMinor: number;
  effectiveFrom: string;
  approvedByName: string;
  reason: string;
  createdAt: string;
}

function variantName(row: { productName: string; colorName?: string; sizeName?: string; sku: string }): string {
  const v = [row.colorName, row.sizeName].filter(Boolean).join(' / ');
  return `${row.productName}${v ? ` — ${v}` : ''}`;
}

export function PricingPage() {
  const [tab, setTab] = useState('requests');
  return (
    <div className="page-stack">
      <PageHeader
        title="إدارة الأسعار"
        subtitle="طلبات تعديل أسعار البيع مع فصل المهام: طلب من موظف واعتماد من مسؤول التسعير"
      />
      <Tabs
        items={[
          { key: 'requests', label: 'طلبات تعديل الأسعار' },
          { key: 'history', label: 'سجل الأسعار' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'requests' ? <RequestsTab /> : <HistoryTab />}
    </div>
  );
}

function RequestsTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canRequest = hasPermission('pricing.write');
  const canApprove = hasPermission('pricing.approve');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [decision, setDecision] = useState<{ request: PriceRequestRow; approve: boolean } | null>(null);

  const query = useQuery({
    queryKey: ['price-requests', page, status],
    queryFn: () =>
      api.get<Paginated<PriceRequestRow>>('/pricing/requests', {
        page,
        pageSize: 15,
        status: status || undefined,
      }),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['price-requests'] });
    void queryClient.invalidateQueries({ queryKey: ['price-history'] });
  };

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <Select
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
            placeholder="كل الحالات"
            options={[
              { value: 'pending', label: 'بانتظار الاعتماد' },
              { value: 'approved', label: 'معتمد' },
              { value: 'rejected', label: 'مرفوض' },
            ]}
          />
          <div className="toolbar__spacer" />
          {canRequest ? <Button onClick={() => setCreateOpen(true)}>طلب تعديل سعر</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<PriceRequestRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد طلبات تعديل أسعار</div>}
            columns={[
              {
                key: 'variant',
                header: 'الصنف',
                render: (row) => (
                  <div>
                    <div style={{ fontWeight: 700 }}>{variantName(row)}</div>
                    <div className="erp-muted ltr" style={{ fontSize: 12 }}>{row.sku}</div>
                  </div>
                ),
              },
              { key: 'oldPriceMinor', header: 'السعر الحالي', align: 'end', render: (row) => <span className="num">{formatMoney(row.currentPriceMinor)}</span> },
              { key: 'newPriceMinor', header: 'السعر المطلوب', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 800 }}>{formatMoney(row.newPriceMinor)}</span> },
              { key: 'reason', header: 'السبب', render: (row) => <span style={{ fontSize: 12.5 }}>{row.reason}</span> },
              { key: 'requestedByName', header: 'مقدّم الطلب', render: (row) => row.requestedByName || '—' },
              { key: 'createdAt', header: 'تاريخ الطلب', render: (row) => formatDateTime(row.createdAt) },
              { key: 'effectiveFrom', header: 'تاريخ السريان', render: (row) => formatDateTime(row.effectiveFrom) },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
              {
                key: 'actions',
                header: 'القرار',
                render: (row) =>
                  row.status === 'pending' && canApprove ? (
                    <div className="inline-actions">
                      <Button size="sm" onClick={() => setDecision({ request: row, approve: true })}>اعتماد</Button>
                      <Button size="sm" variant="danger" onClick={() => setDecision({ request: row, approve: false })}>رفض</Button>
                    </div>
                  ) : row.decidedByName ? (
                    <span className="erp-muted" style={{ fontSize: 12 }}>{row.decidedByName}</span>
                  ) : null,
              },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {createOpen ? (
        <CreateRequestModal
          onClose={() => setCreateOpen(false)}
          onDone={() => {
            setCreateOpen(false);
            invalidate();
            toast.success('تم إرسال طلب تعديل السعر للاعتماد');
          }}
        />
      ) : null}

      {decision ? (
        <DecisionModal
          request={decision.request}
          initialApprove={decision.approve}
          onClose={() => setDecision(null)}
          onDone={(message) => {
            setDecision(null);
            invalidate();
            toast.success(message);
          }}
        />
      ) : null}
    </div>
  );
}

function CreateRequestModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [variant, setVariant] = useState<VariantHit | null>(null);
  const [newPrice, setNewPrice] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      api.post('/pricing/requests', {
        variantId: variant?.variantId ?? '',
        newPriceMinor: toMinor(newPrice),
        reason: reason.trim(),
      }),
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="طلب تعديل سعر بيع"
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!variant) { setError('اختر الصنف'); return; }
              if (toMinor(newPrice) <= 0) { setError('أدخل السعر الجديد'); return; }
              if (toMinor(newPrice) === variant.retailPriceMinor) { setError('السعر الجديد مطابق للسعر الحالي'); return; }
              if (reason.trim().length < 3) { setError('سبب التعديل مطلوب'); return; }
              mutation.mutate();
            }}
          >
            إرسال الطلب
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <Field label="الصنف" required>
          {variant ? (
            <div className="pick-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'default' }}>
              <div>
                <div className="pick-card__title">{variant.productName}</div>
                <div className="pick-card__meta">
                  {[variant.colorName, variant.sizeName].filter(Boolean).join(' / ')} — <span className="ltr">{variant.sku}</span>
                  {' · '}السعر الحالي: {formatMoney(variant.retailPriceMinor)}
                </div>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setVariant(null)}>تغيير</Button>
            </div>
          ) : (
            <VariantSearch onPick={(hit) => { setVariant(hit); setNewPrice(fromMinor(hit.retailPriceMinor)); }} />
          )}
        </Field>
        {variant ? (
          <div className="erp-grid-2">
            <Field label="السعر الحالي"><Input value={fromMinor(variant.retailPriceMinor)} disabled dir="ltr" /></Field>
            <Field label="السعر الجديد (ج.م)" required>
              <Input type="number" min={0} step="0.01" value={newPrice} onChange={(event) => setNewPrice(event.target.value)} />
            </Field>
          </div>
        ) : null}
        <Field label="سبب التعديل" required>
          <Textarea value={reason} onChange={(event) => setReason(event.target.value)} placeholder="مثال: ارتفاع تكلفة الشراء / حملة ترويجية…" />
        </Field>
        <p className="erp-muted" style={{ margin: 0, fontSize: 12.5 }}>
          يُطبَّق السعر الجديد فور اعتماد الطلب من مسؤول التسعير (لا يمكن لمن قدّم الطلب اعتماده بنفسه)، ويسري على مبيعات نقاط البيع عند المزامنة التالية.
        </p>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function DecisionModal({
  request,
  initialApprove,
  onClose,
  onDone,
}: {
  request: PriceRequestRow;
  initialApprove: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [approve, setApprove] = useState(initialApprove);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: () => api.post(`/pricing/requests/${request.id}/decide`, { approve, note: note.trim() || undefined }),
    onSuccess: () => onDone(approve ? 'تم اعتماد تعديل السعر وتحديث الكتالوج' : 'تم رفض طلب تعديل السعر'),
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={approve ? 'اعتماد تعديل السعر' : 'رفض طلب تعديل السعر'}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>تراجع</Button>
          <Button variant={approve ? 'primary' : 'danger'} loading={mutation.isPending} onClick={() => { setError(''); mutation.mutate(); }}>
            {approve ? 'اعتماد السعر الجديد' : 'رفض الطلب'}
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="pick-card" style={{ cursor: 'default' }}>
          <div className="pick-card__title">{variantName(request)}</div>
          <div className="pick-card__meta ltr">{request.sku}</div>
          <div className="pick-card__price">
            <span className="num">{formatMoney(request.oldPriceMinor)}</span>
            <span>←</span>
            <span className="num">{formatMoney(request.newPriceMinor)}</span>
          </div>
        </div>
        <div className="erp-muted" style={{ fontSize: 12.5 }}>
          مقدّم الطلب: {request.requestedByName || '—'} · السبب: {request.reason}
        </div>
        {approve && new Date(request.effectiveFrom).getTime() > Date.now() + 60_000 ? (
          <div className="form-error" style={{ background: 'var(--erp-warning-soft)', color: 'var(--erp-warning)' }}>
            تاريخ سريان هذا الطلب مستقبلي ({formatDateTime(request.effectiveFrom)})؛ وفق السياسة المحاسبية لا يمكن اعتماده قبل موعده. ارفض الطلب واطلب طلباً جديداً بتاريخ سريان مناسب.
          </div>
        ) : null}
        <Field label="ملاحظة القرار (اختياري)">
          <Textarea value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function HistoryTab() {
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ['price-history', page],
    queryFn: () => api.get<Paginated<PriceHistoryRow>>('/pricing/history', { page, pageSize: 15 }),
  });
  return (
    <Card padded={false}>
      <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
        <DataTable<PriceHistoryRow>
          rows={query.data?.items ?? []}
          rowKey={(row) => row.id}
          empty={<div style={{ padding: 20, textAlign: 'center' }}>لا يوجد سجل تغييرات أسعار بعد</div>}
          columns={[
            {
              key: 'variant',
              header: 'الصنف',
              render: (row) => (
                <div>
                  <div style={{ fontWeight: 700 }}>{row.productName}</div>
                  <div className="erp-muted ltr" style={{ fontSize: 12 }}>{row.sku}</div>
                </div>
              ),
            },
            { key: 'oldPriceMinor', header: 'السعر السابق', align: 'end', render: (row) => <span className="num">{formatMoney(row.oldPriceMinor)}</span> },
            { key: 'newPriceMinor', header: 'السعر الجديد', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 800 }}>{formatMoney(row.newPriceMinor)}</span> },
            { key: 'reason', header: 'السبب', render: (row) => row.reason },
            { key: 'approvedByName', header: 'اعتمده', render: (row) => row.approvedByName || '—' },
            { key: 'effectiveFrom', header: 'تاريخ السريان', render: (row) => formatDateTime(row.effectiveFrom) },
            { key: 'createdAt', header: 'تاريخ الاعتماد', render: (row) => formatDateTime(row.createdAt) },
          ]}
        />
        <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
      </AsyncBlock>
    </Card>
  );
}
