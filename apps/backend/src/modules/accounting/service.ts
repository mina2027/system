import { Types, type ClientSession } from 'mongoose';
import {
  splitInclusiveTax,
  validateJournalLines,
  type JournalLineInput,
} from '@erp/domain';
import { AppError, badRequest, conflict, notFound } from '../../shared/errors.js';
import { nextCounter, nextDocumentNumber } from '../../shared/counters.js';
import {
  AccountBalanceModel,
  AccountModel,
  JournalEntryModel,
  VoucherModel,
} from './models.js';
import {
  FiscalPeriodModel,
  FiscalYearModel,
  type CompanySettings,
} from '../organization/models.js';
import { accountCode, getSettings } from '../organization/service.js';

export const CHART_OF_ACCOUNTS: Array<{
  code: string;
  name: string;
  type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
}> = [
  { code: '1000', name: 'النقدية بالصناديق', type: 'asset' },
  { code: '1010', name: 'النقدية بالبنوك', type: 'asset' },
  { code: '1100', name: 'العملاء (مدينون)', type: 'asset' },
  { code: '1200', name: 'المخزون', type: 'asset' },
  { code: '1300', name: 'مصروفات مدفوعة مقدماً', type: 'asset' },
  { code: '1500', name: 'الأصول الثابتة', type: 'asset' },
  { code: '2000', name: 'الموردون (دائنون)', type: 'liability' },
  { code: '2100', name: 'ضريبة القيمة المضافة المستحقة', type: 'liability' },
  { code: '2200', name: 'رواتب مستحقة', type: 'liability' },
  { code: '3000', name: 'رأس المال', type: 'equity' },
  { code: '3100', name: 'الأرباح المحتجزة', type: 'equity' },
  { code: '4000', name: 'إيرادات المبيعات', type: 'revenue' },
  { code: '4100', name: 'خصومات المبيعات', type: 'revenue' },
  { code: '4200', name: 'مردودات المبيعات', type: 'revenue' },
  { code: '5000', name: 'تكلفة المبيعات', type: 'expense' },
  { code: '5100', name: 'تسوية المخزون', type: 'expense' },
  { code: '5200', name: 'فروق النقدية (زيادة/عجز)', type: 'expense' },
  { code: '5300', name: 'فروق أسعار الشراء', type: 'expense' },
  { code: '6000', name: 'مصروف الرواتب', type: 'expense' },
  { code: '6100', name: 'مصروف الإيجارات', type: 'expense' },
  { code: '6200', name: 'مصروف المرافق', type: 'expense' },
  { code: '6300', name: 'مصروفات أخرى', type: 'expense' },
];

export async function seedChartOfAccounts(session?: ClientSession): Promise<void> {
  for (const account of CHART_OF_ACCOUNTS) {
    await AccountModel.updateOne(
      { code: account.code },
      {
        $setOnInsert: {
          code: account.code,
          name: account.name,
          type: account.type,
          isPostable: true,
          isActive: true,
          isSystem: true,
        },
      },
      { upsert: true, session },
    );
  }
}

export async function accountByCode(code: string, session?: ClientSession) {
  const account = await AccountModel.findOne({ code }).session(session ?? null).lean();
  if (!account) throw notFound(`الحساب ${code} غير موجود في دليل الحسابات`, 'ACCOUNT_NOT_FOUND');
  return account;
}

export async function mappedAccount(
  settings: Pick<CompanySettings, 'accountMappings'>,
  key: Parameters<typeof accountCode>[1],
  session?: ClientSession,
) {
  return accountByCode(accountCode(settings, key), session);
}

export interface JournalLineRequest {
  accountId: string;
  debitMinor: number;
  creditMinor: number;
  description?: string;
}

export interface PostJournalInput {
  date: Date | string;
  description: string;
  branchId?: string | null;
  lines: JournalLineRequest[];
  sourceType: string;
  sourceId?: string;
  idempotencyKey?: string;
  /** معرّف القيد الأصلي عند إنشاء قيد عكسي */
  reversalOf?: string;
  userId?: string;
  userName?: string;
}

