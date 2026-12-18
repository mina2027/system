import { useEffect, useState } from 'react';
import { Download, MonitorDown } from 'lucide-react';
import { Button, Card, PageHeader } from '@erp/ui';

const INSTALLER_URL = '/downloads/pos-desktop-setup.exe';

export function PosDownloadPage() {
  const [available, setAvailable] = useState(false);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let active = true;
    void fetch(INSTALLER_URL, { method: 'HEAD' })
      .then((response) => {
        const contentType = response.headers.get('content-type') ?? '';
        if (active) setAvailable(response.ok && !contentType.includes('text/html'));
      })
      .catch(() => {
        if (active) setAvailable(false);
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <>
      <PageHeader
        title="تطبيق نقطة البيع المكتبي"
        subtitle="نزّل تطبيق نقاط البيع وثبّته على جهاز Windows المرتبط بالفرع."
      />
      <Card>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, padding: 8 }}>
          <div aria-hidden="true" style={{ color: 'var(--erp-primary, #0c5f56)', paddingTop: 4 }}>
            <MonitorDown size={34} />
          </div>
          <div style={{ flex: 1 }}>
            <h2 style={{ margin: '0 0 6px', fontSize: 18 }}>نقطة البيع لنظام Windows</h2>
            <p className="erp-muted" style={{ margin: '0 0 18px' }}>
              يعمل التطبيق دون اتصال مؤقتاً، ثم يزامن المبيعات مع النظام عند عودة الإنترنت.
              بعد التثبيت، سجّل الدخول وأكمل تسجيل الجهاز باستخدام رمز التفعيل من صفحة الأجهزة.
            </p>
            {available ? (
              <a className="erp-btn erp-btn--primary" href={INSTALLER_URL} download="pos-desktop-setup.exe">
                <Download size={16} />
                تحميل مثبت نقطة البيع
              </a>
            ) : (
              <Button disabled>
                <Download size={16} />
                {checking ? 'جارٍ التحقق من توفر المثبت…' : 'المثبت غير متاح حالياً'}
              </Button>
            )}
            {!available && !checking ? (
              <p role="status" className="erp-muted" style={{ margin: '12px 0 0' }}>
                لم يتم نشر ملف التثبيت بعد. جهّز نسخة Windows وانشرها مع ملفات الويب ليظهر زر التحميل هنا.
              </p>
            ) : null}
          </div>
        </div>
      </Card>
    </>
  );
}
