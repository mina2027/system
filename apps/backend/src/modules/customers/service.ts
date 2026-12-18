import type { ClientSession } from 'mongoose';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { nextCounter } from '../../shared/counters.js';
import { writeAudit } from '../../shared/audit.js';
import { CustomerGroupModel, CustomerModel, LoyaltyTransactionModel } from './models.js';

export function serializeCustomer(customer: Record<string, any>, groupName = '') {
  return {
    id: String(customer._id),
    code: customer.code,
    name: customer.name,
    phone: customer.phone ?? '',
    email: customer.email ?? '',
    groupId: customer.groupId ? String(customer.groupId) : '',
    groupName,
    creditLimitMinor: customer.creditLimitMinor ?? 0,
    balanceMinor: customer.balanceMinor ?? 0,
    loyaltyPoints: customer.loyaltyPoints ?? 0,
    address: customer.address ?? '',
    notes: customer.notes ?? '',
    isActive: customer.isActive !== false,
    createdAt: customer.createdAt,
  };
}

export async function createCustomer(
  input: {
    code?: string;
    name: string;
    phone?: string;
    email?: string;
    groupId?: string;
    creditLimitMinor?: number;
    address?: string;
    notes?: string;
    isActive?: boolean;
  },
  options: { userId?: string; session?: ClientSession; audit?: { ip?: string; userAgent?: string; correlationId?: string } } = {},
) {
  const session = options.session;
  let code = input.code?.trim().toUpperCase();
  if (!code) {
    const seq = await nextCounter('customer_code', session);
    code = `C-${String(seq).padStart(6, '0')}`;
  }
  const duplicate = await CustomerModel.findOne({ code }).session(session ?? null).lean();
  if (duplicate) throw conflict('رمز العميل مستخدم بالفعل', 'DUPLICATE_KEY');
  if (input.groupId) {
    const group = await CustomerGroupModel.exists({ _id: input.groupId }).session(session ?? null);
    if (!group) throw badRequest('مجموعة العملاء غير موجودة', 'GROUP_NOT_FOUND');
  }
  const [customer] = await CustomerModel.create(
    [
      {
        code,
        name: input.name,
        phone: input.phone || undefined,
        email: input.email || undefined,
        groupId: input.groupId || undefined,
        creditLimitMinor: input.creditLimitMinor ?? 0,
        address: input.address,
        notes: input.notes,
        isActive: input.isActive !== false,
        createdBy: options.userId || undefined,
      },
    ],
    session ? { session } : undefined,
  );
  if (!session) {
    await writeAudit({
      actorId: options.userId,
      action: 'customer.create',
      entityType: 'Customer',
      entityId: String(customer!._id),
      after: { code, name: input.name },
      ...options.audit,
    });
  }
  return customer!.toObject();
}

/**
 * تعديل رصيد مديونية العميل داخل معاملة مع التحقق من حد الائتمان عند الزيادة.
 */
export async function adjustCustomerBalanceWithinTransaction(
  customerId: string,
  deltaMinor: number,
  session: ClientSession,
  options: { checkCreditLimit?: boolean } = {},
) {
  const customer = await CustomerModel.findById(customerId).session(session);
  if (!customer) throw notFound('العميل غير موجود', 'CUSTOMER_NOT_FOUND');
  if (!customer.isActive) throw badRequest('العميل غير نشط', 'CUSTOMER_INACTIVE');
  const newBalance = (customer.balanceMinor ?? 0) + deltaMinor;
  if (options.checkCreditLimit && deltaMinor > 0) {
    const limit = customer.creditLimitMinor ?? 0;
    if (newBalance > limit) {
      throw conflict(
        `تجاوز حد الائتمان للعميل (الحد ${(limit / 100).toFixed(2)}، الرصيد الحالي ${((customer.balanceMinor ?? 0) / 100).toFixed(2)}, المطلوب ${(deltaMinor / 100).toFixed(2)})`,
        'CREDIT_LIMIT_EXCEEDED',
      );
    }
  }
  customer.balanceMinor = newBalance;
  await customer.save({ session });
  return customer;
}

/**
 * إضافة/خصم نقاط ولاء بشكل آمن التكرار (idempotent) عبر مفتاح فريد.
 */
export async function addLoyaltyPointsWithinTransaction(
  input: {
    customerId: string;
    points: number;
    type: 'accrual' | 'redeem' | 'adjustment' | 'return_reversal';
    referenceType?: string;
    referenceId?: string;
    reason?: string;
    idempotencyKey?: string;
    branchId?: string;
    userId?: string;
  },
  session: ClientSession,
): Promise<{ duplicate: boolean; balanceAfter: number }> {
  if (!Number.isInteger(input.points) || input.points === 0) {
    throw badRequest('النقاط يجب أن تكون عدداً صحيحاً غير صفري', 'INVALID_POINTS');
  }
  if (input.idempotencyKey) {
    const existing = await LoyaltyTransactionModel.findOne({ idempotencyKey: input.idempotencyKey })
      .session(session)
      .lean();
    if (existing) return { duplicate: true, balanceAfter: existing.balanceAfter };
  }
  const customer = await CustomerModel.findById(input.customerId).session(session);
  if (!customer) throw notFound('العميل غير موجود', 'CUSTOMER_NOT_FOUND');
  const next = (customer.loyaltyPoints ?? 0) + input.points;
  if (next < 0) throw conflict('رصيد نقاط الولاء غير كافٍ', 'INSUFFICIENT_LOYALTY_POINTS');
  customer.loyaltyPoints = next;
  await customer.save({ session });
  await LoyaltyTransactionModel.create(
    [
      {
        customerId: customer._id,
        points: input.points,
        type: input.type,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        reason: input.reason,
        balanceAfter: next,
        idempotencyKey: input.idempotencyKey,
        branchId: input.branchId || undefined,
        createdBy: input.userId || undefined,
      },
    ],
    { session },
  );
  return { duplicate: false, balanceAfter: next };
}
