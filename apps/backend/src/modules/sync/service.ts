import { Types, type ClientSession } from 'mongoose';
import { z } from 'zod';
import {
  SYNC_CONFLICT,
  SYNC_CONFLICT_MESSAGES,
  SYNC_SCHEMA_VERSION,
  type SyncEventAck,
  type SyncBatchResponse,
} from '@erp/synchronization';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { randomToken, sha256Hex, getPublicKeyPem } from '../../shared/crypto.js';
import { logger } from '../../shared/logger.js';
import { withTransaction } from '../../infrastructure/db/mongo.js';
import { enqueueJob } from '../../infrastructure/queue/job-queue.js';
import {
  BranchModel,
  PosDeviceModel,
} from '../organization/models.js';
import { getSettings } from '../organization/service.js';
import {
  ALLOCATION_CONTRACT_VERSION,
  AllocationGrantModel,
  SyncConflictModel,
  SyncEventLogModel,
} from '../allocation/models.js';
import { serializeGrantForDevice } from '../allocation/service.js';
import { BrandModel, CategoryModel, ProductModel, VariantModel } from '../catalog/models.js';
import { CustomerModel } from '../customers/models.js';
import { addLoyaltyPointsWithinTransaction, createCustomer } from '../customers/service.js';
import { UserModel } from '../identity/models.js';
import { ShiftModel } from '../cash/models.js';
import {
  addCashMovementWithinTransaction,
  closeShiftWithinTransaction,
  openShiftWithinTransaction,
} from '../cash/service.js';
import { SalesInvoiceModel } from '../sales/models.js';
import { createInvoiceWithinTransaction, createReturnWithinTransaction } from '../sales/service.js';
import { buildDeviceToken } from './device-auth.js';

export const enrollSchema = z.object({
  enrollmentCode: z.string().trim().min(4, 'رمز التسجيل مطلوب').max(64),
  deviceInfo: z.record(z.unknown()).optional(),
  appVersion: z.string().trim().max(40).optional(),
});

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

