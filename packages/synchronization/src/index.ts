/**
 * عقد المزامنة بين نقطة البيع والخادم.
 * كل عملية لها معرّف فريد وتسلسل صارم. الخادم لا يقبل فجوات في التسلسل.
 */

export const SYNC_SCHEMA_VERSION = 1;

export type SyncEventType =
  | 'sale.created'
  | 'return.created'
  | 'shift.opened'
  | 'shift.closed'
  | 'cash.movement'
  | 'customer.created'
  | 'loyalty.accrual'
  | 'heartbeat';

export interface SyncEventEnvelope<T = Record<string, unknown>> {
  opId: string;
  seq: number;
  type: SyncEventType;
  occurredAt: string;
  schemaVersion: number;
  payload: T;
}

export type SyncAckStatus = 'processed' | 'duplicate' | 'conflict' | 'failed';

export interface SyncEventAck {
  opId: string;
  seq: number;
  status: SyncAckStatus;
  serverId?: string;
  serverReference?: string;
  conflictCode?: string;
  message?: string;
  result?: Record<string, unknown>;
}

export interface SyncBatchRequest {
  events: SyncEventEnvelope[];
  deviceState?: {
    catalogVersion?: number;
    appVersion?: string;
    pendingOutbox?: number;
  };
}

export interface SyncBatchResponse {
  serverTime: string;
  expectedSeq: number;
  acks: SyncEventAck[];
  catalogVersion: number;
  config?: Record<string, unknown>;
}

export const SYNC_CONFLICT = {
  SEQUENCE_GAP: 'SYNC_SEQUENCE_GAP',
  ALLOCATION_NOT_FOUND: 'ALLOCATION_NOT_FOUND',
  ALLOCATION_EXHAUSTED: 'INSUFFICIENT_ALLOCATION',
  ALLOCATION_DEVICE_MISMATCH: 'ALLOCATION_DEVICE_MISMATCH',
  INVALID_PRICE: 'PRICE_MISMATCH',
  INVOICE_NOT_FOUND: 'INVOICE_NOT_FOUND',
  RETURN_EXCEEDS_SOLD: 'RETURN_EXCEEDS_SOLD',
  DUPLICATE_RETURN: 'DUPLICATE_RETURN',
  SHIFT_NOT_OPEN: 'SHIFT_NOT_OPEN',
  SHIFT_ALREADY_CLOSED: 'SHIFT_ALREADY_CLOSED',
  DEVICE_REVOKED: 'DEVICE_REVOKED',
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  PRODUCT_UNAVAILABLE: 'PRODUCT_UNAVAILABLE',
} as const;

export const SYNC_CONFLICT_MESSAGES: Record<string, string> = {
  SYNC_SEQUENCE_GAP: 'فجوة في تسلسل العمليات: يجب رفع العمليات بالترتيب',
  ALLOCATION_NOT_FOUND: 'المخصص المشار إليه غير موجود على الخادم',
  INSUFFICIENT_ALLOCATION: 'المخصص المتاح لا يكفي لإتمام العملية',
  ALLOCATION_DEVICE_MISMATCH: 'المخصص لا يخص هذا الجهاز',
  PRICE_MISMATCH: 'السعر المنفذ يخالف السعر المركزي المعتمد',
  INVOICE_NOT_FOUND: 'الفاتورة الأصلية غير موجودة على الخادم',
  RETURN_EXCEEDS_SOLD: 'كمية الإرجاع تتجاوز الكمية المباعة',
  DUPLICATE_RETURN: 'تم تسجيل هذا المرتجع مسبقاً',
  SHIFT_NOT_OPEN: 'لا توجد وردية مفتوحة',
  SHIFT_ALREADY_CLOSED: 'الوردية مغلقة بالفعل',
  DEVICE_REVOKED: 'تم إلغاء تفويض الجهاز',
  INVALID_PAYLOAD: 'بيانات العملية غير صالحة',
  PRODUCT_UNAVAILABLE: 'المنتج غير متاح أو موقوف',
};

/** JSON قانوني بمفاتيح مرتبة لاستخدامه في التوقيع الرقمي */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export interface AllocationGrantPayload {
  grantId: string;
  deviceId: string;
  branchId: string;
  variantId: string;
  qty: number;
  contractVersion: number;
  issuedAt: string;
  sequence: number;
}

export function allocationSignaturePayload(grant: AllocationGrantPayload): string {
  return canonicalJson({
    branchId: grant.branchId,
    contractVersion: grant.contractVersion,
    deviceId: grant.deviceId,
    grantId: grant.grantId,
    issuedAt: grant.issuedAt,
    qty: grant.qty,
    sequence: grant.sequence,
    variantId: grant.variantId,
  });
}

/** تأخير إعادة المحاولة الأسّي مع حد أقصى (بدون عشوائية؛ يُضاف الاهتزاز في طبقة الاتصال) */
export function retryDelayMs(attempt: number, baseMs = 2000, maxMs = 300000): number {
  const safeAttempt = Math.max(1, Math.min(attempt, 20));
  return Math.min(baseMs * Math.pow(2, safeAttempt - 1), maxMs);
}

export interface OutboxItem {
  opId: string;
  seq: number;
  type: SyncEventType;
  payload: Record<string, unknown>;
  createdAt: string;
  attempts: number;
  nextAttemptAt?: string;
  lastError?: string;
  status: 'pending' | 'sending' | 'failed' | 'conflict' | 'done';
}

export function nextSequence(lastSeq: number): number {
  if (!Number.isInteger(lastSeq) || lastSeq < 0) throw new Error('INVALID_LAST_SEQ');
  return lastSeq + 1;
}

export function validateSequenceContinuity(lastServerSeq: number, events: SyncEventEnvelope[]): number | null {
  let expected = lastServerSeq + 1;
  for (const event of events) {
    if (event.seq !== expected) return expected;
    expected += 1;
  }
  return null;
}

export const SYNC_EVENT_LABELS: Record<SyncEventType, string> = {
  'sale.created': 'بيع',
  'return.created': 'مرتجع',
  'shift.opened': 'فتح وردية',
  'shift.closed': 'إغلاق وردية',
  'cash.movement': 'حركة نقدية',
  'customer.created': 'عميل جديد',
  'loyalty.accrual': 'استحقاق نقاط',
  heartbeat: 'نبضة جهاز',
};
