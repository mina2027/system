import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card, DataTable, Modal, Spinner, useToast, type DataTableColumn } from '@erp/ui';
import type { PosConfig, Receipt, ReturnView, SaleDetail, SaleSummary } from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { addDaysInputDate, dateTime, dayEndIso, dayStartIso, money, todayInputDate } from '../lib/format';
import {
  paymentMethodLabel,
  REFUND_METHOD_LABELS,
  returnStatusLabel,
  returnStatusTone,
  saleStatusLabel,
  saleStatusTone,
  syncStatusLabel,
  syncStatusTone,
} from '../lib/labels';
import { ReturnDialog } from '../components/ReturnDialog';
import { ReceiptModal } from '../components/ReceiptModal';

export function SalesScreen({ config, dataVersion }: { config: PosConfig; dataVersion: number }) {
  const toast = useToast();
  const today = todayInputDate();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<SaleSummary[]>([]);
  const [loading, setLoading] = useState(false);

  const [detail, setDetail] = useState<SaleDetail | null>(null);
  const [detailReturns, setDetailReturns] = useState<ReturnView[]>([]);
  const [detailReceipt, setDetailReceipt] = useState<Receipt | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [lastReturn, setLastReturn] = useState<ReturnView | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const list = await call<SaleSummary[]>('sales.list', {
        from: from ? dayStartIso(from) : undefined,
        to: to ? dayEndIso(to) : undefined,
        query: query.trim() || undefined,
        limit: 200,
      });
      setRows(list);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [from, to, query, toast]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadList(), 200);
    return () => window.clearTimeout(timer);
  }, [loadList, dataVersion]);

  const openDetail = async (saleId: string, silent = false): Promise<void> => {
    if (!silent) {
      setDetailOpen(true);
      setDetail(null);
      setDetailLoading(true);
    }
    setDetailError(null);
    try {
      const [sale, returns, receipt] = await Promise.all([
        call<SaleDetail>('sales.get', { id: saleId }),
        call<ReturnView[]>('returns.list', { saleId, limit: 50 }),
        call<Receipt>('sales.receipt', { id: saleId }),
      ]);
      setDetail(sale);
      setDetailReturns(returns);
      setDetailReceipt(receipt);
    } catch (error) {
      setDetailError(errorMessage(error));
      if (silent) toast.error(errorMessage(error));
    } finally {
      setDetailLoading(false);
    }
  };

  const applyPreset = (preset: 'today' | 'week' | 'all'): void => {
    if (preset === 'today') {
      setFrom(today);
      setTo(today);
    } else if (preset === 'week') {
      setFrom(addDaysInputDate(today, -6));
      setTo(today);
    } else {
      setFrom('');
      setTo('');
    }
  };

  const columns: DataTableColumn<SaleSummary>[] = [
    {
      key: 'invoice',
      header: 'رقم الإيصال',
      render: (row) => (
        <div>
          <div className="mono" style={{ fontWeight: 700 }}>
            {row.localInvoiceNo}
          </div>
          <div className="erp-muted" style={{ fontSize: 11 }}>
            {row.invoiceNo ? <span className="ltr">{row.invoiceNo}</span> : 'بانتظار المزامنة'}
          </div>
        </div>
      ),
    },
    { key: 'occurredAt', header: 'التاريخ والوقت', render: (row) => dateTime(row.occurredAt, config) },
    { key: 'cashierName', header: 'الكاشير', render: (row) => row.cashierName ?? '—' },
    { key: 'customerName', header: 'العميل', render: (row) => row.customerName ?? '—' },
    { key: 'itemCount', header: 'القطع', align: 'center', render: (row) => row.itemCount },
    {
      key: 'totalMinor',
      header: 'الإجمالي',
      align: 'end',
      render: (row) => <span className="mono" style={{ fontWeight: 700 }}>{money(row.totalMinor, config)}</span>,
    },
    {
      key: 'status',
      header: 'الحالة',
      render: (row) => <Badge tone={saleStatusTone(row.status)}>{saleStatusLabel(row.status)}</Badge>,
    },
    {
      key: 'syncStatus',
      header: 'المزامنة',
      render: (row) => (
        <div>
          <Badge tone={syncStatusTone(row.syncStatus)}>{syncStatusLabel(row.syncStatus)}</Badge>
          {row.syncConflictCode ? (
            <div className="erp-muted" style={{ fontSize: 10.5, marginTop: 2 }}>
              {row.syncConflictCode}
            </div>
          ) : null}
        </div>
      ),
    },
  ];

  const canReturn = Boolean(
    detail &&
      (detail.status === 'posted' || detail.status === 'partially_returned') &&
      detail.lines.some((line) => line.qty - line.returnedQty > 0),
  );

  return (
    <div className="pos-page">
      <div className="pos-page-head">
        <div>
          <h1 className="pos-page-title">المبيعات</h1>
          <p className="pos-page-subtitle">فواتير هذا الجهاز — اضغط على أي فاتورة لعرض تفاصيلها أو إرجاع أصناف منها</p>
        </div>
        <div className="quick-amounts">
          <button type="button" className="quick-amount" onClick={() => applyPreset('today')}>
            اليوم
          </button>
          <button type="button" className="quick-amount" onClick={() => applyPreset('week')}>
            آخر 7 أيام
          </button>
          <button type="button" className="quick-amount" onClick={() => applyPreset('all')}>
            الكل
          </button>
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
          <div className="erp-field" style={{ flex: 1, minWidth: 230 }}>
            <label className="erp-field__label">بحث</label>
            <input
              className="erp-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="رقم الإيصال أو رقم فاتورة الخادم أو اسم العميل…"
            />
          </div>
          <Button variant="secondary" onClick={() => void loadList()} loading={loading}>
            تحديث
          </Button>
        </div>
      </Card>

      <Card padded={false}>
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          loading={loading}
          onRowClick={(row) => void openDetail(row.id)}
          empty={
            <div style={{ padding: 26, textAlign: 'center' }}>
              <div style={{ fontWeight: 700, color: 'var(--erp-text-soft)' }}>لا توجد فواتير في هذه الفترة</div>
              <div className="erp-muted" style={{ fontSize: 12, marginTop: 4 }}>
                جرّب توسيع نطاق التاريخ أو إزالة عبارة البحث.
              </div>
            </div>
          }
        />
      </Card>

      <Modal
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        title={detail ? `تفاصيل الفاتورة ${detail.localInvoiceNo}` : 'تفاصيل الفاتورة'}
        size="lg"
        footer={
          detail ? (
            <div className="modal-actions">
              <Button variant="ghost" onClick={() => setDetailOpen(false)}>
                إغلاق
              </Button>
              <Button variant="secondary" onClick={() => setReceiptOpen(true)}>
                عرض / طباعة الإيصال
              </Button>
              {canReturn ? (
                <Button variant="gold" onClick={() => setReturnOpen(true)}>
                  إرجاع أصناف
                </Button>
              ) : null}
            </div>
          ) : undefined
        }
      >
        {detailLoading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 30 }}>
            <Spinner />
          </div>
        ) : detailError ? (
          <div className="pos-error-box">{detailError}</div>
        ) : detail ? (
          <div className="modal-stack">
            {lastReturn && lastReturn.saleId === detail.id ? (
              <div className="pos-success-box">
                تم تسجيل المرتجع <strong>{lastReturn.localReturnNo}</strong> بإجمالي{' '}
                <strong>{money(lastReturn.totalMinor, config)}</strong> — الحالة: {returnStatusLabel(lastReturn.status)}.
                سيُزامن مع الخادم تلقائياً.
              </div>
            ) : null}

            {detail.syncStatus === 'conflict' || detail.syncConflictCode ? (
              <div className="pos-error-box">
                تعارض في مزامنة الفاتورة: {detail.syncConflictCode ?? ''} — {detail.syncMessage ?? 'راجع شاشة المزامنة.'}
              </div>
            ) : null}

            <div className="summary-tiles">
              <div className="summary-tile">
                <div className="summary-tile__label">الإجمالي</div>
                <div className="summary-tile__value">{money(detail.totalMinor, config)}</div>
                <div className="summary-tile__hint">قبل الضريبة {money(detail.subtotalMinor, config)}</div>
              </div>
              <div className="summary-tile">
                <div className="summary-tile__label">الخصم</div>
                <div className="summary-tile__value">{money(detail.discountMinor, config)}</div>
                <div className="summary-tile__hint">ضريبة {money(detail.taxMinor, config)}</div>
              </div>
              <div className="summary-tile">
                <div className="summary-tile__label">المدفوع</div>
                <div className="summary-tile__value">{money(detail.paidMinor, config)}</div>
                <div className="summary-tile__hint">الباقي {money(detail.changeMinor, config)}</div>
              </div>
              <div className="summary-tile">
                <div className="summary-tile__label">الآجل</div>
                <div className="summary-tile__value">{money(detail.receivableMinor, config)}</div>
                <div className="summary-tile__hint">{detail.customerName ?? 'بدون عميل'}</div>
              </div>
            </div>

            <div className="detail-list" style={{ fontSize: 12.5 }}>
              <div>
                <strong>رقم فاتورة الخادم:</strong>{' '}
                {detail.invoiceNo ? <span className="ltr">{detail.invoiceNo}</span> : 'لم تُزامن بعد (إيصال محلي)'} ·{' '}
                <strong>التاريخ:</strong> {dateTime(detail.occurredAt, config)} · <strong>الكاشير:</strong>{' '}
                {detail.cashierName ?? '—'}
              </div>
              <div>
                <strong>الحالة:</strong> <Badge tone={saleStatusTone(detail.status)}>{saleStatusLabel(detail.status)}</Badge>{' '}
                · <strong>حالة المزامنة:</strong>{' '}
                <Badge tone={syncStatusTone(detail.syncStatus)}>{syncStatusLabel(detail.syncStatus)}</Badge>
                {detail.note ? (
                  <>
                    {' '}
                    · <strong>ملاحظات:</strong> {detail.note}
                  </>
                ) : null}
              </div>
            </div>

            <div className="erp-table-wrap">
              <table className="erp-table erp-table--dense">
                <thead>
                  <tr>
                    <th>الصنف</th>
                    <th className="erp-align-center">الكمية</th>
                    <th className="erp-align-center">المرتجع</th>
                    <th className="erp-align-end">السعر</th>
                    <th className="erp-align-end">الخصم</th>
                    <th className="erp-align-end">الإجمالي</th>
                    <th className="erp-align-end">الضريبة</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.lines.map((line) => (
                    <tr key={line.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{line.productName}</div>
                        <div className="erp-muted" style={{ fontSize: 11 }}>
                          {[line.colorName, line.sizeName].filter(Boolean).join(' / ')} ·{' '}
                          <span className="ltr">{line.sku}</span>
                        </div>
                      </td>
                      <td className="erp-align-center">{line.qty}</td>
                      <td className="erp-align-center">{line.returnedQty}</td>
                      <td className="erp-align-end mono">{money(line.unitPriceMinor, config)}</td>
                      <td className="erp-align-end mono">{money(line.discountMinor, config)}</td>
                      <td className="erp-align-end mono" style={{ fontWeight: 700 }}>
                        {money(line.totalMinor, config)}
                      </td>
                      <td className="erp-align-end mono">{money(line.taxMinor, config)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <strong style={{ fontSize: 13 }}>المدفوعات</strong>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                {detail.payments.map((payment, index) => (
                  <span key={index} className="pos-chip" style={{ background: 'var(--erp-surface-2)', color: 'var(--erp-text)', borderColor: 'var(--erp-border)' }}>
                    {paymentMethodLabel(payment.method)}: {money(payment.amountMinor, config)}
                    {payment.reference ? ` (${payment.reference})` : ''}
                  </span>
                ))}
              </div>
            </div>

            <div>
              <strong style={{ fontSize: 13 }}>المرتجعات المسجلة على الفاتورة</strong>
              {detailReturns.length === 0 ? (
                <div className="erp-muted" style={{ fontSize: 12, marginTop: 4 }}>
                  لا توجد مرتجعات مسجلة على هذه الفاتورة.
                </div>
              ) : (
                <div className="erp-table-wrap" style={{ marginTop: 6 }}>
                  <table className="erp-table erp-table--dense">
                    <thead>
                      <tr>
                        <th>رقم المرتجع</th>
                        <th>التاريخ</th>
                        <th>السبب</th>
                        <th>الاسترداد</th>
                        <th className="erp-align-end">القيمة</th>
                        <th>الحالة</th>
                        <th>المزامنة</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detailReturns.map((item) => (
                        <tr key={item.id}>
                          <td>
                            <div style={{ fontWeight: 700 }}>{item.localReturnNo}</div>
                            <div className="erp-muted" style={{ fontSize: 11 }}>
                              {item.returnNo ?? 'بانتظار المزامنة'}
                            </div>
                          </td>
                          <td>{dateTime(item.occurredAt, config)}</td>
                          <td>{item.reason}</td>
                          <td>{REFUND_METHOD_LABELS[item.refundMethod] ?? item.refundMethod}</td>
                          <td className="erp-align-end mono">{money(item.totalMinor, config)}</td>
                          <td>
                            <Badge tone={returnStatusTone(item.status)}>{returnStatusLabel(item.status)}</Badge>
                          </td>
                          <td>
                            <Badge tone={syncStatusTone(item.syncStatus)}>{syncStatusLabel(item.syncStatus)}</Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : null}
      </Modal>

      <ReturnDialog
        open={returnOpen}
        sale={detail}
        config={config}
        onClose={() => setReturnOpen(false)}
        onDone={(result) => {
          setReturnOpen(false);
          setLastReturn(result);
          if (detail) void openDetail(detail.id, true);
          void loadList();
        }}
      />

      <ReceiptModal
        open={receiptOpen && Boolean(detailReceipt)}
        receipt={detailReceipt}
        saleId={detail?.id ?? null}
        onClose={() => setReceiptOpen(false)}
      />
    </div>
  );
}
