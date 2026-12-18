import type { ClientSession } from 'mongoose';
import { AppError, badRequest, conflict, notFound } from '../../shared/errors.js';
import { nextDocumentNumber } from '../../shared/counters.js';
import { withTransaction } from '../../infrastructure/db/mongo.js';
import { enqueueJob } from '../../infrastructure/queue/job-queue.js';
import {
  QualityHoldModel,
  StockBalanceModel,
  StockCountModel,
  StockMovementModel,
  StockTransferModel,
  type StockBalance,
} from './models.js';
import { BranchModel } from '../organization/models.js';
import { getBranchWarehouse, getSettings } from '../organization/service.js';
import { mappedAccount, postJournal } from '../accounting/service.js';
import { VariantModel } from '../catalog/models.js';

export interface MovementInput {
  branchId: string;
  variantId: string;
  type: (typeof import('./models.js'))['MOVEMENT_TYPES'][number];
  qtyDelta: number;
  unitCostMinor?: number;
  /** افتراضياً true: لا يُسمح باستهلاك المخزون المحجوز للمخصصات أو الجودة */
  protectAvailable?: boolean;
  referenceType?: string;
  referenceId?: string;
  deviceId?: string;
  note?: string;
  idempotencyKey?: string;
  createdBy?: string;
  session: ClientSession;
}

export interface MovementResult {
  movement: Record<string, any>;
  balance: StockBalance & { _id: unknown };
  unitCostMinor: number;
  duplicate: boolean;
}

export async function ensureBalance(branchId: string, variantId: string, session: ClientSession) {
  const warehouse = await getBranchWarehouse(branchId, session);
  const balance = await StockBalanceModel.findOneAndUpdate(
    { branchId, variantId },
    {
      $setOnInsert: {
        branchId,
        variantId,
        warehouseId: warehouse._id,
        physicalQty: 0,
        allocatedQty: 0,
        holdQty: 0,
        otherReservedQty: 0,
        avgCostMinor: 0,
      },
    },
    { upsert: true, new: true, session, setDefaultsOnInsert: true },
  );
  return balance!;
}

function availableGuardExpr(need: number) {
  const available = {
    $subtract: [
      { $subtract: [{ $subtract: [{ $subtract: ['$physicalQty', '$allocatedQty'] }, '$holdQty'] }, '$otherReservedQty'] },
      need,
    ],
  };
  return { $gte: [available, 0] };
}

/**
 * تطبيق حركة مخزون ذرّية مع حراسة عدم السالب وعدم المساس بالمخصصات القائمة.
 * يجب استدعاؤها دائماً داخل معاملة.
 */
