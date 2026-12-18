import { Router } from 'express';
import { z } from 'zod';
import { deviceSchema } from '@erp/validation';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, assertBranchAccess, ok } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import { nextCounter } from '../../shared/counters.js';
import { randomToken, sha256Hex } from '../../shared/crypto.js';
import { BranchModel, PosDeviceModel } from './models.js';
import { AllocationGrantModel } from '../allocation/models.js';
import { SyncConflictModel } from '../allocation/models.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const devicesRouter = Router();
devicesRouter.use(authenticate);

const ENROLLMENT_CODE_TTL_MS = 24 * 60 * 60 * 1000;

function generateEnrollmentCode(): string {
  const raw = randomToken(12).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

function serializeDevice(device: Record<string, any>, branchName?: string) {
  return {
    id: String(device._id),
    code: device.code,
    name: device.name,
    branchId: String(device.branchId),
    branchName: branchName ?? '',
    status: device.status,
    registrationSeq: device.registrationSeq,
    deviceInfo: device.deviceInfo ?? null,
    notes: device.notes ?? '',
    enrolledAt: device.enrolledAt,
    lastSeenAt: device.lastSeenAt,
    lastSyncAt: device.lastSyncAt,
    lastSyncSeq: device.lastSyncSeq ?? 0,
    appVersion: device.appVersion ?? '',
    catalogVersion: device.catalogVersion ?? 0,
    pendingOutbox: device.pendingOutbox ?? 0,
    hasPendingEnrollmentCode: Boolean(device.enrollmentCodeHash && device.enrollmentCodeExpiresAt && device.enrollmentCodeExpiresAt.getTime() > Date.now()),
    enrollmentCodeExpiresAt: device.enrollmentCodeExpiresAt,
    revokedAt: device.revokedAt,
    revokeReason: device.revokeReason ?? '',
    createdAt: device.createdAt,
  };
}

devicesRouter.get(
  '/',
  requirePermission('devices.read', 'sync.read'),
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = {};
    if (typeof req.query.branchId === 'string' && req.query.branchId) {
      assertBranchAccess(req.user!, req.query.branchId);
      filter.branchId = req.query.branchId;
    } else if (!req.user!.roleCodes.includes('admin') && req.user!.branchIds.length > 0) {
      filter.branchId = { $in: req.user!.branchIds };
    }
    const devices = await PosDeviceModel.find(filter).sort({ registrationSeq: 1 }).lean();
    const branches = await BranchModel.find({ _id: { $in: devices.map((d) => d.branchId) } }).lean();
    const branchMap = new Map(branches.map((b) => [String(b._id), b.name]));
    const deviceIds = devices.map((d) => d._id);
    const [pendingAgg, openConflicts, activeGrants] = await Promise.all([
      AllocationGrantModel.aggregate([
        { $match: { deviceId: { $in: deviceIds }, status: 'pending' } },
        { $group: { _id: '$deviceId', count: { $sum: 1 } } },
      ]),
      SyncConflictModel.aggregate([
        { $match: { deviceId: { $in: deviceIds }, status: 'open' } },
        { $group: { _id: '$deviceId', count: { $sum: 1 } } },
      ]),
      AllocationGrantModel.aggregate([
        { $match: { deviceId: { $in: deviceIds }, status: { $in: ['acknowledged', 'active'] } } },
        { $group: { _id: '$deviceId', qty: { $sum: { $subtract: [{ $subtract: ['$grantedQty', '$consumedQty'] }, '$revokedQty'] } } } },
      ]),
    ]);
    const pendingMap = new Map(pendingAgg.map((r) => [String(r._id), r.count as number]));
    const conflictMap = new Map(openConflicts.map((r) => [String(r._id), r.count as number]));
    const activeMap = new Map(activeGrants.map((r) => [String(r._id), r.qty as number]));
    ok(
      res,
      devices.map((device) => ({
        ...serializeDevice(device, branchMap.get(String(device.branchId))),
        pendingAllocations: pendingMap.get(String(device._id)) ?? 0,
        conflicts: conflictMap.get(String(device._id)) ?? 0,
        activeAllocationQty: activeMap.get(String(device._id)) ?? 0,
      })),
    );
  }),
);

