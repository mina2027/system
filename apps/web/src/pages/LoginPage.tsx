import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button, Field, Input } from '@erp/ui';
import { ar } from '@erp/localization';
import { ApiClientError, errorMessage } from '../api/client';
import { isMfaRequired, useAuth } from '../store/auth';

interface LocationState {
  from?: string;
  message?: string;
}

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state ?? {}) as LocationState;
  const login = useAuth((store) => store.login);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [mfaStep, setMfaStep] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info] = useState<string | null>(state.message ?? null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    if (!username.trim() || !password) {
      setError('يرجى إدخال اسم المستخدم وكلمة المرور');
      return;
    }
    if (mfaStep && !/^\d{6}$/.test(mfaCode.trim())) {
      setError('رمز التحقق يجب أن يتكون من 6 أرقام');
      return;
    }
    setSubmitting(true);
    try {
      const result = await login(username.trim(), password, mfaStep ? mfaCode.trim() : undefined);
      if (result.user.mustChangePassword) {
        navigate('/change-password', { replace: true });
        return;
      }
      const target = state.from && state.from !== '/login' ? state.from : '/';
      navigate(target, { replace: true });
    } catch (err) {
      if (isMfaRequired(err)) {
        setMfaStep(true);
        setError(null);
        return;
      }
      if (err instanceof ApiClientError && err.code === 'INVALID_MFA_CODE') {
        setError('رمز التحقق غير صحيح. تحقق من التطبيق وأعد المحاولة');
        return;
      }
      if (err instanceof ApiClientError && err.code === 'MFA_REQUIRED') {
        setMfaStep(true);
        return;
      }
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
          <div>
            <div>{ar.app.name}</div>
            <div style={{ fontSize: 12, fontWeight: 500, color: 'rgba(238,247,245,0.65)' }}>{ar.app.tagline}</div>
          </div>
        </div>
        <div className="login-hero__body">
          <h1>إدارة متكاملة لفروعك ومخازنك ونقاط بيعك</h1>
          <p>
            منظومة عربية موحّدة تجمع المبيعات والمخزون والمحاسبة والمشتريات والموارد البشرية، مع نقاط بيع تعمل
            دون اتصال وتُزامن بياناتها تلقائياً عند عودة الاتصال.
          </p>
          <div className="login-hero__points">
            <div className="login-hero__point">◆ مخصصات مخزون موقّعة رقمياً لكل جهاز</div>
            <div className="login-hero__point">◆ محاسبة مزدوجة القيد متوازنة دائماً</div>
            <div className="login-hero__point">◆ مزامنة دون اتصال بتسلسل صارم</div>
            <div className="login-hero__point">◆ تقارير مالية وتشغيلية فورية</div>
          </div>
        </div>
        <div className="login-hero__foot">جميع الواجهات والتقارير والرسائل باللغة العربية</div>
      </section>

      <section className="login-panel">
        <div className="login-card">
          <h1 className="login-card__title">{mfaStep ? ar.auth.mfaTitle : ar.auth.loginTitle}</h1>
          <p className="login-card__subtitle">
            {mfaStep ? ar.auth.mfaSubtitle : ar.auth.loginSubtitle}
          </p>

          {info && !error ? (
            <div className="form-success" style={{ marginBottom: 16 }}>{info}</div>
          ) : null}

          <form className="login-card__form" onSubmit={submit} noValidate>
            {!mfaStep ? (
              <>
                <Field label={ar.common.username} htmlFor="login-username" required>
                  <Input
                    id="login-username"
                    name="username"
                    autoComplete="username"
                    autoFocus
                    dir="ltr"
                    placeholder="اسم المستخدم"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    disabled={submitting}
                  />
                </Field>
                <Field label={ar.common.password} htmlFor="login-password" required>
                  <Input
                    id="login-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    dir="ltr"
                    placeholder="كلمة المرور"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    disabled={submitting}
                  />
                </Field>
              </>
            ) : (
              <Field label={ar.auth.mfaCode} htmlFor="login-mfa" hint="أدخل الرمز المكوّن من 6 أرقام من تطبيق المصادقة" required>
                <Input
                  id="login-mfa"
                  name="mfaCode"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  dir="ltr"
                  maxLength={6}
                  placeholder="000000"
                  style={{ textAlign: 'center', letterSpacing: 6, fontSize: 20 }}
                  value={mfaCode}
                  onChange={(event) => setMfaCode(event.target.value.replace(/\D/g, ''))}
                  disabled={submitting}
                  autoFocus
                />
              </Field>
            )}

            {error ? (
              <div className="login-card__error" role="alert">{error}</div>
            ) : null}

            <Button type="submit" size="lg" block loading={submitting}>
              {submitting ? ar.auth.loggingIn : mfaStep ? 'تحقق ودخول' : ar.auth.loginButton}
            </Button>

            {mfaStep ? (
              <Button
                variant="ghost"
                type="button"
                onClick={() => {
                  setMfaStep(false);
                  setMfaCode('');
                  setError(null);
                }}
                disabled={submitting}
              >
                العودة إلى بيانات الدخول
              </Button>
            ) : null}
          </form>

          <div className="login-card__hint">
            بالدخول فإنك توافق على سياسات الاستخدام وحماية البيانات المعتمدة لدى مؤسستك.
          </div>
        </div>
      </section>
    </div>
  );
}
