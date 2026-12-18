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
  KeyValue,
  Modal,
  PageHeader,
  Select,
  Tabs,
  Textarea,
  useToast,
} from '@erp/ui';
import { api, errorMessage } from '../api/client';
import { ActiveBadge, AsyncBlock, StatusBadge } from '../components/common';
import { formatDate, formatDateTime, formatMoney, formatNumber, fromMinor, toMinor } from '../lib/format';
import { useAuth } from '../store/auth';

interface CompanySettings {
  name: string;
  legalName: string;
  taxNumber: string;
  commercialRegister: string;
  phone: string;
  email: string;
  address: string;
  currency: string;
  vatRateBp: number;
  pricesIncludeTax: boolean;
  numberingSystem: 'latn' | 'arab';
  timezone: string;
  invoiceFooter: string;
  receiptFooter: string;
  maxCashierDiscountBp: number;
  loyaltyPointsPerCurrencyUnit: number;
}

interface BranchRow {
  id: string;
  code: string;
  name: string;
  address: string;
  phone: string;
  managerName: string;
  isActive: boolean;
  warehouse: { id: string; code: string; name: string } | null;
  createdAt: string;
}

interface FiscalYearRow {
  _id: string;
  year: number;
  startDate: string;
  endDate: string;
  status: string;
  periods?: unknown[];
}

interface PeriodRow {
  _id: string;
  year: number;
  month: number;
  name?: string;
  startDate: string;
  endDate: string;
  status: string;
}

export function SettingsPage() {
  const hasPermission = useAuth((state) => state.hasPermission);
  const canBranches = hasPermission('branches.read');
  const [tab, setTab] = useState('company');
  const tabs = [
    { key: 'company', label: 'بيانات المنشأة والضريبة' },
    ...(canBranches ? [{ key: 'branches', label: 'الفروع' }] : []),
    { key: 'fiscal', label: 'السنوات والفترات المالية' },
  ];
  return (
    <div className="page-stack">
      <PageHeader title="الإعدادات" subtitle="بيانات المنشأة، إعدادات الضريبة والترقيم، الفروع، والسنوات المالية" />
      <Tabs items={tabs} active={tab} onChange={setTab} />
      {tab === 'company' ? <CompanyTab /> : null}
      {tab === 'branches' && canBranches ? <BranchesTab /> : null}
      {tab === 'fiscal' ? <FiscalTab /> : null}
    </div>
  );
}

function CompanyTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('settings.write');
  const query = useQuery({
    queryKey: ['settings-company'],
    queryFn: () => api.get<CompanySettings>('/settings/company'),
  });
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState<CompanySettings>({
    name: '', legalName: '', taxNumber: '', commercialRegister: '', phone: '', email: '', address: '',
    currency: 'EGP', vatRateBp: 1400, pricesIncludeTax: true, numberingSystem: 'latn', timezone: 'Africa/Cairo',
    invoiceFooter: '', receiptFooter: '', maxCashierDiscountBp: 500, loyaltyPointsPerCurrencyUnit: 1,
  });
  const [error, setError] = useState('');

  useEffect(() => {
    if (query.data && !loaded) {
      setForm({
        name: query.data.name ?? '',
        legalName: query.data.legalName ?? '',
        taxNumber: query.data.taxNumber ?? '',
        commercialRegister: query.data.commercialRegister ?? '',
        phone: query.data.phone ?? '',
        email: query.data.email ?? '',
        address: query.data.address ?? '',
        currency: query.data.currency ?? 'EGP',
        vatRateBp: query.data.vatRateBp ?? 1400,
        pricesIncludeTax: query.data.pricesIncludeTax ?? true,
        numberingSystem: query.data.numberingSystem ?? 'latn',
        timezone: query.data.timezone ?? 'Africa/Cairo',
        invoiceFooter: query.data.invoiceFooter ?? '',
        receiptFooter: query.data.receiptFooter ?? '',
        maxCashierDiscountBp: query.data.maxCashierDiscountBp ?? 500,
        loyaltyPointsPerCurrencyUnit: query.data.loyaltyPointsPerCurrencyUnit ?? 1,
      });
      setLoaded(true);
    }
  }, [query.data, loaded]);

  const mutation = useMutation({
    mutationFn: () => api.put('/settings/company', { ...form, name: form.name.trim() }),
    onSuccess: () => {
      toast.success('تم حفظ إعدادات المنشأة');
      setError('');
      void queryClient.invalidateQueries({ queryKey: ['settings-company'] });
      void queryClient.invalidateQueries({ queryKey: ['settings-branch'] });
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const set = <K extends keyof CompanySettings>(key: K, value: CompanySettings[K]) => setForm((current) => ({ ...current, [key]: value }));

  const submit = () => {
    setError('');
    if (form.name.trim().length < 2) { setError('اسم المنشأة مطلوب'); return; }
    if (!/^[A-Za-z]{3}$/.test(form.currency.trim())) { setError('رمز العملة يجب أن يكون 3 أحرف إنجليزية (مثل EGP)'); return; }
    if (!Number.isInteger(form.vatRateBp) || form.vatRateBp < 0 || form.vatRateBp > 10000) { setError('نسبة الضريبة يجب أن تكون بين 0 و 10000 نقطة أساس'); return; }
    if (!Number.isInteger(form.maxCashierDiscountBp) || form.maxCashierDiscountBp < 0 || form.maxCashierDiscountBp > 10000) { setError('حد خصم الكاشير غير صالح'); return; }
    mutation.mutate();
  };

  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      <div className="page-stack">
        <Card title="بيانات المنشأة">
          <div className="erp-grid-3">
            <Field label="اسم المنشأة" required><Input value={form.name} onChange={(e) => set('name', e.target.value)} disabled={!canWrite} /></Field>
            <Field label="الاسم القانوني"><Input value={form.legalName} onChange={(e) => set('legalName', e.target.value)} disabled={!canWrite} /></Field>
            <Field label="الرقم الضريبي"><Input value={form.taxNumber} onChange={(e) => set('taxNumber', e.target.value)} disabled={!canWrite} dir="ltr" /></Field>
            <Field label="السجل التجاري"><Input value={form.commercialRegister} onChange={(e) => set('commercialRegister', e.target.value)} disabled={!canWrite} dir="ltr" /></Field>
            <Field label="الهاتف"><Input value={form.phone} onChange={(e) => set('phone', e.target.value)} disabled={!canWrite} dir="ltr" /></Field>
            <Field label="البريد الإلكتروني"><Input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} disabled={!canWrite} dir="ltr" /></Field>
          </div>
          <div style={{ marginTop: 12 }}>
            <Field label="العنوان"><Input value={form.address} onChange={(e) => set('address', e.target.value)} disabled={!canWrite} /></Field>
          </div>
        </Card>

        <Card title="الإعدادات المحاسبية والضريبية">
          <div className="erp-grid-3">
            <Field label="رمز العملة" required hint="3 أحرف إنجليزية، مثل EGP">
              <Input value={form.currency} onChange={(e) => set('currency', e.target.value.toUpperCase().slice(0, 3))} disabled={!canWrite} dir="ltr" />
            </Field>
            <Field label="نسبة ضريبة القيمة المضافة (نقطة أساس)" required hint={`${formatNumber(form.vatRateBp / 100, undefined, { maximumFractionDigits: 2 })}% — مثال: 1400 = 14%`}>
              <Input type="number" min={0} max={10000} step={1} value={form.vatRateBp} onChange={(e) => set('vatRateBp', Number(e.target.value))} disabled={!canWrite} />
            </Field>
            <Field label="نظام الترقيم">
              <Select
                value={form.numberingSystem}
                onChange={(e) => set('numberingSystem', e.target.value as 'latn' | 'arab')}
                disabled={!canWrite}
                options={[
                  { value: 'latn', label: 'أرقام لاتينية (1234)' },
                  { value: 'arab', label: 'أرقام عربية-هندية (١٢٣٤)' },
                ]}
              />
            </Field>
            <Field label="المنطقة الزمنية">
              <Select
                value={form.timezone}
                onChange={(e) => set('timezone', e.target.value)}
                disabled={!canWrite}
                options={[
                  { value: 'Africa/Cairo', label: 'القاهرة (Africa/Cairo)' },
                  { value: 'Asia/Riyadh', label: 'الرياض (Asia/Riyadh)' },
                  { value: 'Asia/Dubai', label: 'دبي (Asia/Dubai)' },
                  { value: 'Asia/Kuwait', label: 'الكويت (Asia/Kuwait)' },
                  { value: 'Asia/Amman', label: 'عمّان (Asia/Amman)' },
                ]}
              />
            </Field>
            <Field label="حد خصم الكاشير (نقطة أساس)" hint={`${formatNumber(form.maxCashierDiscountBp / 100, undefined, { maximumFractionDigits: 2 })}% كحد أقصى للخصم من نقطة البيع`}>
              <Input type="number" min={0} max={10000} step={1} value={form.maxCashierDiscountBp} onChange={(e) => set('maxCashierDiscountBp', Number(e.target.value))} disabled={!canWrite} />
            </Field>
            <Field label="نقاط الولاء لكل وحدة عملة" hint="عدد النقاط المكتسبة لكل 1 جنيه من قيمة الفاتورة">
              <Input type="number" min={0} max={1000} step={1} value={form.loyaltyPointsPerCurrencyUnit} onChange={(e) => set('loyaltyPointsPerCurrencyUnit', Number(e.target.value))} disabled={!canWrite} />
            </Field>
          </div>
          <div style={{ marginTop: 12 }}>
            <Checkbox
              label="أسعار المنتجات شاملة ضريبة القيمة المضافة (يُفصل الضريبة من السعر عند البيع)"
              checked={form.pricesIncludeTax}
              disabled={!canWrite}
              onChange={(e) => set('pricesIncludeTax', e.target.checked)}
            />
          </div>
        </Card>

        <Card title="تذييل المستندات المطبوعة">
          <div className="erp-grid-2">
            <Field label="تذييل الفاتورة (PDF والإيصالات)">
              <Textarea value={form.invoiceFooter} onChange={(e) => set('invoiceFooter', e.target.value)} disabled={!canWrite} />
            </Field>
            <Field label="تذييل إيصال نقطة البيع">
              <Textarea value={form.receiptFooter} onChange={(e) => set('receiptFooter', e.target.value)} disabled={!canWrite} />
            </Field>
          </div>
        </Card>

        {error ? <div className="form-error">{error}</div> : null}
        {canWrite ? (
          <div className="inline-actions">
            <Button loading={mutation.isPending} onClick={submit}>حفظ الإعدادات</Button>
            <Button
              variant="secondary"
              onClick={() => {
                setLoaded(false);
                void query.refetch();
              }}
            >
              إلغاء التعديلات
            </Button>
          </div>
        ) : (
          <div className="erp-muted" style={{ fontSize: 12.5 }}>تعديل الإعدادات يتطلب صلاحية إدارة الإعدادات.</div>
        )}
      </div>
    </AsyncBlock>
  );
}

