import { Router } from 'express';
import { z } from 'zod';
import { accountSchema, journalEntrySchema, voucherSchema } from '@erp/validation';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, assertBranchAccess, ok, paginated, parsePage, toSearchRegex } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import { withTransaction } from '../../infrastructure/db/mongo.js';
import { AccountModel, JournalEntryModel, VoucherModel } from './models.js';
import {
  balanceSheet,
  cashFlow,
  closePeriod,
  createVoucher,
  generalLedger,
  incomeStatement,
  postJournal,
  reopenPeriod,
  reverseJournal,
  trialBalance,
} from './service.js';
import { FiscalPeriodModel } from '../organization/models.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const accountingRouter = Router();
accountingRouter.use(authenticate);

function parseDate(value: unknown, endOfDay = false, fallback?: Date): Date {
  if (typeof value !== 'string' || value.length === 0) {
    if (fallback) return fallback;
    throw badRequest('التاريخ مطلوب', 'INVALID_DATE');
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest('تاريخ غير صالح', 'INVALID_DATE');
  if (value.length <= 10) {
    if (endOfDay) date.setUTCHours(23, 59, 59, 999);
    else date.setUTCHours(0, 0, 0, 0);
  }
  return date;
}

// ---------------------------------------------------------------------------
// دليل الحسابات
// ---------------------------------------------------------------------------

accountingRouter.get(
  '/accounts',
  requirePermission('accounting.read', 'settings.read'),
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = {};
    if (typeof req.query.type === 'string' && req.query.type) filter.type = req.query.type;
    if (typeof req.query.active === 'string' && req.query.active === 'true') filter.isActive = true;
    const accounts = await AccountModel.find(filter).sort({ code: 1 }).lean();
    ok(
      res,
      accounts.map((a) => ({
        id: String(a._id),
        code: a.code,
        name: a.name,
        type: a.type,
        parentId: a.parentId ? String(a.parentId) : '',
        isPostable: a.isPostable,
        isActive: a.isActive,
        isSystem: Boolean(a.isSystem),
      })),
    );
  }),
);

accountingRouter.post(
  '/accounts',
  requirePermission('accounting.manage'),
  asyncHandler(async (req, res) => {
    const body = accountSchema.parse(req.body);
    const exists = await AccountModel.findOne({ code: body.code });
    if (exists) throw conflict('رمز الحساب مستخدم بالفعل', 'DUPLICATE_KEY');
    if (body.parentId) {
      const parent = await AccountModel.exists({ _id: body.parentId });
      if (!parent) throw badRequest('الحساب الأب غير موجود', 'ACCOUNT_NOT_FOUND');
    }
    const account = await AccountModel.create({ ...body, parentId: body.parentId ?? null, isSystem: false });
    await auditFromRequest(req, 'account.create', 'Account', String(account._id), { after: body });
    ok(res, { id: String(account._id), ...account.toObject() }, 201);
  }),
);

accountingRouter.patch(
  '/accounts/:id',
  requirePermission('accounting.manage'),
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        name: z.string().trim().min(2).max(160).optional(),
        isPostable: z.boolean().optional(),
        isActive: z.boolean().optional(),
      })
      .parse(req.body);
    const account = await AccountModel.findById(req.params.id);
    if (!account) throw notFound('الحساب غير موجود');
    if (body.isActive === false && account.isActive) {
      const used = await JournalEntryModel.exists({ 'lines.accountId': account._id });
      if (used) throw conflict('لا يمكن تعطيل حساب له حركات مسجلة', 'ACCOUNT_IN_USE');
    }
    if (body.name !== undefined) account.name = body.name;
    if (body.isPostable !== undefined) {
      if (account.isSystem && !body.isPostable) throw conflict('لا يمكن جعل حساب نظامي غير قابل للترحيل', 'SYSTEM_ACCOUNT');
      account.isPostable = body.isPostable;
    }
    if (body.isActive !== undefined) account.isActive = body.isActive;
    await account.save();
    await auditFromRequest(req, 'account.update', 'Account', String(account._id), { after: body });
    ok(res, { id: String(account._id), ...account.toObject() });
  }),
);

// ---------------------------------------------------------------------------
// قيود اليومية
// ---------------------------------------------------------------------------