devicesRouter.post(
  '/',
  requirePermission('devices.write'),
  asyncHandler(async (req, res) => {
    const body = deviceSchema.parse(req.body);
    assertBranchAccess(req.user!, body.branchId);
    const branch = await BranchModel.findById(body.branchId).lean();
    if (!branch) throw badRequest('الفرع غير موجود', 'BRANCH_NOT_FOUND');
    if (!branch.isActive) throw badRequest('لا يمكن تسجيل جهاز على فرع غير نشط', 'BRANCH_INACTIVE');
    const code = body.code.toUpperCase();
    const existing = await PosDeviceModel.findOne({ code });
    if (existing) throw conflict('رمز الجهاز مستخدم بالفعل', 'DUPLICATE_KEY');
    const registrationSeq = await nextCounter('device_registration_seq');
    const enrollmentCode = generateEnrollmentCode();
    const device = await PosDeviceModel.create({
      code,
      name: body.name,
      branchId: body.branchId,
      status: 'pending',
      registrationSeq,
      enrollmentCodeHash: sha256Hex(enrollmentCode),
      enrollmentCodeExpiresAt: new Date(Date.now() + ENROLLMENT_CODE_TTL_MS),
      enrollmentCodeCreatedAt: new Date(),
      notes: body.notes,
      registeredBy: req.user!.id,
    });
    await auditFromRequest(req, 'device.register', 'PosDevice', String(device._id), {
      branchId: body.branchId,
      after: { code, name: body.name, registrationSeq },
    });
    ok(res, { ...serializeDevice(device.toObject(), branch.name), enrollmentCode }, 201);
  }),
);

devicesRouter.post(
  '/:id/enrollment-code',
  requirePermission('devices.write'),
  asyncHandler(async (req, res) => {
    const device = await PosDeviceModel.findById(req.params.id);
    if (!device) throw notFound('الجهاز غير موجود');
    assertBranchAccess(req.user!, String(device.branchId));
    if (device.status !== 'pending') {
      throw conflict('رمز التسجيل متاح فقط للأجهزة التي لم تُسجَّل بعد', 'DEVICE_ALREADY_ENROLLED');
    }
    const enrollmentCode = generateEnrollmentCode();
    device.enrollmentCodeHash = sha256Hex(enrollmentCode);
    device.enrollmentCodeExpiresAt = new Date(Date.now() + ENROLLMENT_CODE_TTL_MS);
    device.enrollmentCodeCreatedAt = new Date();
    await device.save();
    await auditFromRequest(req, 'device.enrollment_code', 'PosDevice', String(device._id));
    ok(res, { enrollmentCode, expiresAt: device.enrollmentCodeExpiresAt });
  }),
);

const revokeDeviceSchema = z.object({ reason: z.string().trim().min(3, 'سبب الإلغاء مطلوب').max(300) });

devicesRouter.post(
  '/:id/revoke',
  requirePermission('devices.revoke'),
  asyncHandler(async (req, res) => {
    const body = revokeDeviceSchema.parse(req.body);
    const device = await PosDeviceModel.findById(req.params.id);
    if (!device) throw notFound('الجهاز غير موجود');
    assertBranchAccess(req.user!, String(device.branchId));
    device.status = 'revoked';
    device.revokedAt = new Date();
    device.revokeReason = body.reason;
    device.tokenVersion = (device.tokenVersion ?? 0) + 1;
    device.tokenHash = undefined;
    device.enrollmentCodeHash = undefined;
    await device.save();
    // ملاحظة سياسة: لا تُسترجع مخصصات الجهاز تلقائياً؛ تُعرض على الإدارة للبت فيها صراحةً
    await auditFromRequest(req, 'device.revoke', 'PosDevice', String(device._id), {
      branchId: String(device.branchId),
      after: { reason: body.reason },
    });
    ok(res, serializeDevice(device.toObject()));
  }),
);

const suspendSchema = z.object({ suspended: z.boolean(), reason: z.string().trim().max(300).optional() });

devicesRouter.post(
  '/:id/suspend',
  requirePermission('devices.write'),
  asyncHandler(async (req, res) => {
    const body = suspendSchema.parse(req.body);
    const device = await PosDeviceModel.findById(req.params.id);
    if (!device) throw notFound('الجهاز غير موجود');
    assertBranchAccess(req.user!, String(device.branchId));
    if (device.status === 'revoked' || device.status === 'lost') {
      throw conflict('لا يمكن تعديل جهاز ملغى', 'DEVICE_REVOKED');
    }
    if (device.status === 'pending') throw conflict('الجهاز لم يُسجَّل بعد', 'DEVICE_NOT_ENROLLED');
    device.status = body.suspended ? 'suspended' : 'active';
    await device.save();
    await auditFromRequest(req, body.suspended ? 'device.suspend' : 'device.resume', 'PosDevice', String(device._id), {
      after: { reason: body.reason },
    });
    ok(res, serializeDevice(device.toObject()));
  }),
);

devicesRouter.patch(
  '/:id',
  requirePermission('devices.write'),
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        name: z.string().trim().min(2).max(120).optional(),
        notes: z.string().trim().max(300).optional(),
      })
      .parse(req.body);
    const device = await PosDeviceModel.findById(req.params.id);
    if (!device) throw notFound('الجهاز غير موجود');
    assertBranchAccess(req.user!, String(device.branchId));
    if (body.name !== undefined) device.name = body.name;
    if (body.notes !== undefined) device.notes = body.notes;
    await device.save();
    await auditFromRequest(req, 'device.update', 'PosDevice', String(device._id), { after: body });
    ok(res, serializeDevice(device.toObject()));
  }),
);
