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
import { formatDateTime, formatNumber, statusLabel } from '../lib/format';
import { useBranchOptions } from '../lib/branches';
import { branchQuery, useUi } from '../store/ui';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface DeviceRow {
  id: string;
  code: string;
  name: string;
  branchId: string;
  branchName: string;
  status: string;
  registrationSeq: number;
  deviceInfo: Record<string, unknown> | null;
  notes: string;
  enrolledAt: string | null;
  lastSeenAt: string | null;
  lastSyncAt: string | null;
  lastSyncSeq: number;
  appVersion: string;
  catalogVersion: number;
  pendingOutbox: number;
  hasPendingEnrollmentCode: boolean;
  enrollmentCodeExpiresAt: string | null;
  revokedAt: string | null;
  revokeReason: string;
  createdAt: string;
  pendingAllocations: number;
  conflicts: number;
  activeAllocationQty: number;
}

interface ConflictRow {
  id: string;
  deviceId: string;
  branchId: string;
  seq: number;
  opId: string;
  type: string;
  conflictCode: string;
  message: string;
  payload: unknown;
  occurredAt: string;
  status: string;
  resolution: string;
  note: string;
  resolvedByName: string;
  resolvedAt: string | null;
  createdAt: string;
  deviceCode: string;
  deviceName: string;
}

interface SyncEventRow {
  id: string;
  deviceId: string;
  seq: number;
  opId: string;
  type: string;
  status: string;
  conflictCode: string;
  message: string;
  serverId: string;
  serverReference: string;
  timestampAdjusted: boolean;
  occurredAt: string;
  receivedAt: string;
}

interface SyncOverview {
  openConflicts: number;
  conflictsToday: number;
  eventsByStatus: Record<string, number>;
  devicesByStatus: Record<string, number>;
  pendingAllocationGrants: number;
}

const EVENT_LABELS: Record<string, string> = {
  'sale.created': 'بيع',
  'return.created': 'مرتجع',
  'shift.opened': 'فتح وردية',
  'shift.closed': 'إغلاق وردية',
  'cash.movement': 'حركة نقدية',
  'customer.created': 'عميل جديد',
  'loyalty.accrual': 'استحقاق نقاط',
  heartbeat: 'نبضة جهاز',
};

const EVENT_STATUS_LABELS: Record<string, string> = {
  processed: 'تمت المعالجة',
  duplicate: 'مكرر',
  conflict: 'تعارض',
  failed: 'فشل',
};