accountingRouter.get(
  '/journal',
  requirePermission('accounting.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.from === 'string' && req.query.from) filter.date = { $gte: parseDate(req.query.from) };
    if (typeof req.query.to === 'string' && req.query.to) {
      filter.date = { ...(filter.date as object), $lte: parseDate(req.query.to, true) };
    }
    if (typeof req.query.sourceType === 'string' && req.query.sourceType) filter.sourceType = req.query.sourceType;
    if (page.branchId) {
      assertBranchAccess(req.user!, page.branchId);
      filter.branchId = page.branchId;
    }
    if (page.search) {
      const rx = toSearchRegex(page.search);
      filter.$or = [{ entryNo: rx }, { description: rx }, { sourceId: rx }];
    }
    const [entries, total] = await Promise.all([
      JournalEntryModel.find(filter)
        .sort({ date: -1, postedAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      JournalEntryModel.countDocuments(filter),
    ]);
    const items = entries.map((entry) => ({
      id: String(entry._id),
      entryNo: entry.entryNo,
      date: entry.date,
      description: entry.description,
      branchId: entry.branchId ? String(entry.branchId) : '',
      sourceType: entry.sourceType,
      sourceId: entry.sourceId ?? '',
      lines: entry.lines.map((line) => ({
        accountId: String(line.accountId),
        accountCode: line.accountCode,
        accountName: line.accountName,
        debitMinor: line.debitMinor,
        creditMinor: line.creditMinor,
        description: line.description ?? '',
      })),
      totalDebitMinor: entry.totalDebitMinor,
      totalCreditMinor: entry.totalCreditMinor,
      status: entry.status,
      reversalOf: entry.reversalOf ? String(entry.reversalOf) : '',
      reversedBy: entry.reversedBy ? String(entry.reversedBy) : '',
      createdByName: entry.createdByName ?? '',
      postedAt: entry.postedAt,
    }));
    ok(res, paginated(items, total, page.page, page.pageSize));
  }),
);

accountingRouter.post(
  '/journal',
  requirePermission('accounting.post'),
  asyncHandler(async (req, res) => {
    const body = journalEntrySchema.parse(req.body);
    if (body.branchId) assertBranchAccess(req.user!, body.branchId);
    const result = await withTransaction((session) =>
      postJournal(
        {
          date: body.date,
          description: body.description,
          branchId: body.branchId,
          lines: body.lines.map((line) => ({
            accountId: line.accountId,
            debitMinor: line.debitMinor,
            creditMinor: line.creditMinor,
            description: line.description,
          })),
          sourceType: body.sourceType || 'manual',
          idempotencyKey: body.idempotencyKey,
          userId: req.user!.id,
          userName: req.user!.fullName,
        },
        { session },
      ),
    );
    await auditFromRequest(req, 'journal.post', 'JournalEntry', String(result.entry._id), {
      after: { entryNo: result.entry.entryNo, total: result.entry.totalDebitMinor },
    });
    ok(res, result.entry, result.duplicate ? 200 : 201);
  }),
);

accountingRouter.post(
  '/journal/:id/reverse',
  requirePermission('accounting.post'),
  asyncHandler(async (req, res) => {
    const body = z.object({ reason: z.string().trim().min(3, 'سبب العكس مطلوب').max(300) }).parse(req.body);
    const result = await withTransaction((session) =>
      reverseJournal(req.params.id, body.reason, {
        userId: req.user!.id,
        userName: req.user!.fullName,
        session,
      }),
    );
    await auditFromRequest(req, 'journal.reverse', 'JournalEntry', req.params.id, {
      after: { reason: body.reason, reversalId: String(result.reversal._id) },
    });
    ok(res, result);
  }),
);

// ---------------------------------------------------------------------------
// التقارير المالية
// ---------------------------------------------------------------------------

function monthStart(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

accountingRouter.get(
  '/trial-balance',
  requirePermission('accounting.read', 'reports.view'),
  asyncHandler(async (req, res) => {
    const from = parseDate(req.query.from, false, monthStart());
    const to = parseDate(req.query.to, true, new Date());
    const branchId = typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : undefined;
    if (branchId) assertBranchAccess(req.user!, branchId);
    ok(res, await trialBalance({ from, to, branchId }));
  }),
);

accountingRouter.get(
  '/income-statement',
  requirePermission('accounting.read', 'reports.view'),
  asyncHandler(async (req, res) => {
    const from = parseDate(req.query.from, false, monthStart());
    const to = parseDate(req.query.to, true, new Date());
    const branchId = typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : undefined;
    if (branchId) assertBranchAccess(req.user!, branchId);
    ok(res, await incomeStatement({ from, to, branchId }));
  }),
);

accountingRouter.get(
  '/balance-sheet',
  requirePermission('accounting.read', 'reports.view'),
  asyncHandler(async (req, res) => {
    const asOf = parseDate(req.query.asOf, true, new Date());
    const branchId = typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : undefined;
    if (branchId) assertBranchAccess(req.user!, branchId);
    ok(res, await balanceSheet({ asOf, branchId }));
  }),
);

accountingRouter.get(
  '/cash-flow',
  requirePermission('accounting.read', 'reports.view'),
  asyncHandler(async (req, res) => {
    const from = parseDate(req.query.from, false, monthStart());
    const to = parseDate(req.query.to, true, new Date());
    ok(res, await cashFlow({ from, to }));
  }),
);

accountingRouter.get(
  '/general-ledger',
  requirePermission('accounting.read', 'reports.view'),
  asyncHandler(async (req, res) => {
    const accountId = String(req.query.accountId ?? '');
    if (!accountId) throw badRequest('اختر الحساب أولاً', 'ACCOUNT_REQUIRED');
    const from = typeof req.query.from === 'string' && req.query.from ? parseDate(req.query.from) : undefined;
    const to = typeof req.query.to === 'string' && req.query.to ? parseDate(req.query.to, true) : undefined;
    ok(res, await generalLedger({ accountId, from, to }));
  }),
);

// ---------------------------------------------------------------------------
// الفترات المالية
// ---------------------------------------------------------------------------

accountingRouter.get(
  '/periods',
  requirePermission('accounting.read', 'settings.read'),
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = {};
    if (typeof req.query.year === 'string' && req.query.year) filter.year = Number(req.query.year);
    const periods = await FiscalPeriodModel.find(filter).sort({ startDate: -1 }).lean();
    ok(res, periods);
  }),
);

