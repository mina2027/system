import { Router } from 'express';
import { z } from 'zod';
import { allocationIssueSchema } from '@erp/validation';
import { badRequest, notFound } from '../../shared/errors.js';
import { asyncHandler, assertBranchAccess, branchScopeFilter, ok, paginated, parsePage } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import { AllocationGrantModel } from './models.js';
import {
  getDeviceAllocationSummary,
  issueGrantManual,
  revokeGrant,
  serializeGrant,
} from './service.js';
import { PosDeviceModel } from '../organization/models.js';
import { VariantModel } from '../catalog/models.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const allocationsRouter = Router();
allocationsRouter.use(authenticate);

const revokeBodySchema = z.object({
  reason: z.string().trim().min(5, 'سبب الإلغاء مطلوب').max(300),
  revokeType: z.enum(['cancelled', 'lost']).default('cancelled'),
  confirmLoss: z.boolean().default(false),
});

allocationsRouter.get(
  '/grants',
  requirePermission('allocation.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.deviceId === 'string' && req.query.deviceId) filter.deviceId = req.query.deviceId;
    if (typeof req.query.variantId === 'string' && req.query.variantId) filter.variantId = req.query.variantId;
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    if (typeof req.query.sourceType === 'string' && req.query.sourceType) filter.sourceType = req.query.sourceType;
    Object.assign(filter, branchScopeFilter(req.user!, page.branchId));
    const [grants, total] = await Promise.all([
      AllocationGrantModel.find(filter)
        .sort({ issuedAt: -1, sequence: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      AllocationGrantModel.countDocuments(filter),
    ]);
    const [devices, variants] = await Promise.all([
      PosDeviceModel.find({ _id: { $in: grants.map((g) => g.deviceId) } }).lean(),
      VariantModel.find({ _id: { $in: grants.map((g) => g.variantId) } }).lean(),
    ]);
    const devicesMap = new Map(devices.map((d) => [String(d._id), d]));
    const variantsMap = new Map(variants.map((v) => [String(v._id), v]));
    const items = grants.map((grant) => {
      const device = devicesMap.get(String(grant.deviceId));
      const variant = variantsMap.get(String(grant.variantId));
      return {
        ...serializeGrant(grant),
        deviceCode: device?.code ?? '',
        deviceName: device?.name ?? '',
        sku: variant?.sku ?? '',
        branchId: String(grant.branchId),
      };
    });
    ok(res, paginated(items, total, page.page, page.pageSize));
  }),
);

allocationsRouter.get(
  '/summary',
  requirePermission('allocation.read'),
  asyncHandler(async (req, res) => {
    const branchId = typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : undefined;
    if (branchId) assertBranchAccess(req.user!, branchId);
    const scopedBranch = branchId ?? (req.user!.roleCodes.includes('admin') ? undefined : req.user!.branchIds[0]);
    const summary = await getDeviceAllocationSummary(scopedBranch);
    const devices = await PosDeviceModel.find({
      _id: { $in: summary.map((row) => row.deviceId) },
    }).lean();
    const deviceMap = new Map(devices.map((d) => [String(d._id), d]));
    ok(
      res,
      summary.map((row) => ({
        ...row,
        deviceCode: deviceMap.get(row.deviceId)?.code ?? '',
        deviceName: deviceMap.get(row.deviceId)?.name ?? '',
        lastSeenAt: deviceMap.get(row.deviceId)?.lastSeenAt ?? null,
      })),
    );
  }),
);

allocationsRouter.post(
  '/grants',
  requirePermission('allocation.issue'),
  asyncHandler(async (req, res) => {
    const body = allocationIssueSchema.parse(req.body);
    const device = await PosDeviceModel.findById(body.deviceId).lean();
    if (!device) throw notFound('الجهاز غير موجود', 'DEVICE_NOT_FOUND');
    assertBranchAccess(req.user!, String(device.branchId));
    const grant = await issueGrantManual(
      { deviceId: body.deviceId, variantId: body.variantId, qty: body.qty, note: body.note },
      req.user!.id,
    );
    await auditFromRequest(req, 'allocation.issue', 'AllocationGrant', String(grant._id), {
      branchId: String(grant.branchId),
      after: { deviceId: body.deviceId, variantId: body.variantId, qty: body.qty, note: body.note },
    });
    ok(res, serializeGrant(grant), 201);
  }),
);

allocationsRouter.post(
  '/grants/:id/revoke',
  requirePermission('allocation.revoke'),
  asyncHandler(async (req, res) => {
    const body = revokeBodySchema.parse(req.body);
    if (body.revokeType === 'lost' && !body.confirmLoss) {
      throw badRequest('شطب المخصص كفقدان يتطلب تأكيداً صريحاً (confirmLoss)', 'CONFIRM_LOSS_REQUIRED');
    }
    const grantBefore = await AllocationGrantModel.findById(req.params.id).lean();
    if (!grantBefore) throw notFound('المخصص غير موجود');
    assertBranchAccess(req.user!, String(grantBefore.branchId));
    const grant = await revokeGrant(
      req.params.id,
      { reason: body.reason, revokeType: body.revokeType },
      { id: req.user!.id, fullName: req.user!.fullName },
    );
    await auditFromRequest(req, 'allocation.revoke', 'AllocationGrant', String(grant._id), {
      branchId: String(grant.branchId),
      after: { revokeType: body.revokeType, reason: body.reason, revokedQty: grant.revokedQty },
    });
    ok(res, serializeGrant(grant));
  }),
);