export interface PostJournalOptions {
  session?: ClientSession;
}

function normalizeDate(value: Date | string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest('تاريخ القيد غير صالح', 'INVALID_DATE');
  return date;
}

export async function findOpenPeriod(date: Date, session?: ClientSession) {
  const period = await FiscalPeriodModel.findOne({
    startDate: { $lte: date },
    endDate: { $gte: date },
  })
    .sort({ startDate: -1 })
    .session(session ?? null);
  if (!period) {
    throw badRequest('لا توجد فترة مالية تغطي تاريخ العملية', 'NO_FISCAL_PERIOD');
  }
  if (period.status !== 'open') {
    throw new AppError(
      'ACCOUNTING_PERIOD_CLOSED',
      `الفترة المالية (${period.year}/${String(period.month).padStart(2, '0')}) مغلقة ولا تقبل قيوداً جديدة`,
      409,
    );
  }
  return period;
}

export async function postJournal(
  input: PostJournalInput,
  options: PostJournalOptions = {},
): Promise<{ entry: Record<string, any>; duplicate: boolean; periodId: string }> {
  const session = options.session;
  if (input.idempotencyKey) {
    const existing = await JournalEntryModel.findOne({ idempotencyKey: input.idempotencyKey })
      .session(session ?? null)
      .lean();
    if (existing) return { entry: existing, duplicate: true, periodId: String(existing.periodId) };
  }

  if (input.lines.length === 0) throw badRequest('القيد لا يحتوي على سطور', 'JOURNAL_EMPTY');

  const validation = validateJournalLines(
    input.lines.map<JournalLineInput>((line) => ({
      accountId: line.accountId,
      debit: line.debitMinor,
      credit: line.creditMinor,
    })),
  );
  if (!validation.valid) {
    throw new AppError(
      'JOURNAL_UNBALANCED',
      'القيد غير متوازن أو يحتوي على سطور غير صالحة',
      422,
      { errors: validation.errors, totalDebit: validation.totalDebit, totalCredit: validation.totalCredit },
    );
  }

  const date = normalizeDate(input.date);
  const period = await findOpenPeriod(date, session);

  const accountIds = [...new Set(input.lines.map((line) => line.accountId))];
  const accounts = await AccountModel.find({ _id: { $in: accountIds } }).session(session ?? null).lean();
  const accountMap = new Map(accounts.map((account) => [String(account._id), account]));
  for (const line of input.lines) {
    const account = accountMap.get(line.accountId);
    if (!account) throw badRequest('أحد الحسابات في القيد غير موجود', 'ACCOUNT_NOT_FOUND', { accountId: line.accountId });
    if (!account.isActive) throw badRequest(`الحساب ${account.code} غير نشط`, 'ACCOUNT_INACTIVE');
    if (!account.isPostable) throw badRequest(`الحساب ${account.code} غير قابل للترحيل`, 'ACCOUNT_NOT_POSTABLE');
    if (!Number.isInteger(line.debitMinor) || !Number.isInteger(line.creditMinor)) {
      throw badRequest('المبالغ يجب أن تكون أعداداً صحيحة بالوحدة الصغرى', 'INVALID_AMOUNT');
    }
  }

  const entryNo = await nextDocumentNumber('journal', 'JE', { session, date });
  const docs = await JournalEntryModel.create(
    [
      {
        entryNo,
        date,
        periodId: period._id,
        fiscalYearId: period.fiscalYearId,
        description: input.description,
        branchId: input.branchId || undefined,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        lines: input.lines.map((line) => {
          const account = accountMap.get(line.accountId)!;
          return {
            accountId: account._id,
            accountCode: account.code,
            accountName: account.name,
            debitMinor: line.debitMinor,
            creditMinor: line.creditMinor,
            description: line.description,
          };
        }),
        totalDebitMinor: validation.totalDebit,
        totalCreditMinor: validation.totalCredit,
        status: 'posted',
        idempotencyKey: input.idempotencyKey,
        reversalOf: input.reversalOf || undefined,
        createdBy: input.userId || undefined,
        createdByName: input.userName,
        postedAt: new Date(),
      },
    ],
    session ? { session } : undefined,
  );
  const entry = docs[0]!;

  // تحديث أرصدة الحسابات داخل نفس المعاملة؛ الترتيب يمنع التعارضات عند التزامن
  const sortedLines = [...input.lines].sort((a, b) => a.accountId.localeCompare(b.accountId));
  for (const line of sortedLines) {
    const account = accountMap.get(line.accountId)!;
    await AccountBalanceModel.updateOne(
      { accountId: account._id, periodId: period._id },
      {
        $inc: {
          debitMinor: line.debitMinor,
          creditMinor: line.creditMinor,
          netMinor: line.debitMinor - line.creditMinor,
        },
        $setOnInsert: {
          accountId: account._id,
          accountCode: account.code,
          accountType: account.type,
          periodId: period._id,
          fiscalYearId: period.fiscalYearId,
        },
      },
      { upsert: true, session },
    );
  }

  return { entry: entry.toObject(), duplicate: false, periodId: String(period._id) };
}

