import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ALL_PERMISSIONS, ROLE_CODES } from '@erp/shared-types';
import {
  changePasswordSchema,
  createRoleSchema,
  createUserSchema,
  loginSchema,
  setupMfaSchema,
  updateUserSchema,
} from '@erp/validation';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { asyncHandler, clientIp, ok, paginated, parsePage, toSearchRegex } from '../../shared/http.js';
import { auditFromRequest, writeAudit } from '../../shared/audit.js';
import { AuditLogModel, AuthSessionModel, RoleModel, UserModel } from './models.js';
import { BranchModel } from '../organization/models.js';
import { authenticate, requirePermission } from './middleware.js';
import {
  assertPasswordDifferent,
  buildAuthUser,
  generateMfaSecret,
  hashSecret,
  login,
  logout,
  mfaOtpauthUri,
  protectMfaSecret,
  refreshSession,
  revokeAllUserSessions,
  verifyMfaCode,
  verifySecret,
} from './service.js';

export const authRouter = Router();
export const usersRouter = Router();
export const rolesRouter = Router();

// ---------------------------------------------------------------------------
// المصادقة
// ---------------------------------------------------------------------------

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const input = loginSchema.parse(req.body);
    const result = await login(input, req, res);
    ok(res, result);
  }),
);

authRouter.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const result = await refreshSession(req, res);
    ok(res, result);
  }),
);

authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    await logout(req, res);
    ok(res, { success: true });
  }),
);

authRouter.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    ok(res, { user: req.user });
  }),
);

authRouter.post(
  '/change-password',
  authenticate,
  asyncHandler(async (req, res) => {
    const body = changePasswordSchema.parse(req.body);
    const user = await UserModel.findById(req.user!.id);
    if (!user) throw notFound('المستخدم غير موجود');
    const valid = await verifySecret(body.currentPassword, user.passwordHash);
    if (!valid) throw badRequest('كلمة المرور الحالية غير صحيحة', 'INVALID_CURRENT_PASSWORD');
    assertPasswordDifferent(body.newPassword, body.currentPassword);
    user.passwordHash = await hashSecret(body.newPassword);
    user.mustChangePassword = false;
    user.passwordChangedAt = new Date();
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    await user.save();
    await AuthSessionModel.updateMany(
      { userId: user._id, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } },
    );
    await logout(req, res);
    await auditFromRequest(req, 'auth.change_password', 'User', String(user._id));
    ok(res, { success: true });
  }),
);

authRouter.post(
  '/mfa/setup',
  authenticate,
  asyncHandler(async (req, res) => {
    const user = await UserModel.findById(req.user!.id);
    if (!user) throw notFound('المستخدم غير موجود');
    if (user.mfaEnabled) throw conflict('التحقق بخطوتين مفعّل بالفعل', 'MFA_ALREADY_ENABLED');
    const secret = generateMfaSecret();
    user.mfaSecretEnc = protectMfaSecret(secret);
    await user.save();
    await auditFromRequest(req, 'auth.mfa_setup_started', 'User', String(user._id));
    ok(res, { secret, otpauthUri: mfaOtpauthUri(user.username, secret) });
  }),
);

authRouter.post(
  '/mfa/enable',
  authenticate,
  asyncHandler(async (req, res) => {
    const body = setupMfaSchema.parse(req.body);
    const user = await UserModel.findById(req.user!.id);
    if (!user) throw notFound('المستخدم غير موجود');
    if (!user.mfaSecretEnc) throw badRequest('ابدأ إعداد التحقق بخطوتين أولاً', 'MFA_NOT_STARTED');
    if (!verifyMfaCode(user.mfaSecretEnc, body.code)) {
      throw badRequest('رمز التحقق غير صحيح', 'INVALID_MFA_CODE');
    }
    user.mfaEnabled = true;
    await user.save();
    await auditFromRequest(req, 'auth.mfa_enabled', 'User', String(user._id));
    ok(res, { user: await buildAuthUser(user) });
  }),
);