// ---------------------------------------------------------------------------
// الفروع
// ---------------------------------------------------------------------------

function BranchesTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('branches.write');
  const [editing, setEditing] = useState<BranchRow | 'new' | null>(null);

  const query = useQuery({
    queryKey: ['branches'],
    queryFn: () => api.get<BranchRow[]>('/branches'),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <span className="erp-muted" style={{ fontSize: 13 }}>لكل فرع مخزن واحد مستقل تُحتسب فيه أرصدة المخزون والمخصصات.</span>
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setEditing('new')}>فرع جديد</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<BranchRow>
            rows={query.data ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد فروع</div>}
            columns={[
              { key: 'code', header: 'الكود', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.code}</span> },
              { key: 'name', header: 'اسم الفرع', render: (row) => <span style={{ fontWeight: 700 }}>{row.name}</span> },
              { key: 'managerName', header: 'المدير', render: (row) => row.managerName || '—' },
              { key: 'phone', header: 'الهاتف', render: (row) => <span className="ltr">{row.phone || '—'}</span> },
              { key: 'address', header: 'العنوان', render: (row) => row.address || '—' },
              { key: 'warehouse', header: 'المخزن', render: (row) => (row.warehouse ? <span>{row.warehouse.name} <span className="erp-muted ltr">({row.warehouse.code})</span></span> : '—') },
              { key: 'isActive', header: 'الحالة', render: (row) => <ActiveBadge active={row.isActive} /> },
              {
                key: 'actions',
                header: 'إجراءات',
                render: (row) => (canWrite ? <Button size="sm" variant="secondary" onClick={() => setEditing(row)}>تعديل</Button> : null),
              },
            ]}
          />
        </AsyncBlock>
      </Card>

      {editing ? (
        <BranchFormModal
          branch={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void queryClient.invalidateQueries({ queryKey: ['branches'] });
            toast.success('تم حفظ الفرع');
          }}
        />
      ) : null}
    </div>
  );
}

