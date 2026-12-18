import { ZodError } from 'zod';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly expose: boolean;

  constructor(
    code: string,
    message: string,
    statusCode = 400,
    details?: unknown,
    expose = true,
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
    this.expose = expose;
  }
}

export const badRequest = (message: string, code = 'BAD_REQUEST', details?: unknown) =>
  new AppError(code, message, 400, details);

export const unauthorized = (message = 'يجب تسجيل الدخول', code = 'UNAUTHORIZED') =>
  new AppError(code, message, 401);

export const forbidden = (message = 'لا تملك صلاحية تنفيذ هذا الإجراء', code = 'FORBIDDEN') =>
  new AppError(code, message, 403);

export const notFound = (message = 'العنصر غير موجود', code = 'NOT_FOUND') =>
  new AppError(code, message, 404);

export const conflict = (message: string, code = 'CONFLICT', details?: unknown) =>
  new AppError(code, message, 409, details);

export const unprocessable = (message: string, code = 'UNPROCESSABLE', details?: unknown) =>
  new AppError(code, message, 422, details);

export function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: number }).code === 11000
  );
}

export function formatZodError(error: ZodError): Array<{ path: string; message: string }> {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}