authRouter.post(
  '/mfa/disable',
  authenticate,
  asyncHandler(async (req, res) => {
    const body = z.object({ password: z.string().min(1, 'كلمة المرور مطلوبة') }).parse(req.body);
    const user = await UserModel.findById(req.user!.id);
    if (!user) throw notFound('المستخدم غير موجود');
    const valid = await verifySecret(body.password, user.passwordHash);
    if (!valid) throw badRequest('كلمة المرور غير صحيحة', 'INVALID_CREDENTIALS');
    user.mfaEnabled = false;
    user.mfaSecretEnc = undefined;
    await user.save();
    await auditFromRequest(req, 'auth.mfa_disabled', 'User', String(user._id));
    ok(res, { user: await buildAuthUser(user) });
  }),
);

authRouter.get(
  '/sessions',
  authenticate,
  asyncHandler(async (req, res) => {
    const sessions = await AuthSessionModel.find({
      userId: req.user!.id,
      revokedAt: { $exists: false },
      expiresAt: { $gt: new Date() },
    })
      .sort({ createdAt: -1 })
      .lean();
    ok(
      res,
      sessions.map((s) => ({
        id: String(s._id),
        ip: s.ip,
        userAgent: s.userAgent,
        createdAt: s.createdAt,
        lastUsedAt: s.lastUsedAt,
        expiresAt: s.expiresAt,
      })),
    );
  }),
);

authRouter.delete(
  '/sessions/:id',
  authenticate,
  asyncHandler(async (req, res) => {
    const session = await AuthSessionModel.findOne({ _id: req.params.id, userId: req.user!.id });
    if (!session) throw notFound('الجلسة غير موجودة');
    session.revokedAt = new Date();
    await session.save();
    await auditFromRequest(req, 'auth.session_revoked', 'AuthSession', String(session._id));
    ok(res, { success: true });
  }),
);

authRouter.get(
  '/login-history',
  authenticate,
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {
      entityType: 'auth',
      action: { $in: ['login_success', 'login_failed'] },
      actorId: req.user!.id,
    };
    const [items, total] = await Promise.all([
      AuditLogModel.find(filter)
        .sort({ at: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      AuditLogModel.countDocuments(filter),
    ]);
    ok(res, paginated(items, total, page.page, page.pageSize));
  }),
);

// ---------------------------------------------------------------------------
// المستخدمون
// ---------------------------------------------------------------------------

function serializeUser(user: Record<string, any>) {
  return {
    id: String(user._id),
    username: user.username,
    fullName: user.fullName,
    email: user.email ?? '',
    phone: user.phone ?? '',
    roleCodes: user.roleCodes ?? [],
    branchIds: (user.branchIds ?? []).map((id: unknown) => String(id)),
    isActive: user.isActive,
    mustChangePassword: user.mustChangePassword,
    mfaEnabled: Boolean(user.mfaEnabled),
    posPinSet: Boolean(user.posPinHash),
    lastLoginAt: user.lastLoginAt,
    lockedUntil: user.lockedUntil,
    createdAt: user.createdAt,
  };
}

async function validateRolesExist(roleCodes: string[]): Promise<void> {
  const unique = [...new Set(roleCodes)];
  const count = await RoleModel.countDocuments({ code: { $in: unique } });
  if (count !== unique.length) throw badRequest('أحد الأدوار المحددة غير موجود', 'ROLE_NOT_FOUND');
}

async function validateBranchesExist(branchIds: string[]): Promise<void> {
  if (branchIds.length === 0) return;
  const unique = [...new Set(branchIds)];
  const count = await BranchModel.countDocuments({ _id: { $in: unique } });
  if (count !== unique.length) throw badRequest('أحد الفروع المحددة غير موجود', 'BRANCH_NOT_FOUND');
}