accountingRouter.post(
  '/periods/:id/close',
  requirePermission('accounting.close'),
  asyncHandler(async (req, res) => {
    const body = z.object({ note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
    const period = await closePeriod(req.params.id, req.user!.id, body.note);
    await auditFromRequest(req, 'period.close', 'FiscalPeriod', String(period._id), { after: body });
    ok(res, period);
  }),
);

accountingRouter.post(
  '/periods/:id/reopen',
  requirePermission('accounting.close'),
  asyncHandler(async (req, res) => {
    const period = await reopenPeriod(req.params.id);
    await auditFromRequest(req, 'period.reopen', 'FiscalPeriod', String(period._id));
    ok(res, period);
  }),
);

// ---------------------------------------------------------------------------
// السندات
// ---------------------------------------------------------------------------

accountingRouter.get(
  '/vouchers',
  requirePermission('accounting.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.type === 'string' && req.query.type) filter.type = req.query.type;
    const [vouchers, total] = await Promise.all([
      VoucherModel.find(filter)
        .sort({ date: -1, createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      VoucherModel.countDocuments(filter),
    ]);
    ok(
      res,
      paginated(
        vouchers.map((v) => ({
          id: String(v._id),
          voucherNo: v.voucherNo,
          type: v.type,
          date: v.date,
          amountMinor: v.amountMinor,
          description: v.description,
          reference: v.reference ?? '',
          journalEntryId: String(v.journalEntryId),
          createdByName: v.createdByName ?? '',
          createdAt: v.createdAt,
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

accountingRouter.post(
  '/vouchers',
  requirePermission('accounting.post'),
  asyncHandler(async (req, res) => {
    const body = voucherSchema.parse(req.body);
    if (body.branchId) assertBranchAccess(req.user!, body.branchId);
    const result = await withTransaction((session) =>
      createVoucher(body, { id: req.user!.id, fullName: req.user!.fullName }, session),
    );
    await auditFromRequest(req, 'voucher.create', 'Voucher', String(result.voucher._id), {
      after: { voucherNo: result.voucher.voucherNo, type: result.voucher.type, amountMinor: result.voucher.amountMinor },
    });
    ok(res, result, 201);
  }),
);
