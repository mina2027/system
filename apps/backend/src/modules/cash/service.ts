import type { ClientSession } from 'mongoose';
import { expectedShiftCash, shiftDifference } from '@erp/domain';
import { AppError, badRequest, conflict, notFound } from '../../shared/errors.js';
import { nextCounter, nextDocumentNumber } from '../../shared/counters.js';
import { ShiftModel, CashMovementModel } from './models.js';
import { getBranchWarehouse, getSettings } from '../organization/service.js';
import { BranchModel } from '../organization/models.js';
import { mappedAccount, postJournal } from '../accounting/service.js';

export function serializeShift(shift: Record<string, any>) {
  return {
    id: String(shift._id),
    shiftNo: shift.shiftNo,
    branchId: String(shift.branchId),
    deviceId: shift.deviceId ? String(shift.deviceId) : '',
    cashierId: String(shift.cashierId),
    cashierName: shift.cashierName,
    registerName: shift.registerName ?? '',
    status: shift.status,
    openedAt: shift.openedAt,
    closedAt: shift.closedAt,
    openingFloatMinor: shift.openingFloatMinor,
    cashSalesMinor: shift.cashSalesMinor ?? 0,
    cardSalesMinor: shift.cardSalesMinor ?? 0,
    otherSalesMinor: shift.otherSalesMinor ?? 0,
    totalSalesMinor: shift.totalSalesMinor ?? 0,
    totalReturnsMinor: shift.totalReturnsMinor ?? 0,
    cashRefundsMinor: shift.cashRefundsMinor ?? 0,
    cashInMinor: shift.cashInMinor ?? 0,
    cashOutMinor: shift.cashOutMinor ?? 0,
    invoiceCount: shift.invoiceCount ?? 0,
    returnCount: shift.returnCount ?? 0,
    expectedCashMinor: shift.expectedCashMinor,
    countedCashMinor: shift.countedCashMinor,
    differenceMinor: shift.differenceMinor,
    closingNote: shift.closingNote ?? '',
    notes: shift.notes ?? '',
    approvedAt: shift.approvedAt,
    approvedByName: shift.approvedByName ?? '',
    journalEntryId: shift.journalEntryId ? String(shift.journalEntryId) : '',
  };
}

export async function openShiftWithinTransaction(
  input: {
    branchId: string;
    deviceId?: string;
    cashierId: string;
    cashierName: string;
    openingFloatMinor: number;
    registerName?: string;
    openedAt?: Date;
    notes?: string;
    openedByOpId?: string;
  },
  session: ClientSession,
) {
  if (!Number.isInteger(input.openingFloatMinor) || input.openingFloatMinor < 0) {
    throw badRequest('العهدة الافتتاحية غير صالحة', 'INVALID_AMOUNT');
  }
  const branch = await BranchModel.findById(input.branchId).session(session).lean();
  if (!branch) throw badRequest('الفرع غير موجود', 'BRANCH_NOT_FOUND');
  if (!branch.isActive) throw badRequest('الفرع غير نشط', 'BRANCH_INACTIVE');
  await getBranchWarehouse(input.branchId, session);

  const openFilter: Record<string, unknown> = { status: 'open' };
  if (input.deviceId) openFilter.deviceId = input.deviceId;
  else openFilter.cashierId = input.cashierId;
  const existingOpen = await ShiftModel.findOne(openFilter).session(session).lean();
  if (existingOpen) {
    throw new AppError(
      'SHIFT_ALREADY_OPEN',
      `توجد وردية مفتوحة بالفعل (${existingOpen.shiftNo}). يجب إغلاقها قبل فتح وردية جديدة`,
      409,
      { shiftId: String(existingOpen._id) },
    );
  }
  const openedAt = input.openedAt ?? new Date();
  const shiftNo = await nextDocumentNumber('shift', 'SH', { session, date: openedAt });
  const [shift] = await ShiftModel.create(
    [
      {
        shiftNo,
        branchId: input.branchId,
        deviceId: input.deviceId || undefined,
        cashierId: input.cashierId,
        cashierName: input.cashierName,
        registerName: input.registerName,
        status: 'open',
        openedAt,
        openingFloatMinor: input.openingFloatMinor,
        notes: input.notes,
        openedByOpId: input.openedByOpId,
      },
    ],
    { session },
  );
  return shift!.toObject();
}

export async function addCashMovementWithinTransaction(
  input: {
    shiftId: string;
    direction: 'in' | 'out';
    amountMinor: number;
    reason: string;
    occurredAt?: Date;
    userId?: string;
    userName?: string;
    idempotencyKey?: string;
  },
  session: ClientSession,
) {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw badRequest('المبلغ يجب أن يكون أكبر من صفر', 'INVALID_AMOUNT');
  }
  if (input.idempotencyKey) {
    const existing = await CashMovementModel.findOne({ idempotencyKey: input.idempotencyKey })
      .session(session)
      .lean();
    if (existing) return { movement: existing, duplicate: true };
  }
  const shift = await ShiftModel.findById(input.shiftId).session(session);
  if (!shift) throw notFound('الوردية غير موجودة', 'SHIFT_NOT_FOUND');
  if (shift.status !== 'open') {
    throw new AppError('SHIFT_ALREADY_CLOSED', 'الوردية مغلقة بالفعل', 409);
  }
  const occurredAt = input.occurredAt ?? new Date();
  const movementNo = await nextDocumentNumber('cash_movement', 'CM', { session, date: occurredAt });
  const increment =
    input.direction === 'in' ? { cashInMinor: input.amountMinor } : { cashOutMinor: input.amountMinor };
  await ShiftModel.updateOne({ _id: shift._id }, { $inc: increment }, { session });
  const [movement] = await CashMovementModel.create(
    [
      {
        movementNo,
        shiftId: shift._id,
        branchId: shift.branchId,
        deviceId: shift.deviceId,
        direction: input.direction,
        amountMinor: input.amountMinor,
        reason: input.reason,
        occurredAt,
        createdBy: input.userId || undefined,
        createdByName: input.userName,
        idempotencyKey: input.idempotencyKey,
      },
    ],
    { session },
  );
  return { movement: movement!.toObject(), duplicate: false };
}

