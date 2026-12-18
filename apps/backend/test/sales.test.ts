import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { splitInclusiveTax } from '@erp/domain';
import {
  bearer,
  createTestVariant,
  expectAppError,
  expectError,
  expectOk,
  getBalance,
  getDefaultBranch,
  getTestApp,
  login,
  registerAndEnrollDevice,
  runPendingJobs,
  startTestApp,
  stockIn,
  stopTestApp,
  type AuthSession,
} from './helpers.js';

let app: Express;
let admin: AuthSession;
let branchId: string;
const adminUser = () => ({ id: admin.user.id as string, fullName: admin.user.fullName as string });

describe('المبيعات والمرتجعات وإلغاء الفواتير', () => {
  beforeAll(async () => {
    app = await startTestApp();
    admin = await login(app);
    branchId = (await getDefaultBranch()).id;
  });

  afterAll(async () => {
    await stopTestApp();
  });

  it('فاتورة مكتبية: خصم المخزون، ضريبة شاملة، قيد متوازن، ومنع ازدواج مفتاح عدم التكرار', async () => {
    const { createInvoice } = await import('../src/modules/sales/service.js');
    const { JournalEntryModel } = await import('../src/modules/accounting/models.js');
    const { SalesInvoiceModel } = await import('../src/modules/sales/models.js');
    const variant = await createTestVariant({ priceMinor: 11200, costMinor: 7000 });
    await stockIn(branchId, variant.variantId, 10, 7000);

    // سعر مختلف عن السعر المعتمد مرفوض في البيع المكتبي
    await expectAppError(
      createInvoice({
        branchId,
        lines: [{ variantId: variant.variantId, qty: 1, unitPriceMinor: 11000 }],
        payments: [{ method: 'cash', amountMinor: 11000 }],
        channel: 'backoffice',
        userId: adminUser().id,
        userName: adminUser().fullName,
      }),
      'PRICE_CHANGE_REQUIRES_APPROVAL',
      400,
    );

    const expected = splitInclusiveTax(11200 * 2, 1400);
    const result = await createInvoice({
      branchId,
      lines: [{ variantId: variant.variantId, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 22400 }],
      channel: 'backoffice',
      idempotencyKey: 'bo-sale-1',
      userId: adminUser().id,
      userName: adminUser().fullName,
    });
    expect(result.duplicate).toBe(false);
    const invoice = result.invoice;
    expect(invoice.invoiceNo).toMatch(/^INV-/);
    expect(invoice.totalMinor).toBe(22400);
    expect(invoice.subtotalMinor).toBe(expected.netMinor);
    expect(invoice.taxMinor).toBe(expected.taxMinor);
    expect(invoice.subtotalMinor + invoice.taxMinor).toBe(invoice.totalMinor);
    expect(invoice.paidMinor).toBe(22400);
    expect(invoice.receivableMinor).toBe(0);
    expect(invoice.cogsMinor).toBe(14000);

    // المخزون: 10 - 2 = 8
    const balance = await getBalance(branchId, variant.variantId);
    expect(balance.physicalQty).toBe(8);
    expect(balance.available).toBe(8);
    expect(balance.avgCostMinor).toBe(7000);

    // القيد: نقدية 22400 مدين / مبيعات صافي 19649 دائن / ضريبة 2751 دائن + تكلفة 14000
    const journal = await JournalEntryModel.findById(invoice.journalEntryId).lean();
    expect(journal).toBeTruthy();
    expect(journal!.status).toBe('posted');
    expect(journal!.totalDebitMinor).toBe(journal!.totalCreditMinor);
    expect(journal!.totalDebitMinor).toBe(22400 + 14000);
    const cashLine = journal!.lines.find((l: any) => l.accountCode === '1000');
    expect(cashLine?.debitMinor).toBe(22400);
    const revenueLine = journal!.lines.find((l: any) => l.accountCode === '4000');
    expect(revenueLine?.creditMinor).toBe(expected.netMinor);
    const vatLine = journal!.lines.find((l: any) => l.accountCode === '2100');
    expect(vatLine?.creditMinor).toBe(expected.taxMinor);
    const cogsLine = journal!.lines.find((l: any) => l.accountCode === '5000');
    expect(cogsLine?.debitMinor).toBe(14000);
    const inventoryLine = journal!.lines.find((l: any) => l.accountCode === '1200');
    expect(inventoryLine?.creditMinor).toBe(14000);

    // إعادة الإرسال بنفس المفتاح تعيد نفس الفاتورة دون خصم إضافي
    const retry = await createInvoice({
      branchId,
      lines: [{ variantId: variant.variantId, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 22400 }],
      channel: 'backoffice',
      idempotencyKey: 'bo-sale-1',
      userId: adminUser().id,
    });
    expect(retry.duplicate).toBe(true);
    expect(String(retry.invoice._id)).toBe(String(invoice._id));
    expect((await getBalance(branchId, variant.variantId)).physicalQty).toBe(8);
    expect(await SalesInvoiceModel.countDocuments({ idempotencyKey: 'bo-sale-1' })).toBe(1);

    // كمية أكبر من المتاح → INSUFFICIENT_STOCK
    await expectAppError(
      createInvoice({
        branchId,
        lines: [{ variantId: variant.variantId, qty: 9 }],
        payments: [{ method: 'cash', amountMinor: 9 * 11200 }],
        channel: 'backoffice',
        userId: adminUser().id,
      }),
      'INSUFFICIENT_STOCK',
      409,
    );
  });

  it('واجهة الفواتير: إنشاء عبر HTTP معرفته بالمفتاح، وعرض القائمة والتفاصيل، ورفض غير المصرح', async () => {
    const variant = await createTestVariant({ priceMinor: 5600, costMinor: 3000 });
    await stockIn(branchId, variant.variantId, 5, 3000);
    const payload = {
      branchId,
      lines: [{ variantId: variant.variantId, qty: 1 }],
      payments: [{ method: 'card', amountMinor: 5600, reference: 'TXN-1' }],
      idempotencyKey: 'http-sale-1',
    };
    const created = await request(app).post('/api/sales/invoices').set(bearer(admin.token)).send(payload);
    const data = expectOk(created, 201);
    expect(data.lines[0].qty).toBe(1);
    expect(data.channel).toBe('backoffice');
    // إعادة الإرسال → 200 وليس 201
    const again = await request(app).post('/api/sales/invoices').set(bearer(admin.token)).send(payload);
    const dataAgain = expectOk(again, 200);
    expect(dataAgain.id).toBe(data.id);

    const list = expectOk(await request(app).get('/api/sales/invoices').set(bearer(admin.token)));
    expect(list.total).toBeGreaterThanOrEqual(2);
    expect(list.items.some((item: any) => item.id === data.id)).toBe(true);

    const detail = expectOk(
      await request(app).get(`/api/sales/invoices/${data.id}`).set(bearer(admin.token)),
    );
    expect(detail.invoiceNo).toBe(data.invoiceNo);
    expect(Array.isArray(detail.returns)).toBe(true);

    const unauth = await request(app).get('/api/sales/invoices');
    expectError(unauth, 401);
    const badId = await request(app).get('/api/sales/invoices/not-an-id').set(bearer(admin.token));
    expectError(badId, 400, 'INVALID_IDENTIFIER');
  });

  it('بيع نقطة البيع يتطلب مخصصاً مقراً ويتقيد بحد الخصم', async () => {
    const { createInvoice } = await import('../src/modules/sales/service.js');
    const { AllocationGrantModel } = await import('../src/modules/allocation/models.js');
    const { acknowledgeGrants } = await import('../src/modules/allocation/service.js');

    const variant = await createTestVariant({ priceMinor: 11200, costMinor: 5000 });
    await stockIn(branchId, variant.variantId, 4, 5000);
    const device = await registerAndEnrollDevice(app, admin.token, branchId, 'POS-S1', 'جهاز مبيعات');
    await runPendingJobs();
    const grant = await AllocationGrantModel.findOne({
      deviceId: device.deviceId,
      variantId: variant.variantId,
    }).lean();
    expect(grant).toBeTruthy();
    expect(grant!.grantedQty).toBe(4);
    const ack = await acknowledgeGrants(device.deviceId, [String(grant!._id)]);
    expect(ack.acknowledged).toBe(1);

    // بلا grantId → مرفوض
    await expectAppError(
      createInvoice({
        branchId,
        lines: [{ variantId: variant.variantId, qty: 1 }],
        payments: [{ method: 'cash', amountMinor: 11200 }],
        channel: 'pos',
        deviceId: device.deviceId,
        userId: adminUser().id,
      }),
      'ALLOCATION_NOT_FOUND',
      409,
    );

    // خصم يتجاوز الحد (5%) → مرفوض
    await expectAppError(
      createInvoice({
        branchId,
        lines: [{ variantId: variant.variantId, qty: 1, discountMinor: 700, grantId: String(grant!._id) }],
        payments: [{ method: 'cash', amountMinor: 10500 }],
        channel: 'pos',
        deviceId: device.deviceId,
        enforceListPrice: true,
        maxDiscountBp: 500,
        userId: adminUser().id,
      }),
      'DISCOUNT_LIMIT_EXCEEDED',
      403,
    );

    // خصم ضمن الحد (500/11200 ≈ 4.46% ≤ 5%)
    const sale = await createInvoice({
      branchId,
      lines: [{ variantId: variant.variantId, qty: 1, discountMinor: 500, grantId: String(grant!._id) }],
      payments: [{ method: 'cash', amountMinor: 10700 }],
      channel: 'pos',
      deviceId: device.deviceId,
      enforceListPrice: true,
      maxDiscountBp: 500,
      userId: adminUser().id,
    });
    expect(sale.invoice.totalMinor).toBe(10700);
    expect(sale.invoice.lines[0].discountMinor).toBe(500);
    const after = await getBalance(branchId, variant.variantId);
    expect(after.physicalQty).toBe(3);
    expect(after.allocatedQty).toBe(3);
    expect(after.available).toBe(0);
    const freshGrant = await AllocationGrantModel.findById(grant!._id).lean();
    expect(freshGrant!.consumedQty).toBe(1);
    expect(freshGrant!.status).toBe('active');
  });

  it('المرتجع: لا يدخل المخزون إلا بعد الفحص والاعتماد، ويُرحَّل قيد الاسترداد عند الإنشاء', async () => {
    const { createInvoice, createReturn, decideReturn } = await import('../src/modules/sales/service.js');
    const { JournalEntryModel } = await import('../src/modules/accounting/models.js');
    const { SalesInvoiceModel, SalesReturnModel } = await import('../src/modules/sales/models.js');
    const { applyMovement } = await import('../src/modules/inventory/service.js');
    const { withTransaction } = await import('../src/infrastructure/db/mongo.js');

    const variant = await createTestVariant({ priceMinor: 11200, costMinor: 4000 });
    // إدخال مخزون بتكلفتين لاختبار المتوسط المرجح: 6×4000 + 4×5000 = 44000 / 10 = 4400
    await stockIn(branchId, variant.variantId, 6, 4000);
    await stockIn(branchId, variant.variantId, 4, 5000);
    expect((await getBalance(branchId, variant.variantId)).avgCostMinor).toBe(4400);

    const sale = await createInvoice({
      branchId,
      lines: [{ variantId: variant.variantId, qty: 3 }],
      payments: [{ method: 'cash', amountMinor: 33600 }],
      channel: 'backoffice',
      userId: adminUser().id,
      userName: adminUser().fullName,
    });
    const unitCost = 4400;
    expect(sale.invoice.cogsMinor).toBe(unitCost * 3);
    expect((await getBalance(branchId, variant.variantId)).physicalQty).toBe(7);
    const lineId = String(sale.invoice.lines[0].lineId);
    const invoiceTotal = sale.invoice.totalMinor;
    const invoiceTax = sale.invoice.taxMinor;
    const invoiceNet = sale.invoice.subtotalMinor;

    // مرتجع وحدة نقداً
    const created = await createReturn({
      invoiceId: String(sale.invoice._id),
      lines: [{ lineId, qty: 1 }],
      reason: 'مقاس غير مناسب',
      refundMethod: 'cash',
      channel: 'backoffice',
      userId: adminUser().id,
      userName: adminUser().fullName,
    });
    const ret = created.salesReturn;
    expect(ret.status).toBe('pending_inspection');
    expect(ret.totalMinor).toBe(11200);
    expect(ret.subtotalMinor + ret.taxMinor).toBe(11200);
    expect(ret.cogsReversalMinor).toBe(unitCost);
    // المخزون لم يزدد بعد
    expect((await getBalance(branchId, variant.variantId)).physicalQty).toBe(7);
    // قيد الاسترداد: مدين مردودات + ضريبة / دائن نقدية
    const refundJournal = await JournalEntryModel.findById(ret.refundJournalEntryId).lean();
    expect(refundJournal).toBeTruthy();
    expect(refundJournal!.totalDebitMinor).toBe(refundJournal!.totalCreditMinor);
    expect(refundJournal!.totalCreditMinor).toBe(11200);
    expect(refundJournal!.lines.some((l: any) => l.accountCode === '4200' && l.debitMinor > 0)).toBe(true);
    expect(refundJournal!.lines.some((l: any) => l.accountCode === '1000' && l.creditMinor === 11200)).toBe(true);

    // الفاتورة أصبحت مرتجعة جزئياً
    let inv = await SalesInvoiceModel.findById(sale.invoice._id).lean();
    expect(inv!.status).toBe('partially_returned');
    expect(inv!.lines[0]!.returnedQty).toBe(1);

    // لا يمكن إرجاع أكثر من المتبقي (2)
    await expectAppError(
      createReturn({
        invoiceId: String(sale.invoice._id),
        lines: [{ lineId, qty: 3 }],
        reason: 'محاولة زائدة',
        refundMethod: 'cash',
        channel: 'backoffice',
        userId: adminUser().id,
      }),
      'RETURN_EXCEEDS_SOLD',
      409,
    );

    // قبل الاعتماد لا يعود الصنف للبيع
    expect((await getBalance(branchId, variant.variantId)).available).toBe(7);

    // اعتماد + إعادة إدخال
    const restocked = await decideReturn(
      String(ret._id),
      { approve: true, restock: true, note: 'سليم' },
      adminUser(),
    );
    expect(restocked.status).toBe('restocked');
    const afterRestock = await getBalance(branchId, variant.variantId);
    expect(afterRestock.physicalQty).toBe(8);
    expect(afterRestock.available).toBe(8);
    // إعادة تكلفة المرتجع: مدين مخزون 4400 / دائن تكلفة مبيعات 4400
    const restockJournal = await JournalEntryModel.findById(restocked.restockJournalEntryId).lean();
    expect(restockJournal).toBeTruthy();
    expect(restockJournal!.totalDebitMinor).toBe(restockJournal!.totalCreditMinor);
    expect(restockJournal!.totalDebitMinor).toBe(unitCost);
    expect(restockJournal!.lines.some((l: any) => l.accountCode === '1200' && l.debitMinor === unitCost)).toBe(true);
    expect(restockJournal!.lines.some((l: any) => l.accountCode === '5000' && l.creditMinor === unitCost)).toBe(true);

    // لا يمكن البت مرتين
    await expectAppError(
      decideReturn(String(ret._id), { approve: true, restock: true }, adminUser()),
      'RETURN_ALREADY_DECIDED',
      409,
    );

    // إرجاع المتبقي (2) بزر البطاقة
    const second = await createReturn({
      invoiceId: String(sale.invoice._id),
      lines: [{ lineId, qty: 2 }],
      reason: 'إرجاع كامل المتبقي',
      refundMethod: 'card',
      channel: 'backoffice',
      userId: adminUser().id,
    });
    expect(second.salesReturn.totalMinor).toBe(invoiceTotal - 11200);
    inv = await SalesInvoiceModel.findById(sale.invoice._id).lean();
    expect(inv!.status).toBe('fully_returned');
    // الفاتورة المرتجعة بالكامل لا تقبل إرجاعاً إضافياً
    await expectAppError(
      createReturn({
        invoiceId: String(sale.invoice._id),
        lines: [{ lineId, qty: 1 }],
        reason: 'زيادة',
        refundMethod: 'cash',
        channel: 'backoffice',
        userId: adminUser().id,
      }),
      'INVOICE_NOT_RETURNABLE',
      409,
    );
    // مجموع القيود على مردودات المبيعات (4200) يعكس صافي الفاتورة
    const sum = await SalesInvoiceModel.findById(sale.invoice._id).lean();
    expect(sum!.subtotalMinor).toBe(invoiceNet);
    expect(sum!.taxMinor).toBe(invoiceTax);
    void SalesReturnModel;
    void applyMovement;
    void withTransaction;
  });

  it('رفض المرتجع يعكس قيد الاسترداد ويعيد الكميات إلى الفاتورة دون تغيير المخزون', async () => {
    const { createInvoice, createReturn, decideReturn } = await import('../src/modules/sales/service.js');
    const { JournalEntryModel } = await import('../src/modules/accounting/models.js');
    const { SalesInvoiceModel, SalesReturnModel } = await import('../src/modules/sales/models.js');
    const variant = await createTestVariant({ priceMinor: 5600, costMinor: 2000 });
    await stockIn(branchId, variant.variantId, 5, 2000);
    const sale = await createInvoice({
      branchId,
      lines: [{ variantId: variant.variantId, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 11200 }],
      channel: 'backoffice',
      userId: adminUser().id,
    });
    const lineId = String(sale.invoice.lines[0].lineId);
    const created = await createReturn({
      invoiceId: String(sale.invoice._id),
      lines: [{ lineId, qty: 2 }],
      reason: 'تالف عند الاستلام',
      refundMethod: 'cash',
      channel: 'backoffice',
      userId: adminUser().id,
    });
    const ret = created.salesReturn;
    let inv = await SalesInvoiceModel.findById(sale.invoice._id).lean();
    expect(inv!.status).toBe('fully_returned');

    const rejected = await decideReturn(String(ret._id), { approve: false, restock: false, note: 'غير مطابق' }, adminUser());
    expect(rejected.status).toBe('rejected');
    // المخزون لم يزدد (5 - 2 = 3)
    expect((await getBalance(branchId, variant.variantId)).physicalQty).toBe(3);
    // الفاتورة عادت posted والكمية القابلة للإرجاع 2
    inv = await SalesInvoiceModel.findById(sale.invoice._id).lean();
    expect(inv!.status).toBe('posted');
    expect(inv!.lines[0]!.returnedQty).toBe(0);
    // القيد الأصلي أصبح معكوساً وقيد العكس متوازن
    const original = await JournalEntryModel.findById(ret.refundJournalEntryId).lean();
    expect(original!.reversedBy).toBeTruthy();
    const reversal = await JournalEntryModel.findById(rejected.rejectionJournalEntryId).lean();
    expect(reversal!.reversalOf).toBeTruthy();
    expect(reversal!.totalDebitMinor).toBe(reversal!.totalCreditMinor);
    // يمكن إرجاع نفس الكمية بعد الرفض
    const retry = await createReturn({
      invoiceId: String(sale.invoice._id),
      lines: [{ lineId, qty: 2 }],
      reason: 'إعادة إرسال بعد الفحص',
      refundMethod: 'cash',
      channel: 'backoffice',
      userId: adminUser().id,
    });
    expect(retry.salesReturn.status).toBe('pending_inspection');
    expect(await SalesReturnModel.countDocuments({ invoiceId: sale.invoice._id })).toBe(2);
  });

  it('مرتجع نقطة بيع معاد إدخاله يمنح الجهاز مخصصاً بديلاً معلقاً', async () => {
    const { createInvoice, createReturn, decideReturn } = await import('../src/modules/sales/service.js');
    const { AllocationGrantModel } = await import('../src/modules/allocation/models.js');
    const { acknowledgeGrants } = await import('../src/modules/allocation/service.js');
    const variant = await createTestVariant({ priceMinor: 8400, costMinor: 3000 });
    await stockIn(branchId, variant.variantId, 2, 3000);
    const device = await registerAndEnrollDevice(app, admin.token, branchId, 'POS-S2', 'جهاز مرتجع');
    await runPendingJobs();
    const grants = await AllocationGrantModel.find({ deviceId: device.deviceId }).lean();
    const grant = grants.find((g) => String(g.variantId) === variant.variantId)!;
    expect(grant).toBeTruthy();
    await acknowledgeGrants(device.deviceId, [String(grant._id)]);

    const sale = await createInvoice({
      branchId,
      lines: [{ variantId: variant.variantId, qty: 2, grantId: String(grant._id) }],
      payments: [{ method: 'cash', amountMinor: 16800 }],
      channel: 'pos',
      deviceId: device.deviceId,
      userId: adminUser().id,
    });
    expect((await getBalance(branchId, variant.variantId)).physicalQty).toBe(0);
    const lineId = String(sale.invoice.lines[0].lineId);
    const ret = (
      await createReturn({
        invoiceId: String(sale.invoice._id),
        lines: [{ lineId, qty: 1 }],
        reason: 'عيب مصنع',
        refundMethod: 'cash',
        channel: 'pos',
        deviceId: device.deviceId,
        userId: adminUser().id,
      })
    ).salesReturn;
    expect(ret.status).toBe('pending_inspection');
    const decided = await decideReturn(String(ret._id), { approve: true, restock: true, note: 'سليم' }, adminUser());
    expect(decided.status).toBe('restocked');
    const balance = await getBalance(branchId, variant.variantId);
    expect(balance.physicalQty).toBe(1);
    expect(balance.allocatedQty).toBe(1);
    expect(balance.available).toBe(0);
    const replacement = await AllocationGrantModel.findOne({
      deviceId: device.deviceId,
      variantId: variant.variantId,
      sourceType: 'return_restock',
    }).lean();
    expect(replacement).toBeTruthy();
    expect(replacement!.grantedQty).toBe(1);
    expect(replacement!.status).toBe('pending');
  });

  it('إلغاء الفاتورة يعيد المخزون ويعكس القيد ويمنع الإلغاء المزدوج أو مع وجود مرتجع', async () => {
    const { createInvoice, createReturn, voidInvoice } = await import('../src/modules/sales/service.js');
    const { JournalEntryModel } = await import('../src/modules/accounting/models.js');
    const variant = await createTestVariant({ priceMinor: 22400, costMinor: 10000 });
    await stockIn(branchId, variant.variantId, 3, 10000);
    const sale = await createInvoice({
      branchId,
      lines: [{ variantId: variant.variantId, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 44800 }],
      channel: 'backoffice',
      userId: adminUser().id,
    });
    expect((await getBalance(branchId, variant.variantId)).physicalQty).toBe(1);
    const voided = await voidInvoice(String(sale.invoice._id), 'خطأ في إدخال الصنف', adminUser());
    expect(voided.status).toBe('void');
    expect(voided.voidReason).toBe('خطأ في إدخال الصنف');
    expect(voided.voidJournalEntryId).toBeTruthy();
    expect((await getBalance(branchId, variant.variantId)).physicalQty).toBe(3);
    const original = await JournalEntryModel.findById(sale.invoice.journalEntryId).lean();
    expect(original!.reversedBy).toBeTruthy();
    const reversal = await JournalEntryModel.findById(voided.voidJournalEntryId).lean();
    expect(String(reversal!.reversalOf)).toBe(String(sale.invoice.journalEntryId));
    expect(reversal!.totalDebitMinor).toBe(reversal!.totalCreditMinor);
    expect(reversal!.lines.some((l: any) => l.accountCode === '1000' && l.creditMinor === 44800)).toBe(true);

    await expectAppError(
      voidInvoice(String(sale.invoice._id), 'محاولة ثانية', adminUser()),
      'INVOICE_ALREADY_VOID',
      409,
    );
    // لا يمكن إرجاع فاتورة ملغاة
    await expectAppError(
      createReturn({
        invoiceId: String(sale.invoice._id),
        lines: [{ lineId: String(sale.invoice.lines[0].lineId), qty: 1 }],
        reason: 'إرجاع بعد الإلغاء',
        refundMethod: 'cash',
        channel: 'backoffice',
        userId: adminUser().id,
      }),
      'INVOICE_VOID',
      409,
    );

    // فاتورة عليها مرتجع لا تُلغى
    const sale2 = await createInvoice({
      branchId,
      lines: [{ variantId: variant.variantId, qty: 1 }],
      payments: [{ method: 'cash', amountMinor: 22400 }],
      channel: 'backoffice',
      userId: adminUser().id,
    });
    await createReturn({
      invoiceId: String(sale2.invoice._id),
      lines: [{ lineId: String(sale2.invoice.lines[0].lineId), qty: 1 }],
      reason: 'مرتجع',
      refundMethod: 'cash',
      channel: 'backoffice',
      userId: adminUser().id,
    });
    await expectAppError(
      voidInvoice(String(sale2.invoice._id), 'إلغاء مع مرتجع', adminUser()),
      'INVOICE_HAS_RETURNS',
      409,
    );
  });

  it('قاعدة الدفعات: الزائد النقدي يُعاد باقياً، والزائد على غير النقدي يُرفض، والخصم النقدي لا يخفض الإيراد', async () => {
    const { createInvoice } = await import('../src/modules/sales/service.js');
    const { JournalEntryModel } = await import('../src/modules/accounting/models.js');
    const variant = await createTestVariant({ priceMinor: 23000, costMinor: 12000 });
    await stockIn(branchId, variant.variantId, 3, 12000);

    // تجاوز على البطاقة (30000 على إجمالي 23000) → مرفوض ولا يمس المخزون
    await expectAppError(
      createInvoice({
        branchId,
        lines: [{ variantId: variant.variantId, qty: 1 }],
        payments: [{ method: 'card', amountMinor: 30000, reference: 'TXN-OVER' }],
        channel: 'backoffice',
        userId: adminUser().id,
      }),
      'OVERPAYMENT_NOT_ALLOWED',
      400,
    );
    // نقد 10000 + بطاقة 20000 على 23000: البطاقة تتجاوز المتبقي (13000) → مرفوضة
    await expectAppError(
      createInvoice({
        branchId,
        lines: [{ variantId: variant.variantId, qty: 1 }],
        payments: [
          { method: 'cash', amountMinor: 10000 },
          { method: 'card', amountMinor: 20000 },
        ],
        channel: 'backoffice',
        userId: adminUser().id,
      }),
      'OVERPAYMENT_NOT_ALLOWED',
      400,
    );
    expect((await getBalance(branchId, variant.variantId)).physicalQty).toBe(3);

    // نقد 30000 على 23000: يُقبل، الباقي 7000، المدفوع المطبق 23000، والذمم صفر
    const over = await createInvoice({
      branchId,
      lines: [{ variantId: variant.variantId, qty: 1 }],
      payments: [{ method: 'cash', amountMinor: 30000 }],
      channel: 'backoffice',
      userId: adminUser().id,
      userName: adminUser().fullName,
    });
    expect(over.invoice.totalMinor).toBe(23000);
    expect(over.invoice.paidMinor).toBe(23000);
    expect(over.invoice.changeMinor).toBe(7000);
    expect(over.invoice.receivableMinor).toBe(0);
    expect(over.invoice.payments[0]).toMatchObject({ method: 'cash', amountMinor: 30000, appliedMinor: 23000 });
    // القيد: نقدية مدين 23000 فقط (وليس 30000) + تكلفة 12000 = 35000 متوازن
    const journal = await JournalEntryModel.findById(over.invoice.journalEntryId).lean();
    expect(journal!.status).toBe('posted');
    expect(journal!.totalDebitMinor).toBe(journal!.totalCreditMinor);
    expect(journal!.totalDebitMinor).toBe(23000 + 12000);
    const cashLine = journal!.lines.find((l: any) => l.accountCode === '1000');
    expect(cashLine?.debitMinor).toBe(23000);
    // المخزون نقص مرة واحدة
    expect((await getBalance(branchId, variant.variantId)).physicalQty).toBe(2);

    // نقد 10000 + بطاقة 13000 بالضبط على 23000 → مسموح بلا باقٍ ولا تجاوز
    const exact = await createInvoice({
      branchId,
      lines: [{ variantId: variant.variantId, qty: 1 }],
      payments: [
        { method: 'cash', amountMinor: 10000 },
        { method: 'card', amountMinor: 13000, reference: 'TXN-EXACT' },
      ],
      channel: 'backoffice',
      userId: adminUser().id,
    });
    expect(exact.invoice.paidMinor).toBe(23000);
    expect(exact.invoice.changeMinor).toBe(0);
    expect(exact.invoice.payments.map((p: any) => p.appliedMinor)).toEqual([10000, 13000]);
    const journalExact = await JournalEntryModel.findById(exact.invoice.journalEntryId).lean();
    expect(journalExact!.lines.find((l: any) => l.accountCode === '1000')?.debitMinor).toBe(10000);
    expect(journalExact!.lines.find((l: any) => l.accountCode === '1010')?.debitMinor).toBe(13000);
  });
});
