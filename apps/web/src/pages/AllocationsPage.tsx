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
import { VariantSearch, type VariantHit } from '../components/VariantSearch';
import { formatDateTime, formatNumber, formatQty } from '../lib/format';
import { branchQuery, useUi } from '../store/ui';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface DeviceLite {
  id: string;
  code: string;
  name: string;
  branchId: string;
  branchName: string;
  status: string;
}

interface SummaryRow {
  deviceId: string;
  pendingQty: number;
  activeQty: number;
  grants: number;
  deviceCode: string;
  deviceName: string;
  lastSeenAt: string | null;
}

interface GrantRow {
  id: string;
  grantId: string;
  deviceId: string;
  branchId: string;
  variantId: string;
  grantedQty: number;
  consumedQty: number;
  revokedQty: number;
  remainingQty: number;
  status: string;
  sequence: number;
  contractVersion: number;
  issuedAt: string;
  issuedBy: string;
  acknowledgedAt: string | null;
  sourceType: string;
  sourceId: string;
  note: string;
  revokeReason: string;
  revokeType: string;
  deviceCode: string;
  deviceName: string;
  sku: string;
}

const SOURCE_LABELS: Record<string, string> = {
  enrollment: 'تسجيل جهاز جديد',
  new_stock: 'توزيع مخزون جديد',
  manual: 'إصدار يدوي',
  return_restock: 'مرتجع مُعاد للمخزون',
  transfer: 'تحويل',
};

export function AllocationsPage() {
  const [tab, setTab] = useState('summary');
  const toast = useToast();
  const queryClient = useQueryClient();
  const [issueOpen, setIssueOpen] = useState(false);
  const [revokeGrant, setRevokeGrant] = useState<GrantRow | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['allocations-summary'] });
    void queryClient.invalidateQueries({ queryKey: ['allocations-grants'] });
    void queryClient.invalidateQueries({ queryKey: ['devices'] });
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="مخصصات الأجهزة"
        subtitle="المخزون المرصود لكل جهاز نقطة بيع: الإصدار، الإقرار، الاستهلاك، والإلغاء"
        actions={<Button onClick={() => setIssueOpen(true)}>إصدار مخصص يدوي</Button>}
      />
      <Tabs
        items={[
          { key: 'summary', label: 'ملخص الأجهزة' },
          { key: 'grants', label: 'سجل المخصصات' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'summary' ? <SummaryTab /> : <GrantsTab onRevoke={setRevokeGrant} />}

      {issueOpen ? (
        <IssueGrantModal
          onClose={() => setIssueOpen(false)}
          onDone={() => {
            setIssueOpen(false);
            invalidate();
            toast.success('تم إصدار المخصص للجهاز (يبقى معلقاً حتى يُقرّه الجهاز)');
          }}
        />
      ) : null}

      {revokeGrant ? (
        <RevokeGrantModal
          grant={revokeGrant}
          onClose={() => setRevokeGrant(null)}
          onDone={() => {
            setRevokeGrant(null);
            invalidate();
            toast.success('تم إلغاء المخصص');
          }}
        />
      ) : null}
    </div>
  );
}

function SummaryTab() {
  const branchId = useUi((state) => state.branchId);
  const query = useQuery({
    queryKey: ['allocations-summary', branchId],
    queryFn: () => api.get<SummaryRow[]>('/allocations/summary', branchQuery()),
  });
  const rows = query.data ?? [];
  const totals = useMemo(
    () => ({
      pending: rows.reduce((sum, row) => sum + row.pendingQty, 0),
      active: rows.reduce((sum, row) => sum + row.activeQty, 0),
      grants: rows.reduce((sum, row) => sum + row.grants, 0),
    }),
    [rows],
  );

  return (
    <div className="page-stack">
      <div className="erp-grid-3">
        <StatCard label="إجمالي المخصصات النشطة / المقرّة" value={formatQty(totals.active)} tone="success" />
        <StatCard label="مخصصات معلّقة بانتظار إقرار الأجهزة" value={formatQty(totals.pending)} tone="warning" />
        <StatCard label="عدد المخصصات المفتوحة" value={formatNumber(totals.grants)} />
      </div>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<SummaryRow>
            rows={rows}
            rowKey={(row) => row.deviceId}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد مخصصات مسجلة</div>}
            columns={[
              { key: 'deviceCode', header: 'كود الجهاز', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.deviceCode}</span> },
              { key: 'deviceName', header: 'اسم الجهاز' },
              { key: 'pendingQty', header: 'معلّق (غير قابل للاستخدام)', align: 'end', render: (row) => <span className="num" style={{ color: row.pendingQty > 0 ? 'var(--erp-warning)' : undefined }}>{formatQty(row.pendingQty)}</span> },
              { key: 'activeQty', header: 'نشط ومتاح للبيع', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatQty(row.activeQty)}</span> },
              { key: 'grants', header: 'عدد المخصصات', align: 'end', render: (row) => <span className="num">{formatNumber(row.grants)}</span> },
              { key: 'lastSeenAt', header: 'آخر اتصال', render: (row) => (row.lastSeenAt ? formatDateTime(row.lastSeenAt) : '—') },
            ]}
          />
        </AsyncBlock>
      </Card>
    </div>
  );
}

