import { Link } from 'react-router-dom';
import { Button, EmptyState, PageHeader } from '@erp/ui';

export function NotFoundPage() {
  return (
    <div className="page-stack">
      <PageHeader title="الصفحة غير موجودة" subtitle="المسار الذي طلبته غير متاح أو تم نقله" />
      <EmptyState
        title="تعذر العثور على الصفحة المطلوبة"
        description="تأكد من صحة الرابط أو ارجع إلى لوحة المعلومات للمتابعة."
        action={
          <Link to="/">
            <Button variant="primary">العودة إلى لوحة المعلومات</Button>
          </Link>
        }
      />
    </div>
  );
}
