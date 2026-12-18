import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import {
  bearer,
  expectAppError,
  expectError,
  expectOk,
  getDefaultBranch,
  login,
  startTestApp,
  stopTestApp,
  type AuthSession,
} from './helpers.js';

let app: Express;
let admin: AuthSession;
let accounts: Map<string, { id: string; code: string; name: string; type: string }>;

describe('المحاسبة: القيود المزدوجة، العكس، الفترات، السندات، التقارير', () => {
  beforeAll(async () => {
    app = await startTestApp();
    admin = await login(app);
    const list = expectOk(await request(app).get('/api/accounting/accounts').set(bearer(admin.token)));
    const items = Array.isArray(list) ? list : list.items;
    accounts = new Map(items.map((a: any) => [a.code, a]));
  });

  afterAll(async () => {
    await stopTestApp();
  });

  function postEntry(body: Record<string, unknown>) {
    return request(app).post('/api/accounting/journal').set(bearer(admin.token)).send(body);
  }

  it('دليل الحسابات مُهيأ بالحسابات الأساسية', () => {
    for (const code of ['1000', '1010', '1100', '1200', '2000', '2100', '3000', '4000', '5000', '5100', '5200', '5300']) {
      expect(accounts.has(code), `account ${code}`).toBe(true);
    }
    expect(accounts.get('4000')!.type).toBe('revenue');
  });

  it('القيد المتوازن فقط يُرحَّل، وعدم التكرار يحمي من الترحيل المزدوج', async () => {
    const { JournalEntryModel } = await import('../src/modules/accounting/models.js');
    const cash = accounts.get('1000')!.id;
    const capital = accounts.get('3000')!.id;
    const today = new Date().toISOString();

    // غير متوازن → 422
    const unbalanced = await postEntry({
      date: today,
      description: 'قيد غير متوازن',
      lines: [
        { accountId: cash, debitMinor: 100000, creditMinor: 0 },
        { accountId: capital, debitMinor: 0, creditMinor: 90000 },
      ],
    });
    expectError(unbalanced, 422, 'JOURNAL_UNBALANCED');
    // سطر واحد → رفض تحقق 400
    const single = await postEntry({
      date: today,
      description: 'سطر واحد',
      lines: [{ accountId: cash, debitMinor: 100, creditMinor: 0 }],
    });
    expectError(single, 400, 'VALIDATION_ERROR');
    // نفس الحساب مدين ودائن في نفس السطر → غير صالح
    const sameLine = await postEntry({
      date: today,
      description: 'سطر مختلط',
      lines: [
        { accountId: cash, debitMinor: 100, creditMinor: 100 },
        { accountId: capital, debitMinor: 0, creditMinor: 0 },
      ],
    });
    expectError(sameLine, 422, 'JOURNAL_UNBALANCED');

    const before = await JournalEntryModel.countDocuments();
    const valid = {
      date: today,
      description: 'إيداع رأس المال',
      lines: [
        { accountId: cash, debitMinor: 500000, creditMinor: 0, description: 'نقدية' },
        { accountId: capital, debitMinor: 0, creditMinor: 500000, description: 'رأس المال' },
      ],
      idempotencyKey: 'cap-entry-1',
    };
    const created = await postEntry(valid);
    const entry = expectOk(created, 201);
    expect(entry.entryNo).toMatch(/^JE-/);
    expect(entry.totalDebitMinor).toBe(500000);
    expect(entry.totalCreditMinor).toBe(500000);
    expect(entry.status).toBe('posted');
    expect(await JournalEntryModel.countDocuments()).toBe(before + 1);

    // نفس مفتاح عدم التكرار → 200 ونفس القيد
    const duplicate = await postEntry(valid);
    const duplicateEntry = expectOk(duplicate, 200);
    expect(duplicateEntry.id ?? String(duplicateEntry._id)).toBe(entry.id ?? String(entry._id));
    expect(await JournalEntryModel.countDocuments()).toBe(before + 1);
  });

  it('عكس القيد: قيد عكسي متوازن، منع العكس المزدوج، والقيد الأصلي يبقى محفوظاً', async () => {
    const { JournalEntryModel } = await import('../src/modules/accounting/models.js');
    const bank = accounts.get('1010')!.id;
    const revenue = accounts.get('4000')!.id;
    const created = expectOk(
      await postEntry({
        date: new Date().toISOString(),
        description: 'إيراد خدمات',
        lines: [
          { accountId: bank, debitMinor: 75000, creditMinor: 0 },
          { accountId: revenue, debitMinor: 0, creditMinor: 75000 },
        ],
        idempotencyKey: 'service-revenue-1',
      }),
      201,
    );
    const entryId = String(created._id ?? created.id);
    const reversed = expectOk(
      await request(app)
        .post(`/api/accounting/journal/${entryId}/reverse`)
        .set(bearer(admin.token))
        .send({ reason: 'إيراد مسجل بالخطأ' }),
    );
    expect(reversed.entry.status).toBe('reversed');
    expect(String(reversed.entry.reversedBy)).toBe(String(reversed.reversal._id));
    expect(reversed.reversal.reversalOf).toBeTruthy();
    expect(String(reversed.reversal.reversalOf)).toBe(entryId);
    expect(reversed.reversal.totalDebitMinor).toBe(75000);
    expect(reversed.reversal.totalCreditMinor).toBe(75000);
    const revBank = reversed.reversal.lines.find((l: any) => l.accountCode === '1010');
    expect(revBank.creditMinor).toBe(75000);
    const revRevenue = reversed.reversal.lines.find((l: any) => l.accountCode === '4000');
    expect(revRevenue.debitMinor).toBe(75000);

    const again = await request(app)
      .post(`/api/accounting/journal/${entryId}/reverse`)
      .set(bearer(admin.token))
      .send({ reason: 'محاولة ثانية' });
    expectError(again, 409, 'ALREADY_REVERSED');

    // لا توجد نقطة تعديل/حذف للقيد المرحّل
    expectError(await request(app).patch(`/api/accounting/journal/${entryId}`).set(bearer(admin.token)).send({}), 404);
    expectError(await request(app).delete(`/api/accounting/journal/${entryId}`).set(bearer(admin.token)), 404);

    const stored = await JournalEntryModel.findById(entryId).lean();
    expect(stored!.status).toBe('reversed');
    expect(stored!.totalDebitMinor).toBe(75000);
  });

  it('ميزان المراجعة متوازن وقائمة الدخل والميزانية يعملان', async () => {
    const cash = accounts.get('1000')!.id;
    const expenses = accounts.get('5100')!.id;
    expectOk(
      await postEntry({
        date: new Date().toISOString(),
        description: 'مصروف تسويقي',
        lines: [
          { accountId: expenses, debitMinor: 12000, creditMinor: 0 },
          { accountId: cash, debitMinor: 0, creditMinor: 12000 },
        ],
        idempotencyKey: 'expense-entry-1',
      }),
      201,
    );
    const tb = expectOk(await request(app).get('/api/accounting/trial-balance').set(bearer(admin.token)));
    expect(tb.balanced).toBe(true);
    expect(tb.totalDebit).toBe(tb.totalCredit);
    expect(tb.totalDebit).toBeGreaterThanOrEqual(500000);
    // القيد غير المتوازن لم يظهر ولم يفسد الميزان رغم رفض العملية
    const is = expectOk(await request(app).get('/api/accounting/income-statement').set(bearer(admin.token)));
    expect(typeof is.totalRevenue).toBe('number');
    expect(typeof is.totalExpenses).toBe('number');
    expect(is.netIncome).toBe(is.totalRevenue - is.totalExpenses);
    const bs = expectOk(await request(app).get('/api/accounting/balance-sheet').set(bearer(admin.token)));
    expect(typeof bs.totalAssets).toBe('number');
    expect(bs.balanced).toBe(true);
    expect(bs.totalAssets).toBe(bs.totalLiabilitiesAndEquity);
    const cf = expectOk(await request(app).get('/api/accounting/cash-flow').set(bearer(admin.token)));
    expect(typeof cf.closingCashMinor).toBe('number');
    expect(cf.closingCashMinor).toBe(cf.openingCashMinor + cf.netChangeMinor);
  });

  it('فترة مغلقة تمنع الترحيل، وإعادة الفتح تستعيده، والفترة المقفلة نهائياً لا تُفتح', async () => {
    const { FiscalPeriodModel } = await import('../src/modules/organization/models.js');
    const now = new Date();
    const period = await FiscalPeriodModel.findOne({
      startDate: { $lte: now },
      endDate: { $gte: now },
    }).lean();
    expect(period).toBeTruthy();
    expect(period!.status).toBe('open');

    const cash = accounts.get('1000')!.id;
    const revenue = accounts.get('4000')!.id;
    const payload = {
      date: now.toISOString(),
      description: 'إيراد داخل فترة مغلقة',
      lines: [
        { accountId: cash, debitMinor: 3000, creditMinor: 0 },
        { accountId: revenue, debitMinor: 0, creditMinor: 3000 },
      ],
      idempotencyKey: 'closed-period-entry',
    };

    const closed = expectOk(
      await request(app)
        .post(`/api/accounting/periods/${period!._id}/close`)
        .set(bearer(admin.token))
        .send({ note: 'إغلاق اختباري' }),
    );
    expect(closed.status).toBe('closed');
    const blocked = await postEntry(payload);
    expectError(blocked, 409, 'ACCOUNTING_PERIOD_CLOSED');
    // إغلاق مكرر
    expectError(
      await request(app).post(`/api/accounting/periods/${period!._id}/close`).set(bearer(admin.token)).send({}),
      409,
      'PERIOD_NOT_OPEN',
    );
    // إعادة الفتح تسمح بالترحيل
    const reopened = expectOk(
      await request(app).post(`/api/accounting/periods/${period!._id}/reopen`).set(bearer(admin.token)).send({}),
    );
    expect(reopened.status).toBe('open');
    const posted = expectOk(await postEntry(payload), 201);
    expect(posted.totalDebitMinor).toBe(3000);
    // إعادة فتح فترة مفتوحة → رفض
    expectError(
      await request(app).post(`/api/accounting/periods/${period!._id}/reopen`).set(bearer(admin.token)).send({}),
      409,
      'PERIOD_OPEN',
    );

    // فترة مقفلة نهائياً (locked) لا تقبل إعادة الفتح
    await FiscalPeriodModel.updateOne({ _id: period!._id }, { $set: { status: 'locked' } });
    const lockedReopen = await request(app)
      .post(`/api/accounting/periods/${period!._id}/reopen`)
      .set(bearer(admin.token))
      .send({});
    expectError(lockedReopen, 409, 'PERIOD_LOCKED');
    const lockedPost = await postEntry({
      ...payload,
      idempotencyKey: 'locked-period-entry',
    });
    expectError(lockedPost, 409, 'ACCOUNTING_PERIOD_CLOSED');
    await FiscalPeriodModel.updateOne({ _id: period!._id }, { $set: { status: 'open' } });
  });

  it('السندات: سند قبض يزيد النقدية ويقابلها حساب مقابل، وسند صرف يعكس الاتجاه', async () => {
    const { VoucherModel } = await import('../src/modules/accounting/models.js');
    const cash = accounts.get('1000')!.id;
    const capital = accounts.get('3000')!.id;
    const today = new Date().toISOString().slice(0, 10);
    const receipt = expectOk(
      await request(app)
        .post('/api/accounting/vouchers')
        .set(bearer(admin.token))
        .send({
          date: today,
          type: 'receipt',
          amountMinor: 9000,
          cashAccountId: cash,
          counterAccountId: capital,
          description: 'زيادة رأس المال نقداً',
        }),
      201,
    );
    expect(receipt.voucher.voucherNo).toMatch(/^RC-/);
    expect(receipt.voucher.type).toBe('receipt');
    const entry = receipt.journalEntry;
    expect(entry.totalDebitMinor).toBe(9000);
    expect(entry.lines.find((l: any) => l.accountCode === '1000').debitMinor).toBe(9000);
    expect(entry.lines.find((l: any) => l.accountCode === '3000').creditMinor).toBe(9000);

    const payment = expectOk(
      await request(app)
        .post('/api/accounting/vouchers')
        .set(bearer(admin.token))
        .send({
          date: today,
          type: 'payment',
          amountMinor: 4000,
          cashAccountId: cash,
          counterAccountId: capital,
          description: 'سداد جزء من رأس المال',
        }),
      201,
    );
    expect(payment.voucher.voucherNo).toMatch(/^PM-/);
    expect(payment.journalEntry.lines.find((l: any) => l.accountCode === '3000').debitMinor).toBe(4000);
    expect(payment.journalEntry.lines.find((l: any) => l.accountCode === '1000').creditMinor).toBe(4000);

    // نفس الحساب طرفان → رفض
    const same = await request(app)
      .post('/api/accounting/vouchers')
      .set(bearer(admin.token))
      .send({
        date: today,
        type: 'receipt',
        amountMinor: 100,
        cashAccountId: cash,
        counterAccountId: cash,
        description: 'حساب مكرر',
      });
    expectError(same, 400, 'SAME_ACCOUNT');

    expect(await VoucherModel.countDocuments()).toBe(2);
    const list = expectOk(await request(app).get('/api/accounting/vouchers').set(bearer(admin.token)));
    expect(list.total).toBe(2);
    const ledger = expectOk(
      await request(app).get(`/api/accounting/general-ledger?accountId=${cash}`).set(bearer(admin.token)),
    );
    expect(ledger.rows.length).toBeGreaterThan(0);
    const netMovement = ledger.rows.reduce((s: number, r: any) => s + r.debitMinor - r.creditMinor, 0);
    expect(ledger.closingBalanceMinor).toBe(ledger.openingBalanceMinor + netMovement);
  });

  it('postJournal يرفض حساباً غير قابل للترحيل وحساباً وهمياً', async () => {
    const { AccountModel } = await import('../src/modules/accounting/models.js');
    const { postJournal } = await import('../src/modules/accounting/service.js');
    const { withTransaction } = await import('../src/infrastructure/db/mongo.js');
    const parent = await AccountModel.create({
      code: '9999',
      name: 'حساب أب غير قابل للترحيل',
      type: 'asset',
      isPostable: false,
      isActive: true,
    });
    const cash = accounts.get('1000')!.id;
    await expectAppError(
      withTransaction((session) =>
        postJournal(
          {
            date: new Date(),
            description: 'ترحيل على حساب أب',
            sourceType: 'manual',
            lines: [
              { accountId: String(parent._id), debitMinor: 100, creditMinor: 0 },
              { accountId: cash, debitMinor: 0, creditMinor: 100 },
            ],
          },
          { session },
        ),
      ),
      'ACCOUNT_NOT_POSTABLE',
      400,
    );
    await expectAppError(
      withTransaction((session) =>
        postJournal(
          {
            date: new Date(),
            description: 'حساب وهمي',
            sourceType: 'manual',
            lines: [
              { accountId: '64b000000000000000000000', debitMinor: 100, creditMinor: 0 },
              { accountId: cash, debitMinor: 0, creditMinor: 100 },
            ],
          },
          { session },
        ),
      ),
      'ACCOUNT_NOT_FOUND',
      400,
    );
  });
});