export async function applyMovement(input: MovementInput, session: ClientSession): Promise<MovementResult> {
  if (!Number.isInteger(input.qtyDelta) || input.qtyDelta === 0) {
    throw badRequest('كمية الحركة يجب أن تكون عدداً صحيحاً غير صفري', 'INVALID_QTY');
  }
  if (input.idempotencyKey) {
    const existing = await StockMovementModel.findOne({ idempotencyKey: input.idempotencyKey })
      .session(session)
      .lean();
    if (existing) {
      const balance = await ensureBalance(input.branchId, input.variantId, session);
      return { movement: existing, balance, unitCostMinor: existing.unitCostMinor, duplicate: true };
    }
  }

  const balance = await ensureBalance(input.branchId, input.variantId, session);
  let updated: (StockBalance & { _id: unknown }) | null = null;
  let movementUnitCost = 0;
  const now = new Date();

  if (input.qtyDelta > 0) {
    const incomingQty = input.qtyDelta;
    const unitCost = input.unitCostMinor ?? balance.avgCostMinor ?? 0;
    if (!Number.isInteger(unitCost) || unitCost < 0) throw badRequest('تكلفة الوحدة غير صالحة', 'INVALID_COST');
    const newPhysical = balance.physicalQty + incomingQty;
    const newAvgCost =
      newPhysical > 0
        ? Math.round((balance.physicalQty * balance.avgCostMinor + incomingQty * unitCost) / newPhysical)
        : unitCost;
    updated = await StockBalanceModel.findOneAndUpdate(
      { _id: balance._id },
      {
        $inc: { physicalQty: incomingQty },
        $set: { avgCostMinor: newAvgCost, lastMovementAt: now },
      },
      { new: true, session },
    ).lean();
    movementUnitCost = unitCost;
  } else {
    const need = -input.qtyDelta;
    const filter: Record<string, unknown> = { _id: balance._id, physicalQty: { $gte: need } };
    if (input.protectAvailable !== false) {
      filter.$expr = availableGuardExpr(need);
    }
    updated = await StockBalanceModel.findOneAndUpdate(
      filter,
      { $inc: { physicalQty: -need }, $set: { lastMovementAt: now } },
      { new: true, session },
    ).lean();
    if (!updated) {
      const fresh = await StockBalanceModel.findById(balance._id).session(session).lean();
      if (!fresh || fresh.physicalQty < need) {
        throw new AppError('INSUFFICIENT_STOCK', `المخزون الفعلي غير كافٍ (المطلوب ${need}، المتاح ${fresh?.physicalQty ?? 0})`, 409, {
          requested: need,
          physicalQty: fresh?.physicalQty ?? 0,
        });
      }
      const available = fresh.physicalQty - fresh.allocatedQty - fresh.holdQty - fresh.otherReservedQty;
      throw new AppError(
        'INSUFFICIENT_STOCK',
        `الكمية المتاحة غير كافية (المطلوب ${need}، المتاح ${available}). جزء من المخزون محجوز لمخصصات الأجهزة أو الجودة`,
        409,
        { requested: need, physicalQty: fresh.physicalQty, availableQty: available, allocatedQty: fresh.allocatedQty },
      );
    }
    movementUnitCost = updated.avgCostMinor;
  }

  if (!updated) {
    throw new AppError('INVENTORY_INCONSISTENT', 'تعذر تحديث رصيد المخزون', 409);
  }
  movementUnitCost = updated.avgCostMinor;

  const docs = await StockMovementModel.create(
    [
      {
        branchId: input.branchId,
        warehouseId: updated.warehouseId,
        variantId: input.variantId,
        type: input.type,
        qtyDelta: input.qtyDelta,
        unitCostMinor: movementUnitCost,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        deviceId: input.deviceId || undefined,
        note: input.note,
        idempotencyKey: input.idempotencyKey,
        balancePhysicalAfter: updated.physicalQty,
        createdBy: input.createdBy || undefined,
      },
    ],
    { session },
  );

  return { movement: docs[0]!.toObject(), balance: updated, unitCostMinor: movementUnitCost, duplicate: false };
}

function aggregateVariantLines(lines: Array<{ variantId: string; qty: number }>) {
  const map = new Map<string, number>();
  for (const line of lines) {
    map.set(line.variantId, (map.get(line.variantId) ?? 0) + line.qty);
  }
  return [...map.entries()].map(([variantId, qty]) => ({ variantId, qty }));
}

async function assertVariantExists(variantId: string, session: ClientSession): Promise<void> {
  const exists = await VariantModel.exists({ _id: variantId }).session(session);
  if (!exists) throw badRequest('أحد المتغيرات المحددة غير موجود', 'VARIANT_NOT_FOUND');
}

async function assertBranchActive(branchId: string, session: ClientSession) {
  const branch = await BranchModel.findById(branchId).session(session);
  if (!branch) throw badRequest('الفرع غير موجود', 'BRANCH_NOT_FOUND');
  if (!branch.isActive) throw badRequest('الفرع غير نشط', 'BRANCH_INACTIVE');
  return branch;
}

// ---------------------------------------------------------------------------
// التسوية
// ---------------------------------------------------------------------------