export async function closeShiftWithinTransaction(
  input: {
    shiftId: string;
    countedCashMinor: number;
    note?: string;
    userId: string;
    userName: string;
    closedAt?: Date;
    closedByDeviceId?: string;
    closedByOpId?: string;
  },
  session: ClientSession,
) {
  if (!Number.isInteger(input.countedCashMinor) || input.countedCashMinor < 0) {
    throw badRequest('النقدية المعدودة غير صالحة', 'INVALID_AMOUNT');
  }
  const shift = await ShiftModel.findById(input.shiftId).session(session);
  if (!shift) throw notFound('الوردية غير موجودة', 'SHIFT_NOT_FOUND');
  if (shift.status !== 'open') {
    throw new AppError('SHIFT_ALREADY_CLOSED', 'الوردية مغلقة بالفعل', 409);
  }
  const expected = expectedShiftCash({
    openingFloatMinor: shift.openingFloatMinor,
    cashSalesMinor: shift.cashSalesMinor,
    cashRefundsMinor: shift.cashRefundsMinor,
    cashInMinor: shift.cashInMinor,
    cashOutMinor: shift.cashOutMinor,
  });
  const difference = shiftDifference(expected, input.countedCashMinor);

  let journalEntryId: unknown;
  if (difference !== 0) {
    const settings = await getSettings();
    const cashAccount = await mappedAccount(settings, 'cash', session);
    const shortOverAccount = await mappedAccount(settings, 'cashShortOver', session);
    const amount = Math.abs(difference);
    const lines =
      difference > 0
        ? [
            { accountId: String(cashAccount._id), debitMinor: amount, creditMinor: 0 },
            { accountId: String(shortOverAccount._id), debitMinor: 0, creditMinor: amount },
          ]
        : [
            { accountId: String(shortOverAccount._id), debitMinor: amount, creditMinor: 0 },
            { accountId: String(cashAccount._id), debitMinor: 0, creditMinor: amount },
          ];
    const entry = await postJournal(
      {
        date: input.closedAt ?? new Date(),
        description:
          difference > 0
            ? `زيادة نقدية عند إغلاق الوردية ${shift.shiftNo}`
            : `عجز نقدي عند إغلاق الوردية ${shift.shiftNo}`,
        branchId: String(shift.branchId),
        lines,
        sourceType: 'shift_close',
        sourceId: String(shift._id),
        idempotencyKey: `shift-close-journal:${String(shift._id)}`,
        userId: input.userId,
        userName: input.userName,
      },
      { session },
    );
    journalEntryId = entry.entry._id;
  }

  shift.status = 'closed';
  shift.closedAt = input.closedAt ?? new Date();
  shift.expectedCashMinor = expected;
  shift.countedCashMinor = input.countedCashMinor;
  shift.differenceMinor = difference;
  shift.closingNote = input.note;
  shift.closedByDeviceId = (input.closedByDeviceId || undefined) as never;
  shift.closedByOpId = input.closedByOpId;
  if (journalEntryId) shift.journalEntryId = journalEntryId as never;
  await shift.save({ session });
  return shift.toObject();
}

export async function approveShift(shiftId: string, user: { id: string; fullName: string }) {
  const shift = await ShiftModel.findById(shiftId);
  if (!shift) throw notFound('الوردية غير موجودة');
  if (shift.status !== 'closed') throw conflict('يمكن اعتماد الورديات المغلقة فقط', 'SHIFT_NOT_CLOSED');
  shift.status = 'approved';
  shift.approvedAt = new Date();
  shift.approvedBy = user.id as never;
  shift.approvedByName = user.fullName;
  await shift.save();
  return shift.toObject();
}

/** تحديث عدادات الوردية عند بيع/مرتجع داخل نفس المعاملة */
export async function applyShiftCountersWithinTransaction(
  shiftId: string,
  delta: Partial<{
    cashSalesMinor: number;
    cardSalesMinor: number;
    otherSalesMinor: number;
    totalSalesMinor: number;
    totalReturnsMinor: number;
    cashRefundsMinor: number;
    invoiceCount: number;
    returnCount: number;
  }>,
  session: ClientSession,
) {
  const inc: Record<string, number> = {};
  for (const [key, value] of Object.entries(delta)) {
    if (value) inc[key] = value;
  }
  if (Object.keys(inc).length === 0) return;
  await ShiftModel.updateOne({ _id: shiftId }, { $inc: inc }, { session });
}
