import { Types, type ClientSession } from 'mongoose';
import {
  distributeEqually,
  validateAllocationConsumption,
  type AllocationDevice,
} from '@erp/domain';
import { allocationSignaturePayload } from '@erp/synchronization';
import { AppError, badRequest, conflict, notFound } from '../../shared/errors.js';
import { nextCounter } from '../../shared/counters.js';
import { signAllocationPayload } from '../../shared/crypto.js';
import { withTransaction } from '../../infrastructure/db/mongo.js';
import { StockBalanceModel, StockMovementModel } from '../inventory/models.js';
import { PosDeviceModel } from '../organization/models.js';
import { getSettings } from '../organization/service.js';
import { mappedAccount, postJournal } from '../accounting/service.js';
import { ALLOCATION_CONTRACT_VERSION, AllocationGrantModel } from './models.js';

export function remainingOf(grant: {
  grantedQty: number;
  consumedQty?: number;
  revokedQty?: number;
}): number {
  return grant.grantedQty - (grant.consumedQty ?? 0) - (grant.revokedQty ?? 0);
}

export function serializeGrant(grant: Record<string, any>) {
  const remaining = remainingOf(grant as unknown as { grantedQty: number; consumedQty?: number; revokedQty?: number });
  return {
    id: String(grant._id),
    grantId: String(grant._id),
    deviceId: String(grant.deviceId),
    branchId: String(grant.branchId),
    variantId: String(grant.variantId),
    grantedQty: grant.grantedQty,
    consumedQty: grant.consumedQty ?? 0,
    revokedQty: grant.revokedQty ?? 0,
    remainingQty: remaining,
    status: grant.status,
    sequence: grant.sequence,
    contractVersion: grant.contractVersion ?? ALLOCATION_CONTRACT_VERSION,
    issuedAt: grant.issuedAt instanceof Date ? grant.issuedAt.toISOString() : grant.issuedAt,
    issuedBy: grant.issuedBy ? String(grant.issuedBy) : '',
    acknowledgedAt: grant.acknowledgedAt,
    sourceType: grant.sourceType,
    sourceId: grant.sourceId ?? '',
    note: grant.note ?? '',
    revokedAt: grant.revokedAt,
    revokeReason: grant.revokeReason ?? '',
    revokeType: grant.revokeType ?? '',
  };
}

/** المخصص كما يُرسل إلى نقطة البيع مع التوقيع للتحقق المحلي */
export function serializeGrantForDevice(grant: Record<string, any>) {
  return {
    ...serializeGrant(grant),
    qty: grant.grantedQty,
    signature: grant.signature,
  };
}

function signGrantFields(grant: {
  grantId: string;
  deviceId: string;
  branchId: string;
  variantId: string;
  qty: number;
  contractVersion: number;
  issuedAt: string;
  sequence: number;
}): string {
  return signAllocationPayload(allocationSignaturePayload(grant));
}

function availableExpr(need: number) {
  return {
    $gte: [
      {
        $subtract: [
          { $subtract: [{ $subtract: [{ $subtract: ['$physicalQty', '$allocatedQty'] }, '$holdQty'] }, '$otherReservedQty'] },
          need,
        ],
      },
      0,
    ],
  };
}

export async function getActiveDevicesForBranch(branchId: string, session?: ClientSession) {
  return PosDeviceModel.find({
    branchId,
    status: 'active',
  })
    .sort({ registrationSeq: 1, code: 1 })
    .session(session ?? null)
    .lean();
}

export interface IssueGrantInput {
  deviceId: string;
  branchId?: string;
  variantId: string;
  qty: number;
  sourceType?: 'enrollment' | 'new_stock' | 'manual' | 'return_restock' | 'transfer';
  sourceId?: string;
  note?: string;
  issuedBy?: string;
}

/**
 * إصدار مخصص لجهاز مع حجز الكمية ذرّياً من المخزون المتاح.
 * يجب استدعاؤها داخل معاملة. ترفض إن كانت الكمية المتاحة لا تكفي.
 */
