import { useCallback, useEffect, useState } from 'react';
import { Button, Field, Input, Modal, Spinner, Textarea, useToast } from '@erp/ui';
import type { CustomerView, PosConfig } from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { minorToAmountInput, money, parseMoneyInput } from '../lib/format';
import { PosCallError } from '../lib/pos';

export function CustomerDialog({
  open,
  config,
  selectedId,
  onClose,
  onSelect,
}: {
  open: boolean;
  config: PosConfig;
  selectedId?: string | null;
  onClose: () => void;
  onSelect: (customer: CustomerView) => void;
}) {
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [customers, setCustomers] = useState<CustomerView[]>([]);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<'search' | 'create'>('search');
  const [form, setForm] = useState({ name: '', phone: '', creditLimit: '0', address: '', notes: '' });
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const digits = config.currencyFractionDigits;

  const search = useCallback(async (text: string) => {
    setLoading(true);
    try {
      const rows = await call<CustomerView[]>('customers.search', { query: text, limit: 50 });
      setCustomers(rows);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    setMode('search');
    setFormError(null);
    setForm({ name: '', phone: '', creditLimit: '0', address: '', notes: '' });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => void search(query), 180);
    return () => window.clearTimeout(timer);
  }, [open, query, search]);

  const submitCreate = async () => {
    setFormError(null);
    const name = form.name.trim();
    if (name.length < 2) {
      setFormError('اسم العميل مطلوب (حرفان على الأقل)');
      return;
    }
    const phone = form.phone.trim();
    if (phone && !/^[0-9+\-\s]{7,20}$/.test(phone)) {
      setFormError('رقم الهاتف غير صالح (7 إلى 20 رقماً)');
      return;
    }
    const creditLimitMinor = parseMoneyInput(form.creditLimit, digits) ?? 0;
    setSaving(true);
    try {
      const created = await call<CustomerView>('customers.create', {
        name,
        phone: phone || undefined,
        creditLimitMinor,
        address: form.address.trim() || undefined,
        notes: form.notes.trim() || undefined,
      });
      toast.success(`تم إنشاء العميل ${created.name} محلياً وسيُزامن مع الخادم`);
      onSelect(created);
      onClose();
    } catch (error) {
      if (error instanceof PosCallError && error.code === 'CUSTOMER_PHONE_EXISTS') {
        setFormError('يوجد عميل مسجل بنفس رقم الهاتف؛ ابحث عنه واختره بدلاً من إنشائه');
      } else {
        setFormError(errorMessage(error));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={mode === 'search' ? 'اختيار العميل' : 'عميل جديد'}
      size="md"
      footer={
        mode === 'create' ? (
          <div className="modal-actions">
            <Button variant="ghost" onClick={() => setMode('search')} disabled={saving}>
              رجوع للبحث
            </Button>
            <Button onClick={() => void submitCreate()} loading={saving}>
              حفظ العميل
            </Button>
          </div>
        ) : (
          <div className="modal-actions">
            <Button variant="ghost" onClick={onClose}>
              إغلاق
            </Button>
            <Button variant="secondary" onClick={() => setMode('create')}>
              + عميل جديد (بدون إنترنت)
            </Button>
          </div>
        )
      }
    >
      {mode === 'search' ? (
        <div className="modal-stack">
          <Input
            placeholder="ابحث بالاسم أو الهاتف أو الكود…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            autoFocus
          />
          {loading ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 18 }}>
              <Spinner />
            </div>
          ) : customers.length === 0 ? (
            <div className="pos-info-box">
              لا يوجد عملاء مطابقون. يمكنك إنشاء عميل جديد محلياً حتى بدون اتصال بالإنترنت وسيُرسل للخادم عند
              المزامنة.
            </div>
          ) : (
            <div className="return-checks" style={{ maxHeight: 360, overflowY: 'auto' }}>
              {customers.map((customer) => (
                <button
                  key={customer.id}
                  type="button"
                  className={`cashier-card${selectedId === customer.id ? ' cashier-card--active' : ''}`}
                  style={{ textAlign: 'start' }}
                  onClick={() => {
                    onSelect(customer);
                    onClose();
                  }}
                >
                  <span className="cashier-card__name">{customer.name}</span>
                  <span className="cashier-card__meta">
                    {customer.phone ? <span className="ltr">{customer.phone}</span> : 'بدون هاتف'}
                    {customer.code ? ` · ${customer.code}` : ''}
                    {customer.pendingSync ? ' · بانتظار المزامنة' : ''}
                  </span>
                  <span className="cashier-card__meta">
                    مستحق: {money(customer.balanceMinor, config)} · الحد الائتماني:{' '}
                    {money(customer.creditLimitMinor, config)} · النقاط: {customer.loyaltyPoints}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="modal-stack">
          <div className="pos-info-box">
            يُنشأ العميل على هذا الجهاز أولاً ويُدرج حدث «عميل جديد» في صندوق الصادر ليُزامن مع الخادم تلقائياً.
          </div>
          {formError ? (
            <div className="pos-error-box" role="alert">
              {formError}
            </div>
          ) : null}
          <div className="form-grid">
            <Field label="اسم العميل" required className="span-2">
              <Input
                value={form.name}
                onChange={(event) => setForm((f) => ({ ...f, name: event.target.value }))}
                placeholder="مثال: أحمد محمد"
                autoFocus
              />
            </Field>
            <Field label="رقم الهاتف">
              <Input
                value={form.phone}
                onChange={(event) => setForm((f) => ({ ...f, phone: event.target.value }))}
                placeholder="01xxxxxxxxx"
                inputMode="tel"
                className="ltr"
              />
            </Field>
            <Field label={`الحد الائتماني (${config.currency})`}>
              <Input
                value={form.creditLimit}
                onChange={(event) => setForm((f) => ({ ...f, creditLimit: event.target.value }))}
                inputMode="decimal"
                className="ltr"
              />
            </Field>
            <Field label="العنوان" className="span-2">
              <Input
                value={form.address}
                onChange={(event) => setForm((f) => ({ ...f, address: event.target.value }))}
              />
            </Field>
            <Field label="ملاحظات" className="span-2">
              <Textarea value={form.notes} onChange={(event) => setForm((f) => ({ ...f, notes: event.target.value }))} />
            </Field>
          </div>
          <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>
            مثال على الحد الائتماني: {minorToAmountInput(100000, digits)} = {money(100000, config)}
          </div>
        </div>
      )}
    </Modal>
  );
}
