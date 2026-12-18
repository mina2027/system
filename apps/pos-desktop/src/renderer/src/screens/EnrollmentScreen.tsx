import { useEffect, useState, type FormEvent } from 'react';
import { Button, Field, Input, Spinner } from '@erp/ui';
import type { AppInfo, EnrollmentResult } from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { ERROR_CODE_HINTS } from '../lib/labels';
import { PosCallError } from '../lib/pos';

export function EnrollmentScreen({ onEnrolled }: { onEnrolled: (result: EnrollmentResult) => Promise<void> | void }) {
  const [baseUrl, setBaseUrl] = useState('http://localhost:4000');
  const [code, setCode] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    call<AppInfo>('system.info')
      .then(setAppInfo)
      .catch(() => undefined);
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setErrorCode(null);
    const url = baseUrl.trim();
    const enrollCode = code.trim().toUpperCase();
    if (!url) {
      setError('عنوان الخادم مطلوب');
      return;
    }
    if (!enrollCode) {
      setError('رمز التسجيل مطلوب');
      return;
    }
    setSubmitting(true);
    try {
      const result = await call<EnrollmentResult>('enrollment.enroll', {
        baseUrl: url,
        code: enrollCode,
        deviceName: deviceName.trim() || undefined,
      });
      await onEnrolled(result);
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof PosCallError) setErrorCode(err.code);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="pos-center-screen">
      <form className="pos-auth-card pos-auth-card--wide" onSubmit={(event) => void submit(event)}>
        <div className="pos-brand">
          <div className="pos-brand__mark">ن</div>
          <div>
            <div className="pos-brand__title">نقطة البيع — تسجيل الجهاز</div>
            <div className="pos-brand__subtitle">منظومة إدارة التجزئة للفروع</div>
          </div>
        </div>

        <h1 className="pos-auth-heading">ربط الجهاز بالخادم</h1>
        <p className="pos-auth-desc">
          أدخل عنوان خادم المنظومة ورمز التسجيل الصادر من شاشة «الأجهزة» في لوحة التحكم. بعد التسجيل يُنشئ الخادم
          مخصصات المخزون الخاصة بهذا الجهاز تلقائياً، ويعمل الجهاز بعدها دون اتصال بالكامل.
        </p>

        {error ? (
          <div className="pos-error-box" role="alert" style={{ marginBottom: 12 }}>
            {error}
            {errorCode && ERROR_CODE_HINTS[errorCode] && !error.includes(ERROR_CODE_HINTS[errorCode]!) ? (
              <>
                <br />
                {ERROR_CODE_HINTS[errorCode]}
              </>
            ) : null}
          </div>
        ) : null}

        <div className="form-grid">
          <Field label="عنوان خادم المنظومة" required className="span-2" hint="مثال: https://erp.example.com أو http://localhost:4000">
            <Input
              className="ltr"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="http://localhost:4000"
              dir="ltr"
              autoFocus
            />
          </Field>
          <Field label="رمز التسجيل" required className="span-2" hint="رمز مكوَّن من 12 حرفاً على شكل XXXX-XXXX-XXXX وصالح لمدة 24 ساعة">
            <Input
              className="ltr"
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              placeholder="XXXX-XXXX-XXXX"
              maxLength={14}
              style={{ letterSpacing: 1.5, fontWeight: 700 }}
            />
          </Field>
          <Field label="اسم الجهاز / الصندوق (اختياري)" className="span-2">
            <Input
              value={deviceName}
              onChange={(event) => setDeviceName(event.target.value)}
              placeholder="مثال: كاشير 1 — الفرع الرئيسي"
              maxLength={80}
            />
          </Field>
        </div>

        <div style={{ marginTop: 16 }}>
          {submitting ? (
            <div className="pos-info-box" style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              <Spinner size="sm" /> جارٍ تسجيل الجهاز وتنزيل الكتالوج والمخصصات من الخادم… قد يستغرق ذلك بعض الوقت.
            </div>
          ) : null}
          <Button type="submit" block size="lg" loading={submitting} disabled={submitting}>
            تسجيل الجهاز وبدء التشغيل
          </Button>
        </div>

        <div className="pos-auth-footer">
          <span>
            {appInfo ? `الإصدار ${appInfo.appVersion}` : 'نقطة البيع المكتبية'}
            {appInfo?.encrypted ? ' · قاعدة البيانات مشفرة' : ''}
          </span>
          <span>يعمل دون اتصال بعد التسجيل</span>
        </div>
      </form>
    </div>
  );
}