function GrantsTab({ onRevoke }: { onRevoke: (grant: GrantRow) => void }) {
  const branchId = useUi((state) => state.branchId);
  const hasPermission = useAuth((state) => state.hasPermission);
  const [page, setPage] = useState(1);
  const [deviceId, setDeviceId] = useState('');
  const [status, setStatus] = useState('');
  const [sourceType, setSourceType] = useState('');
  const [detail, setDetail] = useState<GrantRow | null>(null);

  const devicesQuery = useQuery({
    queryKey: ['devices'],
    queryFn: () => api.get<DeviceLite[]>('/devices'),
    enabled: hasPermission('devices.read'),
    staleTime: 60_000,
  });

  const query = useQuery({
    queryKey: ['allocations-grants', page, deviceId, status, sourceType, branchId],
    queryFn: () =>
      api.get<Paginated<GrantRow>>('/allocations/grants', {
        ...branchQuery({ page, pageSize: 15, deviceId: deviceId || undefined, status: status || undefined, sourceType: sourceType || undefined }),
      }),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <Select
            value={deviceId}
            onChange={(event) => { setDeviceId(event.target.value); setPage(1); }}
            placeholder="كل الأجهزة"
            options={(devicesQuery.data ?? []).map((device) => ({ value: device.id, label: `${device.name} (${device.code})` }))}
          />
          <Select
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
            placeholder="كل الحالات"
            options={[
              { value: 'pending', label: 'معلّق' },
              { value: 'acknowledged', label: 'تم الإقرار' },
              { value: 'active', label: 'نشط' },
              { value: 'settled', label: 'مسوّى' },
              { value: 'revoked', label: 'ملغى' },
            ]}
          />
          <Select
            value={sourceType}
            onChange={(event) => { setSourceType(event.target.value); setPage(1); }}
            placeholder="كل المصادر"
            options={Object.entries(SOURCE_LABELS).map(([value, label]) => ({ value, label }))}
          />
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<GrantRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetail(row)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد مخصصات مطابقة</div>}
            columns={[
              { key: 'device', header: 'الجهاز', render: (row) => <span><span className="ltr" style={{ fontWeight: 700 }}>{row.deviceCode || '—'}</span> {row.deviceName}</span> },
              { key: 'sku', header: 'الصنف', render: (row) => <span className="ltr">{row.sku || row.variantId.slice(-6)}</span> },
              { key: 'grantedQty', header: 'الممنوح', align: 'end', render: (row) => <span className="num">{formatQty(row.grantedQty)}</span> },
              { key: 'consumedQty', header: 'المستهلك', align: 'end', render: (row) => <span className="num">{formatQty(row.consumedQty)}</span> },
              { key: 'revokedQty', header: 'الملغى', align: 'end', render: (row) => <span className="num">{formatQty(row.revokedQty)}</span> },
              { key: 'remainingQty', header: 'المتبقي', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 800 }}>{formatQty(row.remainingQty)}</span> },
              { key: 'sourceType', header: 'المصدر', render: (row) => SOURCE_LABELS[row.sourceType] ?? row.sourceType },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
              { key: 'issuedAt', header: 'تاريخ الإصدار', render: (row) => formatDateTime(row.issuedAt) },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {detail ? (
        <Modal
          open
          onClose={() => setDetail(null)}
          title="تفاصيل المخصص"
          size="lg"
          footer={
            <>
              {hasPermission('allocation.revoke') && ['pending', 'acknowledged', 'active'].includes(detail.status) && detail.remainingQty > 0 ? (
                <Button variant="danger" onClick={() => { const grant = detail; setDetail(null); onRevoke(grant); }}>إلغاء المخصص</Button>
              ) : null}
              <Button variant="secondary" onClick={() => setDetail(null)}>إغلاق</Button>
            </>
          }
        >
          <div className="detail-grid">
            <KeyValue label="معرّف المخصص"><span className="ltr" style={{ fontSize: 12 }}>{detail.grantId}</span></KeyValue>
            <KeyValue label="الجهاز">{detail.deviceName || '—'} <span className="ltr">({detail.deviceCode || '—'})</span></KeyValue>
            <KeyValue label="الصنف"><span className="ltr">{detail.sku || detail.variantId}</span></KeyValue>
            <KeyValue label="الحالة"><StatusBadge status={detail.status} /></KeyValue>
            <KeyValue label="الممنوح / المستهلك / الملغى / المتبقي">{formatQty(detail.grantedQty)} / {formatQty(detail.consumedQty)} / {formatQty(detail.revokedQty)} / {formatQty(detail.remainingQty)}</KeyValue>
            <KeyValue label="رقم التسلسل">{formatNumber(detail.sequence)}</KeyValue>
            <KeyValue label="المصدر">{SOURCE_LABELS[detail.sourceType] ?? detail.sourceType}</KeyValue>
            <KeyValue label="إصدار العقد">v{detail.contractVersion}</KeyValue>
            <KeyValue label="تاريخ الإصدار">{formatDateTime(detail.issuedAt)}</KeyValue>
            <KeyValue label="تاريخ الإقرار">{detail.acknowledgedAt ? formatDateTime(detail.acknowledgedAt) : 'لم يُقرّه الجهاز بعد'}</KeyValue>
            {detail.note ? <KeyValue label="ملاحظة">{detail.note}</KeyValue> : null}
            {detail.revokeReason ? <KeyValue label="سبب الإلغاء">{detail.revokeReason}{detail.revokeType === 'lost' ? ' (فقدان)' : ''}</KeyValue> : null}
          </div>
          {detail.status === 'pending' ? (
            <p className="erp-muted" style={{ fontSize: 12.5, marginBottom: 0 }}>
              المخصصات المعلّقة لا يمكن استخدامها للبيع في نقطة البيع حتى يصل إقرار الجهاز إلى الخادم.
            </p>
          ) : null}
        </Modal>
      ) : null}
    </div>
  );
}

function IssueGrantModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const hasPermission = useAuth((state) => state.hasPermission);
  const toast = useToast();
  const [deviceId, setDeviceId] = useState('');
  const [variant, setVariant] = useState<VariantHit | null>(null);
  const [qty, setQty] = useState('1');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const devicesQuery = useQuery({
    queryKey: ['devices'],
    queryFn: () => api.get<DeviceLite[]>('/devices'),
    enabled: hasPermission('devices.read'),
    staleTime: 60_000,
  });

  const mutation = useMutation({
    mutationFn: () =>
      api.post('/allocations/grants', {
        deviceId: deviceId.trim(),
        variantId: variant?.variantId ?? '',
        qty: Number(qty),
        note: note.trim() || undefined,
      }),
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="إصدار مخصص يدوي لجهاز"
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!deviceId.trim()) { setError('اختر الجهاز'); return; }
              if (!variant) { setError('اختر الصنف'); return; }
              if (!Number.isInteger(Number(qty)) || Number(qty) <= 0) { setError('الكمية يجب أن تكون رقماً صحيحاً موجباً'); return; }
              mutation.mutate();
            }}
          >
            إصدار المخصص
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <Field label="الجهاز" required hint={hasPermission('devices.read') ? undefined : 'لا تملك صلاحية قراءة الأجهزة؛ أدخل معرّف الجهاز يدوياً'}>
          {hasPermission('devices.read') ? (
            <Select
              value={deviceId}
              onChange={(event) => setDeviceId(event.target.value)}
              placeholder="اختر جهاز نقطة البيع"
              options={(devicesQuery.data ?? []).map((device) => ({
                value: device.id,
                label: `${device.name} (${device.code}) — ${device.branchName}`,
              }))}
            />
          ) : (
            <Input value={deviceId} onChange={(event) => setDeviceId(event.target.value)} dir="ltr" placeholder="معرّف الجهاز (24 خانة)" />
          )}
        </Field>
        <Field label="الصنف" required>
          {variant ? (
            <div className="pick-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'default' }}>
              <div>
                <div className="pick-card__title">{variant.productName}</div>
                <div className="pick-card__meta">
                  {[variant.colorName, variant.sizeName].filter(Boolean).join(' / ')} — <span className="ltr">{variant.sku}</span>
                </div>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setVariant(null)}>تغيير</Button>
            </div>
          ) : (
            <VariantSearch onPick={(hit) => { setVariant(hit); toast.show(`تم اختيار: ${hit.productName}`); }} />
          )}
        </Field>
        <div className="erp-grid-2">
          <Field label="الكمية" required>
            <Input type="number" min={1} step={1} value={qty} onChange={(event) => setQty(event.target.value)} />
          </Field>
          <Field label="ملاحظة">
            <Input value={note} onChange={(event) => setNote(event.target.value)} placeholder="سبب الإصدار اليدوي…" />
          </Field>
        </div>
        <p className="erp-muted" style={{ fontSize: 12.5, margin: 0 }}>
          يُخصم المخصص من المخزون المتاح للفرع فوراً ويبقى بحالة «معلّق» إلى أن يُقرّه الجهاز عند أول مزامنة.
        </p>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function RevokeGrantModal({ grant, onClose, onDone }: { grant: GrantRow; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [revokeType, setRevokeType] = useState<'cancelled' | 'lost'>('cancelled');
  const [confirmLoss, setConfirmLoss] = useState(false);
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      api.post(`/allocations/grants/${grant.id}/revoke`, {
        reason: reason.trim(),
        revokeType,
        confirmLoss: revokeType === 'lost' ? confirmLoss : false,
      }),
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="إلغاء المخصص"
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>تراجع</Button>
          <Button
            variant="danger"
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (reason.trim().length < 5) { setError('سبب الإلغاء مطلوب (5 أحرف على الأقل)'); return; }
              if (revokeType === 'lost' && !confirmLoss) { setError('يجب تأكيد إجراء الفقدان صراحةً'); return; }
              mutation.mutate();
            }}
          >
            تأكيد الإلغاء
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="detail-grid">
          <KeyValue label="الجهاز">{grant.deviceName || '—'} <span className="ltr">({grant.deviceCode || '—'})</span></KeyValue>
          <KeyValue label="الصنف"><span className="ltr">{grant.sku}</span></KeyValue>
          <KeyValue label="المتبقي القابل للإلغاء">{formatQty(grant.remainingQty)}</KeyValue>
          <KeyValue label="الحالة"><StatusBadge status={grant.status} /></KeyValue>
        </div>
        <Field label="نوع الإلغاء">
          <Select
            value={revokeType}
            onChange={(event) => setRevokeType(event.target.value as 'cancelled' | 'lost')}
            options={[
              { value: 'cancelled', label: 'إلغاء عادي (تُعاد الكمية للمتاح بالمخزون)' },
              { value: 'lost', label: 'فقدان الجهاز / شطب المخصص' },
            ]}
          />
        </Field>
        {revokeType === 'lost' ? (
          <>
            <Checkbox
              label="أؤكد أن الجهاز مفقود أو مسروق، وأتحمل مسؤولية شطب الكميات المتبقية من المخصص"
              checked={confirmLoss}
              onChange={(event) => setConfirmLoss(event.target.checked)}
            />
            <div className="form-error" style={{ background: 'var(--erp-warning-soft)', color: 'var(--erp-warning)' }}>
              عند شطب الفقدان لا يُعاد المتبقي إلى المخزون المتاح، ويُسجَّل الفرق كمصروف تسوية مخزون.
            </div>
          </>
        ) : null}
        <Field label="سبب الإلغاء" required>
          <Textarea value={reason} onChange={(event) => setReason(event.target.value)} placeholder="مثال: استبدال الجهاز / توقف الخدمة…" />
        </Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}
