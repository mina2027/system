import { ar, formatMoney, formatNumber, formatDate, formatDateTime, toInputDate } from '@erp/localization';

export { ar, formatMoney, formatNumber, formatDate, formatDateTime, toInputDate };

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'gold';

const STATUS_TONES: Record<string, BadgeTone> = {
  active: 'success',
  approved: 'success',
  posted: 'success',
  completed: 'success',
  processed: 'success',
  present: 'success',
  received: 'success',
  settled: 'success',
  acknowledged: 'info',
  restocked: 'success',
  open: 'info',
  open_period: 'success',
  in_progress: 'info',
  scanning: 'info',
  processing: 'info',
  uploading: 'info',
  sending: 'info',
  pending: 'warning',
  pending_approval: 'warning',
  pending_inspection: 'warning',
  pending_enrollment: 'warning',
  quarantined: 'warning',
  partially_received: 'warning',
  partially_returned: 'warning',
  draft: 'neutral',
  inactive: 'neutral',
  discontinued: 'neutral',
  cancelled: 'neutral',
  void: 'neutral',
  closed: 'neutral',
  deleted: 'danger',
  purged: 'danger',
  failed: 'danger',
  dead: 'danger',
  rejected: 'danger',
  conflict: 'danger',
  revoked: 'danger',
  lost: 'danger',
  suspended: 'warning',
  locked: 'warning',
  expired: 'neutral',
  fully_returned: 'info',
  refunded: 'gold',
  late: 'warning',
  absent: 'danger',
  leave: 'info',
  on_leave: 'info',
  terminated: 'neutral',
  queued: 'neutral',
  running: 'info',
  skipped: 'neutral',
  passed: 'success',
  infected: 'danger',
  none: 'neutral',
  retry: 'warning',
  resolved: 'success',
  duplicate: 'neutral',
};

export function statusTone(status?: string | null): BadgeTone {
  if (!status) return 'neutral';
  return STATUS_TONES[status] ?? 'neutral';
}

export function statusLabel(status?: string | null, fallback = '—'): string {
  if (!status) return fallback;
  const dictionary = ar.status as Record<string, string>;
  return dictionary[status] ?? status;
}

export function roleLabel(code: string): string {
  const roles = ar.roles as Record<string, string>;
  return roles[code] ?? code;
}

export function permissionLabel(permission: string): string {
  return (ar.permissions as Record<string, string>)[permission] ?? permission;
}

export function paymentMethodLabel(method?: string | null): string {
  if (!method) return '—';
  return (ar.paymentMethods as Record<string, string>)[method] ?? method;
}

export function fileCategoryLabel(category?: string | null): string {
  if (!category) return '—';
  return (ar.files.categories as Record<string, string>)[category] ?? category;
}

export function movementTypeLabel(type?: string | null): string {
  if (!type) return '—';
  return (ar.inventory.movementTypes as Record<string, string>)[type] ?? type;
}

/** تحويل مبلغ مُدخل بالجنيه (نص) إلى الوحدة الصغرى (قرش) */
export function toMinor(value: string | number): number {
  const num = typeof value === 'number' ? value : Number(String(value).replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

/** تحويل من الوحدة الصغرى إلى نص بالجنيه لإدخاله في الحقول */
export function fromMinor(minor?: number | null): string {
  if (minor === undefined || minor === null || Number.isNaN(minor)) return '';
  return (minor / 100).toFixed(2);
}

export function formatQty(qty?: number | null): string {
  return formatNumber(qty ?? 0, undefined, { maximumFractionDigits: 0 });
}

export function formatSize(bytes?: number | null): string {
  const value = bytes ?? 0;
  if (value < 1024) return `${value} بايت`;
  if (value < 1024 * 1024) return `${formatNumber(value / 1024, undefined, { maximumFractionDigits: 1 })} ك.ب`;
  return `${formatNumber(value / (1024 * 1024), undefined, { maximumFractionDigits: 2 })} م.ب`;
}

export function todayInput(): string {
  return toInputDate(new Date());
}

/** أول يوم في الشهر الحالي بصيغة YYYY-MM-DD */
export function monthStartInput(): string {
  const now = new Date();
  return toInputDate(new Date(now.getFullYear(), now.getMonth(), 1));
}
