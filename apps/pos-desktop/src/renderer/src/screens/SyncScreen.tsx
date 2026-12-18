import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card, DataTable, useToast, type DataTableColumn } from '@erp/ui';
import type {
  ConflictView,
  OutboxEventView,
  PosConfig,
  SyncRunResult,
  SyncStatusView,
} from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { dateTime, formatDuration } from '../lib/format';
import { eventTypeLabel, syncStatusLabel, syncStatusTone } from '../lib/labels';

export function SyncScreen({
  config,
  dataVersion,
  onChanged,
}: {
  config: PosConfig;
  dataVersion: number;
  onChanged: () => void;
}) {
  const toast = useToast();

  const [status, setStatus] = useState<SyncStatusView | null>(null);
  const [outbox, setOutbox] = useState<OutboxEventView[]>([]);
  const [conflicts, setConflicts] = useState<ConflictView[]>([]);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [lastRun, setLastRun] = useState<{ at: string; durationMs: number; result: SyncRunResult } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [st, events, conflictRows] = await Promise.all([
        call<SyncStatusView>('sync.status'),
        call<OutboxEventView[]>('sync.outbox', { limit: 150 }),
        call<ConflictView[]>('sync.conflicts', { limit: 100 }),
      ]);
      setStatus(st);
      setOutbox(events);
      setConflicts(conflictRows);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  const run = async (): Promise<void> => {
    if (running) return;
    setRunning(true);
    const startedAt = Date.now();
    try {
      const response = await call<{ result: SyncRunResult; status: SyncStatusView }>('sync.run');
      setStatus(response.status);
      setLastRun({ at: new Date().toISOString(), durationMs: Date.now() - startedAt, result: response.result });
      if (response.result.ok) {
        toast.success(
          `تمت المزامنة: ${response.result.processed} عملية مُرحّلة، ${response.result.pulledGrants} مخصص محدّث`,
        );
      } else {
        toast.error(response.result.message || 'تعذرت المزامنة مع الخادم');
      }
      await load();
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setRunning(false);
    }
  };

  const outboxColumns: DataTableColumn<OutboxEventView>[] = [
    {
      key: 'seq',
      header: 'التسلسل',
      width: '74px',
      align: 'center',
      render: (row) => <span className="mono" style={{ fontWeight: 700 }}>{row.seq}</span>,
    },
    {
      key: 'type',
      header: 'نوع العملية',
      render: (row) => (
        <div>
          <div style={{ fontWeight: 600 }}>{eventTypeLabel(row.type)}</div>
          <div className="erp-muted ltr" style={{ fontSize: 10.5, textAlign: 'right' }}>
            {row.opId}
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'الحالة',
      render: (row) => (
        <div>
          <Badge tone={syncStatusTone(row.status)}>{syncStatusLabel(row.status)}</Badge>
          {row.attempts > 0 ? (
            <div className="erp-muted" style={{ fontSize: 10.5, marginTop: 2 }}>
              المحاولات: {row.attempts}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      key: 'error',
      header: 'آخر خطأ / تعارض',
      render: (row) =>
        row.conflictCode || row.lastError ? (
          <div>
            {row.conflictCode ? (
              <div className="text-danger" style={{ fontWeight: 700, fontSize: 11.5 }}>
                {row.conflictCode}
              </div>
            ) : null}
            {row.lastError ? (
              <div className="erp-muted" style={{ fontSize: 11 }}>
                {row.lastError}
              </div>
            ) : null}
          </div>
        ) : (
          <span className="erp-muted">—</span>
        ),
    },
    {
      key: 'occurredAt',
      header: 'وقت العملية',
      render: (row) => <span style={{ fontSize: 12 }}>{dateTime(row.occurredAt, config)}</span>,
    },
  ];

  const conflictColumns: DataTableColumn<ConflictView>[] = [
    {
      key: 'code',
      header: 'كود التعارض',
      render: (row) => (
        <div>
          <div className="text-danger mono" style={{ fontWeight: 700, fontSize: 12 }}>
            {row.code}
          </div>
          <div className="erp-muted" style={{ fontSize: 10.5 }}>
            {eventTypeLabel(row.type)} · seq {row.seq}
          </div>
        </div>
      ),
    },
    {
      key: 'message',
      header: 'الوصف',
      render: (row) => <span style={{ fontSize: 12.5 }}>{row.message}</span>,
    },
    {
      key: 'status',
      header: 'الحالة',
      render: (row) => (
        <Badge tone={row.status === 'open' ? 'danger' : row.status === 'resolved' ? 'success' : 'neutral'}>
          {row.status === 'open' ? 'مفتوح' : row.status === 'resolved' ? 'تمت المعالجة' : row.status}
        </Badge>
      ),
    },
    {
      key: 'createdAt',
      header: 'التاريخ',
      render: (row) => <span style={{ fontSize: 12 }}>{dateTime(row.createdAt, config)}</span>,
    },
  ];

  const openConflicts = conflicts.filter((item) => item.status === 'open');
  const pendingOrFailed = status ? status.pendingCount + status.failedCount : 0;

  return (
    <div className="pos-page">
      <div className="pos-page-head">
        <div>
          <h1 className="pos-page-title">المزامنة مع الخادم</h1>
          <p className="pos-page-subtitle">
            يُرسل الجهاز العمليات بترتيب تسلسلي صارم دون تكرار، ويستقبل المخصصات والتعارضات من الخادم
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="secondary" onClick={() => void load()} loading={loading} disabled={running}>
            تحديث الحالة
          </Button>
          <Button onClick={() => void run()} loading={running}>
            مزامنة الآن
          </Button>
        </div>
      </div>

      {status ? (
        <div className="summary-tiles">
          <div
            className="summary-tile"
            style={
              status.online
                ? { background: 'var(--erp-success-soft)', borderColor: '#bfe3ce' }
                : { background: 'var(--erp-danger-soft)', borderColor: '#f3c3be' }
            }
          >
            <div className="summary-tile__label">حالة الاتصال</div>
            <div className="summary-tile__value" style={{ fontSize: 17 }}>
              {status.running ? 'جارٍ المزامنة…' : status.online ? 'متصل بالخادم' : 'غير متصل (يعمل دون اتصال)'}
            </div>
            <div className="summary-tile__hint ltr" style={{ textAlign: 'right' }}>
              {status.baseUrl || '—'}
            </div>
          </div>
          <div className="summary-tile">
            <div className="summary-tile__label">بانتظار الإرسال</div>
            <div className="summary-tile__value">{status.pendingCount}</div>
            <div className="summary-tile__hint">عملية في صندوق الصادر</div>
          </div>
          <div className="summary-tile">
            <div className="summary-tile__label">فشل الإرسال (ستُعاد)</div>
            <div className={`summary-tile__value${status.failedCount > 0 ? ' text-warning' : ''}`}>
              {status.failedCount}
            </div>
            <div className="summary-tile__hint">نفس التسلسل دون تقدم</div>
          </div>
          <div className="summary-tile">
            <div className="summary-tile__label">تعارضات مفتوحة</div>
            <div className={`summary-tile__value${status.conflictCount > 0 ? ' text-danger' : ''}`}>
              {status.conflictCount}
            </div>
            <div className="summary-tile__hint">تحتاج معالجة إدارية على الخادم</div>
          </div>
          <div className="summary-tile">
            <div className="summary-tile__label">مخصصات قابلة للبيع</div>
            <div className="summary-tile__value text-success">{status.usableGrantCount}</div>
            <div className="summary-tile__hint">
              بانتظار الإقرار: {status.pendingAckGrantCount} · غير موثّقة: {status.unverifiedGrantCount}
            </div>
          </div>
          <div className="summary-tile">
            <div className="summary-tile__label">آخر مزامنة ناجحة / سحب</div>
            <div className="summary-tile__value" style={{ fontSize: 13 }}>
              {status.lastSyncAt ? dateTime(status.lastSyncAt, config) : 'لم تتم بعد'}
            </div>
            <div className="summary-tile__hint">
              آخر سحب للمخصصات: {status.lastPullAt ? dateTime(status.lastPullAt, config) : '—'}
            </div>
          </div>
        </div>
      ) : null}

      {status?.lastSyncError ? (
        <div className="pos-error-box" role="alert">
          <strong>آخر خطأ مزامنة:</strong> {status.lastSyncError}
        </div>
      ) : null}

      {status && status.conflictCount > 0 && openConflicts.some((item) => item.code === 'SYNC_SEQUENCE_GAP') ? (
        <div className="pos-error-box" role="alert">
          <strong>المزامنة متوقفة بسبب فجوة تسلسل (SYNC_SEQUENCE_GAP).</strong> لا يمكن إعادة المحاولة تلقائياً؛ يجب
          أن تعيد الإدارة ضبط الجهاز من لوحة التحكم لاستعادة التسلسل الصحيح.
        </div>
      ) : status && status.conflictCount > 0 ? (
        <div className="pos-warn-box">
          توجد تعارضات في المزامنة. تُعرض تفاصيلها أدناه؛ تعارضات الأعمال (مثل تجاوز الحد الائتماني أو نفاد المخصص)
          يعالجها مسؤول الخادم من شاشة «تعارضات المزامنة» في لوحة التحكم (إعادة محاولة أو إلغاء).
        </div>
      ) : null}

      {lastRun ? (
        <Card title="نتيجة آخر مزامنة يدوية" padded>
          <div className="modal-stack">
            <div className={lastRun.result.ok ? 'pos-success-box' : 'pos-error-box'}>
              <strong>{lastRun.result.ok ? 'نجحت المزامنة' : 'لم تكتمل المزامنة'}</strong>
              {lastRun.result.message ? ` — ${lastRun.result.message}` : ''}
              <div style={{ marginTop: 4 }}>
                أُرسلت {lastRun.result.pushed} عملية · مُرحّلة {lastRun.result.processed} · مكررة (آمنة){' '}
                {lastRun.result.duplicates} · تعارضات {lastRun.result.conflicts} · فشل {lastRun.result.failed} ·
                مخصصات مسحوبة {lastRun.result.pulledGrants} · إقرارات {lastRun.result.acknowledgedGrants} · استغرقت{' '}
                {formatDuration(lastRun.durationMs)}
                {lastRun.result.catalogUpdated ? ' · تم تحديث الكتالوج' : ''}
              </div>
            </div>
          </div>
        </Card>
      ) : null}

      {openConflicts.length > 0 ? (
        <Card title={`التعارضات المفتوحة (${openConflicts.length})`} padded={false}>
          <DataTable
            columns={conflictColumns}
            rows={openConflicts}
            rowKey={(row) => row.id}
            loading={loading}
            dense
          />
        </Card>
      ) : null}

      <Card
        title={`صندوق الصادر (${outbox.length})`}
        padded={false}
        actions={
          status && pendingOrFailed > 0 ? (
            <Badge tone="warning">متبقٍ {pendingOrFailed}</Badge>
          ) : (
            <Badge tone="success">تم إرسال كل العمليات</Badge>
          )
        }
      >
        <DataTable
          columns={outboxColumns}
          rows={outbox}
          rowKey={(row) => row.opId}
          loading={loading}
          dense
          empty={
            <div style={{ padding: 26, textAlign: 'center' }}>
              <div style={{ fontWeight: 700, color: 'var(--erp-text-soft)' }}>صندوق الصادر فارغ</div>
              <div className="erp-muted" style={{ fontSize: 12, marginTop: 4 }}>
                ستظهر هنا كل عملية بيع أو مرتجع أو وردية أو عميل بانتظار الإرسال للخادم.
              </div>
            </div>
          }
        />
      </Card>

      <div className="pos-info-box">
        <strong>كيف تعمل المزامنة؟</strong> يُرسل الجهاز العمليات بترتيب أرقام التسلسل (seq) دون تخطي أي عملية؛ عند
        نجاح العملية تُعلَّم «متزامنة»، وعند تكرار الإرسال (بعد انقطاع) يتعرف الخادم على رقم العملية ويعيد نفس النتيجة
        دون تكرار الأثر المحاسبي. عند فشل شبكي تُعاد نفس العملية لاحقاً بنفس الرقم. المخصصات الجديدة لا تصبح قابلة
        للبيع إلا بعد التحقق من توقيع الخادم وإقرار الجهاز بها.
      </div>
    </div>
  );
}
