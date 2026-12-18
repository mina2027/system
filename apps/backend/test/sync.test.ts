import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { SYNC_CONFLICT } from '@erp/synchronization';
import {
  bearer,
  createTestVariant,
  expectError,
  expectOk,
  getBalance,
  getDefaultBranch,
  login,
  registerAndEnrollDevice,
  runPendingJobs,
  startTestApp,
  stockIn,
  stopTestApp,
  uniqueSuffix,
  type AuthSession,
} from './helpers.js';

let app: Express;
let admin: AuthSession;
let branchId: string;

function opId(prefix: string): string {
  return `${prefix}-${uniqueSuffix('OP')}`;
}

describe('المزامنة دون اتصال: التسجيل، الدفعات، التسلسل، التعارضات', () => {
  beforeAll(async () => {
    app = await startTestApp();
    admin = await login(app);
    branchId = (await getDefaultBranch()).id;
  });

  afterAll(async () => {
    await stopTestApp();
  });

  it('رمز التسجيل يُستخدم مرة واحدة ورمز الجهاز مطلوب لكل مسارات الجهاز', async () => {
    const created = expectOk(
      await request(app)
        .post('/api/devices')
        .set(bearer(admin.token))
        .send({ code: `POS-EN-${uniqueSuffix('D')}`.slice(0, 30), name: 'جهاز تسجيل', branchId }),
      201,
    );
    // رمز غير صحيح
    const bad = await request(app).post('/api/sync/enroll').send({ enrollmentCode: 'ZZZZ-ZZZZ-ZZZZ' });
    expectError(bad, 400, 'ENROLLMENT_CODE_INVALID');
    // تسجيل ناجح
    const enrolled = expectOk(
      await request(app)
        .post('/api/sync/enroll')
        .send({ enrollmentCode: created.enrollmentCode, appVersion: '1.0.0' }),
    );
    expect(enrolled.token).toMatch(/^dev_[a-f0-9]{24}\.\d+\./);
    expect(enrolled.publicKey).toContain('BEGIN PUBLIC KEY');
    expect(enrolled.contractVersion).toBe(1);
    expect(enrolled.schemaVersion).toBe(1);
    expect(enrolled.device.status).toBeUndefined();
    // رمز التسجيل مستهلك ولا يمكن إعادة استخدامه
    const reuse = await request(app)
      .post('/api/sync/enroll')
      .send({ enrollmentCode: created.enrollmentCode });
    expectError(reuse, 400, 'ENROLLMENT_CODE_INVALID');
    // استكمال المهام المعلقة (توزيع مخصصات الجهاز الجديد) قبل أي إدخال مخزون لاحق
    await runPendingJobs();
    // مسارات الجهاز ترفض رموز المستخدم أو الرموز غير الصالحة
    expectError(await request(app).get('/api/sync/bootstrap').set(bearer(admin.token)), 401);
    expectError(await request(app).get('/api/sync/bootstrap').set(bearer('dev_bad.0.bad')), 401);
    expectError(await request(app).post('/api/sync/events').set(bearer(enrolled.token)).send({ events: [] }), 400);
    // bootstrap ناجح
    const bootstrap = expectOk(
      await request(app).get('/api/sync/bootstrap').set(bearer(enrolled.token)),
    );
    expect(bootstrap.device.lastSyncSeq).toBe(0);
    expect(bootstrap.expectedSeq).toBe(1);
    expect(bootstrap.config.currency).toBe('EGP');
    expect(Array.isArray(bootstrap.cashiers)).toBe(true);
    expect(bootstrap.publicKey).toBe(enrolled.publicKey);
    // حالة الجهاز
    const state = expectOk(await request(app).get('/api/sync/state').set(bearer(enrolled.token)));
    expect(state.device.lastSyncSeq).toBe(0);
    expect(state.expectedSeq).toBe(1);
    // heartbeat أول دفعة
    const hb = expectOk(
      await request(app)
        .post('/api/sync/events')
        .set(bearer(enrolled.token))
        .send({
          events: [
            {
              opId: opId('hb'),
              seq: 1,
              type: 'heartbeat',
              occurredAt: new Date().toISOString(),
              payload: {},
            },
          ],
        }),
    );
    expect(hb.acks[0].status).toBe('processed');
    expect(hb.lastSeq).toBe(1);
    expect(hb.expectedSeq).toBe(2);
  });

  it('دفعة كاملة: فتح وردية، بيع بمخصص، مرتجع، تكرار آمن، ثم إغلاق وردية بقيد عجز', async () => {
    const { SalesInvoiceModel, SalesReturnModel } = await import('../src/modules/sales/models.js');
    const { AllocationGrantModel, SyncEventLogModel, SyncConflictModel } = await import('../src/modules/allocation/models.js');
    const { ShiftModel } = await import('../src/modules/cash/models.js');
    const { ProductModel } = await import('../src/modules/catalog/models.js');
    const { JournalEntryModel } = await import('../src/modules/accounting/models.js');

    const variant = await createTestVariant({ priceMinor: 11200, costMinor: 6000 });
    await stockIn(branchId, variant.variantId, 5, 6000);
    const device = await registerAndEnrollDevice(app, admin.token, branchId, `POS-SY-${uniqueSuffix('D')}`.slice(0, 30), 'جهاز مزامنة');
    await runPendingJobs();

    // المخصصات معلقة تظهر في bootstrap وتتطلب إقراراً
    const boot = expectOk(await request(app).get('/api/sync/bootstrap').set(bearer(device.deviceToken)));
    const pending = boot.pendingGrants.find((g: any) => g.variantId === variant.variantId);
    expect(pending).toBeTruthy();
    expect(pending.qty).toBe(5);
    expect(pending.status).toBe('pending');
    expect(typeof pending.signature).toBe('string');
    const ackRes = expectOk(
      await request(app)
        .post('/api/sync/allocation-ack')
        .set(bearer(device.deviceToken))
        .send({ grantIds: [pending.grantId] }),
    );
    expect(ackRes.acknowledged).toBe(1);
    const grantsView = expectOk(await request(app).get('/api/sync/grants').set(bearer(device.deviceToken)));
    expect(grantsView.pendingGrants.find((g: any) => g.grantId === pending.grantId)).toBeUndefined();
    expect(grantsView.activeGrants.find((g: any) => g.grantId === pending.grantId)?.status).toBe('acknowledged');

    const nowIso = new Date().toISOString();
    const openOp = opId('shift-open');
    const saleOp = opId('sale');
    const retOp = opId('ret');
    const batch = {
      events: [
        {
          opId: openOp,
          seq: 1,
          type: 'shift.opened',
          occurredAt: nowIso,
          payload: {
            cashierUsername: 'admin',
            cashierName: 'كاشير اختبار',
            openingFloatMinor: 50000,
            localShiftId: 'LS-1',
            registerName: 'كاشير 1',
          },
        },
        {
          opId: saleOp,
          seq: 2,
          type: 'sale.created',
          occurredAt: nowIso,
          payload: {
            localInvoiceNo: 'POS-1001',
            shiftOpId: openOp,
            cashierName: 'كاشير اختبار',
            lines: [{ variantId: variant.variantId, qty: 2, unitPriceMinor: 11200, grantId: pending.grantId }],
            payments: [{ method: 'cash', amountMinor: 22400 }],
          },
        },
        {
          opId: retOp,
          seq: 3,
          type: 'return.created',
          occurredAt: nowIso,
          payload: {
            invoiceOpId: saleOp,
            lines: [{ variantId: variant.variantId, qty: 1 }],
            reason: 'مقاس غير مناسب',
            refundMethod: 'cash',
          },
        },
      ],
      deviceState: { appVersion: '1.0.0', pendingOutbox: 0 },
    };
    const first = expectOk(
      await request(app).post('/api/sync/events').set(bearer(device.deviceToken)).send(batch),
    );
    expect(first.acks.map((a: any) => a.status)).toEqual(['processed', 'processed', 'processed']);
    expect(first.lastSeq).toBe(3);
    expect(first.expectedSeq).toBe(4);
    expect(first.acks[0].serverReference).toMatch(/^SH-/);
    expect(first.acks[1].serverReference).toMatch(/^INV-/);
    expect(first.acks[1].result.invoiceId).toBeTruthy();
    expect(first.acks[1].result.lines[0].qty).toBe(2);
    expect(first.acks[2].serverReference).toMatch(/^RET-/);

    // الفاتورة والمرتجع على الخادم
    const invoice = await SalesInvoiceModel.findOne({ localInvoiceNo: 'POS-1001' }).lean();
    expect(invoice).toBeTruthy();
    expect(invoice!.channel).toBe('pos');
    expect(invoice!.totalMinor).toBe(22400);
    expect(String(invoice!.shiftId)).toBe(first.acks[0].serverId);
    const salesReturn = await SalesReturnModel.findOne({ invoiceId: invoice!._id }).lean();
    expect(salesReturn).toBeTruthy();
    expect(salesReturn!.status).toBe('pending_inspection');
    expect(salesReturn!.totalMinor).toBe(11200);

    // المخزون: 5 - 2 = 3 فعلي ومخصص 3 (لا شغل للمرتجع بعد)
    let bal = await getBalance(branchId, variant.variantId);
    expect(bal.physicalQty).toBe(3);
    expect(bal.allocatedQty).toBe(3);
    expect(bal.available).toBe(0);
    const grantDoc = await AllocationGrantModel.findById(pending.grantId).lean();
    expect(grantDoc!.consumedQty).toBe(2);
    expect(grantDoc!.status).toBe('active');

    // الوردية وعداداتها
    const shift = await ShiftModel.findById(first.acks[0].serverId).lean();
    expect(shift!.status).toBe('open');
    expect(shift!.cashSalesMinor).toBe(22400);
    expect(shift!.cashRefundsMinor).toBe(11200);
    expect(shift!.invoiceCount).toBe(1);
    expect(shift!.returnCount).toBe(1);

    // إعادة إرسال نفس الدفعة: كلها duplicate بلا أي أثر مزدوج
    const dup = expectOk(
      await request(app).post('/api/sync/events').set(bearer(device.deviceToken)).send(batch),
    );
    expect(dup.acks.map((a: any) => a.status)).toEqual(['duplicate', 'duplicate', 'duplicate']);
    expect(dup.acks[1].serverId).toBe(first.acks[1].serverId);
    expect(dup.lastSeq).toBe(3);
    expect(await SalesInvoiceModel.countDocuments({ deviceId: device.deviceId })).toBe(1);
    expect(await SalesReturnModel.countDocuments({ deviceId: device.deviceId })).toBe(1);
    bal = await getBalance(branchId, variant.variantId);
    expect(bal.physicalQty).toBe(3);
    expect((await AllocationGrantModel.findById(pending.grantId).lean())!.consumedQty).toBe(2);

    // اعتماد المرتجع وإعادة إدخاله: يعود للمخزون مع مخصص بديل معلق للجهاز
    const decided = expectOk(
      await request(app)
        .post(`/api/sales/returns/${first.acks[2].serverId}/decide`)
        .set(bearer(admin.token))
        .send({ approve: true, restock: true, note: 'سليم' }),
    );
    expect(decided.status).toBe('restocked');
    bal = await getBalance(branchId, variant.variantId);
    expect(bal.physicalQty).toBe(4);
    expect(bal.allocatedQty).toBe(4);
    expect(bal.available).toBe(0);
    const replacement = await AllocationGrantModel.findOne({
      deviceId: device.deviceId,
      variantId: variant.variantId,
      sourceType: 'return_restock',
    }).lean();
    expect(replacement).toBeTruthy();
    expect(replacement!.grantedQty).toBe(1);
    expect(replacement!.status).toBe('pending');

    // فجوة تسلسل: seq 5 بدل 4 → تعارض ولا يتقدم lastSyncSeq
    const gapOp = opId('gap');
    const gap = expectOk(
      await request(app)
        .post('/api/sync/events')
        .set(bearer(device.deviceToken))
        .send({
          events: [{ opId: gapOp, seq: 5, type: 'heartbeat', occurredAt: new Date().toISOString(), payload: {} }],
        }),
    );
    expect(gap.acks[0].status).toBe('conflict');
    expect(gap.acks[0].conflictCode).toBe(SYNC_CONFLICT.SEQUENCE_GAP);
    expect(gap.lastSeq).toBe(3);
    expect(gap.expectedSeq).toBe(4);
    expect(gap.acks[0].message).toContain('المتوقع 4');
    const gapConflict = await SyncConflictModel.findOne({ deviceId: device.deviceId, opId: gapOp }).lean();
    expect(gapConflict).toBeTruthy();
    expect(gapConflict!.status).toBe('open');
    // لا يمكن إعادة محاولة فجوة التسلسل مباشرة من الإدارة
    const retryGap = await request(app)
      .post(`/api/sync/conflicts/${gapConflict!._id}/resolve`)
      .set(bearer(admin.token))
      .send({ resolution: 'retry', note: 'محاولة إعادة' });
    expectError(retryGap, 409, 'CONFLICT_NOT_RETRYABLE');
    // استكمال seq 4 ثم 5 يعمل بشكل طبيعي
    const seq4 = expectOk(
      await request(app)
        .post('/api/sync/events')
        .set(bearer(device.deviceToken))
        .send({
          events: [{ opId: opId('hb4'), seq: 4, type: 'heartbeat', occurredAt: new Date().toISOString(), payload: {} }],
        }),
    );
    expect(seq4.acks[0].status).toBe('processed');
    expect(seq4.lastSeq).toBe(4);
    const seq5 = expectOk(
      await request(app)
        .post('/api/sync/events')
        .set(bearer(device.deviceToken))
        .send({
          events: [{ opId: opId('hb5'), seq: 5, type: 'heartbeat', occurredAt: new Date().toISOString(), payload: {} }],
        }),
    );
    expect(seq5.acks[0].status).toBe('processed');
    expect(seq5.lastSeq).toBe(5);

    // تعارض عمل: سعر مخالف للسعر المركزي (seq 6) → تعارض يُسجَّل ويتقدم التسلسل
    const priceOp = opId('price');
    const badPrice = expectOk(
      await request(app)
        .post('/api/sync/events')
        .set(bearer(device.deviceToken))
        .send({
          events: [
            {
              opId: priceOp,
              seq: 6,
              type: 'sale.created',
              occurredAt: new Date().toISOString(),
              payload: {
                localInvoiceNo: 'POS-BAD-1',
                lines: [{ variantId: variant.variantId, qty: 1, unitPriceMinor: 9000, grantId: pending.grantId }],
                payments: [{ method: 'cash', amountMinor: 9000 }],
              },
            },
          ],
        }),
    );
    expect(badPrice.acks[0].status).toBe('conflict');
    expect(badPrice.acks[0].conflictCode).toBe(SYNC_CONFLICT.INVALID_PRICE);
    expect(badPrice.lastSeq).toBe(6);
    const priceConflict = await SyncConflictModel.findOne({ deviceId: device.deviceId, opId: priceOp }).lean();
    expect(priceConflict).toBeTruthy();
    expect(priceConflict!.conflictCode).toBe(SYNC_CONFLICT.INVALID_PRICE);
    // الفاتورة لم تُنشأ والمخزون لم يتغير
    expect(await SalesInvoiceModel.countDocuments({ localInvoiceNo: 'POS-BAD-1' })).toBe(0);
    expect((await getBalance(branchId, variant.variantId)).physicalQty).toBe(4);

    // قائمة التعارضات للإدارة + إلغاء التعارض
    const conflictsList = expectOk(
      await request(app).get('/api/sync/conflicts?status=open').set(bearer(admin.token)),
    );
    expect(conflictsList.items.some((c: any) => c.id === String(priceConflict!._id))).toBe(true);
    const cancelled = expectOk(
      await request(app)
        .post(`/api/sync/conflicts/${priceConflict!._id}/resolve`)
        .set(bearer(admin.token))
        .send({ resolution: 'cancel', note: 'العميل أصر على سعر قديم' }),
    );
    expect(cancelled.conflict.status).toBe('cancelled');
    expect(cancelled.conflict.resolution).toBe('cancel');

    // تعارض عمل: منتج موقوف (seq 7) ثم إعادة المحاولة بعد تفعيله
    const productId = variant.productId;
    await ProductModel.updateOne({ _id: productId }, { $set: { status: 'inactive' } });
    const unavailOp = opId('unavail');
    const unavail = expectOk(
      await request(app)
        .post('/api/sync/events')
        .set(bearer(device.deviceToken))
        .send({
          events: [
            {
              opId: unavailOp,
              seq: 7,
              type: 'sale.created',
              occurredAt: new Date().toISOString(),
              payload: {
                localInvoiceNo: 'POS-RETRY-1',
                lines: [{ variantId: variant.variantId, qty: 1, unitPriceMinor: 11200, grantId: pending.grantId }],
                payments: [{ method: 'cash', amountMinor: 11200 }],
              },
            },
          ],
        }),
    );
    expect(unavail.acks[0].status).toBe('conflict');
    expect(unavail.acks[0].conflictCode).toBe(SYNC_CONFLICT.PRODUCT_UNAVAILABLE);
    expect(unavail.lastSeq).toBe(7);
    const unavailConflict = await SyncConflictModel.findOne({ deviceId: device.deviceId, opId: unavailOp }).lean();
    expect(unavailConflict).toBeTruthy();

    await ProductModel.updateOne({ _id: productId }, { $set: { status: 'active' } });
    const retried = expectOk(
      await request(app)
        .post(`/api/sync/conflicts/${unavailConflict!._id}/resolve`)
        .set(bearer(admin.token))
        .send({ resolution: 'retry', note: 'أُعيد تفعيل المنتج' }),
    );
    expect(retried.conflict.status).toBe('resolved');
    expect(retried.conflict.resolution).toBe('retry');
    expect(retried.retryResult).toBeTruthy();
    const retriedInvoice = await SalesInvoiceModel.findOne({ localInvoiceNo: 'POS-RETRY-1' }).lean();
    expect(retriedInvoice).toBeTruthy();
    expect(retriedInvoice!.totalMinor).toBe(11200);
    bal = await getBalance(branchId, variant.variantId);
    expect(bal.physicalQty).toBe(3);
    expect(bal.allocatedQty).toBe(3);
    expect((await AllocationGrantModel.findById(pending.grantId).lean())!.consumedQty).toBe(3);
    // تعارض محلول لا يُحل ثانية
    const resolveAgain = await request(app)
      .post(`/api/sync/conflicts/${unavailConflict!._id}/resolve`)
      .set(bearer(admin.token))
      .send({ resolution: 'cancel', note: 'محاولة ثانية' });
    expectError(resolveAgain, 409, 'CONFLICT_ALREADY_RESOLVED');

    // انحراف ساعة > 5 دقائق: يُعدَّل الوقت لوقت الخادم ويُسجَّل timestampAdjusted
    const oldTime = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const skewedOp = opId('skew');
    const skewed = expectOk(
      await request(app)
        .post('/api/sync/events')
        .set(bearer(device.deviceToken))
        .send({
          events: [{ opId: skewedOp, seq: 8, type: 'heartbeat', occurredAt: oldTime, payload: {} }],
        }),
    );
    expect(skewed.acks[0].status).toBe('processed');
    const skewedLog = await SyncEventLogModel.findOne({ opId: skewedOp }).lean();
    expect(skewedLog!.timestampAdjusted).toBe(true);
    expect(new Date(skewedLog!.occurredAt as Date).getTime()).toBeGreaterThan(Date.now() - 60_000);

    // إغلاق الوردية: المتوقع 50000 + 33600 مبيعات نقدية − 11200 مرتجعات نقدية = 72400
    const closed = expectOk(
      await request(app)
        .post('/api/sync/events')
        .set(bearer(device.deviceToken))
        .send({
          events: [
            {
              opId: opId('shift-close'),
              seq: 9,
              type: 'shift.closed',
              occurredAt: new Date().toISOString(),
              payload: { shiftOpId: openOp, countedCashMinor: 70000, note: 'عجز 24 جنيه' },
            },
          ],
        }),
    );
    expect(closed.acks[0].status).toBe('processed');
    expect(closed.acks[0].result.expectedCashMinor).toBe(72400);
    expect(closed.acks[0].result.countedCashMinor).toBe(70000);
    expect(closed.acks[0].result.differenceMinor).toBe(-2400);
    const closedShift = await ShiftModel.findById(first.acks[0].serverId).lean();
    expect(closedShift!.status).toBe('closed');
    const shortJournal = await JournalEntryModel.findOne({ sourceType: 'shift_close', sourceId: first.acks[0].serverId }).lean();
    expect(shortJournal).toBeTruthy();
    expect(shortJournal!.totalDebitMinor).toBe(2400);
    expect(shortJournal!.totalCreditMinor).toBe(2400);
    expect(shortJournal!.lines.some((l: any) => l.accountCode === '5200' && l.debitMinor === 2400)).toBe(true);
    expect(shortJournal!.lines.some((l: any) => l.accountCode === '1000' && l.creditMinor === 2400)).toBe(true);

    // إغلاق الوردية مجدداً في حدث جديد بنفس shiftOpId بعد إغلاقها → تعارض
    const closeAgain = expectOk(
      await request(app)
        .post('/api/sync/events')
        .set(bearer(device.deviceToken))
        .send({
          events: [
            {
              opId: opId('shift-close-2'),
              seq: 10,
              type: 'shift.closed',
              occurredAt: new Date().toISOString(),
              payload: { shiftOpId: openOp, countedCashMinor: 70000 },
            },
          ],
        }),
    );
    // resolveShiftDoc يجد الوردية عبر shiftOpId رغم أنها مغلقة → SHIFT_ALREADY_CLOSED
    expect(closeAgain.acks[0].status).toBe('conflict');
    expect(closeAgain.acks[0].conflictCode).toBe(SYNC_CONFLICT.SHIFT_ALREADY_CLOSED);

    // نظرة عامة للإدارة + سجل الأحداث
    const overview = expectOk(await request(app).get('/api/sync/overview').set(bearer(admin.token)));
    expect(overview.devicesByStatus.active).toBeGreaterThanOrEqual(2);
    expect(overview.eventsByStatus.processed).toBeGreaterThanOrEqual(9);
    const events = expectOk(
      await request(app).get(`/api/sync/events?deviceId=${device.deviceId}`).set(bearer(admin.token)),
    );
    expect(events.total).toBeGreaterThanOrEqual(10);
    const unauthOverview = await request(app).get('/api/sync/overview');
    expectError(unauthOverview, 401);
  });

  it('العميل والنقاط وحركة النقد عبر المزامنة', async () => {
    const { CustomerModel } = await import('../src/modules/customers/models.js');
    const { ShiftModel } = await import('../src/modules/cash/models.js');
    const device = await registerAndEnrollDevice(app, admin.token, branchId, `POS-CU-${uniqueSuffix('D')}`.slice(0, 30), 'جهاز عملاء');
    const nowIso = new Date().toISOString();
    const openOp = opId('cust-open');
    const custOp = opId('cust');
    const result = expectOk(
      await request(app)
        .post('/api/sync/events')
        .set(bearer(device.deviceToken))
        .send({
          events: [
            {
              opId: openOp,
              seq: 1,
              type: 'shift.opened',
              occurredAt: nowIso,
              payload: { cashierUsername: 'admin', openingFloatMinor: 10000, localShiftId: 'L1' },
            },
            {
              opId: custOp,
              seq: 2,
              type: 'customer.created',
              occurredAt: nowIso,
              payload: { name: 'عميل نقطة بيع', phone: `010${Date.now().toString().slice(-8)}`, localId: 'local-c1' },
            },
            {
              opId: opId('cash-in'),
              seq: 3,
              type: 'cash.movement',
              occurredAt: nowIso,
              payload: { shiftOpId: openOp, direction: 'in', amountMinor: 5000, reason: 'إيداع نقدي' },
            },
          ],
        }),
    );
    expect(result.acks.map((a: any) => a.status)).toEqual(['processed', 'processed', 'processed']);
    const customerId = result.acks[1].result.customerId as string;
    expect(customerId).toBeTruthy();
    const customer = await CustomerModel.findById(customerId).lean();
    expect(customer!.name).toBe('عميل نقطة بيع');
    // استحقاق نقاط مرتبط بعملية إنشاء العميل
    const loyalty = expectOk(
      await request(app)
        .post('/api/sync/events')
        .set(bearer(device.deviceToken))
        .send({
          events: [
            {
              opId: opId('loyalty'),
              seq: 4,
              type: 'loyalty.accrual',
              occurredAt: new Date().toISOString(),
              payload: { customerOpId: custOp, points: 25, reason: 'نقاط ترويجية' },
            },
          ],
        }),
    );
    expect(loyalty.acks[0].status).toBe('processed');
    expect(loyalty.acks[0].result.balanceAfter).toBe(25);
    const shift = await ShiftModel.findById(result.acks[0].serverId).lean();
    expect(shift!.cashInMinor).toBe(5000);
    expect(shift!.openingFloatMinor).toBe(10000);
  });
});
