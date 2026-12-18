import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { paginationSchema } from '@erp/validation';
import type { AuthUser } from '@erp/shared-types';
import { forbidden } from './errors.js';

export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export function ok<T>(res: Response, data: T, statusCode = 200): void {
  res.status(statusCode).json({ data });
}

export function created<T>(res: Response, data: T): void {
  ok(res, data, 201);
}

export interface PageQuery {
  page: number;
  pageSize: number;
  search?: string;
  sort?: string;
  branchId?: string;
}

export function parsePage(req: Request): PageQuery {
  const parsed = paginationSchema.parse(req.query);
  return {
    page: parsed.page,
    pageSize: parsed.pageSize,
    search: parsed.search,
    sort: parsed.sort,
    branchId: parsed.branchId,
  };
}

export function paginated<T>(items: T[], total: number, page: number, pageSize: number) {
  return { items, total, page, pageSize };
}

export function clientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) return forwarded.split(',')[0]!.trim();
  return req.ip || req.socket.remoteAddress || '';
}

export function userAgent(req: Request): string {
  return String(req.headers['user-agent'] ?? '').slice(0, 300);
}

export function assertBranchAccess(user: AuthUser, branchId: string | undefined | null): void {
  if (!branchId) return;
  if (user.roleCodes.includes('admin')) return;
  if (user.branchIds.length === 0) return;
  if (!user.branchIds.includes(branchId)) {
    throw forbidden('لا تملك صلاحية الوصول إلى هذا الفرع');
  }
}

export function branchScopeFilter(user: AuthUser, requestedBranchId?: string): Record<string, unknown> {
  if (requestedBranchId) {
    assertBranchAccess(user, requestedBranchId);
    return { branchId: requestedBranchId };
  }
  if (user.roleCodes.includes('admin') || user.branchIds.length === 0) return {};
  return { branchId: { $in: user.branchIds } };
}

export function requireString(value: unknown, name = 'value'): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${name} مطلوب`);
  }
  return value;
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function toSearchRegex(value: string): RegExp {
  return new RegExp(escapeRegex(value.trim()), 'i');
}

export function pick<T extends Record<string, unknown>, K extends keyof T>(source: T, keys: K[]): Pick<T, K> {
  const result = {} as Pick<T, K>;
  for (const key of keys) {
    if (source[key] !== undefined) result[key] = source[key];
  }
  return result;
}