export async function adjustStock(
  input: { branchId: string; variantId: string; qty: number; reason: string },
  user: { id: string; fullName: string },
) {
  return withTransaction(async (session) => {
    await assertBranchActive(input.branchId, session);
    await assertVariantExists(input.variantId, session);
    const documentNo = await nextDocumentNumber('stock_adjustment', 'ADJ', { session });
    const result = await applyMovement(
      {
        branchId: input.branchId,
        variantId: input.variantId,
        type: 'adjustment',
        qtyDelta: input.qty,
        protectAvailable: true,
        referenceType: 'adjustment',
        referenceId: documentNo,
        note: input.reason,
        idempotencyKey: `adjust:${documentNo}`,
        createdBy: user.id,
        session,
      },
      session,
    );
    const valueMinor = Math.abs(input.qty) * result.unitCostMinor;
    let journalEntry: Record<string, any> | undefined;
    if (valueMinor > 0) {
      const settings = await getSettings();
      const inventoryAccount = await mappedAccount(settings, 'inventory', session);
      const adjustmentAccount = await mappedAccount(settings, 'inventoryAdjustment', session);
      const lines =
        input.qty > 0
          ? [
              { accountId: String(inventoryAccount._id), debitMinor: valueMinor, creditMinor: 0 },
              { accountId: String(adjustmentAccount._id), debitMinor: 0, creditMinor: valueMinor },
            ]
          : [
              { accountId: String(adjustmentAccount._id), debitMinor: valueMinor, creditMinor: 0 },
              { accountId: String(inventoryAccount._id), debitMinor: 0, creditMinor: valueMinor },
            ];
      const journal = await postJournal(
        {
          date: new Date(),
          description: `تسوية مخزون ${documentNo}: ${input.reason}`,
          branchId: input.branchId,
          lines,
          sourceType: 'inventory_adjustment',
          sourceId: documentNo,
          idempotencyKey: `adj-journal:${documentNo}`,
          userId: user.id,
          userName: user.fullName,
        },
        { session },
      );
      journalEntry = journal.entry;
    }
    return {
      documentNo,
      balance: result.balance,
      movement: result.movement,
      valueMinor,
      journalEntry,
    };
  });
}

// ---------------------------------------------------------------------------
// التحويل بين الفروع
// ---------------------------------------------------------------------------

export async function postTransfer(
  input: {
    fromBranchId: string;
    toBranchId: string;
    lines: Array<{ variantId: string; qty: number }>;
    notes?: string;
  },
  user: { id: string; fullName: string },
) {
  if (input.fromBranchId === input.toBranchId) {
    throw badRequest('لا يمكن التحويل إلى نفس الفرع', 'SAME_BRANCH');
  }
  const lines = aggregateVariantLines(input.lines);
  return withTransaction(async (session) => {
    await assertBranchActive(input.fromBranchId, session);
    await assertBranchActive(input.toBranchId, session);
    const transferNo = await nextDocumentNumber('stock_transfer', 'TR', { session });
    const storedLines: Array<{ variantId: string; qty: number; unitCostMinor: number }> = [];
    let totalQty = 0;
    let totalCostMinor = 0;
    for (const line of lines) {
      await assertVariantExists(line.variantId, session);
      const out = await applyMovement(
        {
          branchId: input.fromBranchId,
          variantId: line.variantId,
          type: 'transfer_out',
          qtyDelta: -line.qty,
          protectAvailable: true,
          referenceType: 'transfer',
          referenceId: transferNo,
          note: input.notes,
          idempotencyKey: `transfer:${transferNo}:out:${line.variantId}`,
          createdBy: user.id,
          session,
        },
        session,
      );
      await applyMovement(
        {
          branchId: input.toBranchId,
          variantId: line.variantId,
          type: 'transfer_in',
          qtyDelta: line.qty,
          unitCostMinor: out.unitCostMinor,
          protectAvailable: false,
          referenceType: 'transfer',
          referenceId: transferNo,
          note: input.notes,
          idempotencyKey: `transfer:${transferNo}:in:${line.variantId}`,
          createdBy: user.id,
          session,
        },
        session,
      );
      storedLines.push({ variantId: line.variantId, qty: line.qty, unitCostMinor: out.unitCostMinor });
      totalQty += line.qty;
      totalCostMinor += line.qty * out.unitCostMinor;
    }
    const [transfer] = await StockTransferModel.create(
      [
        {
          transferNo,
          fromBranchId: input.fromBranchId,
          toBranchId: input.toBranchId,
          lines: storedLines,
          totalQty,
          totalCostMinor,
          notes: input.notes,
          createdBy: user.id,
          createdByName: user.fullName,
          postedAt: new Date(),
        },
      ],
      { session },
    );
    await enqueueJob(
      'allocation.distribute-new-stock',
      {
        branchId: input.toBranchId,
        lines: lines.map((line) => ({ variantId: line.variantId, qty: line.qty })),
        sourceType: 'transfer',
        sourceId: transferNo,
      },
      { idempotencyKey: `distribute:transfer:${transferNo}`, session },
    );
    return transfer!.toObject();
  });
}