usersRouter.get(
  '/',
  authenticate,
  requirePermission('users.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (page.search) {
      const rx = toSearchRegex(page.search);
      filter.$or = [{ username: rx }, { fullName: rx }, { email: rx }, { phone: rx }];
    }
    const [users, total] = await Promise.all([
      UserModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      UserModel.countDocuments(filter),
    ]);
    ok(res, paginated(users.map(serializeUser), total, page.page, page.pageSize));
  }),
);

usersRouter.post(
  '/',
  authenticate,
  requirePermission('users.write'),
  asyncHandler(async (req, res) => {
    const body = createUserSchema.parse(req.body);
    await validateRolesExist(body.roleCodes);
    await validateBranchesExist(body.branchIds);
    const existing = await UserModel.findOne({ username: body.username.toLowerCase() });
    if (existing) throw conflict('اسم المستخدم مستخدم بالفعل', 'DUPLICATE_KEY');
    const doc = await UserModel.create({
      username: body.username.toLowerCase(),
      fullName: body.fullName,
      email: body.email || undefined,
      phone: body.phone || undefined,
      passwordHash: await hashSecret(body.password),
      roleCodes: [...new Set(body.roleCodes)],
      branchIds: body.branchIds,
      isActive: body.isActive,
      mustChangePassword: true,
      posPinHash: body.posPin ? await hashSecret(body.posPin) : undefined,
      createdBy: req.user!.id,
    });
    await auditFromRequest(req, 'user.create', 'User', String(doc._id), {
      after: { username: doc.username, roleCodes: doc.roleCodes, branchIds: doc.branchIds },
    });
    ok(res, serializeUser(doc.toObject()), 201);
  }),
);

usersRouter.get(
  '/:id',
  authenticate,
  requirePermission('users.read'),
  asyncHandler(async (req, res) => {
    const user = await UserModel.findById(req.params.id).lean();
    if (!user) throw notFound('المستخدم غير موجود');
    ok(res, serializeUser(user));
  }),
);

usersRouter.patch(
  '/:id',
  authenticate,
  requirePermission('users.write'),
  asyncHandler(async (req, res) => {
    const body = updateUserSchema.parse(req.body);
    const user = await UserModel.findById(req.params.id);
    if (!user) throw notFound('المستخدم غير موجود');
    if (body.roleCodes) {
      await validateRolesExist(body.roleCodes);
      user.roleCodes = [...new Set(body.roleCodes)];
    }
    if (body.branchIds) {
      await validateBranchesExist(body.branchIds);
      user.branchIds = body.branchIds as never;
    }
    if (body.fullName !== undefined) user.fullName = body.fullName;
    if (body.email !== undefined) user.email = body.email || undefined;
    if (body.phone !== undefined) user.phone = body.phone;
    if (body.isActive !== undefined) {
      if (!body.isActive && String(user._id) === req.user!.id) {
        throw badRequest('لا يمكنك تعطيل حسابك الحالي', 'CANNOT_DISABLE_SELF');
      }
      user.isActive = body.isActive;
      if (!body.isActive) {
        user.tokenVersion = (user.tokenVersion ?? 0) + 1;
      }
    }
    if (body.password) {
      user.passwordHash = await hashSecret(body.password);
      user.mustChangePassword = true;
      user.passwordChangedAt = new Date();
      user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    }
    if (body.posPin !== undefined) {
      user.posPinHash = body.posPin ? await hashSecret(body.posPin) : undefined;
    }
    await user.save();
    if (body.password || body.isActive === false) {
      await AuthSessionModel.updateMany(
        { userId: user._id, revokedAt: { $exists: false } },
        { $set: { revokedAt: new Date() } },
      );
    }
    await auditFromRequest(req, 'user.update', 'User', String(user._id), {
      after: { roleCodes: user.roleCodes, isActive: user.isActive, passwordReset: Boolean(body.password) },
    });
    ok(res, serializeUser(user.toObject()));
  }),
);

