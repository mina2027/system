import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { authenticator } from 'otplib';
import type { Request, Response } from 'express';
import {
  ALL_PERMISSIONS,
  ROLE_CODES,
  type AuthSessionResponse,
  type AuthUser,
} from '@erp/shared-types';
import { env } from '../../config/env.js';
import { AppError, badRequest, forbidden, unauthorized } from '../../shared/errors.js';
import { decryptString, encryptString, randomToken, sha256Hex } from '../../shared/crypto.js';
import { logger } from '../../shared/logger.js';
import { writeAudit } from '../../shared/audit.js';
import { AuthSessionModel, RoleModel, UserModel, type User } from './models.js';
import type { HydratedDocument } from 'mongoose';

export const REFRESH_COOKIE = 'erp_rt';
export const CSRF_COOKIE = 'erp_csrf';
export const CSRF_HEADER = 'x-csrf-token';

const BCRYPT_ROUNDS = 12;
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing-only', BCRYPT_ROUNDS);

export async function hashSecret(secret: string): Promise<string> {
  return bcrypt.hash(secret, BCRYPT_ROUNDS);
}

export async function verifySecret(secret: string, hash: string): Promise<boolean> {
  return bcrypt.compare(secret, hash);
}

function parseDurationSeconds(value: string): number {
  const match = /^(\d+)([smhd])$/i.exec(value.trim());
  if (!match) return 900;
  const amount = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const multiplier = unit === 's' ? 1 : unit === 'm' ? 60 : unit === 'h' ? 3600 : 86400;
  return amount * multiplier;
}

export const ACCESS_TOKEN_TTL_SECONDS = parseDurationSeconds(env.ACCESS_TOKEN_TTL);

export interface AccessTokenPayload {
  sub: string;
  username: string;
  tv: number;
}

export function signAccessToken(user: Pick<User, 'username' | 'tokenVersion'> & { _id: unknown }): string {
  const payload: AccessTokenPayload = {
    sub: String(user._id),
    username: user.username,
    tv: user.tokenVersion ?? 0,
  };
  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.ACCESS_TOKEN_TTL as SignOptions['expiresIn'],
    issuer: 'retail-erp',
  });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, { issuer: 'retail-erp' });
    if (typeof decoded !== 'object' || decoded === null) throw new Error('bad token');
    return decoded as AccessTokenPayload;
  } catch {
    throw unauthorized('انتهت الجلسة. يرجى تسجيل الدخول مجدداً', 'UNAUTHORIZED');
  }
}

export async function buildAuthUser(user: HydratedDocument<User> | (User & { _id: unknown })): Promise<AuthUser> {
  const roles = await RoleModel.find({ code: { $in: user.roleCodes } }).lean();
  const permissionSet = new Set<string>();
  for (const role of roles) {
    for (const permission of role.permissions) permissionSet.add(permission);
  }
  if (user.roleCodes.includes(ROLE_CODES.ADMIN)) {
    for (const permission of ALL_PERMISSIONS) permissionSet.add(permission);
  }
  if (permissionSet.size === 0 && roles.length > 0) {
    logger.warn({ userId: String(user._id), roleCodes: user.roleCodes }, 'مستخدم بلا صلاحيات فعالة');
  }
  return {
    id: String(user._id),
    username: user.username,
    fullName: user.fullName,
    email: user.email ?? undefined,
    roleCodes: user.roleCodes,
    permissions: [...permissionSet],
    branchIds: (user.branchIds ?? []).map((id) => String(id)),
    mustChangePassword: Boolean(user.mustChangePassword),
    mfaEnabled: Boolean(user.mfaEnabled),
  };
}