// ---------------------------------------------------------------------------
// الجرد الفعلي
// ---------------------------------------------------------------------------

export async function postStockCount(
  input: {
    branchId: string;
    lines: Array<{ variantId: string; countedQty: number }>;
    notes?: string;
  },
  user: { id: string; fullName: string },
) {
  const seen = new Set<string>();
  for (const line of input.lines) {
    if (seen.has(line.variantId)) throw badRequest('لا يمكن تكرار نفس المتغير في الجرد', 'DUPLICATE_COUNT_LINE');
    seen.add(line.variantId);
  }
  return withTransaction(async (session) => {
    await assertBranchActive(input.branchId, session);
    const countNo = await nextDocumentNumber('stock_count', 'CNT', { session });
    const storedLines: Array<Record<string, unknown>> = [];
    let totalValueDifferenceMinor = 0;

    for (const line of input.lines) {
      await assertVariantExists(line.variantId, session);
      const balance = await ensureBalance(input.branchId, line.variantId, session);
      const systemQty = balance.physicalQty;
      const differenceQty = line.countedQty - systemQty;
      const avgCostMinor = balance.avgCostMinor;
      if (differenceQty !== 0) {
        await applyMovement(
          {
            branchId: input.branchId,
            variantId: line.variantId,
            type: 'count',
            qtyDelta: differenceQty,
            protectAvailable: true,
            referenceType: 'stock_count',
            referenceId: countNo,
            note: input.notes,
            idempotencyKey: `count:${countNo}:${line.variantId}`,
            createdBy: user.id,
            session,
          },
          session,
        );
      }
      const valueDifferenceMinor = differenceQty * avgCostMinor;
      totalValueDifferenceMinor += valueDifferenceMinor;
      storedLines.push({
        variantId: line.variantId,
        systemQty,
        countedQty: line.countedQty,
        differenceQty,
        avgCostMinor,
        valueDifferenceMinor,
      });
    }

    let journalEntryId: unknown;
    if (totalValueDifferenceMinor !== 0) {
      const settings = await getSettings();
      const inventoryAccount = await mappedAccount(settings, 'inventory', session);
      const adjustmentAccount = await mappedAccount(settings, 'inventoryAdjustment', session);
      const value = Math.abs(totalValueDifferenceMinor);
      const lines =
        totalValueDifferenceMinor > 0
          ? [
              { accountId: String(inventoryAccount._id), debitMinor: value, creditMinor: 0 },
              { accountId: String(adjustmentAccount._id), debitMinor: 0, creditMinor: value },
            ]
          : [
              { accountId: String(adjustmentAccount._id), debitMinor: value, creditMinor: 0 },
              { accountId: String(inventoryAccount._id), debitMinor: 0, creditMinor: value },
            ];
      const journal = await postJournal(
        {
          date: new Date(),
          description: `تسوية جرد ${countNo}`,
          branchId: input.branchId,
          lines,
          sourceType: 'stock_count',
          sourceId: countNo,
          idempotencyKey: `count-journal:${countNo}`,
          userId: user.id,
          userName: user.fullName,
        },
        { session },
      );
      journalEntryId = journal.entry._id;
    }

    const [count] = await StockCountModel.create(
      [
        {
          countNo,
          branchId: input.branchId,
          lines: storedLines,
          totalValueDifferenceMinor,
          notes: input.notes,
          createdBy: user.id,
          createdByName: user.fullName,
          journalEntryId,
          postedAt: new Date(),
        },
      ],
      { session },
    );
    return count!.toObject();
  });
}

