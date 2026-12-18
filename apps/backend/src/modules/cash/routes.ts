import { Router } from 'express';
import { z } from 'zod';
import { objectIdSchema } from '@erp/validation';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, assertBranchAccess, ok, paginated, parsePage } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import { withTransaction } from '../../infrastructure/db/mongo.js';
import { ShiftModel, CashMovementModel } from './models.js';
import {
  addCashMovementWithinTransaction,
  approveShift,
  closeShiftWithinTransaction,
  openShiftWithinTransaction,
  serializeShift,
} from './service.js';
import { PosDeviceModel } from '../organization/models.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const shiftsRouter = Router();
shiftsRouter.use(authenticate);

const openShiftSchema = z.object({
  branchId: objectIdSchema,
  deviceId: objectIdSchema.optional(),
  cashierId: objectIdSchema.optional(),
  registerName: z.string().trim().max(80).optional(),
  openingFloatMinor: z.number().int().min(0),
  notes: z.string().trim().max(300).optional(),
});

const movementSchema = z.object({
  direction: z.enum(['in', 'out']),
  amountMinor: z.number().int().positive('المبلغ يجب أن يكون أكبر من صفر'),
  reason: z.string().trim().min(3, 'سبب الحركة مطلوب').max(300),
});

const closeShiftSchema = z.object({
  countedCashMinor: z.number().int().min(0),
  note: z.string().trim().max(300).optional(),
});

shiftsRouter.get(
  '/',
  requirePermission('cash.read', 'sales.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    if (typeof req.query.deviceId === 'string' && req.query.deviceId) filter.deviceId = req.query.deviceId;
    if (typeof req.query.from === 'string' && req.query.from) filter.openedAt = { $gte: new Date(req.query.from) };
    if (typeof req.query.to === 'string' && req.query.to) {
      filter.openedAt = { ...(filter.openedAt as object), $lte: new Date(req.query.to) };
    }
    if (page.branchId) {
      assertBranchAccess(req.user!, page.branchId);
      filter.branchId = page.branchId;
    } else if (!req.user!.roleCodes.includes('admin') && req.user!.branchIds.length > 0) {
      filter.branchId = { $in: req.user!.branchIds };
    }
    const [shifts, total] = await Promise.all([
      ShiftModel.find(filter)
        .sort({ openedAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      ShiftModel.countDocuments(filter),
    ]);
    ok(res, paginated(shifts.map(serializeShift), total, page.page, page.pageSize));
  }),
);

shiftsRouter.get(
  '/:id',
  requirePermission('cash.read', 'sales.read'),
  asyncHandler(async (req, res) => {
    const shift = await ShiftModel.findById(req.params.id).lean();
    if (!shift) throw notFound('الوردية غير موجودة');
    assertBranchAccess(req.user!, String(shift.branchId));
    const movements = await CashMovementModel.find({ shiftId: shift._id }).sort({ occurredAt: 1 }).lean();
    ok(res, {
      ...serializeShift(shift),
      movements: movements.map((m) => ({
        id: String(m._id),
        movementNo: m.movementNo ?? '',
        direction: m.direction,
        amountMinor: m.amountMinor,
        reason: m.reason,
        occurredAt: m.occurredAt,
        createdByName: m.createdByName ?? '',
      })),
    });
  }),
);

shiftsRouter.post(
  '/',
  requirePermission('cash.manage'),
  asyncHandler(async (req, res) => {
    const body = openShiftSchema.parse(req.body);
    assertBranchAccess(req.user!, body.branchId);
    let cashierId = req.user!.id;
    let cashierName = req.user!.fullName;
    if (body.cashierId && body.cashierId !== req.user!.id) {
      const { UserModel } = await import('../identity/models.js');
      const user = await UserModel.findById(body.cashierId).lean();
      if (!user || !user.isActive) throw badRequest('أمين الصندوق المحدد غير متاح', 'USER_NOT_FOUND');
      cashierId = String(user._id);
      cashierName = user.fullName;
    }
    if (body.deviceId) {
      const device = await PosDeviceModel.findById(body.deviceId).lean();
      if (!device) throw badRequest('الجهاز غير موجود', 'DEVICE_NOT_FOUND');
      if (String(device.branchId) !== body.branchId) throw badRequest('الجهاز لا يتبع الفرع المحدد', 'DEVICE_BRANCH_MISMATCH');
    }
    const shift = await withTransaction((session) =>
      openShiftWithinTransaction(
        {
          branchId: body.branchId,
          deviceId: body.deviceId,
          cashierId,
          cashierName,
          openingFloatMinor: body.openingFloatMinor,
          registerName: body.registerName,
          notes: body.notes,
        },
        session,
      ),
    );
    await auditFromRequest(req, 'shift.open', 'Shift', String(shift._id), {
      branchId: body.branchId,
      after: { shiftNo: shift.shiftNo, openingFloatMinor: body.openingFloatMinor },
    });
    ok(res, serializeShift(shift), 201);
  }),
);

shiftsRouter.post(
  '/:id/movements',
  requirePermission('cash.manage'),
  asyncHandler(async (req, res) => {
    const body = movementSchema.parse(req.body);
    const shift = await ShiftModel.findById(req.params.id).lean();
    if (!shift) throw notFound('الوردية غير موجودة');
    assertBranchAccess(req.user!, String(shift.branchId));
    const result = await withTransaction((session) =>
      addCashMovementWithinTransaction(
        {
          shiftId: req.params.id,
          direction: body.direction,
          amountMinor: body.amountMinor,
          reason: body.reason,
          userId: req.user!.id,
          userName: req.user!.fullName,
        },
        session,
      ),
    );
    await auditFromRequest(req, 'shift.cash_movement', 'Shift', req.params.id, { after: body });
    ok(res, result, 201);
  }),
);

shiftsRouter.post(
  '/:id/close',
  requirePermission('cash.manage'),
  asyncHandler(async (req, res) => {
    const body = closeShiftSchema.parse(req.body);
    const shift = await ShiftModel.findById(req.params.id).lean();
    if (!shift) throw notFound('الوردية غير موجودة');
    assertBranchAccess(req.user!, String(shift.branchId));
    if (shift.status !== 'open') throw conflict('الوردية مغلقة بالفعل', 'SHIFT_ALREADY_CLOSED');
    const result = await withTransaction((session) =>
      closeShiftWithinTransaction(
        {
          shiftId: req.params.id,
          countedCashMinor: body.countedCashMinor,
          note: body.note,
          userId: req.user!.id,
          userName: req.user!.fullName,
        },
        session,
      ),
    );
    await auditFromRequest(req, 'shift.close', 'Shift', req.params.id, {
      after: { countedCashMinor: body.countedCashMinor, differenceMinor: result.differenceMinor },
    });
    ok(res, serializeShift(result));
  }),
);

shiftsRouter.post(
  '/:id/approve',
  requirePermission('cash.manage'),
  asyncHandler(async (req, res) => {
    const shift = await ShiftModel.findById(req.params.id).lean();
    if (!shift) throw notFound('الوردية غير موجودة');
    assertBranchAccess(req.user!, String(shift.branchId));
    const result = await approveShift(req.params.id, { id: req.user!.id, fullName: req.user!.fullName });
    await auditFromRequest(req, 'shift.approve', 'Shift', req.params.id);
    ok(res, serializeShift(result));
  }),
);
