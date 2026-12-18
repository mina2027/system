import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  DataTable,
  Field,
  Input,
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
import { useDebounced } from '../lib/hooks';
import { formatDateTime, formatMoney, formatNumber, fromMinor, toMinor } from '../lib/format';
import { useUi } from '../store/ui';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface AuditRow {
  id: string;
  actorId: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string;
  branchId: string;
  before: unknown;
  after: unknown;
  ip: string;
  correlationId: string;
  at: string;
}

interface JobRow {
  id: string;
  type: string;
  status: string;
  priority: number;
  attempts: number;
  maxAttempts: number;
  runAt: string;
  lockedBy: string;
  lastError: string;
  result: unknown;
  idempotencyKey: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface QueueStats {
  stats: Record<string, number> | Array<{ status: string; count: number }>;
  deadJobs: number;
  activeInProcess: number;
  instanceId: string;
  handlers: string[];
}

const JOB_STATUS_LABELS: Record<string, string> = {
  queued: 'في الانتظار',
  running: 'قيد التنفيذ',
  completed: 'مكتملة',
  failed: 'فاشلة',
  dead: 'متوقفة نهائياً',
};

export function AuditPage() {
  const hasPermission = useAuth((state) => state.hasPermission);
  const roleCodes = useAuth((state) => state.user?.roleCodes ?? []);
  const canJobs = roleCodes.includes('admin');
  const [tab, setTab] = useState('audit');

  return (
    <div className="page-stack">
      <PageHeader title="سجل التدقيق والمهام الخلفية" subtitle="تتبع كل العمليات الحساسة في النظام ومراقبة المهام الخلفية التي تعمل داخل الخادم" />
      <Tabs
        items={[
          { key: 'audit', label: 'سجل التدقيق' },
          ...(canJobs ? [{ key: 'jobs', label: 'المهام الخلفية' }] : []),
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'audit' ? <AuditTab /> : null}
      {tab === 'jobs' && canJobs ? <JobsTab /> : null}
    </div>
  );
}

function AuditTab() {
  const branchId = useUi((state) => state.branchId);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search.trim(), 350);
  const [action, setAction] = useState('');
  const [entityType, setEntityType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [detail, setDetail] = useState<AuditRow | null>(null);

  const query = useQuery({
    queryKey: ['audit', page, debouncedSearch, action, entityType, from, to, branchId],
    queryFn: () =>
      api.get<Paginated<AuditRow>>('/audit', {
        page,
        pageSize: 20,
        search: debouncedSearch || undefined,
        action: action.trim() || undefined,
        entityType: entityType.trim() || undefined,
        branchId: branchId || undefined,
        from: from ? `${from}T00:00:00.000Z` : undefined,
        to: to ? `${to}T23:59:59.999Z` : undefined,
      }),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <SearchField value={search} onChange={(value) => { setSearch(value); setPage(1); }} placeholder="بحث بالإجراء أو الكيان أو المستخدم…" />
          <Input value={action} onChange={(event) => { setAction(event.target.value); setPage(1); }} placeholder="الإجراء (مثال: invoice.create)" dir="ltr" style={{ width: 200 }} />
          <Input value={entityType} onChange={(event) => { setEntityType(event.target.value); setPage(1); }} placeholder="نوع الكيان (مثال: Invoice)" dir="ltr" style={{ width: 170 }} />
          <Input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} aria-label="من تاريخ" style={{ width: 145 }} />
          <Input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} aria-label="إلى تاريخ" style={{ width: 145 }} />
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<AuditRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetail(row)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد سجلات مطابقة</div>}
            columns={[
              { key: 'at', header: 'الوقت', render: (row) => formatDateTime(row.at) },
              { key: 'actorName', header: 'المستخدم', render: (row) => row.actorName || '—' },
              { key: 'action', header: 'الإجراء', render: (row) => <span className="ltr" style={{ fontWeight: 700, fontSize: 12.5 }}>{row.action}</span> },
              { key: 'entityType', header: 'الكيان', render: (row) => <span className="ltr">{row.entityType}</span> },
              { key: 'entityId', header: 'المعرّف', render: (row) => <span className="ltr" style={{ fontSize: 12 }}>{row.entityId ? row.entityId.slice(-10) : '—'}</span> },
              { key: 'ip', header: 'عنوان IP', render: (row) => <span className="ltr" style={{ fontSize: 12 }}>{row.ip || '—'}</span> },
              { key: 'correlationId', header: 'معرّف التتبع', render: (row) => <span className="ltr" style={{ fontSize: 12 }}>{row.correlationId || '—'}</span> },
            ]}
          />
          <Pagination page={page} pageSize={20} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {detail ? (
        <Modal open onClose={() => setDetail(null)} title="تفاصيل سجل التدقيق" size="lg" footer={<Button variant="secondary" onClick={() => setDetail(null)}>إغلاق</Button>}>
          <div className="page-stack">
            <div className="detail-grid">
              <div><span className="erp-field__label">المستخدم</span><div>{detail.actorName || '—'}</div></div>
              <div><span className="erp-field__label">الإجراء</span><div className="ltr">{detail.action}</div></div>
              <div><span className="erp-field__label">الكيان</span><div className="ltr">{detail.entityType}</div></div>
              <div><span className="erp-field__label">معرّف الكيان</span><div className="ltr" style={{ fontSize: 12 }}>{detail.entityId || '—'}</div></div>
              <div><span className="erp-field__label">الوقت</span><div>{formatDateTime(detail.at)}</div></div>
              <div><span className="erp-field__label">عنوان IP</span><div className="ltr">{detail.ip || '—'}</div></div>
              <div><span className="erp-field__label">معرّف التتبع</span><div className="ltr" style={{ fontSize: 12 }}>{detail.correlationId || '—'}</div></div>
              <div><span className="erp-field__label">الفرع</span><div className="ltr" style={{ fontSize: 12 }}>{detail.branchId || '—'}</div></div>
            </div>
            <div className="erp-grid-2">
              <div>
                <div className="erp-field__label" style={{ marginBottom: 6 }}>القيمة قبل</div>
                <pre className="json-view">{JSON.stringify(detail.before ?? null, null, 2)}</pre>
              </div>
              <div>
                <div className="erp-field__label" style={{ marginBottom: 6 }}>القيمة بعد</div>
                <pre className="json-view">{JSON.stringify(detail.after ?? null, null, 2)}</pre>
              </div>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function JobsTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [detail, setDetail] = useState<JobRow | null>(null);

  const statsQuery = useQuery({
    queryKey: ['jobs-stats'],
    queryFn: () => api.get<QueueStats>('/jobs/stats'),
    refetchInterval: 15_000,
  });
  const query = useQuery({
    queryKey: ['jobs', page, status, type],
    queryFn: () => api.get<Paginated<JobRow>>('/jobs', { page, pageSize: 20, status: status || undefined, type: type || undefined }),
    refetchInterval: 15_000,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['jobs'] });
    void queryClient.invalidateQueries({ queryKey: ['jobs-stats'] });
  };

  const run = useMutation({
    mutationFn: (id: string) => api.post(`/jobs/${id}/run`),
    onSuccess: () => { toast.success('تم تشغيل المهمة'); invalidate(); },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const retry = useMutation({
    mutationFn: (id: string) => api.post(`/jobs/${id}/retry`, { resetAttempts: true }),
    onSuccess: () => { toast.success('تمت إعادة جدولة المهمة'); invalidate(); },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const stats = statsQuery.data;
  const statEntries: Array<{ status: string; count: number }> = !stats
    ? []
    : Array.isArray(stats.stats)
      ? stats.stats
      : Object.entries(stats.stats).map(([key, count]) => ({ status: key, count }));
  const countOf = (key: string) => statEntries.find((item) => item.status === key)?.count ?? 0;

  return (
    <div className="page-stack">
      <div className="erp-grid-4">
        <StatCard label="مهام في الانتظار" value={formatNumber(countOf('queued'))} tone={countOf('queued') > 0 ? 'warning' : 'default'} />
        <StatCard label="قيد التنفيذ الآن" value={formatNumber(stats?.activeInProcess ?? countOf('running'))} />
        <StatCard label="مهام فاشلة/متوقفة" value={formatNumber((stats?.deadJobs ?? countOf('dead')) + countOf('failed'))} tone={(stats?.deadJobs ?? 0) > 0 ? 'danger' : 'default'} />
        <StatCard label="مكتملة" value={formatNumber(countOf('completed'))} tone="success" />
      </div>
      {stats ? (
        <Card>
          <div className="erp-muted" style={{ fontSize: 12.5 }}>
            معرّف نسخة الخادم: <span className="ltr">{stats.instanceId}</span>
            {' · '}أنواع المهام المسجلة ({stats.handlers.length}): <span className="ltr">{stats.handlers.join(' · ')}</span>
          </div>
        </Card>
      ) : null}
      <Card>
        <div className="toolbar">
          <Select
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
            placeholder="كل الحالات"
            options={Object.entries(JOB_STATUS_LABELS).map(([value, label]) => ({ value, label }))}
          />
          <Input value={type} onChange={(event) => { setType(event.target.value); setPage(1); }} placeholder="نوع المهمة (مثال: file.finalize)" dir="ltr" style={{ width: 240 }} />
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<JobRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetail(row)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد مهام مطابقة</div>}
            columns={[
              { key: 'type', header: 'النوع', render: (row) => <span className="ltr" style={{ fontSize: 12.5, fontWeight: 700 }}>{row.type}</span> },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} label={JOB_STATUS_LABELS[row.status] ?? row.status} /> },
              { key: 'attempts', header: 'المحاولات', align: 'end', render: (row) => <span className="num">{row.attempts} / {row.maxAttempts}</span> },
              { key: 'runAt', header: 'موعد التشغيل', render: (row) => formatDateTime(row.runAt) },
              { key: 'completedAt', header: 'الاكتمال', render: (row) => (row.completedAt ? formatDateTime(row.completedAt) : '—') },
              { key: 'lastError', header: 'آخر خطأ', render: (row) => (row.lastError ? <span style={{ color: 'var(--erp-danger)', fontSize: 12 }}>{row.lastError.slice(0, 60)}</span> : '—') },
              {
                key: 'actions',
                header: 'إجراءات',
                render: (row) => (
                  <div className="inline-actions" onClick={(event) => event.stopPropagation()}>
                    {['queued', 'failed', 'dead'].includes(row.status) ? (
                      <>
                        <Button size="sm" variant="secondary" loading={run.isPending} onClick={() => run.mutate(row.id)}>تشغيل الآن</Button>
                        {row.status === 'dead' ? <Button size="sm" variant="ghost" loading={retry.isPending} onClick={() => retry.mutate(row.id)}>إعادة جدولة</Button> : null}
                      </>
                    ) : null}
                  </div>
                ),
              },
            ]}
          />
          <Pagination page={page} pageSize={20} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {detail ? (
        <Modal open onClose={() => setDetail(null)} title={`المهمة: ${detail.type}`} size="lg" footer={<Button variant="secondary" onClick={() => setDetail(null)}>إغلاق</Button>}>
          <div className="page-stack">
            <div className="detail-grid">
              <div><span className="erp-field__label">الحالة</span><div><StatusBadge status={detail.status} label={JOB_STATUS_LABELS[detail.status] ?? detail.status} /></div></div>
              <div><span className="erp-field__label">المحاولات</span><div>{detail.attempts} / {detail.maxAttempts}</div></div>
              <div><span className="erp-field__label">الأولوية</span><div>{detail.priority}</div></div>
              <div><span className="erp-field__label">موعد التشغيل</span><div>{formatDateTime(detail.runAt)}</div></div>
              <div><span className="erp-field__label">أنشئت</span><div>{formatDateTime(detail.createdAt)}</div></div>
              <div><span className="erp-field__label">آخر تحديث</span><div>{formatDateTime(detail.updatedAt)}</div></div>
              <div><span className="erp-field__label">التنفيذ على</span><div className="ltr" style={{ fontSize: 12 }}>{detail.lockedBy || '—'}</div></div>
              <div><span className="erp-field__label">مفتاح عدم التكرار</span><div className="ltr" style={{ fontSize: 12 }}>{detail.idempotencyKey || '—'}</div></div>
            </div>
            {detail.lastError ? <div className="form-error">{detail.lastError}</div> : null}
            <div>
              <div className="erp-field__label" style={{ marginBottom: 6 }}>نتيجة التنفيذ</div>
              <pre className="json-view">{JSON.stringify(detail.result ?? null, null, 2)}</pre>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

void Badge; void Checkbox; void Textarea; void useEffect; void useState; void useUi; void formatMoney; void fromMinor; void toMinor;