// ---------------------------------------------------------------------------
// حجوزات الجودة
// ---------------------------------------------------------------------------

export async function createQualityHold(
  input: { branchId: string; variantId: string; qty: number; reason: string },
  user: { id: string; fullName: string },
) {
  return withTransaction(async (session) => {
    await assertBranchActive(input.branchId, session);
    await assertVariantExists(input.variantId, session);
    const balance = await ensureBalance(input.branchId, input.variantId, session);
    const updated = await StockBalanceModel.findOneAndUpdate(
      { _id: balance._id, $expr: availableGuardExpr(input.qty) },
      { $inc: { holdQty: input.qty } },
      { new: true, session },
    ).lean();
    if (!updated) {
      const available = balance.physicalQty - balance.allocatedQty - balance.holdQty - balance.otherReservedQty;
      throw new AppError(
        'INSUFFICIENT_STOCK',
        `الكمية المتاحة للحجز غير كافية (المطلوب ${input.qty}، المتاح ${Math.max(0, available)})`,
        409,
      );
    }
    const [hold] = await QualityHoldModel.create(
      [
        {
          branchId: input.branchId,
          variantId: input.variantId,
          qty: input.qty,
          reason: input.reason,
          status: 'active',
          createdBy: user.id,
          createdByName: user.fullName,
        },
      ],
      { session },
    );
    await StockMovementModel.create(
      [
        {
          branchId: input.branchId,
          warehouseId: updated.warehouseId,
          variantId: input.variantId,
          type: 'hold',
          qtyDelta: 0,
          referenceType: 'quality_hold',
          referenceId: String(hold!._id),
          note: input.reason,
          createdBy: user.id,
        },
      ],
      { session },
    );
    return hold!.toObject();
  });
}

export async function releaseQualityHold(
  holdId: string,
  user: { id: string; fullName: string },
  note?: string,
) {
  return withTransaction(async (session) => {
    const hold = await QualityHoldModel.findById(holdId).session(session);
    if (!hold) throw notFound('حجز الجودة غير موجود');
    if (hold.status !== 'active') throw conflict('تم فك هذا الحجز مسبقاً', 'HOLD_ALREADY_RELEASED');
    const updated = await StockBalanceModel.findOneAndUpdate(
      { branchId: hold.branchId, variantId: hold.variantId, holdQty: { $gte: hold.qty } },
      { $inc: { holdQty: -hold.qty } },
      { new: true, session },
    ).lean();
    if (!updated) throw conflict('تعذر فك الحجز: رصيد الحجز غير متسق', 'HOLD_INCONSISTENT');
    hold.status = 'released';
    hold.releasedBy = user.id as never;
    hold.releasedAt = new Date();
    hold.releaseNote = note;
    await hold.save({ session });
    await StockMovementModel.create(
      [
        {
          branchId: hold.branchId,
          warehouseId: updated.warehouseId,
          variantId: hold.variantId,
          type: 'hold_release',
          qtyDelta: 0,
          referenceType: 'quality_hold',
          referenceId: String(hold._id),
          note: note || 'فك حجز جودة',
          createdBy: user.id,
        },
      ],
      { session },
    );
    return hold.toObject();
  });
}

export { aggregateVariantLines };