export async function issueGrantWithinTransaction(
  input: IssueGrantInput,
  session: ClientSession,
): Promise<Record<string, any>> {
  if (!Number.isInteger(input.qty) || input.qty <= 0) {
    throw badRequest('كمية المخصص يجب أن تكون أكبر من صفر', 'INVALID_QTY');
  }
  const device = await PosDeviceModel.findById(input.deviceId).session(session);
  if (!device) throw notFound('الجهاز غير موجود', 'DEVICE_NOT_FOUND');
  if (device.status !== 'active' && device.status !== 'pending') {
    throw conflict('لا يمكن إصدار مخصص لجهاز غير مفعّل أو ملغى', 'DEVICE_NOT_ACTIVE');
  }
  const branchId = String(device.branchId);
  if (input.branchId && input.branchId !== branchId) {
    throw badRequest('الجهاز لا يتبع الفرع المحدد', 'DEVICE_BRANCH_MISMATCH');
  }

  // حجز ذرّي من الكمية المتاحة فقط (الفعلي - المخصصات - الحجوزات - حجز الجودة)
  const updated = await StockBalanceModel.findOneAndUpdate(
    { branchId: device.branchId, variantId: input.variantId, $expr: availableExpr(input.qty) },
    { $inc: { allocatedQty: input.qty } },
    { new: true, session },
  ).lean();

  if (!updated) {
    const balance = await StockBalanceModel.findOne({
      branchId: device.branchId,
      variantId: input.variantId,
    })
      .session(session)
      .lean();
    if (!balance) {
      throw new AppError('INSUFFICIENT_STOCK', 'لا يوجد رصيد مخزون لهذا الصنف في فرع الجهاز', 409, {
        requested: input.qty,
        available: 0,
      });
    }
    const available =
      balance.physicalQty - balance.allocatedQty - balance.holdQty - balance.otherReservedQty;
    throw new AppError(
      'INSUFFICIENT_STOCK',
      `الكمية المتاحة للحجز على الجهاز غير كافية (المطلوب ${input.qty}، المتاح ${Math.max(0, available)})`,
      409,
      { requested: input.qty, available, availableQty: available },
    );
  }

  const sequence = await nextCounter(`allocation_seq:${String(device._id)}`, session);
  const _id = new Types.ObjectId();
  const issuedAt = new Date();
  const signature = signGrantFields({
    grantId: String(_id),
    deviceId: String(device._id),
    branchId,
    variantId: input.variantId,
    qty: input.qty,
    contractVersion: ALLOCATION_CONTRACT_VERSION,
    issuedAt: issuedAt.toISOString(),
    sequence,
  });

  const [grant] = await AllocationGrantModel.create(
    [
      {
        _id,
        deviceId: device._id,
        branchId: device.branchId,
        variantId: input.variantId,
        grantedQty: input.qty,
        consumedQty: 0,
        revokedQty: 0,
        status: 'pending',
        sequence,
        contractVersion: ALLOCATION_CONTRACT_VERSION,
        signature,
        issuedAt,
        issuedBy: input.issuedBy || undefined,
        sourceType: input.sourceType ?? 'manual',
        sourceId: input.sourceId,
        note: input.note,
      },
    ],
    { session },
  );
  return grant!.toObject();
}

export async function issueGrantManual(
  input: { deviceId: string; variantId: string; qty: number; note?: string },
  userId: string,
) {
  return withTransaction(async (session) => {
    const grant = await issueGrantWithinTransaction(
      {
        deviceId: input.deviceId,
        variantId: input.variantId,
        qty: input.qty,
        sourceType: 'manual',
        note: input.note,
        issuedBy: userId,
      },
      session,
    );
    return grant;
  });
}

/**
 * توزيع متساوٍ حتمي للمخزون المتاح في فرع على الأجهزة المؤهلة (حسب ترتيب التسجيل).
 * يُنفَّذ داخل مهمة خلفية قابلة للتكرار بأمان: يعيد حساب المتاح في كل مرة،
 * فلا يوزع مرتين لأن الكميات الموزعة تصبح محجوزة.
 */
export async function distributeNewStock(input: {
  branchId: string;
  lines: Array<{ variantId: string; qty?: number }>;
  sourceType?: string;
  sourceId?: string;
}): Promise<{ issued: number; variants: Array<Record<string, unknown>> }> {
  const devices = await getActiveDevicesForBranch(input.branchId);
  const allocationDevices: AllocationDevice[] = devices.map((device) => ({
    deviceId: String(device._id),
    registrationSeq: device.registrationSeq,
    eligible: true,
  }));
  const results: Array<Record<string, unknown>> = [];
  let issued = 0;

  for (const line of input.lines) {
    const granted = await withTransaction(async (session) => {
      const balance = await StockBalanceModel.findOne({
        branchId: input.branchId,
        variantId: line.variantId,
      })
        .session(session)
        .lean();
      if (!balance) return [];
      const currentlyAvailable =
        balance.physicalQty - balance.allocatedQty - balance.holdQty - balance.otherReservedQty;
      const pool =
        line.qty !== undefined ? Math.min(line.qty, Math.max(0, currentlyAvailable)) : Math.max(0, currentlyAvailable);
      if (pool <= 0 || allocationDevices.length === 0) return [];
      const shares = distributeEqually(pool, allocationDevices);
      const created: Record<string, any>[] = [];
      for (const share of shares) {
        created.push(
          await issueGrantWithinTransaction(
            {
              deviceId: share.deviceId,
              branchId: input.branchId,
              variantId: line.variantId,
              qty: share.qty,
              sourceType: input.sourceType === 'transfer' ? 'transfer' : 'new_stock',
              sourceId: input.sourceId,
              note: 'توزيع تلقائي متساوٍ للمخزون الجديد',
            },
            session,
          ),
        );
      }
      return created;
    });
    issued += granted.length;
    results.push({
      variantId: line.variantId,
      grants: granted.map((grant) => ({
        grantId: String(grant._id),
        deviceId: String(grant.deviceId),
        qty: grant.grantedQty,
      })),
    });
  }
  return { issued, variants: results };
}

