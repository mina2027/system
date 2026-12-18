import type { PosIpcResult, PosMethod } from '../../../shared/types';

export class PosCallError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'PosCallError';
    this.code = code;
    this.details = details;
  }
}

/** استدعاء العملية الرئيسية عبر IPC الآمن؛ يرفع PosCallError عند الفشل */
export async function call<T>(method: PosMethod, payload?: unknown): Promise<T> {
  const result: PosIpcResult = await window.pos.call(method, payload);
  if (!result.ok) {
    throw new PosCallError(result.error.code, result.error.message, result.error.details);
  }
  return result.data as T;
}

export function errorMessage(error: unknown): string {
  if (error instanceof PosCallError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return 'حدث خطأ غير متوقع؛ حاول مرة أخرى';
}

export function errorCode(error: unknown): string | null {
  if (error instanceof PosCallError) return error.code;
  return null;
}

export function onSyncEvent(callback: (event: { type: string; data?: unknown }) => void): () => void {
  return window.pos.onSyncEvent(callback);
}
