import { useState, type FormEvent } from 'react';
import { Button, Field, Input, Textarea } from '@erp/ui';
import type { CashierSession, DeviceInfo, PosConfig, ShiftView } from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { money, parseMoneyInput } from '../lib/format';

export function OpenShiftScreen({
  session,
  config,
  device,
  onOpened,
  onLogout,
}: {
  session: CashierSession;
  config: PosConfig;
  device?: DeviceInfo;
  onOpened: (shift: ShiftView) => void;
  onLogout: () => void;
}) {
  const digits = config.currencyFractionDigits;
  const [floatInput, setFloatInput] = useState('0');
  const [registerName, setRegisterName] = useState(device?.name ?? '');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const openingFloatMinor = parseMoneyInput(floatInput, digits);
    if (openingFloatMinor === null || openingFloatMinor < 0) {
      setError('أدخل مبلغ العهدة الافتتاحية بشكل صحيح (مثال: 500.00)');
      return;
    }
    setSubmitting(true);
    try {
      const shift = await call<ShiftView>('shifts.open', {
        openingFloatMinor,
        registerName: registerName.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      onOpened(shift);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="pos-center-screen">
      <form className="pos-auth-card" onSubmit={(event) => void submit(event)}>
        <div className="pos-brand">
          <div className="pos-brand__mark">ن</div>
          <div>
            <div className="pos-brand__title">{config.companyName}</div>
            <div className="pos-brand__subtitle">
              {device ? `${device.branchName || 'الفرع'} · ${device.name}` : 'نقطة البيع'}
            </div>
          </div>
        </div>

        <h1 className="pos-auth-heading">فتح وردية جديدة</h1>
        <p className="pos-auth-desc">
          مرحباً {session.cashier.fullName}. حدّد النقدية الموجودة في الدرج عند بداية الوردية (العهدة الافتتاحية)
          ثم ابدأ البيع.
        </p>

        {error ? (
          <div className="pos-error-box" role="alert" style={{ marginBottom: 12 }}>
            {error}
          </div>
        ) : null}

        <div className="form-grid">
          <Field label={`العهدة الافتتاحية (${config.currency})`} required className="span-2" hint="النقدية الموجودة فعلياً في درج الكاشير قبل أول عملية بيع">
            <Input
              className="ltr"
              value={floatInput}
              onChange={(event) => setFloatInput(event.target.value)}
              inputMode="decimal"
              style={{ fontSize: 18, fontWeight: 700, height: 46 }}
              autoFocus
            />
          </Field>
          <Field label="اسم الصندوق / الكاشير" className="span-2">
            <Input
              value={registerName}
              onChange={(event) => setRegisterName(event.target.value)}
              placeholder="مثال: كاشير 1"
              maxLength={80}
            />
          </Field>
          <Field label="ملاحظات (اختياري)" className="span-2">
            <Textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={2} />
          </Field>
        </div>

        <div style={{ marginTop: 12, fontSize: 12, color: 'var(--erp-muted)' }}>
          مثال: {money(50000, config)} تعني {money(50000, config)} نقداً في الدرج.
        </div>

        <div style={{ marginTop: 16, display: 'flex', gap: 8 }}>
          <Button type="submit" style={{ flex: 1 }} size="lg" loading={submitting} disabled={submitting}>
            فتح الوردية وبدء البيع
          </Button>
          <Button variant="ghost" type="button" onClick={onLogout} disabled={submitting}>
            خروج
          </Button>
        </div>
        <div className="pos-auth-footer">
          <span>لا يمكن إجراء مبيعات أو مرتجعات دون وردية مفتوحة</span>
        </div>
      </form>
    </div>
  );
}