/**
 * عند تسجيل جهاز جديد: يحصل على كامل المخزون المتاح في فرعِه (لكل الأصناف النشطة).
 */
export async function distributeAllAvailableToNewDevice(deviceId: string): Promise<{ issued: number }> {
  const device = await PosDeviceModel.findById(deviceId).lean();
  if (!device) throw notFound('الجهاز غير موجود', 'DEVICE_NOT_FOUND');
  if (device.status !== 'active') return { issued: 0 };
  const balances = await StockBalanceModel.find({
    branchId: device.branchId,
    $expr: {
      $gt: [
        {
          $subtract: [
            { $subtract: [{ $subtract: [{ $subtract: ['$physicalQty', '$allocatedQty'] }, '$holdQty'] }, '$otherReservedQty'] },
            0,
          ],
        },
        0,
      ],
    },
  })
    .select('variantId')
    .lean();
  let issued = 0;
  for (const balance of balances) {
    const grant = await withTransaction(async (session) => {
      const fresh = await StockBalanceModel.findOne({
        branchId: device.branchId,
        variantId: balance.variantId,
      })
        .session(session)
        .lean();
      if (!fresh) return null;
      const available = fresh.physicalQty - fresh.allocatedQty - fresh.holdQty - fresh.otherReservedQty;
      if (available <= 0) return null;
      try {
        return await issueGrantWithinTransaction(
          {
            deviceId,
            branchId: String(device.branchId),
            variantId: String(balance.variantId),
            qty: available,
            sourceType: 'enrollment',
            note: 'مخصص التسجيل الأولي للجهاز',
          },
          session,
        );
      } catch (error) {
        if (error instanceof AppError && error.code === 'INSUFFICIENT_STOCK') return null;
        throw error;
      }
    });
    if (grant) issued += 1;
  }
  return { issued };
}

/** إقرار الجهاز باستلام المخصصات بعد التحقق المحلي من التوقيع */
export async function acknowledgeGrants(
  deviceId: string,
  grantIds: string[],
): Promise<{ acknowledged: number; alreadyAcknowledged: number; notFound: string[] }> {
  const grants = await AllocationGrantModel.find({ _id: { $in: grantIds }, deviceId });
  const notFoundIds = grantIds.filter((id) => !grants.some((grant) => String(grant._id) === id));
  let acknowledged = 0;
  let alreadyAcknowledged = 0;
  for (const grant of grants) {
    if (grant.status === 'pending') {
      grant.status = 'acknowledged';
      grant.acknowledgedAt = new Date();
      await grant.save();
      acknowledged += 1;
    } else if (grant.status === 'acknowledged' || grant.status === 'active') {
      alreadyAcknowledged += 1;
    }
  }
  return { acknowledged, alreadyAcknowledged, notFound: notFoundIds };
}

/**
 * استهلاك مخصص أثناء تسوية بيع نقطة بيع (داخل معاملة):
 * - يتحقق من أن المخصص يخص الجهاز وحالته acknowledged/active
 * - التحقق الذرّي من كفاية المتبقي
 * - خفض المخزون الفعلي والمخصص معاً
 */
