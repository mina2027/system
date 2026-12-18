import type { Request, RequestHandler } from 'express';
import { Types } from 'mongoose';
import { AppError, unauthorized } from '../../shared/errors.js';
import { safeEqual, sha256Hex } from '../../shared/crypto.js';
import { PosDeviceModel } from '../organization/models.js';

/** صيغة رمز الجهاز: dev_<deviceId>.<tokenVersion>.<secret> */
export function buildDeviceToken(deviceId: string, tokenVersion: number, secret: string): string {
  return `dev_${deviceId}.${tokenVersion}.${secret}`;
}

export function extractBearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

export const authenticateDevice: RequestHandler = async (req, _res, next) => {
  try {
    const token = extractBearer(req);
    if (!token) throw unauthorized('مطلوب توثيق الجهاز', 'DEVICE_UNAUTHORIZED');
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[0]!.startsWith('dev_')) {
      throw unauthorized('رمز الجهاز غير صالح', 'DEVICE_UNAUTHORIZED');
    }
    const deviceId = parts[0]!.slice(4);
    const tokenVersion = Number(parts[1]);
    if (!Types.ObjectId.isValid(deviceId) || !Number.isInteger(tokenVersion)) {
      throw unauthorized('رمز الجهاز غير صالح', 'DEVICE_UNAUTHORIZED');
    }
    const device = await PosDeviceModel.findById(deviceId);
    if (!device) throw unauthorized('رمز الجهاز غير صالح', 'DEVICE_UNAUTHORIZED');
    if (device.status === 'revoked' || device.status === 'lost') {
      throw new AppError('DEVICE_REVOKED', 'تم إلغاء تفويض الجهاز. تواصل مع الإدارة', 401);
    }
    if (device.status === 'suspended') {
      throw new AppError('DEVICE_SUSPENDED', 'الجهاز موقوف مؤقتاً. تواصل مع الإدارة', 403);
    }
    if (device.status !== 'active') {
      throw new AppError('DEVICE_NOT_ENROLLED', 'الجهاز غير مسجّل بعد', 401);
    }
    const expectedHash = sha256Hex(token);
    if (
      (device.tokenVersion ?? 0) !== tokenVersion ||
      !device.tokenHash ||
      !safeEqual(expectedHash, device.tokenHash)
    ) {
      throw unauthorized('رمز الجهاز غير صالح أو منتهي', 'DEVICE_UNAUTHORIZED');
    }
    req.device = {
      id: String(device._id),
      code: device.code,
      name: device.name,
      branchId: String(device.branchId),
      tokenVersion: device.tokenVersion ?? 0,
    };
    next();
  } catch (error) {
    next(error);
  }
};
