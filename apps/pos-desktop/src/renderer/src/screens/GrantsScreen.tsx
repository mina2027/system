import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, DataTable, Spinner, useToast, type DataTableColumn } from '@erp/ui';
import type { GrantView, PosConfig, SyncStatusView } from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { dateTime } from '../lib/format';
import {
  grantLocalStatusLabel,
  grantServerStatusLabel,
  grantSourceLabel,
} from '../lib/labels';

export function GrantsScreen({ config, dataVersion }: { config: PosConfig; dataVersion: number }) {
  const toast = useToast();
  const [grants, setGrants] = useState<GrantView[]>([]);
  const [status, setStatus] = useState<SyncStatusView | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<'all' | 'usable' | 'pending' | 'revoked'>('all');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [rows, st] = await Promise.all([
        call<GrantView[]>('grants.list'),
        call<SyncStatusView>('sync.status'),
      ]);
      setGrants(rows);
      setStatus(st);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  const summary = useMemo(() => {
    const usable = grants.filter((grant) => grant.usable);
    const pendingAck = grants.filter((grant) => grant.localStatus === 'pending' && grant.verified);
    const unverified = grants.filter((grant) => !grant.verified);
    const unusableActive = grants.filter(
      (grant) => !grant.usable && grant.localStatus !== 'revoked' && grant.localStatus !== 'settled',
    );
    const remainingUnits = usable.reduce((sum, grant) => sum + Math.max(0, grant.remainingQty), 0);
    return {
      total: grants.length,
      usableCount: usable.length,
      pendingAckCount: pendingAck.length,
      unverifiedCount: unverified.length,
      unusableCount: unusableActive.length,
      remainingUnits,
    };
  }, [grants]);

  const visible = useMemo(() => {
    if (filter === 'usable') return grants.filter((grant) => grant.usable);
    if (filter === 'pending') {
      return grants.filter((grant) => grant.localStatus === 'pending' || !grant.verified);
    }
    if (filter === 'revoked') {
      return grants.filter((grant) => grant.localStatus === 'revoked' || grant.serverStatus === 'revoked');
    }
    return grants;
  }, [filter, grants]);

  const usableTone = (grant: GrantView): 'success' | 'warning' | 'danger' | 'neutral' => {
    if (grant.localStatus === 'revoked') return 'danger';
    if (grant.usable) return 'success';
    if (!grant.verified) return 'danger';
    return 'warning';
  };

  const localTone = (statusValue: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' => {
    switch (statusValue) {
      case 'acknowledged':
      case 'active':
        return 'success';
      case 'pending':
        return 'warning';
      case 'revoked':
        return 'danger';
      case 'settled':
        return 'info';
      default:
        return 'neutral';
    }
  };

  const columns: DataTableColumn<GrantView>[] = [
    {
      key: 'product',
      header: 'الصنف',
      render: (row) => (
        <div>
          <div style={{ fontWeight: 700 }}>{row.productName ?? 'صنف غير معروف'}</div>
          <div className="erp-muted ltr" style={{ fontSize: 11, textAlign: 'right' }}>
            {row.sku ?? row.variantId}
          </div>
        </div>
      ),
    },
    {
      key: 'grantedQty',
      header: 'الممنوح',
      align: 'center',
      render: (row) => <span className="mono">{row.grantedQty}</span>,
    },
    {
      key: 'reservedLocalQty',
      header: 'محجوز محلياً (غير مُزامن)',
      align: 'center',
      render: (row) => (
        <span className={`mono${row.reservedLocalQty > 0 ? ' text-warning' : ''}`} style={{ fontWeight: 600 }}>
          {row.reservedLocalQty}
        </span>
      ),
    },
    {
      key: 'remainingQty',
      header: 'المتبقي على الخادم',
      align: 'center',
      render: (row) => (
        <span className="mono" style={{ fontWeight: 700 }}>
          {row.remainingQty}
        </span>
      ),
    },
    {
      key: 'usable',
      header: 'قابل للبيع؟',
      align: 'center',
      render: (row) => (
        <Badge tone={usableTone(row)}>
          {row.usable ? `متاح ${Math.max(0, row.remainingQty - row.reservedLocalQty)}` : 'غير قابل للاستخدام'}
        </Badge>
      ),
    },
    {
      key: 'localStatus',
      header: 'حالة الجهاز',
      render: (row) => (
        <div>
          <Badge tone={localTone(row.localStatus)}>{grantLocalStatusLabel(row.localStatus)}</Badge>
          {!row.verified ? (
            <div className="text-danger" style={{ fontSize: 10.5, marginTop: 2 }}>
              التوقيع غير موثّق — مرفوض
            </div>
          ) : null}
        </div>
      ),
    },
    {
      key: 'serverStatus',
      header: 'حالة الخادم',
      render: (row) => <span style={{ fontSize: 12 }}>{grantServerStatusLabel(row.serverStatus)}</span>,
    },
    {
      key: 'source',
      header: 'المصدر',
      render: (row) => (
        <div>
          <div style={{ fontSize: 12 }}>{grantSourceLabel(row.sourceType)}</div>
          <div className="erp-muted" style={{ fontSize: 10.5 }}>
            تسلسل #{row.sequence} · {dateTime(row.issuedAt, config)}
          </div>
        </div>
      ),
    },
  ];

  return (
    <div className="pos-page">
      <div className="pos-page-head">
        <div>
          <h1 className="pos-page-title">مخصصات المخزون على الجهاز</h1>
          <p className="pos-page-subtitle">
            المخزون مركزي على الخادم، وكل جهاز يبيع فقط من المخصصات الصادرة له وليس من المخزون العام
          </p>
        </div>
        <Button variant="secondary" onClick={() => void load()} loading={loading}>
          تحديث المخصصات
        </Button>
      </div>

      {loading && grants.length === 0 ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 40 }}>
          <Spinner size="lg" />
        </div>
      ) : (
        <>
          <div className="summary-tiles">
            <div className="summary-tile" style={{ background: 'var(--erp-success-soft)', borderColor: '#bfe3ce' }}>
              <div className="summary-tile__label">مخصصات قابلة للبيع</div>
              <div className="summary-tile__value text-success">{summary.usableCount}</div>
              <div className="summary-tile__hint">إجمالي الوحدات المتاحة للبيع: {summary.remainingUnits}</div>
            </div>
            <div className="summary-tile">
              <div className="summary-tile__label">بانتظار إقرار الجهاز</div>
              <div className={`summary-tile__value${summary.pendingAckCount > 0 ? ' text-warning' : ''}`}>
                {summary.pendingAckCount}
              </div>
              <div className="summary-tile__hint">
                لا تُستخدم للبيع حتى يؤكد الخادم استلام الإقرار
              </div>
            </div>
            <div className="summary-tile">
              <div className="summary-tile__label">غير قابلة للاستخدام حالياً</div>
              <div className={`summary-tile__value${summary.unusableCount > 0 ? ' text-warning' : ''}`}>
                {summary.unusableCount}
              </div>
              <div className="summary-tile__hint">مُلغاة أو غير نشطة على الخادم</div>
            </div>
            <div className="summary-tile">
              <div className="summary-tile__label">توقيعات غير موثّقة</div>
              <div className={`summary-tile__value${summary.unverifiedCount > 0 ? ' text-danger' : ''}`}>
                {summary.unverifiedCount}
              </div>
              <div className="summary-tile__hint">
                {status ? `إجمالي السجلات: ${status.usableGrantCount + status.pendingAckGrantCount + status.unverifiedGrantCount}` : '—'}
              </div>
            </div>
          </div>

          <div className="pos-info-box">
            <strong>سياسة المخصصات:</strong> عند تسجيل هذا الجهاز يحصل تلقائياً على مخصصات من كل المخزون المؤهل
            المتاح. عند وصول مخزون جديد يُوزَّع بالتساوي على الأجهزة المسجلة مع توزيع الباقي بترتيب التسجيل. البيع من
            الجهاز يخصم من مخصصاته هو فقط، ولا تُسحب المخصصات تلقائياً بسبب انقطاع الاتصال. لا يعود الصنف المرتجع
            قابلاً للبيع إلا بعد اعتماد الفحص وإعادة الإدخال للمخزون، وعندها يصل مخصص جديد لهذا الجهاز.
          </div>

          <Card
            title={`سجل المخصصات (${visible.length})`}
            padded={false}
            actions={
              <div className="quick-amounts">
                {(
                  [
                    ['all', 'الكل'],
                    ['usable', 'قابلة للبيع'],
                    ['pending', 'بانتظار الإقرار'],
                    ['revoked', 'ملغاة'],
                  ] as Array<[typeof filter, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`quick-amount${filter === key ? ' payment-method--active' : ''}`}
                    onClick={() => setFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            }
          >
            <DataTable
              columns={columns}
              rows={visible}
              rowKey={(row) => row.grantId}
              loading={loading}
              dense
              empty={
                <div style={{ padding: 26, textAlign: 'center' }}>
                  <div style={{ fontWeight: 700, color: 'var(--erp-text-soft)' }}>
                    {grants.length === 0 ? 'لا توجد مخصصات على هذا الجهاز بعد' : 'لا توجد مخصصات في هذا التصنيف'}
                  </div>
                  <div className="erp-muted" style={{ fontSize: 12, marginTop: 4 }}>
                    {grants.length === 0
                      ? 'اضغط «مزامنة الآن» في الأعلى لسحب المخصصات من الخادم. إذا لم تصل مخصصات فتأكد من وجود مخزون متاح في الفرع.'
                      : 'جرّب تصنيفاً آخر.'}
                  </div>
                </div>
              }
            />
          </Card>

          <div className="pos-warn-box">
            ملاحظة: «المحجوز محلياً» يمثل كميات في فواتير سُجلت على الجهاز ولم تُزامن بعد؛ تُخصم من المتبقي لحساب
            المتاح للبيع فوراً حتى دون اتصال. بعد نجاح المزامنة يُحدَّث المتبقي على الخادم تلقائياً.
          </div>
        </>
      )}
    </div>
  );
}
