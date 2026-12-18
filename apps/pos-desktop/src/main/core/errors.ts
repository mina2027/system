export class PosError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'PosError';
    this.code = code;
    this.details = details;
  }
}

export function badRequest(message: string, code = 'BAD_REQUEST', details?: unknown): PosError {
  return new PosError(code, message, details);
}

export function notFound(message: string, code = 'NOT_FOUND'): PosError {
  return new PosError(code, message);
}

export function conflict(message: string, code = 'CONFLICT', details?: unknown): PosError {
  return new PosError(code, message, details);
}

export function toPosError(error: unknown): PosError {
  if (error instanceof PosError) return error;
  if (error instanceof Error) {
    return new PosError('INTERNAL_ERROR', error.message || 'حدث خطأ غير متوقع');
  }
  return new PosError('INTERNAL_ERROR', 'حدث خطأ غير متوقع');
}
