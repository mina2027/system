import { useCallback, useEffect, useState } from 'react';
import { Badge, Card, DataTable, Modal, useToast, type DataTableColumn } from '@erp/ui';
import type { PosConfig, ReturnView } from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { addDaysInputDate, dateTime, dayEndIso, dayStartIso, money, todayInputDate } from '../lib/format';
import {
  REFUND_METHOD_LABELS,
  returnStatusLabel,
  returnStatusTone,
  syncStatusLabel,
  syncStatusTone,
} from '../lib/labels';

export function ReturnsScreen({ config, dataVersion }: { config: PosConfig; dataVersion: number }) {
  const toast = useToast();
  const today = todayInputDate();
  const [from, setFrom] = useState(addDaysInputDate(today, -6));
  const [to, setTo] = useState(today);
  const [rows, setRows] = useState<ReturnView[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<ReturnView | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await call<ReturnView[]>('returns.list', {
        from: from ? dayStartIso(from) : undefined,
        to: to ? dayEndIso(to) : undefined,
        limit: 200,
      });
      setRows(list);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [from, to, toast]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 200);
    return () => window.clearTimeout(timer);
  }, [load, dataVersion]);

  const columns: DataTableColumn<ReturnView>[] = [
    {
      key: 'no',
      header: 'رقم المرتجع',
      render: (row) => (
        <div>
          <div style={{ fontWeight: 700 }}>{row.localReturnNo}</div>
          <div className="erp-muted" style={{ fontSize: 11 }}>
            {row.returnNo ? <span className="ltr">{row.returnNo}</span> : 'بانتظار المزامنة'}
          </div>
        </div>
      ),
    },
    { key: 'occurredAt', header: 'التاريخ', render: (row) => dateTime(row.occurredAt, config) },
    { key: 'invoice', header: 'الفاتورة الأصلية', render: (row) => row.localInvoiceNo ?? '—' },
    { key: 'reason', header: 'السبب', render: (row) => row.reason },
    { key: 'refundMethod', header: 'طريقة الاسترداد', render: (row) => REFUND_METHOD_LABELS[row.refundMethod] ?? row.refundMethod },
    {
      key: 'totalMinor',
      header: 'القيمة',
      align: 'end',
      render: (row) => <span className="mono" style={{ fontWeight: 700 }}>{money(row.totalMinor, config)}</span>,
    },
    {
      key: 'status',
      header: 'الفحص',
      render: (row) => <Badge tone={returnStatusTone(row.status)}>{returnStatusLabel(row.status)}</Badge>,
    },
    {
      key: 'syncStatus',
      header: 'المزامنة',
      render: (row) => <Badge tone={syncStatusTone(row.syncStatus)}>{syncStatusLabel(row.syncStatus)}</Badge>,
    },
  ];

  return (
    <div className="pos-page">
      <div className="pos-page-head">
        <div>
          <h1 className="pos-page-title">المرتجعات</h1>
          <p className="pos-page-subtitle">
            مرتجعات هذا الجهاز — تُسجَّل بحالة «بانتظار الفحص» ولا تعود للبيع إلا بعد الاعتماد وإعادة الإدخال للمخزون
          </p>
        </div>
      </div>

      <Card padded>
        <div className="pos-toolbar">
          <div className="erp-field">
            <label className="erp-field__label">من تاريخ</label>
            <input type="date" className="erp-input ltr" value={from} onChange={(event) => setFrom(event.target.value)} />
          </div>
          <div className="erp-field">
            <label className="erp-field__label">إلى تاريخ</label>
            <input type="date" className="erp-input ltr" value={to} onChange={(event) => setTo(event.target.value)} />
          </div>
          <button type="button" className="quick-amount" onClick={() => { setFrom(today); setTo(today); }}>
            اليوم
          </button>
          <button type="button" className="quick-amount" onClick={() => { setFrom(''); setTo(''); }}>
            الكل
          </button>
        </div>
      </Card>

      <Card padded={false}>
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          loading={loading}
          onRowClick={(row) => setSelected(row)}
          empty={
            <div style={{ padding: 26, textAlign: 'center' }}>
              <div style={{ fontWeight: 700, color: 'var(--erp-text-soft)' }}>لا توجد مرتجعات في هذه الفترة</div>
              <div className="erp-muted" style={{ fontSize: 12, marginTop: 4 }}>
                يمكن تسجيل مرتجع من شاشة «المبيعات» بفتح الفاتورة ثم «إرجاع أصناف».
              </div>
            </div>
          }
        />
      </Card>

      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected ? `المرتجع ${selected.localReturnNo}` : 'المرتجع'}
        size="md"
        footer={
          <div className="modal-actions">
            <button type="button" className="erp-btn erp-btn--secondary erp-btn--md" onClick={() => setSelected(null)}>
              إغلاق
            </button>
          </div>
        }
      >
        {selected ? (
          <div className="modal-stack">
            <div className="summary-tiles">
              <div className="summary-tile">
                <div className="summary-tile__label">القيمة المستردة</div>
                <div className="summary-tile__value">{money(selected.totalMinor, config)}</div>
              </div>
              <div className="summary-tile">
                <div className="summary-tile__label">طريقة الاسترداد</div>
                <div className="summary-tile__value" style={{ fontSize: 14 }}>
                  {REFUND_METHOD_LABELS[selected.refundMethod] ?? selected.refundMethod}
                </div>
              </div>
              <div className="summary-tile">
                <div className="summary-tile__label">حالة الفحص</div>
                <div style={{ marginTop: 4 }}>
                  <Badge tone={returnStatusTone(selected.status)}>{returnStatusLabel(selected.status)}</Badge>
                </div>
              </div>
              <div className="summary-tile">
                <div className="summary-tile__label">حالة المزامنة</div>
                <div style={{ marginTop: 4 }}>
                  <Badge tone={syncStatusTone(selected.syncStatus)}>{syncStatusLabel(selected.syncStatus)}</Badge>
                </div>
              </div>
            </div>
            <div className="detail-list" style={{ fontSize: 12.5 }}>
              <div>
                <strong>رقم مرتجع الخادم:</strong>{' '}
                {selected.returnNo ? <span className="ltr">{selected.returnNo}</span> : 'لم يُزامن بعد'} ·{' '}
                <strong>الفاتورة الأصلية:</strong> {selected.localInvoiceNo ?? '—'} · <strong>التاريخ:</strong>{' '}
                {dateTime(selected.occurredAt, config)}
              </div>
              <div>
                <strong>السبب:</strong> {selected.reason}
              </div>
              {selected.syncMessage ? (
                <div className="pos-warn-box" style={{ marginTop: 6 }}>
                  {selected.syncMessage}
                </div>
              ) : null}
            </div>
            <div className="erp-table-wrap">
              <table className="erp-table erp-table--dense">
                <thead>
                  <tr>
                    <th>الصنف</th>
                    <th>SKU</th>
                    <th className="erp-align-center">الكمية</th>
                    <th className="erp-align-end">القيمة</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.lines.map((line, index) => (
                    <tr key={index}>
                      <td>{line.productName}</td>
                      <td className="ltr">{line.sku}</td>
                      <td className="erp-align-center">{line.qty}</td>
                      <td className="erp-align-end mono">{money(line.totalMinor, config)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="pos-info-box">
              تُراجع المرتجعات وتُعتمد من لوحة تحكم المنظومة (البت في الفحص). عند الاعتماد مع إعادة الإدخال للمخزون
              يُنشئ الخادم مخصصاً جديداً لهذا الجهاز يُسحب تلقائياً عند المزامنة.
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
