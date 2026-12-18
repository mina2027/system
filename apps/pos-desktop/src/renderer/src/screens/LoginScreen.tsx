import { useCallback, useEffect, useState } from 'react';
import { Button, Spinner } from '@erp/ui';
import type { Cashier, CashierSession, DeviceInfo } from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { toLatinDigits } from '@erp/localization';

const PAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

export function LoginScreen({
  cashiers,
  loading,
  device,
  companyName,
  onRefresh,
  onLogin,
}: {
  cashiers: Cashier[];
  loading: boolean;
  device?: DeviceInfo;
  companyName: string;
  onRefresh: () => Promise<void>;
  onLogin: (session: CashierSession) => void;
}) {
  const [selectedId, setSelectedId] = useState<string>('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (cashiers.length === 0) {
      setSelectedId('');
      return;
    }
    setSelectedId((current) => (cashiers.some((c) => c.id === current) ? current : cashiers[0]!.id));
  }, [cashiers]);

  const selected = cashiers.find((c) => c.id === selectedId) ?? null;

  const submit = useCallback(async () => {
    if (!selected) {
      setError('اختر الكاشير أولاً');
      return;
    }
    if (pin.length < 4) {
      setError('رمز الدخول يجب أن يكون من 4 إلى 6 أرقام');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const session = await call<CashierSession>('auth.login', { username: selected.username, pin });
      setPin('');
      onLogin(session);
    } catch (err) {
      setError(errorMessage(err));
      setPin('');
    } finally {
      setSubmitting(false);
    }
  }, [pin, selected, onLogin]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (submitting) return;
      const key = event.key;
      const digit = toLatinDigits(key);
      if (/^\d$/.test(digit)) {
        event.preventDefault();
        setError(null);
        setPin((current) => (current.length >= 6 ? current : current + digit));
      } else if (key === 'Backspace') {
        event.preventDefault();
        setPin((current) => current.slice(0, -1));
      } else if (key === 'Enter') {
        event.preventDefault();
        void submit();
      } else if (key === 'Escape') {
        setPin('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [submit, submitting]);

  const press = (digit: string) => {
    setError(null);
    setPin((current) => (current.length >= 6 ? current : current + digit));
  };

  return (
    <div className="pos-center-screen">
      <div className="pos-auth-card">
        <div className="pos-brand">
          <div className="pos-brand__mark">ن</div>
          <div>
            <div className="pos-brand__title">{companyName}</div>
            <div className="pos-brand__subtitle">
              {device ? `${device.branchName || 'الفرع'} · ${device.name}` : 'نقطة البيع'}
            </div>
          </div>
        </div>

        <h1 className="pos-auth-heading">تسجيل دخول الكاشير</h1>
        <p className="pos-auth-desc">اختر اسمك ثم أدخل رمز الدخول المكوَّن من 4 إلى 6 أرقام (يعمل دون اتصال).</p>

        {error ? (
          <div className="pos-error-box" role="alert" style={{ marginBottom: 12 }}>
            {error}
          </div>
        ) : null}

        {loading && cashiers.length === 0 ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
            <Spinner />
          </div>
        ) : cashiers.length === 0 ? (
          <div className="modal-stack">
            <div className="pos-warn-box">
              لا يوجد كاشيرات مسجلون على هذا الجهاز بعد. اطلب من الإدارة تعيين «رمز دخول نقطة البيع» للمستخدمين
              في لوحة التحكم ثم اضغط تحديث.
            </div>
            <Button variant="secondary" onClick={() => void onRefresh()}>
              تحديث قائمة الكاشيرات
            </Button>
          </div>
        ) : (
          <>
            <div className="cashier-list" role="listbox" aria-label="الكاشيرات">
              {cashiers.map((cashier) => (
                <button
                  key={cashier.id}
                  type="button"
                  role="option"
                  aria-selected={cashier.id === selectedId}
                  className={`cashier-card${cashier.id === selectedId ? ' cashier-card--active' : ''}`}
                  onClick={() => {
                    setSelectedId(cashier.id);
                    setPin('');
                    setError(null);
                  }}
                >
                  <span className="cashier-card__name">{cashier.fullName}</span>
                  <span className="cashier-card__meta ltr" style={{ textAlign: 'right' }}>
                    {cashier.username}
                  </span>
                  {!cashier.hasPin ? (
                    <span className="cashier-card__meta text-warning">لم يُعيَّن رمز دخول بعد</span>
                  ) : null}
                </button>
              ))}
            </div>

            <div className="pin-display" aria-label="رمز الدخول">
              {Array.from({ length: Math.max(4, pin.length) }).map((_, index) => (
                <span
                  key={index}
                  className={`pin-display__dot${index < pin.length ? ' pin-display__dot--filled' : ''}`}
                />
              ))}
            </div>

            <div className="pad-grid" style={{ marginBottom: 12 }}>
              {PAD_KEYS.map((digit) => (
                <button key={digit} type="button" className="pad-key" onClick={() => press(digit)} disabled={submitting}>
                  {digit}
                </button>
              ))}
              <button type="button" className="pad-key pad-key--soft" onClick={() => setPin('')} disabled={submitting}>
                مسح
              </button>
              <button type="button" className="pad-key" onClick={() => press('0')} disabled={submitting}>
                0
              </button>
              <button
                type="button"
                className="pad-key pad-key--soft"
                onClick={() => setPin((current) => current.slice(0, -1))}
                disabled={submitting}
                aria-label="حذف آخر رقم"
              >
                ⌫ حذف
              </button>
            </div>

            <Button block size="lg" onClick={() => void submit()} loading={submitting} disabled={!selected || submitting}>
              دخول{selected ? ` — ${selected.fullName}` : ''}
            </Button>
          </>
        )}

        <div className="pos-auth-footer">
          <span>يعمل الجهاز دون اتصال؛ ستُزامن العمليات تلقائياً عند توفر الشبكة</span>
        </div>
      </div>
    </div>
  );
}