export function refreshCookieOptions(maxAgeMs?: number) {
  return {
    httpOnly: true,
    secure: env.IS_PROD,
    sameSite: 'strict' as const,
    path: '/api/auth',
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

export function csrfCookieOptions(maxAgeMs?: number) {
  return {
    httpOnly: false,
    secure: env.IS_PROD,
    sameSite: 'strict' as const,
    path: '/',
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

function hashRefreshToken(token: string): string {
  return sha256Hex(`${env.JWT_REFRESH_SECRET}:${token}`);
}

async function issueSession(
  user: HydratedDocument<User>,
  req: Request,
  res: Response,
): Promise<{ refreshToken: string; csrfToken: string; sessionId: string }> {
  const refreshToken = randomToken(48);
  const csrfToken = randomToken(24);
  const maxAgeMs = env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
  const session = await AuthSessionModel.create({
    userId: user._id,
    refreshTokenHash: hashRefreshToken(refreshToken),
    csrfToken,
    userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
    ip: req.ip,
    expiresAt: new Date(Date.now() + maxAgeMs),
    lastUsedAt: new Date(),
  });
  res.cookie(REFRESH_COOKIE, refreshToken, refreshCookieOptions(maxAgeMs));
  res.cookie(CSRF_COOKIE, csrfToken, csrfCookieOptions(maxAgeMs));
  return { refreshToken, csrfToken, sessionId: String(session._id) };
}

function clearCookies(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, refreshCookieOptions());
  res.clearCookie(CSRF_COOKIE, csrfCookieOptions());
}

export interface LoginContext {
  ip?: string;
  userAgent?: string;
  correlationId?: string;
}

export async function login(
  input: { username: string; password: string; mfaCode?: string },
  req: Request,
  res: Response,
): Promise<AuthSessionResponse> {
  const username = input.username.trim().toLowerCase();
  const user = await UserModel.findOne({ username });
  const ctx: LoginContext = {
    ip: req.ip,
    userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
    correlationId: req.correlationId,
  };

  if (!user) {
    await bcrypt.compare(input.password, DUMMY_HASH);
    await writeAudit({
      action: 'login_failed',
      entityType: 'auth',
      entityId: username,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      correlationId: ctx.correlationId,
      after: { reason: 'unknown_user' },
    });
    throw unauthorized('اسم المستخدم أو كلمة المرور غير صحيحة', 'INVALID_CREDENTIALS');
  }

  if (!user.isActive) {
    throw forbidden('هذا الحساب موقوف. راجع مدير النظام', 'ACCOUNT_DISABLED');
  }

  const now = new Date();
  if (user.lockedUntil && user.lockedUntil.getTime() > now.getTime()) {
    const minutes = Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 60000);
    throw new AppError(
      'ACCOUNT_LOCKED',
      `تم قفل الحساب مؤقتاً بسبب محاولات دخول خاطئة. حاول بعد ${minutes} دقيقة`,
      423,
    );
  }

  const passwordOk = await bcrypt.compare(input.password, user.passwordHash);
  if (!passwordOk) {
    const attempts = (user.failedLoginAttempts ?? 0) + 1;
    const update: Record<string, unknown> = { failedLoginAttempts: attempts };
    if (attempts >= 5) {
      update.lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
      update.failedLoginAttempts = 0;
    }
    await UserModel.updateOne({ _id: user._id }, { $set: update });
    await writeAudit({
      actorId: String(user._id),
      actorName: user.fullName,
      action: 'login_failed',
      entityType: 'auth',
      entityId: String(user._id),
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      correlationId: ctx.correlationId,
      after: { reason: 'bad_password', attempts },
    });
    throw unauthorized('اسم المستخدم أو كلمة المرور غير صحيحة', 'INVALID_CREDENTIALS');
  }

  if (user.mfaEnabled) {
    if (!input.mfaCode) {
      throw new AppError('MFA_REQUIRED', 'رمز التحقق بخطوتين مطلوب', 401);
    }
    if (!user.mfaSecretEnc) {
      throw forbidden('إعداد التحقق بخطوتين غير مكتمل', 'MFA_NOT_CONFIGURED');
    }
    const secret = decryptString(user.mfaSecretEnc);
    const valid = authenticator.verify({ token: input.mfaCode.replace(/\s/g, ''), secret });
    if (!valid) {
      await writeAudit({
        actorId: String(user._id),
        actorName: user.fullName,
        action: 'login_failed',
        entityType: 'auth',
        entityId: String(user._id),
        ip: ctx.ip,
        correlationId: ctx.correlationId,
        after: { reason: 'bad_mfa' },
      });
      throw unauthorized('رمز التحقق بخطوتين غير صحيح', 'INVALID_MFA_CODE');
    }
  }

  await UserModel.updateOne(
    { _id: user._id },
    { $set: { failedLoginAttempts: 0, lockedUntil: undefined, lastLoginAt: now } },
  );

  const { csrfToken } = await issueSession(user, req, res);
  const authUser = await buildAuthUser(user);
  await writeAudit({
    actorId: authUser.id,
    actorName: authUser.fullName,
    action: 'login_success',
    entityType: 'auth',
    entityId: authUser.id,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
    correlationId: ctx.correlationId,
  });

  return {
    user: authUser,
    accessToken: signAccessToken(user),
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    csrfToken,
  };
}

export async function refreshSession(req: Request, res: Response): Promise<AuthSessionResponse> {
  const token = req.cookies?.[REFRESH_COOKIE] as string | undefined;
  const csrfCookie = req.cookies?.[CSRF_COOKIE] as string | undefined;
  const csrfHeader = req.header(CSRF_HEADER);
  if (!token) {
    throw unauthorized('جلسة غير صالحة', 'UNAUTHORIZED');
  }
  if (!csrfCookie || !csrfHeader || csrfCookie !== csrfHeader) {
    throw forbidden('طلب غير موثوق (رمز الحماية غير مطابق)', 'CSRF_FAILED');
  }
  const session = await AuthSessionModel.findOne({ refreshTokenHash: hashRefreshToken(token) });
  if (!session) {
    clearCookies(res);
    throw unauthorized('جلسة غير صالحة', 'UNAUTHORIZED');
  }
  if (session.revokedAt) {
    // إعادة استخدام جلسة ملغاة: إجراء احترازي بإلغاء كل جلسات المستخدم
    await AuthSessionModel.updateMany(
      { userId: session.userId, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } },
    );
    clearCookies(res);
    throw unauthorized('تم إلغاء الجلسة. يرجى تسجيل الدخول مجدداً', 'SESSION_REVOKED');
  }
  if (session.expiresAt.getTime() <= Date.now()) {
    clearCookies(res);
    throw unauthorized('انتهت صلاحية الجلسة. يرجى تسجيل الدخول مجدداً', 'SESSION_EXPIRED');
  }
  const user = await UserModel.findById(session.userId);
  if (!user || !user.isActive) {
    clearCookies(res);
    throw unauthorized('الحساب غير متاح', 'ACCOUNT_DISABLED');
  }
  if (session.csrfToken !== csrfHeader) {
    throw forbidden('طلب غير موثوق', 'CSRF_FAILED');
  }
  session.revokedAt = new Date();
  await session.save();
  const { csrfToken } = await issueSession(user, req, res);
  return {
    user: await buildAuthUser(user),
    accessToken: signAccessToken(user),
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    csrfToken,
  };
}

export async function logout(req: Request, res: Response): Promise<void> {
  const token = req.cookies?.[REFRESH_COOKIE] as string | undefined;
  if (token) {
    await AuthSessionModel.updateOne(
      { refreshTokenHash: hashRefreshToken(token), revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } },
    );
  }
  clearCookies(res);
}

export async function revokeAllUserSessions(userId: string): Promise<void> {
  await AuthSessionModel.updateMany(
    { userId, revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date() } },
  );
  await UserModel.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
}

export function generateMfaSecret(): string {
  return authenticator.generateSecret();
}

export function mfaOtpauthUri(username: string, secret: string): string {
  return authenticator.keyuri(username, 'منظومة إدارة التجزئة', secret);
}

export function verifyMfaCode(secretEnc: string, code: string): boolean {
  try {
    return authenticator.verify({ token: code.replace(/\s/g, ''), secret: decryptString(secretEnc) });
  } catch {
    return false;
  }
}

export function protectMfaSecret(secret: string): string {
  return encryptString(secret);
}

export function assertPasswordDifferent(newPassword: string, oldPassword: string): void {
  if (newPassword === oldPassword) throw badRequest('كلمة المرور الجديدة يجب أن تختلف عن الحالية', 'SAME_PASSWORD');
}
