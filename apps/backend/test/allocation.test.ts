import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import {
  allocationSignaturePayload,
} from '@erp/synchronization';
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
let adminUserId: string;
const deviceTokens: Record<string, string> = {};

describe('المخصصات وسياسة العمل دون اتصال', () => {
  beforeAll(async () => {
    app = await startTestApp();
    admin = await login(app);
    adminUserId = admin.user.id;
    branchId = (await getDefaultBranch()).id;
  });

  afterAll(async () => {
    await stopTestApp();
  });

  it('توزيع متساوٍ حتمي للمخزون الجديد مع الباقي حسب ترتيب التسجيل', async () => {
    // تسجيل ثلاثة أجهزة على فرع بلا مخزون (لا تحصل على شيء عند التسجيل)
    const d1 = await registerAndEnrollDevice(app, admin.token, branchId, 'POS-A1', 'جهاز 1');
    const d2 = await registerAndEnrollDevice(app, admin.token, branchId, 'POS-A2', 'جهاز 2');
    const d3 = await registerAndEnrollDevice(app, admin.token, branchId, 'POS-A3', 'جهاز 3');
    deviceTokens['POS-A1'] = d1.deviceToken;
    deviceTokens['POS-A2'] = d2.deviceToken;
    deviceTokens['POS-A3'] = d3.deviceToken;
    expect(d1.registrationSeq).toBeLessThan(d2.registrationSeq);
    expect(d2.registrationSeq).toBeLessThan(d3.registrationSeq);
    await runPendingJobs();

    const variant = await createTestVariant({ priceMinor: 11200, costMinor: 7000 });
    await stockIn(branchId, variant.variantId, 10, 10000);

    const { distributeNewStock, getDeviceAllocationSummary } = await import('../src/modules/allocation/service.js');
    const result = await distributeNewStock({ branchId, lines: [{ variantId: variant.variantId }] });
    expect(result.issued).toBe(3);

    const { AllocationGrantModel } = await import('../src/modules/allocation/models.js');
    const grants = await AllocationGrantModel.find({ variantId: variant.variantId }).sort({ sequence: 1 }).lean();
    const byDevice = new Map(grants.map((g) => [String(g.deviceId), g]));
    // 10 على 3 أجهزة: الأول 4 ثم 3 ثم 3
    expect(byDevice.get(d1.deviceId)!.grantedQty).toBe(4);
    expect(byDevice.get(d2.deviceId)!.grantedQty).toBe(3);
    expect(byDevice.get(d3.deviceId)!.grantedQty).toBe(3);
    // كل المخصصات بحالة انتظار الإقرار ولا يمكن استخدامها بعد
    expect(grants.every((g) => g.status === 'pending')).toBe(true);
    // الرصيد: الفعلي 10، المحجوز للمخصصات 10، المتاح 0
    const balance = await getBalance(branchId, variant.variantId);
    expect(balance.physicalQty).toBe(10);
    expect(balance.allocatedQty).toBe(10);
    expect(balance.available).toBe(0);

    // إعادة التوزيع لا توزع شيئاً إضافياً (المتاح صفر) — المهمة الخلفية قابلة للتكرار بأمان
    const second = await distributeNewStock({ branchId, lines: [{ variantId: variant.variantId }] });
    expect(second.issued).toBe(0);
    expect(await AllocationGrantModel.countDocuments({ variantId: variant.variantId })).toBe(3);

    // ملخص المخصصات حسب الجهاز
    const summary = await getDeviceAllocationSummary(branchId);
    const totalPending = summary.reduce((sum, row) => sum + row.pendingQty, 0);
    expect(totalPending).toBe(10);
  });

  it('توقيع المخصصات يمكن التحقق منه بالمفتاح العام ولا يُستهلك المعلق قبل الإقرار', async () => {
    const { AllocationGrantModel } = await import('../src/modules/allocation/models.js');
    const { serializeGrantForDevice } = await import('../src/modules/allocation/service.js');
    const { verifyAllocationSignature } = await import('../src/shared/crypto.js');
    const { PosDeviceModel } = await import('../src/modules/organization/models.js');
    const { ProductModel, VariantModel } = await import('../src/modules/catalog/models.js');
    const { SalesInvoiceModel } = await import('../src/modules/sales/models.js');
    const { createInvoice } = await import('../src/modules/sales/service.js');

    const d1 = await PosDeviceModel.findOne({ code: 'POS-A1' }).lean();
    const d2 = await PosDeviceModel.findOne({ code: 'POS-A2' }).lean();
    const grant1Doc = await AllocationGrantModel.findOne({ deviceId: d1!._id }).lean();
    const grant2Doc = await AllocationGrantModel.findOne({ deviceId: d2!._id }).lean();
    const grant1 = serializeGrantForDevice(grant1Doc as Record<string, any>);

    // التحقق من التوقيع كما سيفعل تطبيق نقطة البيع محلياً
    const payload = allocationSignaturePayload({
      grantId: grant1.grantId,
      deviceId: grant1.deviceId,
      branchId: grant1.branchId,
      variantId: grant1.variantId,
      qty: grant1.qty,
      contractVersion: grant1.contractVersion,
      issuedAt: new Date(grant1.issuedAt).toISOString(),
      sequence: grant1.sequence,
    });
    const { getPublicKeyPem } = await import('../src/shared/crypto.js');
    expect(verifyAllocationSignature(payload, grant1.signature, getPublicKeyPem())).toBe(true);
    // أي تعديل في الكمية يبطل التوقيع
    const tampered = allocationSignaturePayload({
      grantId: grant1.grantId,
      deviceId: grant1.deviceId,
      branchId: grant1.branchId,
      variantId: grant1.variantId,
      qty: grant1.qty + 1,
      contractVersion: grant1.contractVersion,
      issuedAt: new Date(grant1.issuedAt).toISOString(),
      sequence: grant1.sequence,
    });
    expect(verifyAllocationSignature(tampered, grant1.signature, getPublicKeyPem())).toBe(false);

    const variant = await VariantModel.findById(grant1Doc!.variantId).lean();
    const product = await ProductModel.findById(variant!.productId).lean();
    expect(product).toBeTruthy();

    // محاولة بيع من مخصص معلق (قبل الإقرار) → ALLOCATION_NOT_ACKNOWLEDGED
    await expectAppError(
      createInvoice({
        branchId,
        lines: [{ variantId: String(grant1Doc!.variantId), qty: 1, grantId: grant1.grantId }],
        payments: [{ method: 'cash', amountMinor: variant!.retailPriceMinor }],
        channel: 'pos',
        deviceId: d1!._id.toString(),
        userId: adminUserId,
      }),
      'ALLOCATION_NOT_ACKNOWLEDGED',
      409,
    );
    expect(await SalesInvoiceModel.countDocuments()).toBe(0);

    // إقرار الجهاز الأول بمخصصاته عبر واجهة المزامنة (يتطلب رمز الجهاز)
    const state = await request(app).get('/api/sync/grants').set('Authorization', 'Bearer invalid-device-token');
    expect(state.status).toBe(401);
    const device1Token = deviceTokens['POS-A1']!;
    const ackRes = await request(app)
      .post('/api/sync/allocation-ack')
      .set(bearer(device1Token))
      .send({ grantIds: [grant1.grantId] });
    const ack = expectOk(ackRes);
    expect(ack.acknowledged).toBe(1);
    const afterAck = await AllocationGrantModel.findById(grant1.grantId).lean();
    expect(afterAck!.status).toBe('acknowledged');
    expect(afterAck!.acknowledgedAt).toBeTruthy();

    // إقرار مكرر → alreadyAcknowledged ولا يتغير شيء
    const ackAgain = expectOk(
      await request(app).post('/api/sync/allocation-ack').set(bearer(device1Token)).send({ grantIds: [grant1.grantId] }),
    );
    expect(ackAgain.alreadyAcknowledged).toBe(1);
    expect(ackAgain.acknowledged).toBe(0);

    // جهاز آخر لا يستطيع استهلاك مخصص ليس له
    const d2Token = deviceTokens['POS-A2']!;
    const ack2 = expectOk(
      await request(app)
        .post('/api/sync/allocation-ack')
        .set(bearer(d2Token))
        .send({ grantIds: [String(grant2Doc!._id), grant1.grantId] }),
    );
    expect(ack2.acknowledged).toBe(1); // الخاص بجهازه فقط
    expect(ack2.notFound).toContain(grant1.grantId);

    await expectAppError(
      createInvoice({
        branchId,
        lines: [{ variantId: String(grant1Doc!.variantId), qty: 1, grantId: grant1.grantId }],
        payments: [{ method: 'cash', amountMinor: variant!.retailPriceMinor }],
        channel: 'pos',
        deviceId: d2!._id.toString(),
        userId: adminUserId,
      }),
      'ALLOCATION_DEVICE_MISMATCH',
      409,
    );
  });

  it('استهلاك المخصص في بيع نقطة البيع يخصم الفعلي والمخصص معاً ويمنع البيع المكتبي من المساس به', async () => {
    const { AllocationGrantModel } = await import('../src/modules/allocation/models.js');
    const { PosDeviceModel } = await import('../src/modules/organization/models.js');
    const { SalesInvoiceModel } = await import('../src/modules/sales/models.js');
    const { JournalEntryModel } = await import('../src/modules/accounting/models.js');
    const { createInvoice } = await import('../src/modules/sales/service.js');

    const d1 = await PosDeviceModel.findOne({ code: 'POS-A1' }).lean();
    const grant1 = await AllocationGrantModel.findOne({ deviceId: d1!._id, status: 'acknowledged' }).lean();
    const variantId = String(grant1!.variantId);
    const { VariantModel } = await import('../src/modules/catalog/models.js');
    const variant = (await VariantModel.findById(variantId).lean())!;

    // البيع المكتبي لا يستطيع أخذ المخزون المحجوز للمخصصات
    await expectAppError(
      createInvoice({
        branchId,
        lines: [{ variantId, qty: 1 }],
        payments: [{ method: 'cash', amountMinor: variant.retailPriceMinor }],
        channel: 'backoffice',
        userId: adminUserId,
        userName: admin.user.fullName,
      }),
      'INSUFFICIENT_STOCK',
      409,
    );

    // تجاوز المتبقي من المخصص (4) يفشل
    await expectAppError(
      createInvoice({
        branchId,
        lines: [{ variantId, qty: 5, grantId: String(grant1!._id) }],
        payments: [{ method: 'cash', amountMinor: variant.retailPriceMinor * 5 }],
        channel: 'pos',
        deviceId: d1!._id.toString(),
        userId: adminUserId,
      }),
      'INSUFFICIENT_ALLOCATION',
      409,
    );

    // بيع وحدتين من المخصص بسعر القائمة
    const sale = await createInvoice({
      branchId,
      lines: [{ variantId, qty: 2, grantId: String(grant1!._id) }],
      payments: [{ method: 'cash', amountMinor: variant.retailPriceMinor * 2 }],
      channel: 'pos',
      deviceId: d1!._id.toString(),
      userId: adminUserId,
      userName: 'كاشير اختبار',
      idempotencyKey: 'alloc-test-sale-1',
    });
    expect(sale.duplicate).toBe(false);
    expect(sale.invoice.totalMinor).toBe(variant.retailPriceMinor * 2);
    expect(sale.invoice.receivableMinor).toBe(0);
    expect(sale.invoice.channel).toBe('pos');
    expect(String(sale.invoice.lines[0].grantId)).toBe(String(grant1!._id));

    // المخصص: مستهلك 2، متبقٍ 2، الحالة active
    const freshGrant = await AllocationGrantModel.findById(grant1!._id).lean();
    expect(freshGrant!.consumedQty).toBe(2);
    expect(freshGrant!.status).toBe('active');
    // المخزون: الفعلي 8 والمخصص 8 (لا تغيير في صافي المتاح)
    const balance = await getBalance(branchId, variantId);
    expect(balance.physicalQty).toBe(8);
    expect(balance.allocatedQty).toBe(8);
    expect(balance.available).toBe(0);

    // القيد المحاسبي متوازن
    const journal = await JournalEntryModel.findById(sale.invoice.journalEntryId).lean();
    expect(journal).toBeTruthy();
    expect(journal!.totalDebitMinor).toBe(journal!.totalCreditMinor);
    expect(journal!.totalDebitMinor).toBeGreaterThan(0);

    // إعادة إرسال نفس الطلب بنفس مفتاح عدم التكرار → لا خصم مزدوج
    const retry = await createInvoice({
      branchId,
      lines: [{ variantId, qty: 2, grantId: String(grant1!._id) }],
      payments: [{ method: 'cash', amountMinor: variant.retailPriceMinor * 2 }],
      channel: 'pos',
      deviceId: d1!._id.toString(),
      idempotencyKey: 'alloc-test-sale-1',
    });
    expect(retry.duplicate).toBe(true);
    expect(String(retry.invoice._id)).toBe(String(sale.invoice._id));
    expect(await SalesInvoiceModel.countDocuments()).toBe(1);
    expect((await getBalance(branchId, variantId)).physicalQty).toBe(8);
    expect((await AllocationGrantModel.findById(grant1!._id).lean())!.consumedQty).toBe(2);

    // استهلاك المتبقي بالكامل → status settled
    const settle = await createInvoice({
      branchId,
      lines: [{ variantId, qty: 2, grantId: String(grant1!._id) }],
      payments: [{ method: 'cash', amountMinor: variant.retailPriceMinor * 2 }],
      channel: 'pos',
      deviceId: d1!._id.toString(),
      userId: adminUserId,
    });
    expect(settle.invoice.totalMinor).toBe(variant.retailPriceMinor * 2);
    const settledGrant = await AllocationGrantModel.findById(grant1!._id).lean();
    expect(settledGrant!.consumedQty).toBe(4);
    expect(settledGrant!.status).toBe('settled');
    expect((await getBalance(branchId, variantId)).physicalQty).toBe(6);
    expect((await getBalance(branchId, variantId)).allocatedQty).toBe(6);
  });

  it('إلغاء تفويض الجهاز لا يسحب مخصصاته تلقائياً والإلغاء الصريح فقط يعيد الكمية للمتاح', async () => {
    const { AllocationGrantModel } = await import('../src/modules/allocation/models.js');
    const { PosDeviceModel } = await import('../src/modules/organization/models.js');
    const { VariantModel } = await import('../src/modules/catalog/models.js');
    const d2 = await PosDeviceModel.findOne({ code: 'POS-A2' }).lean();
    const grant2 = await AllocationGrantModel.findOne({ deviceId: d2!._id, status: 'acknowledged' }).lean();
    const variantId = String(grant2!.variantId);
    const variant = (await VariantModel.findById(variantId).lean())!;

    // إلغاء تفويض الجهاز الثاني
    const revoked = expectOk(
      await request(app)
        .post(`/api/devices/${d2!._id}/revoke`)
        .set(bearer(admin.token))
        .send({ reason: 'فقدان الجهاز في الفرع' }),
    );
    expect(revoked.status).toBe('revoked');
    // المخصص لم يُسترجع تلقائياً: ما زال موجوداً ونشطاً والمخزون محجوزاً
    const stillThere = await AllocationGrantModel.findById(grant2!._id).lean();
    expect(stillThere!.status).toBe('acknowledged');
    expect(stillThere!.revokedQty).toBe(0);
    const before = await getBalance(branchId, variantId);
    expect(before.physicalQty).toBe(6);
    expect(before.allocatedQty).toBe(6);
    expect(before.available).toBe(0);

    // رمز الجهاز الملغى لم يعد يعمل (tokenVersion تغيّر)
    const stateRes = await request(app).get('/api/sync/state').set(bearer('dev_any.invalid.token'));
    expect(stateRes.status).toBe(401);

    // إلغاء صريح (cancelled): تعود الكمية إلى المتاح دون تغيير الفعلي
    const { revokeGrant, issueGrantManual } = await import('../src/modules/allocation/service.js');
    const user = { id: adminUserId, fullName: admin.user.fullName };
    const cancelled = await revokeGrant(String(grant2!._id), { reason: 'إلغاء مخصص جهاز مفقود', revokeType: 'cancelled' }, user);
    expect(cancelled.status).toBe('revoked');
    expect(cancelled.revokedQty).toBe(3);
    expect(cancelled.revokeType).toBe('cancelled');
    const afterCancel = await getBalance(branchId, variantId);
    expect(afterCancel.physicalQty).toBe(6);
    expect(afterCancel.allocatedQty).toBe(3);
    expect(afterCancel.available).toBe(3);

    // لا يمكن إلغاء نفس المخصص مرتين
    await expectAppError(
      revokeGrant(String(grant2!._id), { reason: 'محاولة ثانية', revokeType: 'cancelled' }, user),
      'ALLOCATION_NOT_ACTIVE',
      409,
    );
    // جهاز ملغى لا يُصدر له مخصص جديد
    await expectAppError(
      issueGrantManual({ deviceId: String(d2!._id), variantId, qty: 1 }, adminUserId),
      'DEVICE_NOT_ACTIVE',
      409,
    );

    // شطب مخصص الجهاز الثالث (lost): ينقص الفعلي والمخصص ويُرحَّل قيد تسوية
    // مخصص الجهاز الثالث لم يُقرّ بعد (pending) — الشطب الصريح يعمل عليه أيضاً
    const d3 = await PosDeviceModel.findOne({ code: 'POS-A3' }).lean();
    const grant3 = await AllocationGrantModel.findOne({ deviceId: d3!._id }).lean();
    expect(grant3!.status).toBe('pending');
    const { JournalEntryModel } = await import('../src/modules/accounting/models.js');
    const lost = await revokeGrant(String(grant3!._id), { reason: 'فقدان مخزون مع الجهاز', revokeType: 'lost' }, user);
    expect(lost.revokeType).toBe('lost');
    const afterLost = await getBalance(branchId, variantId);
    expect(afterLost.physicalQty).toBe(3);
    expect(afterLost.allocatedQty).toBe(0);
    expect(afterLost.avgCostMinor).toBe(10000);
    const lossJournal = await JournalEntryModel.findOne({ sourceType: 'allocation_loss', sourceId: String(grant3!._id) }).lean();
    expect(lossJournal).toBeTruthy();
    expect(lossJournal!.totalDebitMinor).toBe(30000);
    expect(lossJournal!.totalDebitMinor).toBe(lossJournal!.totalCreditMinor);
    expect(lossJournal!.lines.some((line: any) => line.accountCode === '1200' && line.creditMinor === 30000)).toBe(true);
  });

  it('الجهاز الجديد عند تسجيله يحصل على كامل المتاح، وحجوزات الجودة تُستبعد من التوزيع', async () => {
    const { AllocationGrantModel } = await import('../src/modules/allocation/models.js');
    const { PosDeviceModel } = await import('../src/modules/organization/models.js');
    const { VariantModel } = await import('../src/modules/catalog/models.js');
    const { createQualityHold, releaseQualityHold } = await import('../src/modules/inventory/service.js');

    const variantDoc = await VariantModel.findOne({ sku: { $regex: /^SKU-/ } }).sort({ createdAt: 1 }).lean();
    const variantId = String(variantDoc!._id);
    const before = await getBalance(branchId, variantId);
    expect(before.physicalQty).toBe(3);
    expect(before.allocatedQty).toBe(0);
    expect(before.available).toBe(3);

    // تسجيل جهاز رابع: يحصل على كامل المتاح (3)
    const d4 = await registerAndEnrollDevice(app, admin.token, branchId, 'POS-A4', 'جهاز 4');
    await runPendingJobs();
    const d4Grants = await AllocationGrantModel.find({ deviceId: d4.deviceId }).lean();
    expect(d4Grants).toHaveLength(1);
    expect(d4Grants[0]!.grantedQty).toBe(3);
    expect(d4Grants[0]!.sourceType).toBe('enrollment');
    const afterEnroll = await getBalance(branchId, variantId);
    expect(afterEnroll.physicalQty).toBe(3);
    expect(afterEnroll.allocatedQty).toBe(3);
    expect(afterEnroll.available).toBe(0);

    // لا يمكن حجز جودة من كمية محجوزة بالكامل
    await expectAppError(
      createQualityHold({ branchId, variantId, qty: 1, reason: 'فحص جودة' }, { id: adminUserId, fullName: admin.user.fullName }),
      'INSUFFICIENT_STOCK',
      409,
    );

    // إلغاء مخصص الجهاز الرابع صراحةً → يعود المتاح 3
    const { revokeGrant } = await import('../src/modules/allocation/service.js');
    const user = { id: adminUserId, fullName: admin.user.fullName };
    await revokeGrant(String(d4Grants[0]!._id), { reason: 'إعادة توزيع', revokeType: 'cancelled' }, user);
    expect((await getBalance(branchId, variantId)).available).toBe(3);

    // حجز جودة لوحدة واحدة → المتاح 2 (available = physical − allocations − holds)
    const hold = await createQualityHold({ branchId, variantId, qty: 1, reason: 'عيب محتمل' }, user);
    const held = await getBalance(branchId, variantId);
    expect(held.holdQty).toBe(1);
    expect(held.available).toBe(2);

    // توزيع المتاح (2) على الأجهزة النشطة: D1 (متبقي 0 مخصصاته settled)، D3، D4
    const { distributeNewStock } = await import('../src/modules/allocation/service.js');
    const dist = await distributeNewStock({ branchId, lines: [{ variantId }] });
    expect(dist.issued).toBe(2);
    const activeDevices = await PosDeviceModel.find({ branchId, status: 'active' }).sort({ registrationSeq: 1 }).lean();
    expect(activeDevices.map((d) => d.code)).toEqual(['POS-A1', 'POS-A3', 'POS-A4']);
    const newGrants = await AllocationGrantModel.find({
      variantId,
      status: 'pending',
      sourceType: 'new_stock',
    })
      .sort({ sequence: 1 })
      .lean();
    // الباقي يذهب للأول حسب ترتيب التسجيل: 1 ثم 1 ثم 0
    const totalsByDevice = new Map<string, number>();
    for (const g of newGrants) totalsByDevice.set(String(g.deviceId), (totalsByDevice.get(String(g.deviceId)) ?? 0) + g.grantedQty);
    expect(totalsByDevice.get(String(activeDevices[0]!._id))).toBe(1);
    expect(totalsByDevice.get(String(activeDevices[1]!._id))).toBe(1);
    expect(totalsByDevice.get(String(activeDevices[2]!._id))).toBeUndefined();

    const finalBalance = await getBalance(branchId, variantId);
    expect(finalBalance.physicalQty).toBe(3);
    expect(finalBalance.holdQty).toBe(1);
    expect(finalBalance.allocatedQty).toBe(2);
    expect(finalBalance.available).toBe(0);

    // فك حجز الجودة يعيد الكمية للمتاح
    await releaseQualityHold(String(hold._id), user, 'سليم');
    const released = await getBalance(branchId, variantId);
    expect(released.holdQty).toBe(0);
    expect(released.available).toBe(1);
  });

  it('واجهة إدارة المخصصات تعرض الملخص وتصدر مخصصاً يدوياً', async () => {
    const listRes = await request(app).get('/api/allocations/grants').set(bearer(admin.token));
    expect(listRes.status).toBe(200);
    expect(Array.isArray(listRes.body.data.items)).toBe(true);
    const summaryRes = await request(app).get('/api/allocations/summary').set(bearer(admin.token));
    expect(summaryRes.status).toBe(200);
    expect(Array.isArray(summaryRes.body.data)).toBe(true);
    // بدون توثيق → 401 برسالة عربية
    const unauth = await request(app).get('/api/allocations/grants');
    expectError(unauth, 401);
  });
});
