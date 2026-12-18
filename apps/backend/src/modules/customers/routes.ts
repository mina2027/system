import { Router } from 'express';
import { z } from 'zod';
import { customerGroupSchema, customerSchema, loyaltyAdjustSchema } from '@erp/validation';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, ok, paginated, parsePage, toSearchRegex } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import { withTransaction } from '../../infrastructure/db/mongo.js';
import { CustomerGroupModel, CustomerModel, LoyaltyTransactionModel } from './models.js';
import { addLoyaltyPointsWithinTransaction, createCustomer, serializeCustomer } from './service.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const customersRouter = Router();
export const customerGroupsRouter = Router();
customersRouter.use(authenticate);
customerGroupsRouter.use(authenticate);

// ---------------------------------------------------------------------------
// مجموعات العملاء
// ---------------------------------------------------------------------------

customerGroupsRouter.get(
  '/',
  requirePermission('customers.read'),
  asyncHandler(async (_req, res) => {
    const groups = await CustomerGroupModel.find().sort({ name: 1 }).lean();
    ok(
      res,
      groups.map((group) => ({
        id: String(group._id),
        name: group.name,
        discountBp: group.discountBp,
        isActive: group.isActive,
      })),
    );
  }),
);

customerGroupsRouter.post(
  '/',
  requirePermission('customers.write'),
  asyncHandler(async (req, res) => {
    const body = customerGroupSchema.parse(req.body);
    const exists = await CustomerGroupModel.findOne({ name: body.name });
    if (exists) throw conflict('اسم المجموعة مستخدم بالفعل', 'DUPLICATE_KEY');
    const group = await CustomerGroupModel.create(body);
    await auditFromRequest(req, 'customer_group.create', 'CustomerGroup', String(group._id), { after: body });
    ok(res, { id: String(group._id), ...group.toObject() }, 201);
  }),
);

customerGroupsRouter.patch(
  '/:id',
  requirePermission('customers.write'),
  asyncHandler(async (req, res) => {
    const body = customerGroupSchema.partial().parse(req.body);
    const group = await CustomerGroupModel.findById(req.params.id);
    if (!group) throw notFound('المجموعة غير موجودة');
    if (body.name !== undefined) group.name = body.name;
    if (body.discountBp !== undefined) group.discountBp = body.discountBp;
    await group.save();
    await auditFromRequest(req, 'customer_group.update', 'CustomerGroup', String(group._id), { after: body });
    ok(res, { id: String(group._id), ...group.toObject() });
  }),
);

// ---------------------------------------------------------------------------
// العملاء
// ---------------------------------------------------------------------------

customersRouter.get(
  '/',
  requirePermission('customers.read', 'sales.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.active === 'string' && req.query.active) filter.isActive = req.query.active === 'true';
    if (page.search) {
      const rx = toSearchRegex(page.search);
      filter.$or = [{ name: rx }, { code: rx }, { phone: rx }, { email: rx }];
    }
    const [customers, total] = await Promise.all([
      CustomerModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      CustomerModel.countDocuments(filter),
    ]);
    const groups = await CustomerGroupModel.find({ _id: { $in: customers.map((c) => c.groupId) } }).lean();
    const groupMap = new Map(groups.map((g) => [String(g._id), g.name]));
    ok(
      res,
      paginated(
        customers.map((customer) => serializeCustomer(customer, customer.groupId ? groupMap.get(String(customer.groupId)) ?? '' : '')),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

customersRouter.post(
  '/',
  requirePermission('customers.write'),
  asyncHandler(async (req, res) => {
    const body = customerSchema.parse(req.body);
    const customer = await createCustomer(body, {
      userId: req.user!.id,
      audit: { ip: req.ip, userAgent: String(req.headers['user-agent'] ?? ''), correlationId: req.correlationId },
    });
    const group = customer.groupId ? await CustomerGroupModel.findById(customer.groupId).lean() : null;
    ok(res, serializeCustomer(customer, group?.name ?? ''), 201);
  }),
);

customersRouter.get(
  '/:id',
  requirePermission('customers.read', 'sales.read'),
  asyncHandler(async (req, res) => {
    const customer = await CustomerModel.findById(req.params.id).lean();
    if (!customer) throw notFound('العميل غير موجود');
    const group = customer.groupId ? await CustomerGroupModel.findById(customer.groupId).lean() : null;
    ok(res, serializeCustomer(customer, group?.name ?? ''));
  }),
);

customersRouter.patch(
  '/:id',
  requirePermission('customers.write'),
  asyncHandler(async (req, res) => {
    const body = customerSchema.partial().parse(req.body);
    const customer = await CustomerModel.findById(req.params.id);
    if (!customer) throw notFound('العميل غير موجود');
    if (body.name !== undefined) customer.name = body.name;
    if (body.phone !== undefined) customer.phone = body.phone;
    if (body.email !== undefined) customer.email = body.email || undefined;
    if (body.groupId !== undefined) {
      if (body.groupId) {
        const group = await CustomerGroupModel.exists({ _id: body.groupId });
        if (!group) throw badRequest('مجموعة العملاء غير موجودة', 'GROUP_NOT_FOUND');
      }
      customer.groupId = body.groupId as never;
    }
    if (body.creditLimitMinor !== undefined) customer.creditLimitMinor = body.creditLimitMinor;
    if (body.address !== undefined) customer.address = body.address;
    if (body.notes !== undefined) customer.notes = body.notes;
    if (body.isActive !== undefined) customer.isActive = body.isActive;
    await customer.save();
    await auditFromRequest(req, 'customer.update', 'Customer', String(customer._id), { after: body });
    ok(res, serializeCustomer(customer.toObject()));
  }),
);

customersRouter.get(
  '/:id/loyalty',
  requirePermission('customers.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter = { customerId: req.params.id };
    const [items, total] = await Promise.all([
      LoyaltyTransactionModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      LoyaltyTransactionModel.countDocuments(filter),
    ]);
    ok(
      res,
      paginated(
        items.map((tx) => ({
          id: String(tx._id),
          points: tx.points,
          type: tx.type,
          referenceType: tx.referenceType ?? '',
          referenceId: tx.referenceId ?? '',
          reason: tx.reason ?? '',
          balanceAfter: tx.balanceAfter,
          createdAt: tx.createdAt,
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

customersRouter.post(
  '/loyalty/adjust',
  requirePermission('customers.write'),
  asyncHandler(async (req, res) => {
    const body = loyaltyAdjustSchema.parse(req.body);
    const result = await withTransaction((session) =>
      addLoyaltyPointsWithinTransaction(
        {
          customerId: body.customerId,
          points: body.points,
          type: 'adjustment',
          reason: body.reason,
          userId: req.user!.id,
        },
        session,
      ),
    );
    await auditFromRequest(req, 'customer.loyalty_adjust', 'Customer', body.customerId, { after: body });
    ok(res, result);
  }),
);