usersRouter.post(
  '/:id/unlock',
  authenticate,
  requirePermission('users.write'),
  asyncHandler(async (req, res) => {
    const user = await UserModel.findByIdAndUpdate(
      req.params.id,
      { $set: { failedLoginAttempts: 0, lockedUntil: undefined } },
      { new: true },
    ).lean();
    if (!user) throw notFound('المستخدم غير موجود');
    await auditFromRequest(req, 'user.unlock', 'User', String(user._id));
    ok(res, serializeUser(user));
  }),
);

// ---------------------------------------------------------------------------
// الأدوار
// ---------------------------------------------------------------------------

function serializeRole(role: Record<string, any>) {
  return {
    id: String(role._id),
    code: role.code,
    name: role.name,
    description: role.description ?? '',
    permissions: role.permissions ?? [],
    isSystem: Boolean(role.isSystem),
    createdAt: role.createdAt,
  };
}

function assertValidPermissions(permissions: string[]): void {
  const allowed = new Set<string>(ALL_PERMISSIONS);
  const invalid = permissions.filter((permission) => !allowed.has(permission));
  if (invalid.length > 0) {
    throw badRequest('توجد صلاحيات غير معروفة', 'INVALID_PERMISSIONS', { invalid });
  }
}

rolesRouter.get(
  '/',
  authenticate,
  requirePermission('roles.read', 'users.read'),
  asyncHandler(async (_req, res) => {
    const roles = await RoleModel.find().sort({ isSystem: -1, name: 1 }).lean();
    ok(res, roles.map(serializeRole));
  }),
);

rolesRouter.post(
  '/',
  authenticate,
  requirePermission('roles.write'),
  asyncHandler(async (req, res) => {
    const body = createRoleSchema.parse(req.body);
    assertValidPermissions(body.permissions);
    const exists = await RoleModel.findOne({ code: body.code });
    if (exists) throw conflict('رمز الدور مستخدم بالفعل', 'DUPLICATE_KEY');
    const role = await RoleModel.create({ ...body, isSystem: false });
    await auditFromRequest(req, 'role.create', 'Role', String(role._id), {
      after: { code: role.code, permissions: role.permissions },
    });
    ok(res, serializeRole(role.toObject()), 201);
  }),
);

rolesRouter.patch(
  '/:id',
  authenticate,
  requirePermission('roles.write'),
  asyncHandler(async (req, res) => {
    const body = createRoleSchema.partial().omit({ code: true }).parse(req.body);
    const role = await RoleModel.findById(req.params.id);
    if (!role) throw notFound('الدور غير موجود');
    if (body.permissions) {
      assertValidPermissions(body.permissions);
      if (role.code === ROLE_CODES.ADMIN) {
        body.permissions = [...ALL_PERMISSIONS];
      }
      role.permissions = body.permissions;
    }
    if (body.name !== undefined) role.name = body.name;
    if (body.description !== undefined) role.description = body.description;
    await role.save();
    await auditFromRequest(req, 'role.update', 'Role', String(role._id), {
      after: { name: role.name, permissions: role.permissions },
    });
    ok(res, serializeRole(role.toObject()));
  }),
);

rolesRouter.delete(
  '/:id',
  authenticate,
  requirePermission('roles.write'),
  asyncHandler(async (req, res) => {
    const role = await RoleModel.findById(req.params.id);
    if (!role) throw notFound('الدور غير موجود');
    if (role.isSystem) throw forbidden('لا يمكن حذف الأدوار الأساسية للنظام', 'SYSTEM_ROLE');
    const usersCount = await UserModel.countDocuments({ roleCodes: role.code });
    if (usersCount > 0) throw conflict('الدور مستخدم من قبل مستخدمين ولا يمكن حذفه', 'ROLE_IN_USE');
    await role.deleteOne();
    await auditFromRequest(req, 'role.delete', 'Role', String(role._id), { before: serializeRole(role.toObject()) });
    ok(res, { success: true });
  }),
);

// إعادة تعيين كلمة المرور الذاتية عند انتهاء الصلاحية تتطلب الدخول؛ لا مسار عام.
void AppError;
void clientIp;
void writeAudit;
