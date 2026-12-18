import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, Field, Input } from '@erp/ui';
import { api, errorMessage } from '../api/client';
import { useAuth } from '../store/auth';

const PASSWORD_RULES = [
  { test: (value: string) => value.length >= 10, label: '10 أحرف على الأقل' },
  { test: (value: string) => /[A-Za-z]/.test(value), label: 'حرف واحد على الأقل' },
  { test: (value: string) => /\d/.test(value), label: 'رقم واحد على الأقل' },
];

export function ChangePasswordPage() {
  const navigate = useNavigate();
  const user = useAuth((state) => state.user);
  const clearSession = useAuth((state) => state.clearSession);
  const forced = Boolean(user?.mustChangePassword);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const rulesOk = PASSWORD_RULES.every((rule) => rule.test(newPassword));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    if (!currentPassword || !newPassword) {
      setError('يرجى إدخال كلمة المرور الحالية والجديدة');
      return;
    }
    if (!rulesOk) {
      setError('كلمة المرور الجديدة لا تستوفي متطلبات السياسة');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('تأكيد كلمة المرور غير مطابق');
      return;
    }
    setSubmitting(true);
    try {
      await api.post('/auth/change-password', { currentPassword, newPassword });
      setDone(true);
      clearSession();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="login-screen">
      <section className="login-hero">
        <div className="login-hero__brand">
          <div className="app-brand__mark">ت</div>
          <div>{useAuth.getState().user ? 'منظومة إدارة التجزئة' : 'منظومة إدارة التجزئة'}</div>
        </div>
        <div className="login-hero__body">
          <h1>{forced ? 'تغيير كلمة المرور مطلوب' : 'تغيير كلمة المرور'}</h1>
          <p>
            لحماية حسابك، اختر كلمة مرور لا تقل عن 10 أحرف وتحتوي على حرف ورقم على الأقل، ولا تُعاد استخدام كلمة المرور المؤقتة.
          </p>
        </div>
        <div className="login-hero__foot">سيتم إنهاء جميع الجلسات النشطة بعد تغيير كلمة المرور</div>
      </section>
      <section className="login-panel">
        <div className="login-card" style={{ maxWidth: 470 }}>
          <h1 className="login-card__title">{forced ? 'يجب تغيير كلمة المرور قبل المتابعة' : 'تحديث كلمة المرور'}</h1>
          <p className="login-card__subtitle">
            {user ? `${user.fullName} (${user.username})` : ''}
          </p>

          {done ? (
            <div className="page-stack">
              <div className="form-success">تم تغيير كلمة المرور بنجاح. يرجى تسجيل الدخول مجدداً بكلمة المرور الجديدة.</div>
              <Button size="lg" block onClick={() => navigate('/login', { replace: true, state: { message: 'تم تغيير كلمة المرور. سجّل الدخول بكلمة المرور الجديدة' } })}>
                الذهاب إلى تسجيل الدخول
              </Button>
            </div>
          ) : (
            <form className="login-card__form" onSubmit={submit} noValidate>
              <Field label="كلمة المرور الحالية" htmlFor="cp-current" required>
                <Input
                  id="cp-current"
                  type="password"
                  dir="ltr"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  disabled={submitting}
                  autoFocus
                />
              </Field>
              <Field label="كلمة المرور الجديدة" htmlFor="cp-new" required>
                <Input
                  id="cp-new"
                  type="password"
                  dir="ltr"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  disabled={submitting}
                />
              </Field>
              <div className="tag-list" style={{ marginTop: -8 }}>
                {PASSWORD_RULES.map((rule) => {
                  const ok = rule.test(newPassword);
                  return (
                    <span key={rule.label} className={`erp-badge erp-badge--${ok ? 'success' : 'neutral'}`}>
                      {ok ? '✓' : '○'} {rule.label}
                    </span>
                  );
                })}
              </div>
              <Field label="تأكيد كلمة المرور الجديدة" htmlFor="cp-confirm" required>
                <Input
                  id="cp-confirm"
                  type="password"
                  dir="ltr"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  disabled={submitting}
                />
              </Field>
              {error ? <div className="login-card__error" role="alert">{error}</div> : null}
              <Button type="submit" size="lg" block loading={submitting}>
                حفظ كلمة المرور الجديدة
              </Button>
              {!forced ? (
                <Button variant="ghost" type="button" onClick={() => navigate(-1)} disabled={submitting}>
                  رجوع
                </Button>
              ) : (
                <Button variant="ghost" type="button" onClick={clearSession} disabled={submitting}>
                  تسجيل الخروج
                </Button>
              )}
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
