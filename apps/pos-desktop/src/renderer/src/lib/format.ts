import {
  formatDate as locFormatDate,
  formatDateTime as locFormatDateTime,
  formatMoney as locFormatMoney,
  formatMoneyPlain as locFormatMoneyPlain,
  formatTime as locFormatTime,
  toLatinDigits,
} from '@erp/localization';
import type { PosConfig } from '../../../shared/types';

export type FormatSource = Partial<
  Pick<PosConfig, 'currency' | 'currencyFractionDigits' | 'numberingSystem' | 'timezone'>
> | null | undefined;

function formatConfig(config?: FormatSource) {
  return {
    currency: config?.currency ?? 'EGP',
    currencyFractionDigits: config?.currencyFractionDigits ?? 2,
    numberingSystem: config?.numberingSystem ?? ('latn' as const),
    timeZone: config?.timezone ?? 'Africa/Cairo',
  };
}

export function money(minor: number, config?: FormatSource): string {
  return locFormatMoney(minor, formatConfig(config));
}

export function moneyPlain(minor: number, config?: FormatSource): string {
  return locFormatMoneyPlain(minor, formatConfig(config));
}

export function dateTime(value: string | Date | null | undefined, config?: FormatSource): string {
  return locFormatDateTime(value ?? undefined, formatConfig(config));
}

export function dateOnly(value: string | Date | null | undefined, config?: FormatSource): string {
  return locFormatDate(value ?? undefined, formatConfig(config));
}

export function timeOnly(value: string | Date | null | undefined, config?: FormatSource): string {
  return locFormatTime(value ?? undefined, formatConfig(config));
}

/** تاريخ اليوم بصيغة YYYY-MM-DD بالتوقيت المحلي */
export function todayInputDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysInputDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y || 2024, (m || 1) - 1, d || 1);
  date.setDate(date.getDate() + days);
  const yy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/** بداية اليوم المحلي بصيغة ISO (للمقارنة مع الطوابع الزمنية المخزنة UTC) */
export function dayStartIso(dateStr: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return undefined;
  const date = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

/** نهاية اليوم المحلي بصيغة ISO */
export function dayEndIso(dateStr: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return undefined;
  const date = new Date(`${dateStr}T23:59:59.999`);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

const ARABIC_DECIMAL = '\u066B';
const ARABIC_THOUSANDS = '\u066C';

/**
 * تحويل إدخال نصي للمبلغ (بالوحدة الكبرى) إلى الوحدة الصغرى (أعداد صحيحة).
 * يقبل الأرقام العربية والفواصل، ويعيد null عند الإدخال غير الصالح.
 */
export function parseMoneyInput(raw: string | number | null | undefined, digits = 2): number | null {
  if (raw === null || raw === undefined) return null;
  let text = toLatinDigits(String(raw)).trim();
  if (!text) return null;
  text = text.replace(new RegExp(ARABIC_THOUSANDS, 'g'), '').replace(/,/g, '').replace(new RegExp(ARABIC_DECIMAL, 'g'), '.');
  text = text.replace(/\s+/g, '');
  if (!/^\d*(\.\d*)?$/.test(text) || text === '' || text === '.') return null;
  const parts = text.split('.');
  const wholeRaw = (parts[0] ?? '').replace(/^0+(?=\d)/, '') || '0';
  const fracRaw = parts[1] ?? '';
  if (wholeRaw.length > 12) return null;
  const factor = 10 ** digits;
  const whole = Number(wholeRaw);
  if (!Number.isFinite(whole)) return null;
  let minor = whole * factor;
  if (digits > 0) {
    const fracPadded = (fracRaw + '0'.repeat(digits)).slice(0, digits);
    minor += Number(fracPadded || '0');
    const firstDropped = fracRaw.charAt(digits);
    if (firstDropped && Number(firstDropped) >= 5) minor += 1;
  } else if (fracRaw) {
    // تقريب الكسور عند عملة بلا كسور
    if (Number(fracRaw.charAt(0)) >= 5) minor += 1;
  }
  return Number.isSafeInteger(minor) ? minor : null;
}

/** تحويل الوحدة الصغرى إلى نص إدخال (بدون عملة) */
export function minorToAmountInput(minor: number, digits = 2): string {
  const negative = minor < 0;
  const abs = Math.abs(Math.trunc(minor));
  const factor = 10 ** digits;
  const whole = Math.floor(abs / factor);
  const frac = abs % factor;
  const fracStr = digits > 0 ? `.${String(frac).padStart(digits, '0')}` : '';
  return `${negative ? '-' : ''}${whole}${fracStr}`;
}

/** تنسيق حجم الملف */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} بايت`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ك.ب`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} م.ب`;
}

/** تحويل مدة ملّي ثانية إلى نص عربي مختصر */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return 'أقل من ثانية';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} ث`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest ? `${minutes} د ${rest} ث` : `${minutes} د`;
  const hours = Math.floor(minutes / 60);
  return `${hours} س ${minutes % 60} د`;
}