export function DevicesPage() {
  const [tab, setTab] = useState('devices');
  return (
    <div className="page-stack">
      <PageHeader
        title="الأجهزة والمزامنة"
        subtitle="تسجيل أجهزة نقاط البيع، رموز التسجيل، مراقبة المزامنة ومعالجة التعارضات"
      />
      <Tabs
        items={[
          { key: 'devices', label: 'الأجهزة' },
          { key: 'conflicts', label: 'التعارضات' },
          { key: 'events', label: 'أحداث المزامنة' },
          { key: 'overview', label: 'نظرة عامة' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'devices' ? <DevicesTab /> : null}
      {tab === 'conflicts' ? <ConflictsTab /> : null}
      {tab === 'events' ? <EventsTab /> : null}
      {tab === 'overview' ? <OverviewTab /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// الأجهزة
// ---------------------------------------------------------------------------

function DevicesTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const branchId = useUi((state) => state.branchId);
  const canWrite = hasPermission('devices.write');
  const canRevoke = hasPermission('devices.revoke');
  const [createOpen, setCreateOpen] = useState(false);
  const [codeModal, setCodeModal] = useState<{ code: string; expiresAt?: string | null; deviceName: string } | null>(null);
  const [editDevice, setEditDevice] = useState<DeviceRow | null>(null);
  const [revokeDevice, setRevokeDevice] = useState<DeviceRow | null>(null);
  const [detail, setDetail] = useState<DeviceRow | null>(null);

  const query = useQuery({
    queryKey: ['devices', branchId],
    queryFn: () => api.get<DeviceRow[]>('/devices', branchQuery()),
  });

  const regenerate = useMutation({
    mutationFn: (deviceId: string) => api.post<{ enrollmentCode: string; expiresAt: string }>(`/devices/${deviceId}/enrollment-code`),
    onSuccess: (data, deviceId) => {
      const device = (query.data ?? []).find((item) => item.id === deviceId);
      setCodeModal({ code: data.enrollmentCode, expiresAt: data.expiresAt, deviceName: device?.name ?? '' });
      void queryClient.invalidateQueries({ queryKey: ['devices'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const suspend = useMutation({
    mutationFn: ({ id, suspended }: { id: string; suspended: boolean }) =>
      api.post(`/devices/${id}/suspend`, { suspended, reason: suspended ? 'تعليق مؤقت من لوحة الإدارة' : undefined }),
    onSuccess: (_data, vars) => {
      toast.success(vars.suspended ? 'تم تعليق الجهاز' : 'تم استئناف الجهاز');
      void queryClient.invalidateQueries({ queryKey: ['devices'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const rows = query.data ?? [];

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <span className="erp-muted" style={{ fontSize: 13 }}>إجمالي الأجهزة: {formatNumber(rows.length)}</span>
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setCreateOpen(true)}>تسجيل جهاز جديد</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<DeviceRow>
            rows={rows}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetail(row)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد أجهزة مسجلة بعد</div>}
            columns={[
              { key: 'code', header: 'الكود', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.code}</span> },
              { key: 'name', header: 'الاسم', render: (row) => row.name },
              { key: 'branchName', header: 'الفرع', render: (row) => row.branchName || '—' },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
              { key: 'activeAllocationQty', header: 'مخصصات متاحة', align: 'end', render: (row) => <span className="num">{formatNumber(row.activeAllocationQty)}</span> },
              { key: 'pendingAllocations', header: 'مخصصات معلّقة', align: 'end', render: (row) => <span className="num" style={{ color: row.pendingAllocations > 0 ? 'var(--erp-warning)' : undefined }}>{formatNumber(row.pendingAllocations)}</span> },
              { key: 'pendingOutbox', header: 'عمليات معلّقة', align: 'end', render: (row) => <span className="num">{formatNumber(row.pendingOutbox)}</span> },
              { key: 'conflicts', header: 'تعارضات', align: 'end', render: (row) => row.conflicts > 0 ? <Badge tone="danger">{formatNumber(row.conflicts)}</Badge> : <span className="num">0</span> },
              { key: 'lastSeenAt', header: 'آخر اتصال', render: (row) => (row.lastSeenAt ? formatDateTime(row.lastSeenAt) : '—') },
              {
                key: 'actions',
                header: 'إجراءات',
                render: (row) => (
                  <div className="inline-actions" onClick={(event) => event.stopPropagation()}>
                    {canWrite && row.status === 'pending' ? (
                      <Button size="sm" variant="secondary" loading={regenerate.isPending} onClick={() => regenerate.mutate(row.id)}>رمز التسجيل</Button>
                    ) : null}
                    {canWrite && (row.status === 'active' || row.status === 'suspended') ? (
                      <Button size="sm" variant="secondary" loading={suspend.isPending} onClick={() => suspend.mutate({ id: row.id, suspended: row.status === 'active' })}>
                        {row.status === 'active' ? 'تعليق' : 'استئناف'}
                      </Button>
                    ) : null}
                    {canWrite ? <Button size="sm" variant="ghost" onClick={() => setEditDevice(row)}>تعديل</Button> : null}
                    {canRevoke && row.status !== 'revoked' ? <Button size="sm" variant="danger" onClick={() => setRevokeDevice(row)}>إلغاء</Button> : null}
                  </div>
                ),
              },
            ]}
          />
        </AsyncBlock>
      </Card>

      {createOpen ? (
        <CreateDeviceModal
          onClose={() => setCreateOpen(false)}
          onCreated={(device, enrollmentCode) => {
            setCreateOpen(false);
            setCodeModal({ code: enrollmentCode, expiresAt: device.enrollmentCodeExpiresAt, deviceName: device.name });
            void queryClient.invalidateQueries({ queryKey: ['devices'] });
          }}
        />
      ) : null}

      {codeModal ? (
        <Modal
          open
          onClose={() => setCodeModal(null)}
          title="رمز تسجيل الجهاز"
          size="md"
          footer={<Button onClick={() => setCodeModal(null)}>تم</Button>}
        >
          <div className="page-stack" style={{ textAlign: 'center' }}>
            <p style={{ margin: 0 }}>
              أدخل هذا الرمز في تطبيق نقطة البيع على جهاز «{codeModal.deviceName}» لإتمام التسجيل. الرمز يُعرض مرة واحدة فقط ولا يمكن استرجاعه لاحقاً.
            </p>
            <div
              className="ltr"
              style={{
                fontSize: 30,
                fontWeight: 800,
                letterSpacing: 2,
                padding: '16px 12px',
                borderRadius: 12,
                background: 'var(--erp-surface-2)',
                border: '1px dashed var(--erp-primary)',
              }}
            >
              {codeModal.code}
            </div>
            {codeModal.expiresAt ? <div className="erp-muted" style={{ fontSize: 12.5 }}>صالح حتى: {formatDateTime(codeModal.expiresAt)}</div> : null}
            <Button
              variant="secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(codeModal.code).then(
                  () => toast.success('تم نسخ الرمز'),
                  () => toast.error('تعذر النسخ التلقائي'),
                );
              }}
            >
              نسخ الرمز
            </Button>
          </div>
        </Modal>
      ) : null}

      {detail ? (
        <Modal open onClose={() => setDetail(null)} title={`الجهاز: ${detail.name}`} size="lg" footer={<Button variant="secondary" onClick={() => setDetail(null)}>إغلاق</Button>}>
          <div className="detail-grid">
            <KeyValue label="الكود"><span className="ltr">{detail.code}</span></KeyValue>
            <KeyValue label="الفرع">{detail.branchName || '—'}</KeyValue>
            <KeyValue label="الحالة"><StatusBadge status={detail.status} /></KeyValue>
            <KeyValue label="تسلسل التسجيل">{formatNumber(detail.registrationSeq)}</KeyValue>
            <KeyValue label="المخصصات المتاحة">{formatNumber(detail.activeAllocationQty)}</KeyValue>
            <KeyValue label="مخصصات معلّقة">{formatNumber(detail.pendingAllocations)}</KeyValue>
            <KeyValue label="آخر مزامنة">{detail.lastSyncAt ? formatDateTime(detail.lastSyncAt) : '—'}</KeyValue>
            <KeyValue label="آخر تسلسل مزامنة">{formatNumber(detail.lastSyncSeq)}</KeyValue>
            <KeyValue label="إصدار التطبيق"><span className="ltr">{detail.appVersion || '—'}</span></KeyValue>
            <KeyValue label="إصدار الكتالوج">{formatNumber(detail.catalogVersion)}</KeyValue>
            <KeyValue label="عمليات معلّقة">{formatNumber(detail.pendingOutbox)}</KeyValue>
            <KeyValue label="تاريخ التسجيل">{detail.enrolledAt ? formatDateTime(detail.enrolledAt) : '—'}</KeyValue>
            {detail.revokedAt ? <KeyValue label="تاريخ الإلغاء">{formatDateTime(detail.revokedAt)}</KeyValue> : null}
            {detail.revokeReason ? <KeyValue label="سبب الإلغاء">{detail.revokeReason}</KeyValue> : null}
            {detail.notes ? <KeyValue label="ملاحظات">{detail.notes}</KeyValue> : null}
          </div>
          {detail.deviceInfo ? (
            <div style={{ marginTop: 12 }}>
              <div className="erp-field__label" style={{ marginBottom: 6 }}>بيانات الجهاز المرسلة عند التسجيل</div>
              <pre className="json-view">{JSON.stringify(detail.deviceInfo, null, 2)}</pre>
            </div>
          ) : null}
        </Modal>
      ) : null}

      {editDevice ? (
        <EditDeviceModal
          device={editDevice}
          onClose={() => setEditDevice(null)}
          onSaved={() => {
            setEditDevice(null);
            void queryClient.invalidateQueries({ queryKey: ['devices'] });
            toast.success('تم تحديث بيانات الجهاز');
          }}
        />
      ) : null}

      {revokeDevice ? (
        <RevokeDeviceModal
          device={revokeDevice}
          onClose={() => setRevokeDevice(null)}
          onDone={() => {
            setRevokeDevice(null);
            void queryClient.invalidateQueries({ queryKey: ['devices'] });
            toast.success('تم إلغاء تفويض الجهاز. مخصصاته لم تُسترجع تلقائياً ويمكن مراجعتها في شاشة المخصصات.');
          }}
        />
      ) : null}
    </div>
  );
}

function CreateDeviceModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (device: DeviceRow, code: string) => void;
}) {
  const branchOptions = useBranchOptions();
  const defaultBranch = useUi((state) => state.branchId);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [branchId, setBranchId] = useState(defaultBranch || '');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!branchId && branchOptions.length === 1) setBranchId(branchOptions[0].value);
  }, [branchId, branchOptions]);

  const mutation = useMutation({
    mutationFn: () =>
      api.post<DeviceRow & { enrollmentCode: string }>('/devices', {
        code: code.trim(),
        name: name.trim(),
        branchId,
        notes: notes.trim() || undefined,
      }),
    onSuccess: (data) => onCreated(data, data.enrollmentCode),
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="تسجيل جهاز نقطة بيع جديد"
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!/^[A-Za-z0-9_-]{2,40}$/.test(code.trim())) { setError('رمز الجهاز يقبل الحروف الإنجليزية والأرقام والشرطة فقط (حرفان على الأقل)'); return; }
              if (name.trim().length < 2) { setError('اسم الجهاز مطلوب'); return; }
              if (!branchId) { setError('اختر الفرع'); return; }
              mutation.mutate();
            }}
          >
            تسجيل الجهاز وتوليد الرمز
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-2">
          <Field label="رمز الجهاز" required hint="حروف إنجليزية وأرقام و _ فقط، مثل POS-01">
            <Input value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} dir="ltr" placeholder="POS-01" />
          </Field>
          <Field label="اسم الجهاز" required>
            <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="مثال: كاشير الفرع الرئيسي 1" />
          </Field>
        </div>
        <Field label="الفرع" required>
          <Select value={branchId} onChange={(event) => setBranchId(event.target.value)} options={branchOptions} placeholder="اختر الفرع" />
        </Field>
        <Field label="ملاحظات">
          <Textarea value={notes} onChange={(event) => setNotes(event.target.value)} />
        </Field>
        <p className="erp-muted" style={{ margin: 0, fontSize: 12.5 }}>
          سيحصل الجهاز عند أول تسجيل ناجح على مخصصات لكل المخزون المتاح في فرعه، وتُوزَّع الكميات الجديدة لاحقاً بالتساوي على الأجهزة المسجلة.
        </p>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function EditDeviceModal({ device, onClose, onSaved }: { device: DeviceRow; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(device.name);
  const [notes, setNotes] = useState(device.notes);
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: () => api.patch(`/devices/${device.id}`, { name: name.trim(), notes }),
    onSuccess: onSaved,
    onError: (err) => setError(errorMessage(err)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={`تعديل الجهاز: ${device.code}`}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (name.trim().length < 2) { setError('اسم الجهاز مطلوب'); return; }
              mutation.mutate();
            }}
          >
            حفظ
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <Field label="اسم الجهاز" required><Input value={name} onChange={(event) => setName(event.target.value)} /></Field>
        <Field label="ملاحظات"><Textarea value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function RevokeDeviceModal({ device, onClose, onDone }: { device: DeviceRow; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: () => api.post(`/devices/${device.id}/revoke`, { reason: reason.trim() }),
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={`إلغاء تفويض الجهاز ${device.code}`}
      size="md"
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
            تأكيد إلغاء التفويض
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <p style={{ margin: 0 }}>
          سيتوقف الجهاز عن المزامنة فوراً وتُلغى مفاتيحه. لن يمكنه البيع بعد إلغاء التفويض، ولن تُسترجع مخصصاته المتبقية تلقائياً وفق سياسة المخصصات؛ يمكنك مراجعتها وإلغاؤها يدوياً من شاشة المخصصات.
        </p>
        <Field label="سبب الإلغاء" required>
          <Textarea value={reason} onChange={(event) => setReason(event.target.value)} placeholder="مثال: استبدال الجهاز / خارج الخدمة" />
        </Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// التعارضات
// ---------------------------------------------------------------------------

function ConflictsTab() {
  const branchId = useUi((state) => state.branchId);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [selected, setSelected] = useState<ConflictRow | null>(null);
  const toast = useToast();
  const queryClient = useQueryClient();

  const devicesQuery = useQuery({
    queryKey: ['devices'],
    queryFn: () => api.get<DeviceRow[]>('/devices'),
    staleTime: 60_000,
  });

  const query = useQuery({
    queryKey: ['sync-conflicts', page, status, deviceId, branchId],
    queryFn: () =>
      api.get<Paginated<ConflictRow>>('/sync/conflicts', {
        ...branchQuery({ page, pageSize: 15, status: status || undefined, deviceId: deviceId || undefined }),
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
              { value: 'open', label: 'مفتوحة' },
              { value: 'resolved', label: 'معالجة' },
            ]}
          />
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<ConflictRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setSelected(row)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد تعارضات مزامنة</div>}
            columns={[
              { key: 'createdAt', header: 'وقت الاكتشاف', render: (row) => formatDateTime(row.createdAt) },
              { key: 'device', header: 'الجهاز', render: (row) => <span><span className="ltr" style={{ fontWeight: 700 }}>{row.deviceCode}</span> {row.deviceName}</span> },
              { key: 'seq', header: 'التسلسل', align: 'end', render: (row) => <span className="num">{formatNumber(row.seq)}</span> },
              { key: 'type', header: 'نوع العملية', render: (row) => EVENT_LABELS[row.type] ?? row.type },
              { key: 'conflictCode', header: 'رمز التعارض', render: (row) => <span className="ltr" style={{ fontSize: 12 }}>{row.conflictCode}</span> },
              { key: 'message', header: 'الوصف', render: (row) => <span style={{ fontSize: 12.5 }}>{row.message}</span> },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {selected ? (
        <ConflictResolveModal
          conflict={selected}
          onClose={() => setSelected(null)}
          onResolved={() => {
            setSelected(null);
            void queryClient.invalidateQueries({ queryKey: ['sync-conflicts'] });
            void queryClient.invalidateQueries({ queryKey: ['sync-overview'] });
            void queryClient.invalidateQueries({ queryKey: ['devices'] });
            toast.success('تمت معالجة التعارض');
          }}
        />
      ) : null}
    </div>
  );
}

function ConflictResolveModal({
  conflict,
  onClose,
  onResolved,
}: {
  conflict: ConflictRow;
  onClose: () => void;
  onResolved: () => void;
}) {
  const hasPermission = useAuth((state) => state.hasPermission);
  const canResolve = hasPermission('sync.manage');
  const toast = useToast();
  const [resolution, setResolution] = useState<'retry' | 'cancel'>('retry');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const isGap = conflict.conflictCode === 'SYNC_SEQUENCE_GAP';
  const isOpen = conflict.status === 'open';

  useEffect(() => {
    if (isGap) setResolution('cancel');
  }, [isGap]);

  const mutation = useMutation({
    mutationFn: () =>
      api.post<{ conflict: ConflictRow; retryResult: unknown }>(`/sync/conflicts/${conflict.id}/resolve`, {
        resolution: isGap ? 'cancel' : resolution,
        note: note.trim(),
      }),
    onSuccess: (data) => {
      const retryResult = data.retryResult as { status?: string; message?: string } | null;
      if (resolution === 'retry' && retryResult?.status && retryResult.status !== 'processed') {
        toast.show(`أُعيدت المحاولة: ${retryResult.message ?? retryResult.status}`, 'info');
      }
      onResolved();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={`تعارض مزامنة: ${conflict.conflictCode}`}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إغلاق</Button>
          {canResolve && isOpen ? (
            <Button
              variant={resolution === 'retry' ? 'primary' : 'danger'}
              loading={mutation.isPending}
              onClick={() => {
                setError('');
                if (note.trim().length < 3) { setError('ملاحظة القرار مطلوبة (3 أحرف على الأقل)'); return; }
                if (isGap) { setError('تعارض فجوة التسلسل لا يمكن إعادة محاولته؛ اختر الإلغاء.'); return; }
                mutation.mutate();
              }}
            >
              {resolution === 'retry' ? 'إعادة المحاولة' : 'إلغاء العملية'}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="page-stack">
        <div className="detail-grid">
          <KeyValue label="الجهاز">{conflict.deviceName} <span className="ltr">({conflict.deviceCode})</span></KeyValue>
          <KeyValue label="الحالة"><StatusBadge status={conflict.status} /></KeyValue>
          <KeyValue label="التسلسل">{formatNumber(conflict.seq)}</KeyValue>
          <KeyValue label="نوع العملية">{EVENT_LABELS[conflict.type] ?? conflict.type}</KeyValue>
          <KeyValue label="وقت العملية">{formatDateTime(conflict.occurredAt)}</KeyValue>
          <KeyValue label="وقت الاكتشاف">{formatDateTime(conflict.createdAt)}</KeyValue>
          <KeyValue label="معرّف العملية"><span className="ltr" style={{ fontSize: 12 }}>{conflict.opId}</span></KeyValue>
          {conflict.resolvedByName ? <KeyValue label="عالجه">{conflict.resolvedByName} — {conflict.resolvedAt ? formatDateTime(conflict.resolvedAt) : ''}</KeyValue> : null}
          {conflict.resolution ? <KeyValue label="القرار">{conflict.resolution === 'retry' ? 'إعادة محاولة' : 'إلغاء'}</KeyValue> : null}
          {conflict.note ? <KeyValue label="ملاحظة القرار">{conflict.note}</KeyValue> : null}
        </div>
        <div className="form-error">{conflict.message}</div>
        <div>
          <div className="erp-field__label" style={{ marginBottom: 6 }}>بيانات العملية كما وردت من الجهاز</div>
          <pre className="json-view">{JSON.stringify(conflict.payload, null, 2)}</pre>
        </div>
        {isOpen && canResolve ? (
          <Card title="قرار المعالجة">
            <div className="page-stack" style={{ gap: 10 }}>
              {isGap ? (
                <div className="form-error" style={{ background: 'var(--erp-warning-soft)', color: 'var(--erp-warning)' }}>
                  هذه فجوة في تسلسل عمليات الجهاز: يجب إلغاء العملية حتى يواصل الجهاز إرسال العمليات التالية بالتسلسل الصحيح. لا يمكن إعادة المحاولة تلقائياً.
                </div>
              ) : (
                <Field label="القرار">
                  <Select
                    value={resolution}
                    onChange={(event) => setResolution(event.target.value as 'retry' | 'cancel')}
                    options={[
                      { value: 'retry', label: 'إعادة المحاولة على الخادم (إن كان سبب التعارض قابلاً للمعالجة)' },
                      { value: 'cancel', label: 'إلغاء العملية نهائياً على الجهاز' },
                    ]}
                  />
                </Field>
              )}
              <Field label="ملاحظة القرار" required>
                <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="اذكر سبب القرار…" />
              </Field>
              {error ? <div className="form-error">{error}</div> : null}
            </div>
          </Card>
        ) : !isOpen ? (
          <div className="form-success">تمت معالجة هذا التعارض.</div>
        ) : (
          <div className="erp-muted">معالجة التعارضات تتطلب صلاحية إدارة المزامنة.</div>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// أحداث المزامنة
// ---------------------------------------------------------------------------

function EventsTab() {
  const [page, setPage] = useState(1);
  const [deviceId, setDeviceId] = useState('');
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');

  const devicesQuery = useQuery({
    queryKey: ['devices'],
    queryFn: () => api.get<DeviceRow[]>('/devices'),
    staleTime: 60_000,
  });

  const query = useQuery({
    queryKey: ['sync-events', page, deviceId, status, type],
    queryFn: () =>
      api.get<Paginated<SyncEventRow>>('/sync/events', {
        page,
        pageSize: 20,
        deviceId: deviceId || undefined,
        status: status || undefined,
        type: type || undefined,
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
            options={Object.entries(EVENT_STATUS_LABELS).map(([value, label]) => ({ value, label }))}
          />
          <Select
            value={type}
            onChange={(event) => { setType(event.target.value); setPage(1); }}
            placeholder="كل الأنواع"
            options={Object.entries(EVENT_LABELS).map(([value, label]) => ({ value, label }))}
          />
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<SyncEventRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد أحداث مزامنة</div>}
            columns={[
              { key: 'receivedAt', header: 'وقت الاستلام', render: (row) => formatDateTime(row.receivedAt) },
              { key: 'seq', header: 'التسلسل', align: 'end', render: (row) => <span className="num">{formatNumber(row.seq)}</span> },
              { key: 'type', header: 'النوع', render: (row) => EVENT_LABELS[row.type] ?? row.type },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} label={EVENT_STATUS_LABELS[row.status] ?? statusLabel(row.status)} /> },
              { key: 'serverReference', header: 'المرجع على الخادم', render: (row) => <span className="ltr">{row.serverReference || '—'}</span> },
              { key: 'conflictCode', header: 'رمز التعارض', render: (row) => (row.conflictCode ? <span className="ltr" style={{ fontSize: 12 }}>{row.conflictCode}</span> : '—') },
              { key: 'message', header: 'ملاحظة', render: (row) => row.message || '—' },
              { key: 'occurredAt', header: 'وقت الجهاز', render: (row) => <span>{formatDateTime(row.occurredAt)}{row.timestampAdjusted ? ' ⏱' : ''}</span> },
            ]}
          />
          <Pagination page={page} pageSize={20} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// نظرة عامة
// ---------------------------------------------------------------------------

function OverviewTab() {
  const branchId = useUi((state) => state.branchId);
  const query = useQuery({
    queryKey: ['sync-overview', branchId],
    queryFn: () => api.get<SyncOverview>('/sync/overview'),
    refetchInterval: 30_000,
  });
  const data = query.data;
  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      {data ? (
        <div className="page-stack">
          <div className="erp-grid-3">
            <StatCard label="تعارضات مفتوحة" value={formatNumber(data.openConflicts)} tone={data.openConflicts > 0 ? 'danger' : 'success'} />
            <StatCard label="تعارضات آخر 24 ساعة" value={formatNumber(data.conflictsToday)} tone={data.conflictsToday > 0 ? 'warning' : 'default'} />
            <StatCard label="مخصصات معلّقة بانتظار الإقرار" value={formatNumber(data.pendingAllocationGrants)} tone={data.pendingAllocationGrants > 0 ? 'warning' : 'default'} />
          </div>
          <div className="erp-grid-2">
            <Card title="الأجهزة حسب الحالة">
              <DataTable<{ key: string; count: number }>
                rows={Object.entries(data.devicesByStatus).map(([key, count]) => ({ key, count }))}
                rowKey={(row) => row.key}
                dense
                empty={<div style={{ padding: 14, textAlign: 'center' }}>لا توجد أجهزة</div>}
                columns={[
                  { key: 'key', header: 'الحالة', render: (row) => <StatusBadge status={row.key} /> },
                  { key: 'count', header: 'العدد', align: 'end', render: (row) => <span className="num">{formatNumber(row.count)}</span> },
                ]}
              />
            </Card>
            <Card title="أحداث المزامنة حسب الحالة">
              <DataTable<{ key: string; count: number }>
                rows={Object.entries(data.eventsByStatus).map(([key, count]) => ({ key, count }))}
                rowKey={(row) => row.key}
                dense
                empty={<div style={{ padding: 14, textAlign: 'center' }}>لا توجد أحداث</div>}
                columns={[
                  { key: 'key', header: 'الحالة', render: (row) => <StatusBadge status={row.key} label={EVENT_STATUS_LABELS[row.key] ?? row.key} /> },
                  { key: 'count', header: 'العدد', align: 'end', render: (row) => <span className="num">{formatNumber(row.count)}</span> },
                ]}
              />
            </Card>
          </div>
        </div>
      ) : null}
    </AsyncBlock>
  );
}