export async function reverseJournal(
  entryId: string,
  reason: string,
  options: { userId?: string; userName?: string; date?: Date; session?: ClientSession },
): Promise<{ entry: Record<string, any>; reversal: Record<string, any> }> {
  const session = options.session;
  const original = await JournalEntryModel.findById(entryId).session(session ?? null);
  if (!original) throw notFound('القيد غير موجود');
  if (original.reversedBy) throw conflict('تم عكس هذا القيد مسبقاً', 'ALREADY_REVERSED');
  const date = options.date ?? new Date();
  const result = await postJournal(
    {
      date,
      description: `عكس القيد ${original.entryNo}: ${reason}`,
      branchId: original.branchId ? String(original.branchId) : undefined,
      lines: original.lines.map((line) => ({
        accountId: String(line.accountId),
        debitMinor: line.creditMinor,
        creditMinor: line.debitMinor,
        description: line.description ?? undefined,
      })),
      sourceType: 'reversal',
      sourceId: String(original._id),
      idempotencyKey: `reversal:${String(original._id)}`,
      reversalOf: String(original._id),
      userId: options.userId,
      userName: options.userName,
    },
    { session },
  );
  if (result.duplicate) throw conflict('تم عكس هذا القيد مسبقاً', 'ALREADY_REVERSED');
  original.status = 'reversed';
  original.reversedBy = result.entry._id as never;
  await original.save({ session });
  return { entry: original.toObject(), reversal: result.entry };
}

export async function closePeriod(
  periodId: string,
  userId: string,
  note?: string,
): Promise<Record<string, any>> {
  const period = await FiscalPeriodModel.findById(periodId);
  if (!period) throw notFound('الفترة المالية غير موجودة');
  if (period.status !== 'open') throw conflict('الفترة ليست مفتوحة', 'PERIOD_NOT_OPEN');
  period.status = 'closed';
  period.closedAt = new Date();
  period.closedBy = userId as never;
  period.closeNote = note;
  await period.save();
  return period.toObject();
}

export async function reopenPeriod(periodId: string): Promise<Record<string, any>> {
  const period = await FiscalPeriodModel.findById(periodId);
  if (!period) throw notFound('الفترة المالية غير موجودة');
  if (period.status === 'locked') throw conflict('الفترة مقفلة نهائياً ولا يمكن إعادة فتحها', 'PERIOD_LOCKED');
  if (period.status === 'open') throw conflict('الفترة مفتوحة بالفعل', 'PERIOD_OPEN');
  period.status = 'open';
  period.closedAt = undefined;
  period.closedBy = undefined;
  await period.save();
  return period.toObject();
}

