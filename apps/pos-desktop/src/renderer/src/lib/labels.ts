import { SYNC_EVENT_LABELS, type SyncEventType } from '@erp/synchronization';

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'نقدي',
  card: 'بطاقة',
  bank_transfer: 'تحويل بنكي',
  wallet: 'محفظة إلكترونية',
  credit: 'آجل',
};

export const REFUND_METHOD_LABELS: Record<string, string> = {
  cash: 'نقدي',
  card: 'إلى البطاقة',
  bank_transfer: 'تحويل بنكي',
  credit: 'رصيد للعميل (آجل)',
};

export const SALE_STATUS_LABELS: Record<string, string> = {
  posted: 'مرحّلة',
  partially_returned: 'مرتجع جزئي',
  fully_returned: 'مرتجعة بالكامل',
  void: 'ملغاة',
};

export const RETURN_STATUS_LABELS: Record<string, string> = {
  pending_inspection: 'بانتظار الفحص',
  approved: 'معتمد',
  rejected: 'مرفوض',
  cancelled: 'ملغاة',
};

export const SYNC_STATUS_LABELS: Record<string, string> = {
  pending: 'بانتظار المزامنة',
  sending: 'جارٍ الإرسال',
  synced: 'متزامنة',
  done: 'تمت المزامنة',
  conflict: 'تعارض',
  failed: 'فشل الإرسال',
  cancelled: 'ملغاة',
};

export const SHIFT_STATUS_LABELS: Record<string, string> = {
  open: 'مفتوحة',
  closed: 'مغلقة',
};

export const GRANT_LOCAL_STATUS_LABELS: Record<string, string> = {
  pending: 'بانتظار الإقرار',
  acknowledged: 'مُقرّة على الجهاز',
  active: 'نشطة',
  settled: 'مستنفدة',
  revoked: 'ملغاة',
  inactive: 'غير نشطة على الخادم',
};

export const GRANT_SERVER_STATUS_LABELS: Record<string, string> = {
  pending: 'معلّقة على الخادم',
  acknowledged: 'مُقرّة',
  active: 'نشطة',
  settled: 'مستنفدة',
  revoked: 'ملغاة',
  inactive: 'غير نشطة',
};

export const GRANT_SOURCE_LABELS: Record<string, string> = {
  enrollment: 'تخصيص عند التسجيل',
  new_stock: 'مخزون جديد',
  manual: 'تخصيص يدوي',
  return_restock: 'إعادة مرتجع للبيع',
  transfer: 'تحويل مخزون',
};

export function saleStatusLabel(status: string): string {
  return SALE_STATUS_LABELS[status] ?? status;
}

export function returnStatusLabel(status: string): string {
  return RETURN_STATUS_LABELS[status] ?? status;
}

export function syncStatusLabel(status: string): string {
  return SYNC_STATUS_LABELS[status] ?? status;
}

export function paymentMethodLabel(method: string): string {
  return PAYMENT_METHOD_LABELS[method] ?? method;
}

export function eventTypeLabel(type: string): string {
  return SYNC_EVENT_LABELS[type as SyncEventType] ?? type;
}

export function grantLocalStatusLabel(status: string): string {
  return GRANT_LOCAL_STATUS_LABELS[status] ?? status;
}

export function grantServerStatusLabel(status: string): string {
  return GRANT_SERVER_STATUS_LABELS[status] ?? status;
}

export function grantSourceLabel(source: string | null): string {
  if (!source) return '—';
  return GRANT_SOURCE_LABELS[source] ?? source;
}

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'gold';

export function syncStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'synced':
    case 'done':
      return 'success';
    case 'conflict':
      return 'danger';
    case 'failed':
      return 'warning';
    case 'pending':
    case 'sending':
      return 'info';
    default:
      return 'neutral';
  }
}

export function saleStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'posted':
      return 'success';
    case 'partially_returned':
      return 'warning';
    case 'fully_returned':
      return 'info';
    case 'void':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function returnStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'approved':
      return 'success';
    case 'pending_inspection':
      return 'warning';
    case 'rejected':
    case 'cancelled':
      return 'danger';
    default:
      return 'neutral';
  }
}

/** ترجمة أكواد أخطاء الخادم الشائعة إلى رسائل عربية واضحة */
export const ERROR_CODE_HINTS: Record<string, string> = {
  ENROLLMENT_CODE_INVALID: 'رمز التسجيل غير صحيح؛ تأكد من الرمز الصادر عن الإدارة.',
  ENROLLMENT_CODE_EXPIRED: 'انتهت صلاحية رمز التسجيل؛ اطلب رمزاً جديداً من الإدارة.',
  DEVICE_REVOKED: 'تم إلغاء تفويض هذا الجهاز؛ تواصل مع الإدارة.',
  DEVICE_SUSPENDED: 'تم إيقاف هذا الجهاز مؤقتاً؛ تواصل مع الإدارة.',
  NETWORK_ERROR: 'تعذر الاتصال بالخادم؛ تحقق من الشبكة وعنوان الخادم.',
  NOT_AUTHENTICATED: 'يرجى تسجيل الدخول أولاً.',
  NO_OPEN_SHIFT: 'لا توجد وردية مفتوحة؛ افتح وردية أولاً.',
  SHIFT_ALREADY_OPEN: 'توجد وردية مفتوحة بالفعل.',
  DISCOUNT_LIMIT_EXCEEDED: 'نسبة الخصم تتجاوز الحد المسموح.',
  INSUFFICIENT_ALLOCATION: 'الكمية المتاحة على الجهاز غير كافية.',
  CREDIT_REQUIRES_CUSTOMER: 'البيع الآجل يتطلب اختيار عميل.',
  CREDIT_LIMIT_EXCEEDED: 'المبلغ الآجل يتجاوز الحد الائتماني المتاح للعميل.',
};