function BranchFormModal({ branch, onClose, onSaved }: { branch: BranchRow | null; onClose: () => void; onSaved: () => void }) {
  const [code, setCode] = useState(branch?.code ?? '');
  const [name, setName] = useState(branch?.name ?? '');
  const [address, setAddress] = useState(branch?.address ?? '');
  const [phone, setPhone] = useState(branch?.phone ?? '');
  const [managerName, setManagerName] = useState(branch?.managerName ?? '');
  const [warehouseName, setWarehouseName] = useState('');
  const [isActive, setIsActive] = useState(branch?.isActive ?? true);
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () => {
      const payload: Record<string, unknown> = {
        code: code.trim(),
        name: name.trim(),
        address: address.trim() || undefined,
        phone: phone.trim() || undefined,
        managerName: managerName.trim() || undefined,
        isActive,
      };
      if (!branch && warehouseName.trim()) payload.warehouseName = warehouseName.trim();
      return branch ? api.patch(`/branches/${branch.id}`, payload) : api.post('/branches', payload);
    },
    onSuccess: onSaved,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={branch ? `تعديل الفرع: ${branch.name}` : 'فرع جديد'}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (code.trim().length < 1) { setError('كود الفرع مطلوب'); return; }
              if (name.trim().length < 2) { setError('اسم الفرع مطلوب'); return; }
              mutation.mutate();
            }}
          >
            حفظ
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-2">
          <Field label="كود الفرع" required><Input value={code} onChange={(e) => setCode(e.target.value)} dir="ltr" /></Field>
          <Field label="اسم الفرع" required><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="اسم المدير"><Input value={managerName} onChange={(e) => setManagerName(e.target.value)} /></Field>
          <Field label="الهاتف"><Input value={phone} onChange={(e) => setPhone(e.target.value)} dir="ltr" /></Field>
        </div>
        <Field label="العنوان"><Input value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
        {!branch ? (
          <Field label="اسم المخزن (اختياري)" hint="يُنشأ مخزن افتراضي للفرع تلقائياً إن تُرك فارغاً">
            <Input value={warehouseName} onChange={(e) => setWarehouseName(e.target.value)} />
          </Field>
        ) : null}
        <Checkbox label="فرع نشط" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// السنوات والفترات المالية
// ---------------------------------------------------------------------------

function FiscalTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('settings.write') || hasPermission('accounting.close');
  const [createOpen, setCreateOpen] = useState(false);

  const yearsQuery = useQuery({
    queryKey: ['fiscal-years'],
    queryFn: () => api.get<FiscalYearRow[]>('/settings/fiscal-years'),
  });
  const periodsQuery = useQuery({
    queryKey: ['fiscal-periods'],
    queryFn: () => api.get<PeriodRow[]>('/settings/periods'),
  });

  const years = yearsQuery.data ?? [];
  const periods = periodsQuery.data ?? [];

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <span className="erp-muted" style={{ fontSize: 13 }}>تُنشأ الفترات الشهرية تلقائياً مع السنة المالية. تُقفل الفترات من شاشة المحاسبة بعد مراجعة القيود.</span>
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setCreateOpen(true)}>سنة مالية جديدة</Button> : null}
        </div>
      </Card>
      <Card title="السنوات المالية" padded={false}>
        <AsyncBlock isLoading={yearsQuery.isLoading} error={yearsQuery.error} onRetry={() => void yearsQuery.refetch()}>
          <DataTable<FiscalYearRow>
            rows={years}
            rowKey={(row) => String(row._id ?? row.year)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد سنوات مالية</div>}
            columns={[
              { key: 'year', header: 'السنة', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{row.year}</span> },
              { key: 'startDate', header: 'تبدأ', render: (row) => formatDate(row.startDate) },
              { key: 'endDate', header: 'تنتهي', render: (row) => formatDate(row.endDate) },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status === 'open' ? 'open_period' : row.status} /> },
            ]}
          />
        </AsyncBlock>
      </Card>
      <Card title="الفترات المحاسبية" padded={false}>
        <AsyncBlock isLoading={periodsQuery.isLoading} error={periodsQuery.error} onRetry={() => void periodsQuery.refetch()}>
          <DataTable<PeriodRow>
            rows={periods}
            rowKey={(row) => String(row._id ?? `${row.year}-${row.month}`)}
            dense
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد فترات</div>}
            columns={[
              { key: 'year', header: 'السنة', render: (row) => <span className="num">{row.year}</span> },
              { key: 'month', header: 'الشهر', render: (row) => <span className="num">{row.month}</span> },
              { key: 'startDate', header: 'من', render: (row) => formatDate(row.startDate) },
              { key: 'endDate', header: 'إلى', render: (row) => formatDate(row.endDate) },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status === 'open' ? 'open_period' : row.status} /> },
            ]}
          />
        </AsyncBlock>
      </Card>

      {createOpen ? (
        <CreateFiscalYearModal
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            setCreateOpen(false);
            void queryClient.invalidateQueries({ queryKey: ['fiscal-years'] });
            void queryClient.invalidateQueries({ queryKey: ['fiscal-periods'] });
            toast.success('تم إنشاء السنة المالية وفتراتها الشهرية');
          }}
        />
      ) : null}
    </div>
  );
}

function CreateFiscalYearModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const now = new Date();
  const [year, setYear] = useState(String(now.getFullYear()));
  const [startDate, setStartDate] = useState(`${now.getFullYear()}-01-01`);
  const [endDate, setEndDate] = useState(`${now.getFullYear()}-12-31`);
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () => api.post('/settings/fiscal-years', { year: Number(year), startDate, endDate }),
    onSuccess: onCreated,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="إنشاء سنة مالية"
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              const y = Number(year);
              if (!Number.isInteger(y) || y < 2000 || y > 2100) { setError('أدخل سنة صحيحة بين 2000 و 2100'); return; }
              if (!startDate || !endDate) { setError('حدد تاريخي البداية والنهاية'); return; }
              if (new Date(startDate).getTime() >= new Date(endDate).getTime()) { setError('تاريخ البداية يجب أن يسبق تاريخ النهاية'); return; }
              mutation.mutate();
            }}
          >
            إنشاء
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <Field label="السنة" required><Input type="number" value={year} onChange={(e) => setYear(e.target.value)} /></Field>
        <div className="erp-grid-2">
          <Field label="تاريخ البداية" required><Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} /></Field>
          <Field label="تاريخ النهاية" required><Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} /></Field>
        </div>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

void Badge; void KeyValue; void formatDateTime; void formatMoney; void fromMinor; void toMinor;