export async function createVoucher(
  input: {
    date: string;
    type: 'receipt' | 'payment' | 'expense';
    branchId?: string;
    amountMinor: number;
    cashAccountId: string;
    counterAccountId: string;
    description: string;
    reference?: string;
  },
  user: { id: string; fullName: string },
  session: ClientSession,
) {
  const prefix = input.type === 'receipt' ? 'RC' : input.type === 'payment' ? 'PM' : 'EX';
  const kind = input.type === 'receipt' ? 'receipt_voucher' : input.type === 'payment' ? 'payment_voucher' : 'expense_voucher';
  const voucherNo = await nextDocumentNumber(kind, prefix, { session, date: new Date(input.date) });
  if (input.cashAccountId === input.counterAccountId) {
    throw badRequest('لا يمكن أن يكون حساب النقدية والحساب المقابل واحداً', 'SAME_ACCOUNT');
  }
  const lines =
    input.type === 'receipt'
      ? [
          { accountId: input.cashAccountId, debitMinor: input.amountMinor, creditMinor: 0 },
          { accountId: input.counterAccountId, debitMinor: 0, creditMinor: input.amountMinor },
        ]
      : [
          { accountId: input.counterAccountId, debitMinor: input.amountMinor, creditMinor: 0 },
          { accountId: input.cashAccountId, debitMinor: 0, creditMinor: input.amountMinor },
        ];
  const typeLabel = input.type === 'receipt' ? 'سند قبض' : input.type === 'payment' ? 'سند صرف' : 'سند مصروف';
  const result = await postJournal(
    {
      date: input.date,
      description: `${typeLabel} ${voucherNo} - ${input.description}`,
      branchId: input.branchId,
      lines,
      sourceType: 'voucher',
      sourceId: voucherNo,
      idempotencyKey: `voucher:${voucherNo}`,
      userId: user.id,
      userName: user.fullName,
    },
    { session },
  );
  const [voucher] = await VoucherModel.create(
    [
      {
        voucherNo,
        type: input.type,
        date: new Date(input.date),
        branchId: input.branchId || undefined,
        amountMinor: input.amountMinor,
        cashAccountId: input.cashAccountId,
        counterAccountId: input.counterAccountId,
        description: input.description,
        reference: input.reference,
        journalEntryId: result.entry._id,
        createdBy: user.id,
        createdByName: user.fullName,
      },
    ],
    { session },
  );
  return { voucher: voucher!.toObject(), journalEntry: result.entry };
}

// ---------------------------------------------------------------------------
// دفتر الأستاذ والتقارير المالية
// ---------------------------------------------------------------------------

function buildEntryMatch(from?: Date, to?: Date, branchId?: string) {
  const match: Record<string, unknown> = {};
  if (from || to) {
    match.date = {};
    if (from) (match.date as Record<string, unknown>).$gte = from;
    if (to) (match.date as Record<string, unknown>).$lte = to;
  }
  if (branchId) match.branchId = new Types.ObjectId(branchId);
  return match;
}

