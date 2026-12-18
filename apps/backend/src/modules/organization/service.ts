import { Types, type ClientSession } from 'mongoose';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { nextCounter } from '../../shared/counters.js';
import {
  BranchModel,
  CompanySettingsModel,
  DEFAULT_ACCOUNT_MAPPINGS,
  FiscalPeriodModel,
  FiscalYearModel,
  PosDeviceModel,
  WarehouseModel,
  type CompanySettings,
} from './models.js';

export async function getSettings(): Promise<CompanySettings & { _id: string }> {
  const existing = await CompanySettingsModel.findById('company').lean();
  if (existing) return existing as CompanySettings & { _id: string };
  const created = await CompanySettingsModel.create({ _id: 'company' });
  return created.toObject() as CompanySettings & { _id: string };
}

export function accountCode(
  settings: Pick<CompanySettings, 'accountMappings'>,
  key: keyof typeof DEFAULT_ACCOUNT_MAPPINGS,
): string {
  const mappings = (settings.accountMappings ?? {}) as Record<string, string>;
  return mappings[key] ?? DEFAULT_ACCOUNT_MAPPINGS[key];
}

export async function bumpCatalogVersion(session?: ClientSession): Promise<number> {
  const updated = await CompanySettingsModel.findByIdAndUpdate(
    'company',
    { $inc: { catalogVersion: 1 } },
    { new: true, session },
  ).lean();
  return updated?.catalogVersion ?? 1;
}

export async function getBranchWarehouse(branchId: string | Types.ObjectId, session?: ClientSession) {
  const warehouse = await WarehouseModel.findOne({ branchId }).session(session ?? null);
  if (!warehouse) throw notFound('لا يوجد مخزن مرتبط بهذا الفرع', 'WAREHOUSE_NOT_FOUND');
  return warehouse;
}

export async function branchExists(branchId: string): Promise<boolean> {
  return (await BranchModel.exists({ _id: branchId })) !== null;
}

function normalizeDate(value: string | Date, endOfDay = false): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest('تاريخ غير صالح', 'INVALID_DATE');
  if (endOfDay) date.setUTCHours(23, 59, 59, 999);
  else date.setUTCHours(0, 0, 0, 0);
  return date;
}

export async function createFiscalYear(input: {
  year: number;
  startDate: string;
  endDate: string;
  session?: ClientSession;
}) {
  const startDate = normalizeDate(input.startDate);
  const endDate = normalizeDate(input.endDate, true);
  if (startDate >= endDate) throw badRequest('تاريخ بداية السنة المالية يجب أن يسبق تاريخ النهاية', 'INVALID_RANGE');
  if (endDate.getTime() - startDate.getTime() > 400 * 24 * 60 * 60 * 1000) {
    throw badRequest('السنة المالية لا يمكن أن تتجاوز 400 يوم', 'INVALID_RANGE');
  }
  const overlap = await FiscalYearModel.findOne({
    $or: [{ startDate: { $lte: endDate }, endDate: { $gte: startDate } }],
  }).session(input.session ?? null);
  if (overlap) throw conflict('توجد سنة مالية متداخلة مع هذه الفترة', 'FISCAL_YEAR_OVERLAP');

  const periods: Array<{
    fiscalYearId: Types.ObjectId;
    year: number;
    month: number;
    startDate: Date;
    endDate: Date;
  }> = [];
  const created = await FiscalYearModel.create(
    [
      {
        year: input.year,
        startDate,
        endDate,
        status: 'open',
      },
    ],
    input.session ? { session: input.session } : undefined,
  );
  const fiscalYear = created[0]!;
  let cursor = new Date(startDate);
  while (cursor.getTime() <= endDate.getTime()) {
    const y = cursor.getUTCFullYear();
    const m = cursor.getUTCMonth();
    const monthEnd = new Date(Date.UTC(y, m + 1, 0, 23, 59, 59, 999));
    const pStart = cursor.getTime() < startDate.getTime() ? startDate : new Date(cursor);
    const pEnd = monthEnd.getTime() > endDate.getTime() ? endDate : monthEnd;
    periods.push({
      fiscalYearId: fiscalYear._id,
      year: input.year,
      month: m + 1,
      startDate: pStart,
      endDate: pEnd,
    });
    cursor = new Date(Date.UTC(y, m + 1, 1, 0, 0, 0, 0));
  }
  if (input.session) {
    await FiscalPeriodModel.insertMany(periods, { session: input.session });
  } else {
    await FiscalPeriodModel.insertMany(periods);
  }
  return fiscalYear;
}

/** ينشئ سنة مالية ميلادية حاضرة إن لم توجد أي سنة مالية (إعداد أولي) */
export async function ensureCurrentFiscalYear(): Promise<void> {
  const count = await FiscalYearModel.estimatedDocumentCount();
  if (count > 0) return;
  const year = new Date().getUTCFullYear();
  await createFiscalYear({
    year,
    startDate: `${year}-01-01T00:00:00.000Z`,
    endDate: `${year}-12-31T23:59:59.999Z`,
  });
}

export async function createBranch(
  input: {
    code: string;
    name: string;
    address?: string;
    phone?: string;
    managerName?: string;
    isActive?: boolean;
    warehouseName?: string;
  },
  session: ClientSession,
) {
  const code = input.code.trim().toUpperCase();
  const exists = await BranchModel.findOne({ code }).session(session);
  if (exists) throw conflict('رمز الفرع مستخدم بالفعل', 'DUPLICATE_KEY');
  const counter = await nextCounter('warehouse_code', session);
  const [branch] = await BranchModel.create(
    [
      {
        code,
        name: input.name,
        address: input.address,
        phone: input.phone,
        managerName: input.managerName,
        isActive: input.isActive ?? true,
      },
    ],
    { session },
  );
  const [warehouse] = await WarehouseModel.create(
    [
      {
        code: `WH-${code}-${String(counter).padStart(3, '0')}`,
        name: input.warehouseName || `مخزن ${input.name}`,
        branchId: branch!._id,
        isActive: true,
      },
    ],
    { session },
  );
  branch!.warehouseId = warehouse!._id;
  await branch!.save({ session });
  return { branch: branch!.toObject(), warehouse: warehouse!.toObject() };
}

export async function assertBranchCanDeactivate(branchId: string): Promise<void> {
  const { StockBalanceModel } = await import('../inventory/models.js');
  const stock = await StockBalanceModel.findOne({
    branchId,
    $or: [{ physicalQty: { $gt: 0 } }, { allocatedQty: { $gt: 0 } }, { holdQty: { $gt: 0 } }],
  }).lean();
  if (stock) throw conflict('لا يمكن تعطيل فرع لديه مخزون قائم', 'BRANCH_HAS_STOCK');
  const devices = await PosDeviceModel.countDocuments({
    branchId,
    status: { $in: ['active', 'pending'] },
  });
  if (devices > 0) throw conflict('لا يمكن تعطيل فرع لديه أجهزة نقاط بيع مسجلة', 'BRANCH_HAS_DEVICES');
}
