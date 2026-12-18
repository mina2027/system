import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { forbidden, unauthorized } from '../../shared/errors.js';
import { UserModel } from './models.js';
import { buildAuthUser, verifyAccessToken } from './service.js';

export const authenticate: RequestHandler = async (req: Request, _res: Response, next: NextFunction) => {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw unauthorized();
    }
    const payload = verifyAccessToken(header.slice(7).trim());
    const user = await UserModel.findById(payload.sub);
    if (!user || !user.isActive) {
      throw unauthorized('الحساب غير متاح', 'ACCOUNT_DISABLED');
    }
    if ((user.tokenVersion ?? 0) !== payload.tv) {
      throw unauthorized('انتهت الجلسة. يرجى تسجيل الدخول مجدداً', 'TOKEN_REVOKED');
    }
    req.user = await buildAuthUser(user);
    next();
  } catch (error) {
    next(error);
  }
};

export function requirePermission(...permissions: string[]): RequestHandler {
  return (req, _res, next) => {
    const user = req.user;
    if (!user) return next(unauthorized());
    const granted = permissions.some((permission) => user.permissions.includes(permission));
    if (!granted) {
      return next(forbidden());
    }
    next();
  };
}

export function hasPermission(req: Request, permission: string): boolean {
  return Boolean(req.user?.permissions.includes(permission));
}