export async function consumeAllocationWithinTransaction(
  input: { grantId: string; deviceId: string; variantId: string; qty: number },
  session: ClientSession,
): Promise<{
  grant: Record<string, any>;
  unitCostMinor: number;
  balanceAfter: { physicalQty: number; allocatedQty: number };
}> {
  const grant = await AllocationGrantModel.findById(input.grantId).session(session);
  if (!grant) {
    throw new AppError('ALLOCATION_NOT_FOUND', 'المخصص المشار إليه غير موجود', 409);
  }
  if (String(grant.deviceId) !== input.deviceId) {
    throw new AppError('ALLOCATION_DEVICE_MISMATCH', 'المخصص لا يخص هذا الجهاز', 409);
  }
  if (String(grant.variantId) !== input.variantId) {
    throw new AppError('ALLOCATION_NOT_FOUND', 'المخصص لا يخص الصنف المحدد', 409);
  }
  if (grant.status === 'pending') {
    throw new AppError('ALLOCATION_NOT_ACKNOWLEDGED', 'المخصص لم يُقرّ محلياً بعد ولا يمكن استخدامه', 409);
  }
  if (grant.status !== 'acknowledged' && grant.status !== 'active') {
    throw new AppError('INSUFFICIENT_ALLOCATION', 'المخصص غير متاح للاستهلاك (ملغى أو مستهلك بالكامل)', 409);
  }
  const check = validateAllocationConsumption(grant.grantedQty, grant.consumedQty, grant.revokedQty, input.qty);
  if (!check.ok) {
    throw new AppError(
      'INSUFFICIENT_ALLOCATION',
      `المتبقي من المخصص (${Math.max(0, check.remaining)}) لا يكفي لاستهلاك ${input.qty}`,
      409,
      { remaining: check.remaining, requested: input.qty },
    );
  }

  // التحقق الذرّي على مستوى الوثيقة
  const updatedGrant = await AllocationGrantModel.findOneAndUpdate(
    {
      _id: grant._id,
      status: { $in: ['acknowledged', 'active'] },
      $expr: {
        $gte: [{ $subtract: [{ $subtract: ['$grantedQty', '$consumedQty'] }, '$revokedQty'] }, input.qty],
      },
    },
    { $inc: { consumedQty: input.qty }, $set: { lastConsumedAt: new Date() } },
    { new: true, session },
  );
  if (!updatedGrant) {
    throw new AppError('INSUFFICIENT_ALLOCATION', 'تعذر استهلاك المخصص: تم تغييره بالتزامن', 409);
  }
  const remaining = remainingOf(updatedGrant);
  updatedGrant.status = remaining === 0 ? 'settled' : 'active';
  await updatedGrant.save({ session });

  const balance = await StockBalanceModel.findOneAndUpdate(
    {
      branchId: grant.branchId,
      variantId: grant.variantId,
      physicalQty: { $gte: input.qty },
      allocatedQty: { $gte: input.qty },
    },
    { $inc: { physicalQty: -input.qty, allocatedQty: -input.qty }, $set: { lastMovementAt: new Date() } },
    { new: true, session },
  ).lean();
  if (!balance) {
    throw new AppError('INVENTORY_INCONSISTENT', 'رصيد المخزون لا يتسق مع المخصص (المخصص أو الفعلي أقل من المطلوب)', 409, {
      grantId: String(grant._id),
    });
  }

  return {
    grant: updatedGrant.toObject(),
    unitCostMinor: balance.avgCostMinor,
    balanceAfter: { physicalQty: balance.physicalQty, allocatedQty: balance.allocatedQty },
  };
}

/**
 * إلغاء / شطب مخصص صراحةً من الإدارة (لا يوجد استرجاع تلقائي أبداً).
 * - cancel: تعود الكمية إلى المتاح (خفض allocatedQty فقط)
 * - lost: شطب الكمية من الفعلي والمخصص مع قيد تسوية مخزون
 */
