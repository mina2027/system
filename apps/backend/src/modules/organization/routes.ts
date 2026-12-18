import { Router } from 'express';
import { companySettingsSchema, branchSchema, fiscalYearSchema, updateBranchSchema } from '@erp/validation';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, assertBranchAccess, ok } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import { withTransaction } from '../../infrastructure/db/mongo.js';
import {
  BranchModel,
  CompanySettingsModel,
  FiscalPeriodModel,
  FiscalYearModel,
  WarehouseModel,
} from './models.js';
import {
  assertBranchCanDeactivate,
  createBranch,
  createFiscalYear,
  ensureCurrentFiscalYear,
  getSettings,
} from './service.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const settingsRouter = Router();
export const branchesRouter = Router();

settingsRouter.use(authenticate);

settingsRouter.get(
  '/company',
  requirePermission('settings.read'),
  asyncHandler(async (_req, res) => {
    ok(res, await getSettings());
  }),
);

settingsRouter.put(
  '/company',
  requirePermission('settings.write'),
  asyncHandler(async (req, res) => {
    const body = companySettingsSchema.parse(req.body);
    const before = await getSettings();
    const updated = await CompanySettingsModel.findByIdAndUpdate(
      'company',
      {
        $set: {
          ...body,
          email: body.email || undefined,
        },
      },
      { new: true, upsert: true, runValidators: true },
    ).lean();
    await auditFromRequest(req, 'settings.update', 'CompanySettings', 'company', {
      before: { name: before.name, vatRateBp: before.vatRateBp, pricesIncludeTax: before.pricesIncludeTax },
      after: { name: body.name, vatRateBp: body.vatRateBp, pricesIncludeTax: body.pricesIncludeTax },
    });
    ok(res, updated);
  }),
);

settingsRouter.get(
  '/fiscal-years',
  requirePermission('settings.read', 'accounting.read'),
  asyncHandler(async (_req, res) => {
    await ensureCurrentFiscalYear();
    const years = await FiscalYearModel.find().sort({ year: -1 }).lean();
    ok(res, years);
  }),
);

settingsRouter.post(
  '/fiscal-years',
  requirePermission('settings.write', 'accounting.close'),
  asyncHandler(async (req, res) => {
    const body = fiscalYearSchema.parse(req.body);
    const year = await withTransaction((session) => createFiscalYear({ ...body, session }));
    await auditFromRequest(req, 'fiscal_year.create', 'FiscalYear', String(year._id), { after: body });
    ok(res, year, 201);
  }),
);

settingsRouter.get(
  '/periods',
  requirePermission('settings.read', 'accounting.read'),
  asyncHandler(async (req, res) => {
    await ensureCurrentFiscalYear();
    const year = typeof req.query.year === 'string' ? Number(req.query.year) : undefined;
    const filter: Record<string, unknown> = {};
    if (year) filter.year = year;
    const periods = await FiscalPeriodModel.find(filter).sort({ startDate: 1 }).lean();
    ok(res, periods);
  }),
);

// ---------------------------------------------------------------------------
// الفروع
// ---------------------------------------------------------------------------

branchesRouter.use(authenticate);

branchesRouter.get(
  '/',
  requirePermission('branches.read'),
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const filter: Record<string, unknown> = {};
    if (!user.roleCodes.includes('admin') && user.branchIds.length > 0) {
      filter._id = { $in: user.branchIds };
    }
    const branches = await BranchModel.find(filter).sort({ code: 1 }).lean();
    const warehouses = await WarehouseModel.find({
      branchId: { $in: branches.map((b) => b._id) },
    }).lean();
    const warehouseMap = new Map(warehouses.map((w) => [String(w.branchId), w]));
    ok(
      res,
      branches.map((branch) => ({
        id: String(branch._id),
        code: branch.code,
        name: branch.name,
        address: branch.address ?? '',
        phone: branch.phone ?? '',
        managerName: branch.managerName ?? '',
        isActive: branch.isActive,
        warehouse: warehouseMap.has(String(branch._id))
          ? {
              id: String(warehouseMap.get(String(branch._id))!._id),
              code: warehouseMap.get(String(branch._id))!.code,
              name: warehouseMap.get(String(branch._id))!.name,
            }
          : null,
        createdAt: branch.createdAt,
      })),
    );
  }),
);

branchesRouter.post(
  '/',
  requirePermission('branches.write'),
  asyncHandler(async (req, res) => {
    const body = branchSchema.parse(req.body);
    const result = await withTransaction((session) => createBranch(body, session));
    await auditFromRequest(req, 'branch.create', 'Branch', String(result.branch._id), {
      after: { code: result.branch.code, name: result.branch.name },
    });
    ok(res, { id: String(result.branch._id), ...result.branch, warehouse: result.warehouse }, 201);
  }),
);

branchesRouter.patch(
  '/:id',
  requirePermission('branches.write'),
  asyncHandler(async (req, res) => {
    const body = updateBranchSchema.parse(req.body);
    const branch = await BranchModel.findById(req.params.id);
    if (!branch) throw notFound('الفرع غير موجود');
    if (body.isActive === false && branch.isActive) {
      await assertBranchCanDeactivate(String(branch._id));
    }
    if (body.code !== undefined) {
      const code = body.code.toUpperCase();
      if (code !== branch.code) {
        const dup = await BranchModel.findOne({ code, _id: { $ne: branch._id } });
        if (dup) throw conflict('رمز الفرع مستخدم بالفعل', 'DUPLICATE_KEY');
        branch.code = code;
      }
    }
    if (body.name !== undefined) branch.name = body.name;
    if (body.address !== undefined) branch.address = body.address;
    if (body.phone !== undefined) branch.phone = body.phone;
    if (body.managerName !== undefined) branch.managerName = body.managerName;
    if (body.isActive !== undefined) branch.isActive = body.isActive;
    await branch.save();
    if (body.warehouseName) {
      await WarehouseModel.updateOne({ branchId: branch._id }, { $set: { name: body.warehouseName } });
    }
    await auditFromRequest(req, 'branch.update', 'Branch', String(branch._id), { after: body });
    ok(res, { id: String(branch._id), ...branch.toObject() });
  }),
);

branchesRouter.get(
  '/:id',
  requirePermission('branches.read'),
  asyncHandler(async (req, res) => {
    assertBranchAccess(req.user!, req.params.id);
    const branch = await BranchModel.findById(req.params.id).lean();
    if (!branch) throw notFound('الفرع غير موجود');
    const warehouse = await WarehouseModel.findOne({ branchId: branch._id }).lean();
    if (!warehouse) throw badRequest('المخزن غير مهيأ', 'WAREHOUSE_NOT_FOUND');
    ok(res, { id: String(branch._id), ...branch, warehouse });
  }),
);