function parseDate(value: unknown, fallback: Date): Date {
  if (typeof value === 'string' || value instanceof Date) {
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return fallback;
}

function toInt(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : fallback;
}

// ---------------------------------------------------------------------------
// تسجيل الجهاز (Enrollment)
// ---------------------------------------------------------------------------

export async function enrollDevice(input: z.infer<typeof enrollSchema>) {
  const code = input.enrollmentCode.trim().toUpperCase();
  const codeHash = sha256Hex(code);
  const device = await PosDeviceModel.findOne({ enrollmentCodeHash: codeHash });
  if (!device) {
    throw new AppError('ENROLLMENT_CODE_INVALID', 'رمز التسجيل غير صحيح', 400);
  }
  if (device.status === 'revoked' || device.status === 'lost') {
    throw new AppError('DEVICE_REVOKED', 'تم إلغاء هذا الجهاز ولا يمكن تسجيله', 403);
  }
  if (device.status === 'suspended') {
    throw new AppError('DEVICE_SUSPENDED', 'الجهاز موقوف؛ تواصل مع الإدارة', 403);
  }
  if (device.status !== 'pending') {
    throw new AppError('DEVICE_ALREADY_ENROLLED', 'تم تسجيل هذا الجهاز بالفعل', 409);
  }
  if (!device.enrollmentCodeExpiresAt || device.enrollmentCodeExpiresAt.getTime() < Date.now()) {
    throw new AppError('ENROLLMENT_CODE_EXPIRED', 'انتهت صلاحية رمز التسجيل؛ اطلب رمزاً جديداً من الإدارة', 410);
  }
  const tokenVersion = (device.tokenVersion ?? 0) + 1;
  const token = buildDeviceToken(String(device._id), tokenVersion, randomToken(24));
  device.status = 'active';
  device.enrolledAt = new Date();
  device.tokenVersion = tokenVersion;
  device.tokenHash = sha256Hex(token);
  device.enrollmentCodeHash = undefined;
  device.enrollmentCodeExpiresAt = undefined;
  device.deviceInfo = input.deviceInfo ?? device.deviceInfo;
  device.appVersion = input.appVersion ?? device.appVersion;
  device.lastSeenAt = new Date();
  await device.save();

  await enqueueJob(
    'allocation.new-device',
    { deviceId: String(device._id), branchId: String(device.branchId), registrationSeq: device.registrationSeq },
    { idempotencyKey: `allocation-new-device:${String(device._id)}` },
  );

  const branch = await BranchModel.findById(device.branchId).lean();
  return {
    device: {
      id: String(device._id),
      code: device.code,
      name: device.name,
      branchId: String(device.branchId),
      branchName: branch?.name ?? '',
      registrationSeq: device.registrationSeq,
      enrolledAt: device.enrolledAt,
    },
    token,
    publicKey: getPublicKeyPem(),
    contractVersion: ALLOCATION_CONTRACT_VERSION,
    schemaVersion: SYNC_SCHEMA_VERSION,
    serverTime: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

export async function buildBootstrap(deviceId: string) {
  const device = await PosDeviceModel.findById(deviceId).lean();
  if (!device) throw notFound('الجهاز غير موجود', 'DEVICE_NOT_FOUND');
  const settings = await getSettings();
  const branch = await BranchModel.findById(device.branchId).lean();

  const [products, variants, categories, brands, customers, cashiers, pendingGrants, activeGrants] =
    await Promise.all([
      ProductModel.find({ status: 'active' }).select('code name categoryId brandId taxRateBp imageFileId').lean(),
      VariantModel.find({ isActive: true }).select('productId sku barcode colorName sizeName retailPriceMinor').lean(),
      CategoryModel.find({ isActive: true }).select('name').lean(),
      BrandModel.find({ isActive: true }).select('name').lean(),
      CustomerModel.find({ isActive: true })
        .select('code name phone creditLimitMinor balanceMinor loyaltyPoints groupId')
        .sort({ name: 1 })
        .limit(5000)
        .lean(),
      UserModel.find({ isActive: true, posPinHash: { $exists: true, $ne: null } })
        .select('username fullName roleCodes posPinHash branchIds')
        .lean(),
      AllocationGrantModel.find({ deviceId: device._id, status: 'pending' }).sort({ sequence: 1 }).lean(),
      AllocationGrantModel.find({
        deviceId: device._id,
        status: { $in: ['acknowledged', 'active'] },
      })
        .sort({ sequence: 1 })
        .lean(),
    ]);

  const variantsByProduct = new Map<string, Array<Record<string, unknown>>>();
  for (const variant of variants) {
    const key = String(variant.productId);
    const list = variantsByProduct.get(key) ?? [];
    list.push({
      id: String(variant._id),
      sku: variant.sku,
      barcode: variant.barcode ?? '',
      colorName: variant.colorName ?? '',
      sizeName: variant.sizeName ?? '',
      retailPriceMinor: variant.retailPriceMinor,
    });
    variantsByProduct.set(key, list);
  }

  const activeGrantsFiltered = activeGrants
    .filter((grant) => grant.grantedQty - (grant.consumedQty ?? 0) - (grant.revokedQty ?? 0) > 0)
    .map(serializeGrantForDevice);

  return {
    serverTime: new Date().toISOString(),
    publicKey: getPublicKeyPem(),
    contractVersion: ALLOCATION_CONTRACT_VERSION,
    schemaVersion: SYNC_SCHEMA_VERSION,
    device: {
      id: String(device._id),
      code: device.code,
      name: device.name,
      branchId: String(device.branchId),
      branchName: branch?.name ?? '',
      registrationSeq: device.registrationSeq,
      lastSyncSeq: device.lastSyncSeq ?? 0,
      expectedSeq: (device.lastSyncSeq ?? 0) + 1,
    },
    config: {
      companyName: settings.name,
      legalName: settings.legalName ?? '',
      taxNumber: settings.taxNumber ?? '',
      phone: settings.phone ?? '',
      address: settings.address ?? '',
      currency: settings.currency,
      currencyFractionDigits: settings.currencyFractionDigits,
      vatRateBp: settings.vatRateBp,
      pricesIncludeTax: settings.pricesIncludeTax,
      numberingSystem: settings.numberingSystem,
      timezone: settings.timezone,
      receiptFooter: settings.receiptFooter ?? '',
      invoiceFooter: settings.invoiceFooter ?? '',
      maxCashierDiscountBp: settings.maxCashierDiscountBp ?? 0,
      loyaltyPointsPerCurrencyUnit: settings.loyaltyPointsPerCurrencyUnit ?? 0,
      catalogVersion: settings.catalogVersion ?? 1,
    },
    catalog: {
      catalogVersion: settings.catalogVersion ?? 1,
      categories: categories.map((c) => ({ id: String(c._id), name: c.name })),
      brands: brands.map((b) => ({ id: String(b._id), name: b.name })),
      products: products.map((product) => ({
        id: String(product._id),
        code: product.code,
        name: product.name,
        categoryId: product.categoryId ? String(product.categoryId) : '',
        brandId: product.brandId ? String(product.brandId) : '',
        taxRateBp: product.taxRateBp ?? null,
        imageFileId: product.imageFileId ? String(product.imageFileId) : '',
        variants: variantsByProduct.get(String(product._id)) ?? [],
      })),
    },
    customers: customers.map((customer) => ({
      id: String(customer._id),
      code: customer.code,
      name: customer.name,
      phone: customer.phone ?? '',
      creditLimitMinor: customer.creditLimitMinor ?? 0,
      balanceMinor: customer.balanceMinor ?? 0,
      loyaltyPoints: customer.loyaltyPoints ?? 0,
    })),
    cashiers: cashiers.map((user) => ({
      id: String(user._id),
      username: user.username,
      fullName: user.fullName,
      roleCodes: user.roleCodes,
      pinHash: user.posPinHash,
    })),
    pendingGrants: pendingGrants.map(serializeGrantForDevice),
    activeGrants: activeGrantsFiltered,
    expectedSeq: (device.lastSyncSeq ?? 0) + 1,
  };
}

// ---------------------------------------------------------------------------
// معالجة أحداث المزامنة
// ---------------------------------------------------------------------------

interface EventContext {
  session: ClientSession;
  now: Date;
  occurredAt: Date;
  timestampAdjusted: boolean;
}

async function resolveCashierId(
  payload: Record<string, any>,
  device: Record<string, any>,
  session: ClientSession,
): Promise<string> {
  if (typeof payload.cashierId === 'string' && Types.ObjectId.isValid(payload.cashierId)) {
    const exists = await UserModel.exists({ _id: payload.cashierId, isActive: true }).session(session);
    if (exists) return payload.cashierId;
  }
  if (typeof payload.cashierUsername === 'string' && payload.cashierUsername) {
    const user = await UserModel.findOne({ username: payload.cashierUsername.toLowerCase(), isActive: true })
      .session(session)
      .lean();
    if (user) return String(user._id);
  }
  if (device.registeredBy) return String(device.registeredBy);
  throw badRequest('تعذر تحديد أمين الصندوق للوردية', SYNC_CONFLICT.INVALID_PAYLOAD);
}

async function resolveShiftDoc(
  device: Record<string, any>,
  shiftId: unknown,
  shiftOpId: unknown,
  session: ClientSession,
  options: { openOnly?: boolean } = {},
) {
  if (typeof shiftId === 'string' && Types.ObjectId.isValid(shiftId)) {
    const shift = await ShiftModel.findById(shiftId).session(session);
    if (shift && String(shift.deviceId ?? '') === String(device._id)) return shift;
  }
  if (typeof shiftOpId === 'string' && shiftOpId) {
    const log = await SyncEventLogModel.findOne({
      deviceId: device._id,
      opId: shiftOpId,
      type: 'shift.opened',
    })
      .session(session)
      .lean();
    if (log?.serverId) {
      const shift = await ShiftModel.findById(log.serverId).session(session);
      if (shift) return shift;
    }
  }
  const filter: Record<string, unknown> = { deviceId: device._id, status: 'open' };
  void options;
  return ShiftModel.findOne(filter).sort({ openedAt: -1 }).session(session);
}

async function mapConflictCode(code: string, message: string): Promise<string> {
  if ((Object.values(SYNC_CONFLICT) as string[]).includes(code)) return code;
  const known: Record<string, string> = {
    ALLOCATION_NOT_ACKNOWLEDGED: SYNC_CONFLICT.ALLOCATION_NOT_FOUND,
    VARIANT_NOT_FOUND: SYNC_CONFLICT.PRODUCT_UNAVAILABLE,
    PRODUCT_UNAVAILABLE: SYNC_CONFLICT.PRODUCT_UNAVAILABLE,
    INVOICE_VOID: SYNC_CONFLICT.INVOICE_NOT_FOUND,
    INVOICE_NOT_RETURNABLE: SYNC_CONFLICT.RETURN_EXCEEDS_SOLD,
    CUSTOMER_NOT_FOUND: SYNC_CONFLICT.INVALID_PAYLOAD,
    CUSTOMER_INACTIVE: SYNC_CONFLICT.INVALID_PAYLOAD,
    SHIFT_ALREADY_OPEN: SYNC_CONFLICT.SHIFT_ALREADY_CLOSED,
    PERIOD_CLOSED: SYNC_CONFLICT.INVALID_PAYLOAD,
    BRANCH_INACTIVE: SYNC_CONFLICT.INVALID_PAYLOAD,
  };
  if (known[code]) return known[code]!;
  void message;
  return code || SYNC_CONFLICT.INVALID_PAYLOAD;
}

interface HandlerOutput {
  serverId: string;
  serverReference: string;
  result: Record<string, unknown>;
}

async function applyEventWithinTransaction(
  event: { opId: string; seq: number; type: string; occurredAt: string; payload: Record<string, any> },
  device: Record<string, any>,
  settings: Record<string, any>,
  ctx: EventContext,
): Promise<HandlerOutput> {
  const { session } = ctx;
  const payload = event.payload ?? {};
  const deviceId = String(device._id);
  const branchId = String(device.branchId);

  switch (event.type) {
    case 'heartbeat': {
      const pendingGrants = await AllocationGrantModel.countDocuments({ deviceId: device._id, status: 'pending' }).session(session);
      return {
        serverId: deviceId,
        serverReference: device.code,
        result: { serverTime: ctx.now.toISOString(), pendingGrants },
      };
    }

    case 'shift.opened': {
      const cashierId = await resolveCashierId(payload, device, session);
      const cashierName =
        typeof payload.cashierName === 'string' && payload.cashierName.trim()
          ? payload.cashierName.trim()
          : 'كاشير';
      const openedAt = parseDate(payload.openedAt ?? event.occurredAt, ctx.now);
      const shift = await openShiftWithinTransaction(
        {
          branchId,
          deviceId,
          cashierId,
          cashierName,
          openingFloatMinor: toInt(payload.openingFloatMinor),
          registerName: typeof payload.registerName === 'string' ? payload.registerName : device.name,
          openedAt,
          notes: typeof payload.notes === 'string' ? payload.notes : undefined,
          openedByOpId: event.opId,
        },
        session,
      );
      return {
        serverId: String(shift._id),
        serverReference: shift.shiftNo,
        result: {
          shiftId: String(shift._id),
          shiftNo: shift.shiftNo,
          localShiftId: payload.localShiftId ?? null,
          openedAt: shift.openedAt,
        },
      };
    }

    case 'cash.movement': {
      const shift = await resolveShiftDoc(device, payload.shiftId, payload.shiftOpId, session, { openOnly: true });
      if (!shift) throw new AppError(SYNC_CONFLICT.SHIFT_NOT_OPEN, 'لا توجد وردية مفتوحة', 409);
      if (shift.status !== 'open') throw new AppError(SYNC_CONFLICT.SHIFT_ALREADY_CLOSED, 'الوردية مغلقة بالفعل', 409);
      const direction = payload.direction === 'out' ? 'out' : 'in';
      const { movement } = await addCashMovementWithinTransaction(
        {
          shiftId: String(shift._id),
          direction,
          amountMinor: toInt(payload.amountMinor),
          reason: typeof payload.reason === 'string' && payload.reason.trim() ? payload.reason.trim() : 'حركة نقدية',
          occurredAt: parseDate(payload.occurredAt ?? event.occurredAt, ctx.now),
          userId: String(shift.cashierId),
          userName: shift.cashierName,
          idempotencyKey: `sync:${deviceId}:${event.opId}`,
        },
        session,
      );
      return {
        serverId: String(movement._id),
        serverReference: movement.movementNo ?? '',
        result: { movementId: String(movement._id), movementNo: movement.movementNo ?? '' },
      };
    }

    case 'customer.created': {
      if (typeof payload.name !== 'string' || payload.name.trim().length < 2) {
        throw badRequest('اسم العميل مطلوب', SYNC_CONFLICT.INVALID_PAYLOAD);
      }
      const customer = await createCustomer(
        {
          name: payload.name.trim(),
          phone: typeof payload.phone === 'string' ? payload.phone.trim() : undefined,
          email: typeof payload.email === 'string' ? payload.email.trim() : undefined,
          address: typeof payload.address === 'string' ? payload.address : undefined,
          creditLimitMinor: toInt(payload.creditLimitMinor),
          notes: typeof payload.notes === 'string' ? payload.notes : undefined,
        },
        { session, userId: undefined },
      );
      return {
        serverId: String(customer._id),
        serverReference: customer.code,
        result: { customerId: String(customer._id), code: customer.code, localId: payload.localId ?? null },
      };
    }

    case 'loyalty.accrual': {
      let customerId = typeof payload.customerId === 'string' ? payload.customerId : '';
      if (!customerId && typeof payload.customerOpId === 'string') {
        const log = await SyncEventLogModel.findOne({ deviceId: device._id, opId: payload.customerOpId }).session(session).lean();
        if (log?.serverId) customerId = log.serverId;
      }
      if (!customerId || !Types.ObjectId.isValid(customerId)) {
        throw badRequest('العميل مطلوب لاستحقاق النقاط', SYNC_CONFLICT.INVALID_PAYLOAD);
      }
      const points = toInt(payload.points);
      if (points <= 0) throw badRequest('النقاط يجب أن تكون أكبر من صفر', SYNC_CONFLICT.INVALID_PAYLOAD);
      const loyalty = await addLoyaltyPointsWithinTransaction(
        {
          customerId,
          points,
          type: 'accrual',
          referenceType: 'pos_loyalty',
          referenceId: event.opId,
          reason: typeof payload.reason === 'string' ? payload.reason : 'استحقاق نقاط نقطة بيع',
          idempotencyKey: `sync:${deviceId}:${event.opId}`,
          branchId,
        },
        session,
      );
      return {
        serverId: customerId,
        serverReference: event.opId,
        result: { customerId, points, balanceAfter: loyalty.balanceAfter },
      };
    }

    case 'sale.created': {
      if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
        throw badRequest('بنود الفاتورة مطلوبة', SYNC_CONFLICT.INVALID_PAYLOAD);
      }
      let customerId: string | undefined = typeof payload.customerId === 'string' && payload.customerId ? payload.customerId : undefined;
      if (!customerId && typeof payload.customerOpId === 'string' && payload.customerOpId) {
        const log = await SyncEventLogModel.findOne({
          deviceId: device._id,
          opId: payload.customerOpId,
        })
          .session(session)
          .lean();
        if (log?.serverId) customerId = log.serverId;
      }
      const customer =
        payload.customer && typeof payload.customer.name === 'string'
          ? { name: String(payload.customer.name), phone: payload.customer.phone ? String(payload.customer.phone) : undefined }
          : undefined;
      const shift = await resolveShiftDoc(device, payload.shiftId, payload.shiftOpId, session);
      const shiftId = shift ? String(shift._id) : undefined;
      const occurredAt = parseDate(payload.occurredAt ?? event.occurredAt, ctx.now);
      const lines = payload.lines.map((line: Record<string, any>) => ({
        variantId: String(line.variantId),
        qty: toInt(line.qty),
        unitPriceMinor: toInt(line.unitPriceMinor),
        discountMinor: toInt(line.discountMinor),
        grantId: line.grantId ? String(line.grantId) : undefined,
      }));
      const payments = Array.isArray(payload.payments)
        ? payload.payments.map((payment: Record<string, any>) => ({
            method: payment.method,
            amountMinor: toInt(payment.amountMinor),
            reference: typeof payment.reference === 'string' ? payment.reference : undefined,
          }))
        : [];
      const created = await createInvoiceWithinTransaction(
        {
          branchId,
          customerId,
          customer,
          lines,
          payments,
          note: typeof payload.note === 'string' ? payload.note : undefined,
          idempotencyKey: `sync:${deviceId}:${event.opId}`,
          channel: 'pos',
          deviceId,
          shiftId,
          occurredAt,
          receivedAt: ctx.now,
          timestampAdjusted: ctx.timestampAdjusted,
          userName: typeof payload.cashierName === 'string' ? payload.cashierName : undefined,
          cashierName: typeof payload.cashierName === 'string' ? payload.cashierName : undefined,
          enforceListPrice: true,
          maxDiscountBp: settings.maxCashierDiscountBp ?? 0,
          productUnavailableAsConflict: true,
          localInvoiceNo: typeof payload.localInvoiceNo === 'string' ? payload.localInvoiceNo : undefined,
        },
        session,
      );
      const invoice = created.invoice;
      return {
        serverId: String(invoice._id),
        serverReference: invoice.invoiceNo,
        result: {
          invoiceId: String(invoice._id),
          invoiceNo: invoice.invoiceNo,
          localInvoiceNo: invoice.localInvoiceNo ?? null,
          totalMinor: invoice.totalMinor,
          taxMinor: invoice.taxMinor,
          subtotalMinor: invoice.subtotalMinor,
          lines: invoice.lines.map((line: Record<string, any>) => ({
            lineId: String(line.lineId),
            variantId: String(line.variantId),
            sku: line.sku,
            qty: line.qty,
            netMinor: line.netMinor,
            taxMinor: line.taxMinor,
            totalMinor: line.totalMinor,
          })),
        },
      };
    }

    case 'return.created': {
      let invoice: any = null;
      if (typeof payload.invoiceId === 'string' && Types.ObjectId.isValid(payload.invoiceId)) {
        invoice = await SalesInvoiceModel.findById(payload.invoiceId).session(session);
      }
      if (!invoice && typeof payload.invoiceOpId === 'string' && payload.invoiceOpId) {
        const saleLog = await SyncEventLogModel.findOne({
          deviceId: device._id,
          opId: payload.invoiceOpId,
          type: 'sale.created',
        })
          .session(session)
          .lean();
        if (saleLog?.serverId) invoice = await SalesInvoiceModel.findById(saleLog.serverId).session(session);
      }
      if (!invoice && typeof payload.localInvoiceNo === 'string' && payload.localInvoiceNo) {
        invoice = await SalesInvoiceModel.findOne({
          deviceId: device._id,
          localInvoiceNo: payload.localInvoiceNo,
        }).session(session);
      }
      if (!invoice) throw new AppError(SYNC_CONFLICT.INVOICE_NOT_FOUND, 'الفاتورة الأصلية غير موجودة', 409);
      if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
        throw badRequest('بنود المرتجع مطلوبة', SYNC_CONFLICT.INVALID_PAYLOAD);
      }
      const lines = payload.lines.map((line: Record<string, any>) => {
        if (typeof line.lineId === 'string' && line.lineId) {
          return { lineId: line.lineId, qty: toInt(line.qty) };
        }
        const candidates = invoice.lines.filter((candidate: any) => String(candidate.variantId) === String(line.variantId));
        const target =
          candidates.find((candidate: any) => candidate.qty - (candidate.returnedQty ?? 0) > 0) ?? candidates[0];
        if (!target) throw new AppError(SYNC_CONFLICT.RETURN_EXCEEDS_SOLD, 'الصنف المطلوب إرجاعه غير موجود في الفاتورة', 409);
        return { lineId: String(target.lineId), qty: toInt(line.qty) };
      });
      const shift = await resolveShiftDoc(device, payload.shiftId, payload.shiftOpId, session);
      const occurredAt = parseDate(payload.occurredAt ?? event.occurredAt, ctx.now);
      const refundMethod = ['cash', 'card', 'bank_transfer', 'credit'].includes(payload.refundMethod)
        ? payload.refundMethod
        : 'cash';
      const created = await createReturnWithinTransaction(
        {
          invoiceId: String(invoice._id),
          lines,
          reason:
            typeof payload.reason === 'string' && payload.reason.trim().length >= 3
              ? payload.reason.trim()
              : 'مرتجع نقطة بيع',
          refundMethod,
          note: typeof payload.note === 'string' ? payload.note : undefined,
          channel: 'pos',
          deviceId,
          shiftId: shift ? String(shift._id) : undefined,
          occurredAt,
          receivedAt: ctx.now,
          userName: typeof payload.cashierName === 'string' ? payload.cashierName : undefined,
          idempotencyKey: `sync:${deviceId}:${event.opId}`,
        },
        session,
      );
      const salesReturn = created.salesReturn;
      return {
        serverId: String(salesReturn._id),
        serverReference: salesReturn.returnNo,
        result: {
          returnId: String(salesReturn._id),
          returnNo: salesReturn.returnNo,
          invoiceId: String(invoice._id),
          invoiceNo: invoice.invoiceNo,
          totalMinor: salesReturn.totalMinor,
        },
      };
    }

    case 'shift.closed': {
      const shift = await resolveShiftDoc(device, payload.shiftId, payload.shiftOpId, session);
      if (!shift) throw new AppError(SYNC_CONFLICT.SHIFT_NOT_OPEN, 'لا توجد وردية مفتوحة', 409);
      if (shift.status !== 'open') throw new AppError(SYNC_CONFLICT.SHIFT_ALREADY_CLOSED, 'الوردية مغلقة بالفعل', 409);
      const closed = await closeShiftWithinTransaction(
        {
          shiftId: String(shift._id),
          countedCashMinor: toInt(payload.countedCashMinor),
          note: typeof payload.note === 'string' ? payload.note : undefined,
          userId: String(shift.cashierId),
          userName: shift.cashierName,
          closedAt: parseDate(payload.closedAt ?? event.occurredAt, ctx.now),
          closedByDeviceId: deviceId,
          closedByOpId: event.opId,
        },
        session,
      );
      return {
        serverId: String(closed._id),
        serverReference: closed.shiftNo,
        result: {
          shiftId: String(closed._id),
          shiftNo: closed.shiftNo,
          expectedCashMinor: closed.expectedCashMinor,
          countedCashMinor: closed.countedCashMinor,
          differenceMinor: closed.differenceMinor,
        },
      };
    }

    default:
      throw badRequest('نوع العملية غير مدعوم', SYNC_CONFLICT.INVALID_PAYLOAD);
  }
}

async function recordGapConflict(
  device: Record<string, any>,
  event: { opId: string; seq: number; type: string; payload?: unknown; occurredAt?: string },
  expected: number,
) {
  try {
    await SyncConflictModel.updateOne(
      { deviceId: device._id, opId: event.opId },
      {
        $setOnInsert: {
          deviceId: device._id,
          branchId: device.branchId,
          seq: event.seq,
          opId: event.opId,
          type: event.type,
          conflictCode: SYNC_CONFLICT.SEQUENCE_GAP,
          message: SYNC_CONFLICT_MESSAGES[SYNC_CONFLICT.SEQUENCE_GAP]! + ` (المتوقع ${expected}، المستلم ${event.seq})`,
          payload: event.payload,
          occurredAt: parseDate(event.occurredAt, new Date()),
          status: 'open',
        },
      },
      { upsert: true },
    );
  } catch (error) {
    logger.warn({ err: error, opId: event.opId }, 'تعذر تسجيل تعارض فجوة التسلسل');
  }
}

export interface SyncBatchResult extends SyncBatchResponse {
  lastSeq: number;
  acks: SyncEventAck[];
}

export async function processSyncBatch(
  deviceId: string,
  batch: {
    events: Array<{ opId: string; seq: number; type: string; occurredAt: string; schemaVersion: number; payload: Record<string, unknown> }>;
    deviceState?: { catalogVersion?: number; appVersion?: string; pendingOutbox?: number };
  },
): Promise<SyncBatchResult> {
  const device = await PosDeviceModel.findById(deviceId);
  if (!device) throw new AppError('DEVICE_NOT_ENROLLED', 'الجهاز غير مسجل', 401);
  if (device.status !== 'active') throw new AppError('DEVICE_REVOKED', 'تم إلغاء تفويض الجهاز', 401);
  const settings = await getSettings();
  const now = new Date();
  const devicePlain = device.toObject() as Record<string, any>;
  const acks: SyncEventAck[] = [];
  let lastSeq = device.lastSyncSeq ?? 0;
  let stopped = false;
  let failed = false;

  for (const event of batch.events) {
    const occurredRaw = parseDate(event.occurredAt, now);
    const timestampAdjusted = Math.abs(now.getTime() - occurredRaw.getTime()) > MAX_CLOCK_SKEW_MS;
    const occurredAt = timestampAdjusted ? now : occurredRaw;

    const existingLog = await SyncEventLogModel.findOne({ deviceId: device._id, opId: event.opId }).lean();
    if (existingLog) {
      let status: SyncEventAck['status'] = 'duplicate';
      if (existingLog.status === 'conflict') status = 'conflict';
      else if (existingLog.status === 'failed') status = 'failed';
      acks.push({
        opId: event.opId,
        seq: event.seq,
        status,
        serverId: existingLog.serverId ?? undefined,
        serverReference: existingLog.serverReference ?? undefined,
        conflictCode: existingLog.conflictCode ?? undefined,
        message: existingLog.message ?? undefined,
        result: existingLog.result as Record<string, unknown> | undefined,
      });
      continue;
    }

    if (failed) {
      acks.push({ opId: event.opId, seq: event.seq, status: 'failed', message: 'توقفت المعالجة بسبب خطأ داخلي سابق' });
      continue;
    }

    const expectedBefore = lastSeq + 1;
    if (stopped || event.seq !== expectedBefore) {
      stopped = true;
      const message = `${SYNC_CONFLICT_MESSAGES[SYNC_CONFLICT.SEQUENCE_GAP]} (المتوقع ${expectedBefore}، المستلم ${event.seq})`;
      await recordGapConflict(devicePlain, event, expectedBefore);
      acks.push({
        opId: event.opId,
        seq: event.seq,
        status: 'conflict',
        conflictCode: SYNC_CONFLICT.SEQUENCE_GAP,
        message,
      });
      continue;
    }

    try {
      const output = await withTransaction(async (session) => {
        const result = await applyEventWithinTransaction(
          { ...event, type: event.type, payload: event.payload },
          devicePlain,
          settings as unknown as Record<string, any>,
          { session, now, occurredAt, timestampAdjusted },
        );
        await SyncEventLogModel.create(
          [
            {
              deviceId: device._id,
              branchId: device.branchId,
              seq: event.seq,
              opId: event.opId,
              type: event.type,
              status: 'processed',
              occurredAt,
              receivedAt: now,
              timestampAdjusted,
              deviceClockDeltaMs: occurredRaw.getTime() - now.getTime(),
              payload: event.payload,
              result: result.result,
              serverId: result.serverId,
              serverReference: result.serverReference,
            },
          ],
          { session },
        );
        const updatedDevice = await PosDeviceModel.updateOne(
          { _id: device._id, lastSyncSeq: event.seq - 1 },
          { $set: { lastSyncSeq: event.seq } },
          { session },
        );
        if (updatedDevice.modifiedCount === 0) {
          throw new AppError('SYNC_CONCURRENT', 'تحديث متزامن لحالة الجهاز؛ أعد المحاولة', 409);
        }
        return result;
      });
      lastSeq = event.seq;
      acks.push({
        opId: event.opId,
        seq: event.seq,
        status: 'processed',
        serverId: output.serverId,
        serverReference: output.serverReference,
        result: output.result,
      });
    } catch (error) {
      if (error instanceof AppError && error.statusCode < 500) {
        const conflictCode = await mapConflictCode(error.code, error.message);
        const message = error.message;
        try {
          await withTransaction(async (session) => {
            await SyncEventLogModel.create(
              [
                {
                  deviceId: device._id,
                  branchId: device.branchId,
                  seq: event.seq,
                  opId: event.opId,
                  type: event.type,
                  status: 'conflict',
                  occurredAt,
                  receivedAt: now,
                  timestampAdjusted,
                  payload: event.payload,
                  conflictCode,
                  message,
                  result: error.details ?? { originalCode: error.code },
                  serverId: event.opId,
                },
              ],
              { session },
            );
            await SyncConflictModel.updateOne(
              { deviceId: device._id, opId: event.opId },
              {
                $setOnInsert: {
                  deviceId: device._id,
                  branchId: device.branchId,
                  seq: event.seq,
                  opId: event.opId,
                  type: event.type,
                  conflictCode,
                  message,
                  payload: event.payload,
                  occurredAt,
                  status: 'open',
                },
              },
              { upsert: true, session },
            );
            const updatedDevice = await PosDeviceModel.updateOne(
              { _id: device._id, lastSyncSeq: event.seq - 1 },
              { $set: { lastSyncSeq: event.seq } },
              { session },
            );
            if (updatedDevice.modifiedCount === 0) {
              throw new AppError('SYNC_CONCURRENT', 'تحديث متزامن لحالة الجهاز', 409);
            }
            return { recorded: true };
          });
          lastSeq = event.seq;
          acks.push({
            opId: event.opId,
            seq: event.seq,
            status: 'conflict',
            conflictCode,
            message,
            result: (error.details as Record<string, unknown>) ?? { code: error.code },
          });
        } catch (innerError) {
          failed = true;
          logger.error({ err: innerError, opId: event.opId }, 'فشل تسجيل تعارض مزامنة');
          acks.push({ opId: event.opId, seq: event.seq, status: 'failed', message: 'خطأ داخلي مؤقت في الخادم؛ أعد المحاولة' });
        }
      } else {
        failed = true;
        logger.error({ err: error, deviceId, opId: event.opId, type: event.type }, 'خطأ داخلي أثناء معالجة عملية مزامنة');
        acks.push({
          opId: event.opId,
          seq: event.seq,
          status: 'failed',
          message: 'خطأ داخلي مؤقت في الخادم؛ أعد المحاولة',
        });
      }
    }
  }

  const freshSettings = await getSettings();
  await PosDeviceModel.updateOne(
    { _id: device._id },
    {
      $set: {
        lastSeenAt: now,
        lastSyncAt: now,
        ...(batch.deviceState?.appVersion !== undefined ? { appVersion: batch.deviceState.appVersion } : {}),
        ...(batch.deviceState?.pendingOutbox !== undefined ? { pendingOutbox: batch.deviceState.pendingOutbox } : {}),
        ...(batch.deviceState?.catalogVersion !== undefined ? { catalogVersion: batch.deviceState.catalogVersion } : {}),
      },
    },
  );

  return {
    serverTime: now.toISOString(),
    expectedSeq: lastSeq + 1,
    lastSeq,
    acks,
    catalogVersion: freshSettings.catalogVersion ?? 1,
    config: {
      catalogChanged: (batch.deviceState?.catalogVersion ?? freshSettings.catalogVersion ?? 1) !== (freshSettings.catalogVersion ?? 1),
    },
  };
}

// ---------------------------------------------------------------------------
// إدارة التعارضات
// ---------------------------------------------------------------------------

export async function resolveSyncConflict(
  conflictId: string,
  input: { resolution: 'retry' | 'cancel'; note: string },
  user: { id: string; fullName: string },
) {
  const record = await SyncConflictModel.findById(conflictId);
  if (!record) throw notFound('التعارض غير موجود', 'CONFLICT_NOT_FOUND');
  if (record.status !== 'open' && record.status !== 'retrying') {
    throw conflict('تم البت في هذا التعارض مسبقاً', 'CONFLICT_ALREADY_RESOLVED');
  }
  if (input.resolution === 'cancel') {
    record.status = 'cancelled';
    record.resolution = 'cancel';
    record.note = input.note;
    record.resolvedBy = user.id as never;
    record.resolvedByName = user.fullName;
    record.resolvedAt = new Date();
    await record.save();
    return { conflict: record.toObject() };
  }
  if (record.conflictCode === SYNC_CONFLICT.SEQUENCE_GAP) {
    throw conflict(
      'تعارض فجوة التسلسل يُلغى بعد إعادة إرسال الجهاز للعملية المفقودة، ولا يمكن إعادة محاولته مباشرة',
      'CONFLICT_NOT_RETRYABLE',
    );
  }
  const device = await PosDeviceModel.findById(record.deviceId);
  if (!device || device.status !== 'active') {
    throw conflict('لا يمكن إعادة محاولة التعارض لجهاز غير نشط', 'DEVICE_NOT_ACTIVE');
  }
  const settings = await getSettings();
  const now = new Date();
  record.status = 'retrying';
  await record.save();
  try {
    const retryOpId = `${record.opId}:retry:${now.getTime()}`;
    const occurredAt = parseDate(record.occurredAt, now);
    const output = await withTransaction((session) =>
      applyEventWithinTransaction(
        { opId: retryOpId, seq: record.seq, type: record.type, occurredAt: occurredAt.toISOString(), payload: (record.payload ?? {}) as Record<string, any> },
        device.toObject() as Record<string, any>,
        settings as unknown as Record<string, any>,
        { session, now, occurredAt, timestampAdjusted: false },
      ),
    );
    record.status = 'resolved';
    record.resolution = 'retry';
    record.note = input.note;
    record.resolvedBy = user.id as never;
    record.resolvedByName = user.fullName;
    record.resolvedAt = new Date();
    await record.save();
    await SyncEventLogModel.create({
      deviceId: device._id,
      branchId: device.branchId,
      seq: record.seq + 1000000,
      opId: retryOpId,
      type: record.type,
      status: 'processed',
      occurredAt,
      receivedAt: now,
      payload: record.payload,
      result: output.result,
      serverId: output.serverId,
      serverReference: output.serverReference,
    }).catch(() => undefined);
    return { conflict: record.toObject(), retryResult: output };
  } catch (error) {
    record.status = 'open';
    if (error instanceof AppError) record.message = error.message;
    await record.save();
    throw error;
  }
}

export function serializeConflict(doc: Record<string, any>) {
  return {
    id: String(doc._id),
    deviceId: String(doc.deviceId),
    branchId: doc.branchId ? String(doc.branchId) : '',
    seq: doc.seq,
    opId: doc.opId,
    type: doc.type,
    conflictCode: doc.conflictCode,
    message: doc.message,
    payload: doc.payload ?? null,
    occurredAt: doc.occurredAt,
    status: doc.status,
    resolution: doc.resolution ?? '',
    note: doc.note ?? '',
    resolvedByName: doc.resolvedByName ?? '',
    resolvedAt: doc.resolvedAt,
    createdAt: doc.createdAt,
  };
}

export function serializeSyncLog(doc: Record<string, any>) {
  return {
    id: String(doc._id),
    deviceId: String(doc.deviceId),
    seq: doc.seq,
    opId: doc.opId,
    type: doc.type,
    status: doc.status,
    conflictCode: doc.conflictCode ?? '',
    message: doc.message ?? '',
    serverId: doc.serverId ?? '',
    serverReference: doc.serverReference ?? '',
    timestampAdjusted: Boolean(doc.timestampAdjusted),
    occurredAt: doc.occurredAt,
    receivedAt: doc.receivedAt,
    result: doc.result ?? null,
  };
}

void forbidden;