export async function revokeGrant(
  grantId: string,
  input: { reason: string; revokeType: 'cancelled' | 'lost' },
  user: { id: string; fullName: string },
) {
  return withTransaction(async (session) => {
    const grant = await AllocationGrantModel.findById(grantId).session(session);
    if (!grant) throw notFound('المخصص غير موجود');
    if (grant.status === 'revoked' || grant.status === 'settled') {
      throw conflict('لا يمكن إلغاء مخصص منتهٍ أو ملغى مسبقاً', 'ALLOCATION_NOT_ACTIVE');
    }
    const remaining = remainingOf(grant);
    if (remaining <= 0) throw conflict('لا يوجد رصيد متبقٍ في المخصص', 'ALLOCATION_EMPTY');

    if (input.revokeType === 'cancelled') {
      const balance = await StockBalanceModel.findOneAndUpdate(
        {
          branchId: grant.branchId,
          variantId: grant.variantId,
          allocatedQty: { $gte: remaining },
        },
        { $inc: { allocatedQty: -remaining }, $set: { lastMovementAt: new Date() } },
        { new: true, session },
      ).lean();
      if (!balance) throw new AppError('INVENTORY_INCONSISTENT', 'تعذر تحرير المخصص: الرصيد المحجوز غير متسق', 409);
      await StockMovementModel.create(
        [
          {
            branchId: grant.branchId,
            warehouseId: balance.warehouseId,
            variantId: grant.variantId,
            type: 'allocation_revoke',
            qtyDelta: 0,
            unitCostMinor: balance.avgCostMinor,
            referenceType: 'allocation_grant',
            referenceId: String(grant._id),
            deviceId: grant.deviceId,
            note: `إلغاء مخصص: ${input.reason}`,
            idempotencyKey: `allocation-revoke:${String(grant._id)}`,
            balancePhysicalAfter: balance.physicalQty,
            createdBy: user.id,
          },
        ],
        { session },
      );
    } else {
      const balance = await StockBalanceModel.findOneAndUpdate(
        {
          branchId: grant.branchId,
          variantId: grant.variantId,
          physicalQty: { $gte: remaining },
          allocatedQty: { $gte: remaining },
        },
        {
          $inc: { physicalQty: -remaining, allocatedQty: -remaining },
          $set: { lastMovementAt: new Date() },
        },
        { new: true, session },
      ).lean();
      if (!balance) throw new AppError('INVENTORY_INCONSISTENT', 'تعذر شطب المخصص: الأرصدة غير متسقة', 409);
      await StockMovementModel.create(
        [
          {
            branchId: grant.branchId,
            warehouseId: balance.warehouseId,
            variantId: grant.variantId,
            type: 'allocation_revoke',
            qtyDelta: -remaining,
            unitCostMinor: balance.avgCostMinor,
            referenceType: 'allocation_grant',
            referenceId: String(grant._id),
            deviceId: grant.deviceId,
            note: `شطب مخصص (فقدان جهاز): ${input.reason}`,
            idempotencyKey: `allocation-lost:${String(grant._id)}`,
            balancePhysicalAfter: balance.physicalQty,
            createdBy: user.id,
          },
        ],
        { session },
      );
      const valueMinor = remaining * balance.avgCostMinor;
      if (valueMinor > 0) {
        const settings = await getSettings();
        const inventoryAccount = await mappedAccount(settings, 'inventory', session);
        const adjustmentAccount = await mappedAccount(settings, 'inventoryAdjustment', session);
        await postJournal(
          {
            date: new Date(),
            description: `شطب مخزون مخصص مفقود (${input.reason})`,
            branchId: String(grant.branchId),
            lines: [
              { accountId: String(adjustmentAccount._id), debitMinor: valueMinor, creditMinor: 0 },
              { accountId: String(inventoryAccount._id), debitMinor: 0, creditMinor: valueMinor },
            ],
            sourceType: 'allocation_loss',
            sourceId: String(grant._id),
            idempotencyKey: `allocation-loss-journal:${String(grant._id)}`,
            userId: user.id,
            userName: user.fullName,
          },
          { session },
        );
      }
    }

    grant.revokedQty = (grant.revokedQty ?? 0) + remaining;
    grant.status = 'revoked';
    grant.revokedAt = new Date();
    grant.revokedBy = user.id as never;
    grant.revokeReason = input.reason;
    grant.revokeType = input.revokeType;
    await grant.save({ session });
    return grant.toObject();
  });
}

export async function getDeviceAllocationSummary(branchId?: string) {
  const match: Record<string, unknown> = {};
  if (branchId) match.branchId = new Types.ObjectId(branchId);
  const rows = await AllocationGrantModel.aggregate([
    { $match: { ...match, status: { $in: ['pending', 'acknowledged', 'active'] } } },
    {
      $group: {
        _id: '$deviceId',
        pendingQty: {
          $sum: {
            $cond: [
              { $eq: ['$status', 'pending'] },
              { $subtract: [{ $subtract: ['$grantedQty', '$consumedQty'] }, '$revokedQty'] },
              0,
            ],
          },
        },
        activeQty: {
          $sum: {
            $cond: [
              { $in: ['$status', ['acknowledged', 'active']] },
              { $subtract: [{ $subtract: ['$grantedQty', '$consumedQty'] }, '$revokedQty'] },
              0,
            ],
          },
        },
        grants: { $sum: 1 },
      },
    },
    { $project: { _id: 0, deviceId: { $toString: '$_id' }, pendingQty: 1, activeQty: 1, grants: 1 } },
  ]);
  return rows as Array<{ deviceId: string; pendingQty: number; activeQty: number; grants: number }>;
}
