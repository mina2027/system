import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, DataTable, EmptyState, Spinner, useToast, type DataTableColumn } from '@erp/ui';
import type {
  DailyReport,
  HourlySalesPoint,
  PosConfig,
  TopProductRow,
} from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { addDaysInputDate, money, todayInputDate } from '../lib/format';

type Preset = 'today' | 'week' | 'month' | 'custom';

function monthStartInputDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
}

function shortHourLabel(hour: string): string {
  const value = Number(hour);
  if (!Number.isFinite(value)) return hour;
  const suffix = value < 12 ? 'ص' : 'م';
  const h12 = value % 12 === 0 ? 12 : value % 12;
  return `${h12} ${suffix}`;
}

export function ReportsScreen({ config, dataVersion }: { config: PosConfig; dataVersion: number }) {
  const toast = useToast();
  const today = todayInputDate();

  const [preset, setPreset] = useState<Preset>('today');
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);

  const [daily, setDaily] = useState<DailyReport | null>(null);
  const [hourly, setHourly] = useState<HourlySalesPoint[]>([]);
  const [top, setTop] = useState<TopProductRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const range = { from: from || undefined, to: to || undefined };
      const [dailyReport, hourlyPoints, topRows] = await Promise.all([
        call<DailyReport>('reports.daily', range),
        call<HourlySalesPoint[]>('reports.hourly', range),
        call<TopProductRow[]>('reports.topProducts', { ...range, limit: 10 }),
      ]);
      setDaily(dailyReport);
      setHourly(hourlyPoints);
      setTop(topRows);
      setLoadedAt(new Date().toISOString());
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [from, to, toast]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 180);
    return () => window.clearTimeout(timer);
  }, [load, dataVersion]);

  const applyPreset = (next: Preset): void => {
    setPreset(next);
    if (next === 'today') {
      setFrom(today);
      setTo(today);
    } else if (next === 'week') {
      setFrom(addDaysInputDate(today, -6));
      setTo(today);
    } else if (next === 'month') {
      setFrom(monthStartInputDate());
      setTo(today);
    }
  };

  const maxHourly = useMemo(() => Math.max(1, ...hourly.map((point) => point.totalMinor)), [hourly]);

  const topColumns: DataTableColumn<TopProductRow>[] = [
    {
      key: 'rank',
      header: '#',
      width: '42px',
      align: 'center',
      render: (_row) => {
        const index = top.indexOf(_row);
        return <span style={{ fontWeight: 700, color: 'var(--erp-muted)' }}>{index + 1}</span>;
      },
    },
    {
      key: 'product',
      header: 'الصنف',
      render: (row) => (
        <div>
          <div style={{ fontWeight: 700 }}>{row.productName}</div>
          <div className="erp-muted" style={{ fontSize: 11 }}>
            {[row.colorName, row.sizeName].filter(Boolean).join(' / ') || '—'} ·{' '}
            <span className="ltr">{row.sku}</span>
          </div>
        </div>
      ),
    },
    {
      key: 'qty',
      header: 'الكمية المباعة (صافي المرتجعات)',
      align: 'center',
      render: (row) => <span className="mono" style={{ fontWeight: 700 }}>{row.qty}</span>,
    },
    {
      key: 'totalMinor',
      header: 'صافي المبيعات',
      align: 'end',
      render: (row) => (
        <span className="mono" style={{ fontWeight: 700 }}>
          {money(row.totalMinor, config)}
        </span>
      ),
    },
  ];

  const report = daily;

  return (
    <div className="pos-page">
      <div className="pos-page-head">
        <div>
          <h1 className="pos-page-title">تقارير نقطة البيع</h1>
          <p className="pos-page-subtitle">
            ملخص مبيعات ومرتجعات هذا الجهاز خلال الفترة المحددة (محلياً قبل المزامنة)
            {loadedAt ? ` · آخر تحديث ${new Date(loadedAt).toLocaleTimeString('ar-EG')}` : ''}
          </p>
        </div>
        <div className="quick-amounts">
          <button
            type="button"
            className={`quick-amount${preset === 'today' ? ' payment-method--active' : ''}`}
            onClick={() => applyPreset('today')}
          >
            اليوم
          </button>
          <button
            type="button"
            className={`quick-amount${preset === 'week' ? ' payment-method--active' : ''}`}
            onClick={() => applyPreset('week')}
          >
            آخر 7 أيام
          </button>
          <button
            type="button"
            className={`quick-amount${preset === 'month' ? ' payment-method--active' : ''}`}
            onClick={() => applyPreset('month')}
          >
            هذا الشهر
          </button>
        </div>
      </div>

      <Card padded>
        <div className="pos-toolbar" style={{ alignItems: 'flex-end' }}>
          <div className="erp-field">
            <label className="erp-field__label">من تاريخ</label>
            <input
              type="date"
              className="erp-input ltr"
              value={from}
              onChange={(event) => {
                setPreset('custom');
                setFrom(event.target.value);
              }}
            />
          </div>
          <div className="erp-field">
            <label className="erp-field__label">إلى تاريخ</label>
            <input
              type="date"
              className="erp-input ltr"
              value={to}
              onChange={(event) => {
                setPreset('custom');
                setTo(event.target.value);
              }}
            />
          </div>
          {from && to && from > to ? (
            <div className="pos-error-box" role="alert">
              تاريخ البداية بعد تاريخ النهاية؛ صحّح الفترة.
            </div>
          ) : null}
          <Button variant="secondary" onClick={() => void load()} loading={loading}>
            تحديث التقارير
          </Button>
        </div>
      </Card>

      {loading && !report ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 40 }}>
          <Spinner size="lg" />
        </div>
      ) : !report ? (
        <Card padded>
          <EmptyState title="لا تتوفر بيانات تقارير" description="اضغط «تحديث التقارير» لإعادة المحاولة." />
        </Card>
      ) : (
        <>
          <div className="summary-tiles">
            <div className="summary-tile" style={{ background: 'var(--erp-primary-soft)', borderColor: '#bfe0d8' }}>
              <div className="summary-tile__label">إجمالي المبيعات (شامل الضريبة)</div>
              <div className="summary-tile__value" style={{ fontSize: 21 }}>
                {money(report.grossSalesMinor, config)}
              </div>
              <div className="summary-tile__hint">{report.invoiceCount} فاتورة</div>
            </div>
            <div className="summary-tile">
              <div className="summary-tile__label">صافي المبيعات قبل الضريبة</div>
              <div className="summary-tile__value">{money(report.netSalesMinor, config)}</div>
              <div className="summary-tile__hint">بعد خصم {money(report.discountMinor, config)}</div>
            </div>
            <div className="summary-tile">
              <div className="summary-tile__label">ضريبة القيمة المضافة</div>
              <div className="summary-tile__value">{money(report.taxMinor, config)}</div>
              <div className="summary-tile__hint">المحصلة على المبيعات</div>
            </div>
            <div className="summary-tile">
              <div className="summary-tile__label">قيمة المرتجعات</div>
              <div className="summary-tile__value text-danger">{money(report.totalRefundsMinor, config)}</div>
              <div className="summary-tile__hint">{report.returnCount} مرتجع (منها نقدي {money(report.cashRefundsMinor, config)})</div>
            </div>
          </div>

          <div className="summary-tiles">
            <div className="summary-tile">
              <div className="summary-tile__label">مبيعات نقدية</div>
              <div className="summary-tile__value">{money(report.cashSalesMinor, config)}</div>
              <div className="summary-tile__hint">صافي المدفوع نقداً</div>
            </div>
            <div className="summary-tile">
              <div className="summary-tile__label">مبيعات البطاقات</div>
              <div className="summary-tile__value">{money(report.cardSalesMinor, config)}</div>
              <div className="summary-tile__hint">فيزا / ماستر كارد / بطاقات</div>
            </div>
            <div className="summary-tile">
              <div className="summary-tile__label">وسائل دفع أخرى</div>
              <div className="summary-tile__value">{money(report.otherSalesMinor, config)}</div>
              <div className="summary-tile__hint">تحويلات ومحافظ إلكترونية</div>
            </div>
            <div className="summary-tile">
              <div className="summary-tile__label">مبيعات آجلة</div>
              <div className="summary-tile__value text-warning">{money(report.creditSalesMinor, config)}</div>
              <div className="summary-tile__hint">مستحقة على العملاء</div>
            </div>
          </div>

          <div className="two-col">
            <Card title="المبيعات حسب الساعة" padded>
              {hourly.length === 0 ? (
                <EmptyState
                  title="لا توجد مبيعات في هذه الفترة"
                  description="ستظهر هنا توزيع المبيعات على ساعات اليوم بمجرد تسجيل فواتير."
                />
              ) : (
                <div className="bars" role="img" aria-label="رسم بياني للمبيعات حسب الساعة">
                  {hourly.map((point) => {
                    const heightPct = Math.max(3, Math.round((point.totalMinor / maxHourly) * 100));
                    return (
                      <div
                        key={point.hour}
                        className="bars__col"
                        title={`${shortHourLabel(point.hour)} — ${money(point.totalMinor, config)} (${point.invoices} فاتورة)`}
                      >
                        <span className="bars__value">
                          {point.totalMinor >= 100000
                            ? `${Math.round(point.totalMinor / 100) / 100}`
                            : (point.totalMinor / 100).toFixed(0)}
                        </span>
                        <div className="bars__bar" style={{ height: `${heightPct}%` }} />
                        <span className="bars__label">{shortHourLabel(point.hour)}</span>
                      </div>
                    );
                  })}
                </div>
              )}
              <div style={{ fontSize: 11.5, color: 'var(--erp-muted)', marginTop: 8 }}>
                الأرقام أعلى الأعمدة تمثل إجمالي المبيعات شاملة الضريبة (بالوحدة الكبرى للعملة).
              </div>
            </Card>

            <Card
              title={`الأصناف الأكثر مبيعاً (${top.length})`}
              padded={false}
              actions={
                <Badge tone="info">
                  {report.from === report.to ? report.from : `${report.from} ← ${report.to}`}
                </Badge>
              }
            >
              <DataTable
                columns={topColumns}
                rows={top}
                rowKey={(row) => row.variantId}
                loading={loading}
                dense
                empty={
                  <EmptyState
                    title="لا توجد أصناف مباعة"
                    description="لم تُسجل مبيعات في الفترة المحددة."
                  />
                }
              />
            </Card>
          </div>

          <div className="pos-info-box">
            هذه التقارير محلية لهذا الجهاز وتعتمد على الفواتير والمرتجعات المسجلة عليه فقط. التقارير الموحدة لكل
            الفروع (الأرباح، المخزون، الضرائب، الأستاذ العام) متاحة من لوحة تحكم المنظومة على الخادم.
          </div>
        </>
      )}
    </div>
  );
}
