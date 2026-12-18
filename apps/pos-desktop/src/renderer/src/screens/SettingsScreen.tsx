import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card, DataTable, Field, Input, Textarea, useToast, type DataTableColumn } from '@erp/ui';
import type {
  AppInfo,
  BackupInfo,
  CashierSession,
  DeviceInfo,
  EnrollmentStatus,
  PosConfig,
  PrinterInfoView,
} from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { dateTime, formatBytes } from '../lib/format';

export interface SettingsPayload {
  config: PosConfig;
  device: DeviceInfo | null;
  baseUrl: string;
  catalogVersion: number;
  contractVersion: number;
  schemaVersion: number;
  counts: { products: number; variants: number };
  enrollment: EnrollmentStatus;
}

export function SettingsScreen({
  session,
  config,
  dataVersion,
  onConfigChanged,
  onLogout,
}: {
  session: CashierSession;
  config: PosConfig;
  dataVersion: number;
  onConfigChanged: (config: PosConfig) => void;
  onLogout: () => Promise<void> | void;
}) {
  const toast = useToast();

  const [payload, setPayload] = useState<SettingsPayload | null>(null);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [loading, setLoading] = useState(false);

  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [baseUrlSaving, setBaseUrlSaving] = useState(false);

  const [receiptForm, setReceiptForm] = useState({
    companyName: config.companyName,
    taxNumber: config.taxNumber ?? '',
    phone: config.phone ?? '',
    address: config.address ?? '',
    receiptFooter: config.receiptFooter,
  });
  const [receiptSaving, setReceiptSaving] = useState(false);

  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [backupCreating, setBackupCreating] = useState(false);
  const [printers, setPrinters] = useState<PrinterInfoView[]>([]);
  const [printersLoading, setPrintersLoading] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [settings, info, backupRows] = await Promise.all([
        call<SettingsPayload>('settings.get'),
        call<AppInfo>('system.info'),
        call<BackupInfo[]>('backup.list'),
      ]);
      setPayload(settings);
      setAppInfo(info);
      setBackups(backupRows);
      setBaseUrlInput(settings.baseUrl || '');
      setReceiptForm({
        companyName: settings.config.companyName,
        taxNumber: settings.config.taxNumber ?? '',
        phone: settings.config.phone ?? '',
        address: settings.config.address ?? '',
        receiptFooter: settings.config.receiptFooter,
      });
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  const saveBaseUrl = async (): Promise<void> => {
    const value = baseUrlInput.trim();
    if (!value) {
      toast.error('عنوان الخادم مطلوب');
      return;
    }
    setBaseUrlSaving(true);
    try {
      const result = await call<{ baseUrl: string }>('enrollment.setBaseUrl', { baseUrl: value });
      setBaseUrlInput(result.baseUrl);
      toast.success('تم حفظ عنوان الخادم؛ ستُستخدم في المزامنة القادمة');
      await load();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBaseUrlSaving(false);
    }
  };

  const saveReceipt = async (): Promise<void> => {
    if (receiptForm.companyName.trim().length < 2) {
      toast.error('اسم النشاط التجاري مطلوب (حرفان على الأقل)');
      return;
    }
    setReceiptSaving(true);
    try {
      const saved = await call<PosConfig>('settings.save', {
        companyName: receiptForm.companyName.trim(),
        taxNumber: receiptForm.taxNumber.trim(),
        phone: receiptForm.phone.trim(),
        address: receiptForm.address.trim(),
        receiptFooter: receiptForm.receiptFooter.trim(),
      });
      onConfigChanged(saved);
      toast.success('تم حفظ بيانات الإيصال والترويسة');
      await load();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setReceiptSaving(false);
    }
  };

  const createBackup = async (): Promise<void> => {
    setBackupCreating(true);
    try {
      const info = await call<BackupInfo>('backup.create');
      toast.success(`تم إنشاء نسخة احتياطية (${formatBytes(info.sizeBytes)})`);
      setBackups((prev) => [info, ...prev]);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBackupCreating(false);
    }
  };

  const loadPrinters = async (): Promise<void> => {
    setPrintersLoading(true);
    try {
      const list = await call<PrinterInfoView[]>('printer.list');
      setPrinters(list);
      if (list.length === 0) toast.show('لم يُعثر على طابعات مثبتة على النظام', 'info');
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPrintersLoading(false);
    }
  };

  const logout = async (): Promise<void> => {
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  const backupColumns: DataTableColumn<BackupInfo>[] = [
    {
      key: 'fileName',
      header: 'الملف',
      render: (row) => (
        <div>
          <div style={{ fontWeight: 700, fontSize: 12 }}>{row.fileName}</div>
          <div className="erp-muted ltr" style={{ fontSize: 10.5, textAlign: 'right' }}>
            {row.path}
          </div>
        </div>
      ),
    },
    {
      key: 'createdAt',
      header: 'التاريخ',
      render: (row) => <span style={{ fontSize: 12 }}>{dateTime(row.createdAt, config)}</span>,
    },
    {
      key: 'sizeBytes',
      header: 'الحجم',
      align: 'end',
      render: (row) => <span className="mono">{formatBytes(row.sizeBytes)}</span>,
    },
  ];

  const currentConfig = payload?.config ?? config;
  const device = payload?.device ?? null;

  return (
    <div className="pos-page pos-page--narrow">
      <div className="pos-page-head">
        <div>
          <h1 className="pos-page-title">إعدادات الجهاز</h1>
          <p className="pos-page-subtitle">
            بيانات التسجيل، ترويسة الإيصال، النسخ الاحتياطية، والطابعات — الحساب الحالي: {session.cashier.fullName}
          </p>
        </div>
        <Button variant="secondary" onClick={() => void load()} loading={loading}>
          تحديث
        </Button>
      </div>

      <div className="two-col two-col--equal">
        <Card title="معلومات الجهاز والتسجيل" padded>
          <div className="detail-list" style={{ fontSize: 12.5 }}>
            <div>
              <strong>الجهاز:</strong> {device ? `${device.name} (${device.code})` : '—'}
            </div>
            <div>
              <strong>الفرع:</strong> {device?.branchName || '—'} · <strong>رقم التسجيل:</strong>{' '}
              <span className="ltr">{device?.registrationSeq ?? '—'}</span>
            </div>
            <div>
              <strong>معرّف الجهاز:</strong>{' '}
              <span className="ltr" style={{ fontSize: 11 }}>
                {device?.id ?? '—'}
              </span>
            </div>
            <div>
              <strong>عنوان الخادم:</strong> <span className="ltr">{payload?.baseUrl || '—'}</span>
            </div>
            <div>
              <strong>إصدارات:</strong> التطبيق {appInfo?.appVersion ?? '—'} · Electron{' '}
              <span className="ltr">{appInfo?.electronVersion ?? '—'}</span>
            </div>
            <div>
              <strong>إصدارات البيانات:</strong> الكتالوج v{payload?.catalogVersion ?? 0} · العقد v
              {payload?.contractVersion ?? 1} · المخطط v{payload?.schemaVersion ?? 1}
            </div>
            <div>
              <strong>الكتالوج المحلي:</strong> {payload?.counts.products ?? 0} منتج ·{' '}
              {payload?.counts.variants ?? 0} صنف (SKU)
            </div>
            <div>
              <strong>قاعدة البيانات:</strong>{' '}
              {appInfo?.encrypted ? (
                <Badge tone="success">مشفرة (SQLCipher)</Badge>
              ) : (
                <Badge tone="warning">مفتاح محلي</Badge>
              )}
              <div className="erp-muted ltr" style={{ fontSize: 10.5, marginTop: 2, textAlign: 'right' }}>
                {appInfo?.databasePath ?? '—'}
              </div>
            </div>
            <div>
              <strong>معاملات الأسعار:</strong> {currentConfig.pricesIncludeTax ? 'شاملة الضريبة' : 'غير شاملة الضريبة'} ·
              الضريبة {currentConfig.vatRateBp / 100}% · حد الخصم {currentConfig.maxCashierDiscountBp / 100}%
            </div>
            <div>
              <strong>العملة:</strong> {currentConfig.currency} · <strong>المنطقة الزمنية:</strong>{' '}
              <span className="ltr">{currentConfig.timezone}</span>
            </div>
          </div>
          <div className="pos-info-box" style={{ marginTop: 10 }}>
            إعدادات الضريبة والعملة وحدود الخصم تُدار مركزياً من لوحة تحكم الخادم وتُحدَّث تلقائياً عند تغيّر الكتالوج.
          </div>
        </Card>

        <Card title="عنوان خادم المزامنة" padded>
          <div className="modal-stack">
            <Field
              label="عنوان الخادم (Base URL)"
              hint="استخدم العنوان الذي يصل إليه هذا الجهاز على الشبكة، مثل http://192.168.1.10:4000 أو https://erp.example.com"
            >
              <Input
                className="ltr"
                value={baseUrlInput}
                onChange={(event) => setBaseUrlInput(event.target.value)}
                placeholder="http://localhost:4000"
                dir="ltr"
              />
            </Field>
            <div>
              <Button onClick={() => void saveBaseUrl()} loading={baseUrlSaving}>
                حفظ عنوان الخادم
              </Button>
            </div>
            <div className="pos-info-box">
              لا يؤثر تغيير العنوان على العمليات المحلية أو المخصصات؛ يُستخدم فقط في الاتصال بالخادم عند المزامنة.
              لا يمكن إعادة تسجيل الجهاز من هنا إلا بعد إعادة تهيئة قاعدة البيانات من الإدارة.
            </div>
          </div>
        </Card>
      </div>

      <Card title="بيانات الإيصال والترويسة" padded>
        <div className="form-grid">
          <Field label="اسم النشاط التجاري" required>
            <Input
              value={receiptForm.companyName}
              onChange={(event) => setReceiptForm((f) => ({ ...f, companyName: event.target.value }))}
              maxLength={120}
            />
          </Field>
          <Field label="الرقم الضريبي">
            <Input
              className="ltr"
              value={receiptForm.taxNumber}
              onChange={(event) => setReceiptForm((f) => ({ ...f, taxNumber: event.target.value }))}
              maxLength={40}
            />
          </Field>
          <Field label="رقم الهاتف">
            <Input
              className="ltr"
              value={receiptForm.phone}
              onChange={(event) => setReceiptForm((f) => ({ ...f, phone: event.target.value }))}
              maxLength={30}
            />
          </Field>
          <Field label="العنوان">
            <Input
              value={receiptForm.address}
              onChange={(event) => setReceiptForm((f) => ({ ...f, address: event.target.value }))}
              maxLength={180}
            />
          </Field>
          <Field label="نص أسفل الإيصال" className="span-2">
            <Textarea
              value={receiptForm.receiptFooter}
              onChange={(event) => setReceiptForm((f) => ({ ...f, receiptFooter: event.target.value }))}
              rows={2}
              maxLength={300}
            />
          </Field>
        </div>
        <div style={{ marginTop: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Button onClick={() => void saveReceipt()} loading={receiptSaving}>
            حفظ بيانات الإيصال
          </Button>
          <span className="erp-muted" style={{ fontSize: 11.5 }}>
            تُطبَّق هذه البيانات على الإيصالات المطبوعة من هذا الجهاز فقط.
          </span>
        </div>
      </Card>

      <div className="two-col two-col--equal">
        <Card
          title="النسخ الاحتياطية المحلية"
          padded={false}
          actions={
            <div style={{ display: 'flex', gap: 6 }}>
              <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
                تحديث
              </Button>
              <Button size="sm" onClick={() => void createBackup()} loading={backupCreating}>
                إنشاء نسخة الآن
              </Button>
            </div>
          }
        >
          <DataTable
            columns={backupColumns}
            rows={backups}
            rowKey={(row) => row.fileName}
            dense
            empty={
              <div style={{ padding: 22, textAlign: 'center' }}>
                <div style={{ fontWeight: 700, color: 'var(--erp-text-soft)' }}>لا توجد نسخ احتياطية بعد</div>
                <div className="erp-muted" style={{ fontSize: 12, marginTop: 4 }}>
                  اضغط «إنشاء نسخة الآن» لأخذ نسخة متسقة مشفرة من قاعدة البيانات المحلية.
                </div>
              </div>
            }
          />
          <div className="pos-info-box" style={{ margin: 12 }}>
            تُحفظ النسخ داخل مجلد بيانات التطبيق (userData/backups). يُنصح بأخذ نسخة نهاية كل يوم عمل ونسخها على
            وسيط خارجي دورياً. تُنشأ النسخة عبر واجهة SQLite Backup الآمنة أثناء عمل الجهاز.
          </div>
        </Card>

        <Card
          title="الطابعات المتاحة"
          padded
          actions={
            <Button variant="secondary" size="sm" onClick={() => void loadPrinters()} loading={printersLoading}>
              فحص الطابعات
            </Button>
          }
        >
          {printers.length === 0 ? (
            <div className="pos-info-box">
              {printersLoading
                ? 'جارٍ فحص طابعات النظام…'
                : 'اضغط «فحص الطابعات» لعرض الطابعات المثبتة على نظام التشغيل. تُطبع الإيصالات عبر نافذة الطباعة مع إمكانية اختيار طابعة الإيصالات الحرارية.'}
            </div>
          ) : (
            <div className="return-checks">
              {printers.map((printer) => (
                <div key={printer.name} className="payment-line">
                  <span style={{ fontWeight: 600 }}>{printer.name}</span>
                  {printer.isDefault ? <Badge tone="success">الافتراضية</Badge> : <Badge>متاحة</Badge>}
                </div>
              ))}
            </div>
          )}
          <div className="pos-info-box" style={{ marginTop: 10 }}>
            عند الضغط على «طباعة» في الإيصال تظهر نافذة الطباعة في نظام التشغيل؛ اختر طابعة الإيصالات الحرارية واضبط
            حجم الورق (80mm) مرة واحدة إن لزم.
          </div>
        </Card>
      </div>

      <Card title="الحساب" padded>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 700 }}>{session.cashier.fullName}</div>
            <div className="erp-muted" style={{ fontSize: 12 }}>
              <span className="ltr">{session.cashier.username}</span> · دخل منذ {dateTime(session.loggedInAt, config)}
            </div>
          </div>
          <Button variant="danger" onClick={() => void logout()} loading={loggingOut}>
            تسجيل الخروج
          </Button>
        </div>
        <div className="pos-warn-box" style={{ marginTop: 10 }}>
          تسجيل الخروج ينهي جلسة الكاشير على هذا الجهاز. إذا كانت هناك وردية مفتوحة تبقى كما هي ويمكن استكمالها عند
          تسجيل الدخول مجدداً أو إغلاقها من أي كاشير آخر.
        </div>
      </Card>
    </div>
  );
}