export async function trialBalance(params: { from: Date; to: Date; branchId?: string }) {
  const match = buildEntryMatch(params.from, params.to, params.branchId);
  const rows = await JournalEntryModel.aggregate([
    { $match: match },
    { $unwind: '$lines' },
    {
      $group: {
        _id: '$lines.accountId',
        debitMinor: { $sum: '$lines.debitMinor' },
        creditMinor: { $sum: '$lines.creditMinor' },
      },
    },
    { $lookup: { from: 'accounts', localField: '_id', foreignField: '_id', as: 'account' } },
    { $unwind: '$account' },
    {
      $project: {
        _id: 0,
        accountId: { $toString: '$_id' },
        code: '$account.code',
        name: '$account.name',
        type: '$account.type',
        debitMinor: 1,
        creditMinor: 1,
        balanceMinor: { $subtract: ['$debitMinor', '$creditMinor'] },
      },
    },
    { $sort: { code: 1 } },
  ]);
  const totalDebit = rows.reduce((sum, row) => sum + row.debitMinor, 0);
  const totalCredit = rows.reduce((sum, row) => sum + row.creditMinor, 0);
  return { rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
}

function categorize(rows: Array<Record<string, any>>) {
  const assets = rows.filter((r) => r.type === 'asset');
  const liabilities = rows.filter((r) => r.type === 'liability');
  const equity = rows.filter((r) => r.type === 'equity');
  const revenue = rows.filter((r) => r.type === 'revenue');
  const expenses = rows.filter((r) => r.type === 'expense');
  const assetTotal = assets.reduce((sum, r) => sum + (r.debit - r.credit), 0);
  const liabilityTotal = liabilities.reduce((sum, r) => sum + (r.credit - r.debit), 0);
  const equityTotal = equity.reduce((sum, r) => sum + (r.credit - r.debit), 0);
  const revenueNet = revenue.reduce((sum, r) => sum + (r.credit - r.debit), 0);
  const expenseTotal = expenses.reduce((sum, r) => sum + (r.debit - r.credit), 0);
  return { assets, liabilities, equity, revenue, expenses, assetTotal, liabilityTotal, equityTotal, revenueNet, expenseTotal };
}

async function cumulativeByType(to: Date, branchId?: string) {
  const match = buildEntryMatch(undefined, to, branchId);
  return JournalEntryModel.aggregate([
    { $match: match },
    { $unwind: '$lines' },
    {
      $group: {
        _id: '$lines.accountId',
        debit: { $sum: '$lines.debitMinor' },
        credit: { $sum: '$lines.creditMinor' },
      },
    },
    { $lookup: { from: 'accounts', localField: '_id', foreignField: '_id', as: 'account' } },
    { $unwind: '$account' },
    {
      $project: {
        _id: 0,
        accountId: { $toString: '$_id' },
        code: '$account.code',
        name: '$account.name',
        type: '$account.type',
        debit: 1,
        credit: 1,
      },
    },
    { $sort: { code: 1 } },
  ]);
}

export async function incomeStatement(params: { from: Date; to: Date; branchId?: string }) {
  const match = buildEntryMatch(params.from, params.to, params.branchId);
  const rows = await JournalEntryModel.aggregate([
    { $match: match },
    { $unwind: '$lines' },
    {
      $group: {
        _id: '$lines.accountId',
        debit: { $sum: '$lines.debitMinor' },
        credit: { $sum: '$lines.creditMinor' },
      },
    },
    { $lookup: { from: 'accounts', localField: '_id', foreignField: '_id', as: 'account' } },
    { $unwind: '$account' },
    {
      $project: {
        _id: 0,
        accountId: { $toString: '$_id' },
        code: '$account.code',
        name: '$account.name',
        type: '$account.type',
        debit: 1,
        credit: 1,
      },
    },
    { $sort: { code: 1 } },
  ]);
  const revenueRows = rows.filter((r) => r.type === 'revenue');
  const expenseRows = rows.filter((r) => r.type === 'expense');
  const revenue = revenueRows.map((r) => ({ ...r, amountMinor: r.credit - r.debit }));
  const expenses = expenseRows.map((r) => ({ ...r, amountMinor: r.debit - r.credit }));
  const totalRevenue = revenue.reduce((sum, r) => sum + r.amountMinor, 0);
  const totalExpenses = expenses.reduce((sum, r) => sum + r.amountMinor, 0);
  const cogs = expenses.filter((r) => r.code === '5000').reduce((sum, r) => sum + r.amountMinor, 0);
  return {
    from: params.from,
    to: params.to,
    revenue,
    expenses,
    totalRevenue,
    totalExpenses,
    grossProfit: totalRevenue - cogs,
    netIncome: totalRevenue - totalExpenses,
  };
}

export async function balanceSheet(params: { asOf: Date; branchId?: string }) {
  const rows = await cumulativeByType(params.asOf, params.branchId);
  const groups = categorize(rows);
  const netIncome = groups.revenueNet - groups.expenseTotal;
  const totalEquity = groups.equityTotal + netIncome;
  return {
    asOf: params.asOf,
    assets: groups.assets,
    liabilities: groups.liabilities,
    equity: groups.equity,
    totalAssets: groups.assetTotal,
    totalLiabilities: groups.liabilityTotal,
    totalEquity,
    retainedEarningsCurrent: netIncome,
    totalLiabilitiesAndEquity: groups.liabilityTotal + totalEquity,
    balanced: groups.assetTotal === groups.liabilityTotal + totalEquity,
    revenueNet: groups.revenueNet,
    expenseTotal: groups.expenseTotal,
  };
}

export async function cashFlow(params: { from: Date; to: Date }) {
  const settings = await getSettings();
  const cashCodes = [accountCode(settings, 'cash'), accountCode(settings, 'bank')];
  const cashAccounts = await AccountModel.find({ code: { $in: cashCodes } }).lean();
  const cashIds = cashAccounts.map((a) => a._id);
  const [openingAgg, periodAgg, bySource] = await Promise.all([
    JournalEntryModel.aggregate([
      { $match: { date: { $lt: params.from }, 'lines.accountId': { $in: cashIds } } },
      { $unwind: '$lines' },
      { $match: { 'lines.accountId': { $in: cashIds } } },
      { $group: { _id: null, net: { $sum: { $subtract: ['$lines.debitMinor', '$lines.creditMinor'] } } } },
    ]),
    JournalEntryModel.aggregate([
      { $match: { date: { $gte: params.from, $lte: params.to }, 'lines.accountId': { $in: cashIds } } },
      { $unwind: '$lines' },
      { $match: { 'lines.accountId': { $in: cashIds } } },
      {
        $group: {
          _id: '$sourceType',
          inflow: { $sum: '$lines.debitMinor' },
          outflow: { $sum: '$lines.creditMinor' },
        },
      },
      { $project: { _id: 0, sourceType: '$_id', inflow: 1, outflow: 1, net: { $subtract: ['$inflow', '$outflow'] } } },
      { $sort: { net: -1 } },
    ]),
    Promise.resolve(null),
  ]);
  void bySource;
  const opening = openingAgg[0]?.net ?? 0;
  const netChange = periodAgg.reduce((sum, row) => sum + row.net, 0);
  return {
    from: params.from,
    to: params.to,
    openingCashMinor: opening,
    closingCashMinor: opening + netChange,
    netChangeMinor: netChange,
    bySource: periodAgg,
  };
}

export async function generalLedger(params: { accountId: string; from?: Date; to?: Date }) {
  const account = await AccountModel.findById(params.accountId).lean();
  if (!account) throw notFound('الحساب غير موجود');
  const range: Record<string, unknown> = {};
  if (params.from) range.$gte = params.from;
  if (params.to) range.$lte = params.to;
  const entries = await JournalEntryModel.find({
    'lines.accountId': account._id,
    ...(params.from || params.to ? { date: range } : {}),
  })
    .sort({ date: 1, postedAt: 1, _id: 1 })
    .lean();
  let opening = 0;
  if (params.from) {
    const before = await JournalEntryModel.aggregate([
      { $match: { 'lines.accountId': account._id, date: { $lt: params.from } } },
      { $unwind: '$lines' },
      { $match: { 'lines.accountId': account._id } },
      { $group: { _id: null, net: { $sum: { $subtract: ['$lines.debitMinor', '$lines.creditMinor'] } } } },
    ]);
    opening = before[0]?.net ?? 0;
  }
  let running = opening;
  const rows = [];
  for (const entry of entries) {
    for (const line of entry.lines) {
      if (String(line.accountId) !== String(account._id)) continue;
      running += line.debitMinor - line.creditMinor;
      rows.push({
        entryId: String(entry._id),
        entryNo: entry.entryNo,
        date: entry.date,
        description: line.description || entry.description,
        sourceType: entry.sourceType,
        debitMinor: line.debitMinor,
        creditMinor: line.creditMinor,
        balanceMinor: running,
      });
    }
  }
  return {
    account: { id: String(account._id), code: account.code, name: account.name, type: account.type },
    openingBalanceMinor: opening,
    closingBalanceMinor: running,
    rows,
  };
}

export { splitInclusiveTax };
