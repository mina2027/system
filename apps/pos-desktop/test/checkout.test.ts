import { describe, expect, it } from 'vitest';
import { splitInclusiveTax } from '@erp/domain';
import { searchCatalog } from '../src/main/core/catalog.js';
import { checkout, getSaleDetail } from '../src/main/core/checkout.js';
import { getGrantAvailableForVariant, listGrants } from '../src/main/core/grants.js';
import { getOpenShift } from '../src/main/core/shifts.js';
import { getMetaInt } from '../src/main/db/migrations.js';
import { CUSTOMER_ID, VARIANT_SCARF, VARIANT_SHIRT } from './helpers.js';
import { expectPosError, getGrantRow, getOutboxRows, parseOutboxPayload, setupPos } from './utils.js';

const SECOND_CUSTOMER = 'cust-2';

describe('نقطة البيع — البيع المحلي والمخصصات', () => {
  it('يمنع البيع دون وردية مفتوحة ودون جلسة كاشير', () => {
    const fixture = setupPos({ grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }], openShift: false });
    expectPosError(
      () =>
        checkout(fixture.db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
          payments: [{ method: 'cash', amountMinor: 23000 }],
        }),
      'SHIFT_NOT_OPEN',
    );
    expect(getOutboxRows(fixture.db)).toHaveLength(0);

    // بعد فتح وردية، يبقى البيع مرفوضاً عند غياب الجلسة (جهاز جديد بلا تسجيل دخول)
    const noSession = setupPos({ grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }], login: false });
    expectPosError(
      () =>
        checkout(noSession.db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
          payments: [{ method: 'cash', amountMinor: 23000 }],
        }),
      'NOT_AUTHENTICATED',
    );
  });

  it('ينفذ بيعاً نقدياً من مخصص مُقرّ ويحسب الضريبة الشاملة والباقي ويحجز المخصص', () => {
    const { db, shiftId } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }],
      openingFloatMinor: 10000,
    });

    const result = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 50000 }],
      note: '  عميل مستعجل  ',
    });

    // 2 × 23000 = 46000 شامل الضريبة؛ الدفع 50000 والباقي 4000
    expect(result.localInvoiceNo).toBe('POS-000001');
    expect(result.totalMinor).toBe(46000);
    expect(result.paidMinor).toBe(46000);
    expect(result.changeMinor).toBe(4000);
    expect(result.receivableMinor).toBe(0);
    const split = splitInclusiveTax(46000, 1400);
    expect(result.subtotalMinor).toBe(split.netMinor);
    expect(result.taxMinor).toBe(split.taxMinor);
    expect(split.netMinor + split.taxMinor).toBe(46000);

    // الفاتورة وسطورها في قاعدة البيانات
    const detail = getSaleDetail(db, result.saleId);
    expect(detail.status).toBe('posted');
    expect(detail.syncStatus).toBe('pending');
    expect(detail.note).toBe('عميل مستعجل');
    expect(detail.lines).toHaveLength(1);
    expect(detail.lines[0]).toMatchObject({
      variantId: VARIANT_SHIRT,
      qty: 2,
      grantId: 'g1',
      unitPriceMinor: 23000,
      discountMinor: 0,
      totalMinor: 46000,
      returnedQty: 0,
    });
    expect(detail.lines[0]!.netMinor + detail.lines[0]!.taxMinor).toBe(46000);
    expect(detail.payments).toEqual([{ method: 'cash', amountMinor: 50000, reference: undefined }]);

    // النقدية الصافية للوردية: 46000 (وليس 50000)
    const saleRow = db.prepare('SELECT cash_net_minor, card_net_minor, other_net_minor, paid_minor FROM sales WHERE id = ?').get(result.saleId) as {
      cash_net_minor: number;
      card_net_minor: number;
      other_net_minor: number;
      paid_minor: number;
    };
    expect(saleRow).toEqual({ cash_net_minor: 46000, card_net_minor: 0, other_net_minor: 0, paid_minor: 46000 });

    // المخصص لم يُخصم من رصيد الخادم محلياً بعد، لكن الكمية المتاحة انخفضت بالحجز المعلّق
    const grantRow = getGrantRow(db, 'g1');
    expect(grantRow.server_remaining_qty).toBe(5);
    expect(getGrantAvailableForVariant(db, VARIANT_SHIRT)).toBe(3);

    // صندوق الصادر: shift.opened ثم sale.created بالتسلسل الصحيح
    const outbox = getOutboxRows(db);
    expect(outbox.map((row) => row.type)).toEqual(['shift.opened', 'sale.created']);
    expect(outbox.map((row) => row.seq)).toEqual([1, 2]);
    const saleEvent = outbox[1]!;
    expect(saleEvent.op_id).toBe(result.opId);
    expect(saleEvent.status).toBe('pending');
    const payload = parseOutboxPayload(saleEvent);
    expect(payload.localInvoiceNo).toBe('POS-000001');
    expect(payload.shiftOpId).toBe(outbox[0]!.op_id);
    expect(payload.lines).toEqual([
      { variantId: VARIANT_SHIRT, qty: 2, unitPriceMinor: 23000, discountMinor: 0, grantId: 'g1' },
    ]);
    expect(payload.payments).toEqual([{ method: 'cash', amountMinor: 50000, reference: undefined }]);

    // الوردية
    const shift = getOpenShift(db);
    expect(shift?.id).toBe(shiftId);
    expect(shift?.cashSalesMinor).toBe(46000);
    expect(shift?.totalSalesMinor).toBe(46000);
    expect(shift?.expectedCashNowMinor).toBe(10000 + 46000);
    expect(shift?.invoiceCount).toBe(1);
  });

  it('يرفض الدفع الزائد بغير النقد ويقبل النقد فقط للباقي', () => {
    const { db } = setupPos({ grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }] });

    const err = expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
          payments: [{ method: 'card', amountMinor: 30000 }],
        }),
      'OVERPAYMENT_NOT_ALLOWED',
    );
    expect(err.details).toBeUndefined();

    // فشل المعاملة يعيد كل شيء: لا فاتورة ولا استهلاك ولا تسلسل صادر
    expect(db.prepare('SELECT COUNT(*) AS c FROM sales').get()).toEqual({ c: 0 });
    expect(getGrantAvailableForVariant(db, VARIANT_SHIRT)).toBe(5);
    expect(getOutboxRows(db).map((r) => r.type)).toEqual(['shift.opened']);
    expect(getMetaInt(db, 'next_outbox_seq', 1)).toBe(2);

    // نقد + بطاقة تغطي الإجمالي بالضبط
    const ok = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
      payments: [
        { method: 'card', amountMinor: 13000 },
        { method: 'cash', amountMinor: 10000 },
      ],
    });
    expect(ok.totalMinor).toBe(23000);
    expect(ok.changeMinor).toBe(0);
    const row = db.prepare('SELECT cash_net_minor, card_net_minor FROM sales WHERE id = ?').get(ok.saleId) as {
      cash_net_minor: number;
      card_net_minor: number;
    };
    expect(row).toEqual({ cash_net_minor: 10000, card_net_minor: 13000 });

    // نقد 10000 + بطاقة 20000 على إجمالي 23000: الزائد على البطاقة يُرفض ولا يُحوَّل لباقٍ نقدي
    expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
          payments: [
            { method: 'cash', amountMinor: 10000 },
            { method: 'card', amountMinor: 20000 },
          ],
        }),
      'OVERPAYMENT_NOT_ALLOWED',
    );
    const cashOk = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
      payments: [{ method: 'cash', amountMinor: 30000 }],
    });
    expect(cashOk.changeMinor).toBe(7000);
    expect(cashOk.paidMinor).toBe(23000);
    const cashRow = db
      .prepare('SELECT cash_net_minor, card_net_minor, paid_minor, change_minor FROM sales WHERE id = ?')
      .get(cashOk.saleId) as {
      cash_net_minor: number;
      card_net_minor: number;
      paid_minor: number;
      change_minor: number;
    };
    expect(cashRow).toEqual({ cash_net_minor: 23000, card_net_minor: 0, paid_minor: 23000, change_minor: 7000 });
  });

  it('يطبق حد الخصم المسموح للكاشير (5%) ويرفض ما يتجاوزه', () => {
    const { db } = setupPos({ grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }] });

    // 5% من 23000 = 1150 بالضبط
    const err = expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1, discountMinor: 1151 }],
          payments: [{ method: 'cash', amountMinor: 22000 }],
        }),
      'DISCOUNT_LIMIT_EXCEEDED',
    );
    expect(err.details).toMatchObject({ maxDiscountBp: 500, variantId: VARIANT_SHIRT });

    // الحد بالضبط مسموح: 23000 - 1150 = 21850
    const ok = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 1, discountMinor: 1150 }],
      payments: [{ method: 'cash', amountMinor: 21850 }],
    });
    expect(ok.totalMinor).toBe(21850);
    expect(ok.discountMinor).toBe(1150);
    const split = splitInclusiveTax(21850, 1400);
    expect(ok.subtotalMinor).toBe(split.netMinor);
    expect(ok.taxMinor).toBe(split.taxMinor);

    // خصم أكبر من قيمة البند
    expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1, discountMinor: 99999 }],
          payments: [{ method: 'cash', amountMinor: 0 }],
        }),
      'DISCOUNT_EXCEEDS_AMOUNT',
    );
  });

  it('يرفض السعر المخالف ويرفض الكمية التي تتجاوز المخصصات المتاحة', () => {
    const { db } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 2 }],
    });

    expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1, unitPriceMinor: 20000 }],
          payments: [{ method: 'cash', amountMinor: 20000 }],
        }),
      'PRICE_CHANGE_REQUIRES_APPROVAL',
    );

    const err = expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 3 }],
          payments: [{ method: 'cash', amountMinor: 69000 }],
        }),
      'INSUFFICIENT_ALLOCATION',
    );
    expect(err.details).toMatchObject({ variantId: VARIANT_SHIRT, requested: 3, available: 2 });

    // المخصصات غير الموجودة للصنف الآخر
    expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SCARF, qty: 1 }],
          payments: [{ method: 'cash', amountMinor: 11500 }],
        }),
      'INSUFFICIENT_ALLOCATION',
    );

    // صنف غير موجود في الكتالوج المحلي
    expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: 'var-unknown', qty: 1 }],
          payments: [{ method: 'cash', amountMinor: 1000 }],
        }),
      'PRODUCT_UNAVAILABLE',
    );

    // سلة فارغة / كمية غير صالحة
    expectPosError(() => checkout(db, { lines: [], payments: [] }), 'EMPTY_CART');
    expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 0 }],
          payments: [{ method: 'cash', amountMinor: 0 }],
        }),
      'INVALID_QTY',
    );
  });

  it('لا يستخدم المخصصات المعلّقة (pending) ولا المخصصات ذات التوقيع غير الصالح', () => {
    // مخصص pending لم يُقرّه الجهاز بعد
    const pendingFixture = setupPos({
      grants: [{ grantId: 'g-pending', variantId: VARIANT_SHIRT, qty: 4, status: 'pending' }],
    });
    expectPosError(
      () =>
        checkout(pendingFixture.db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
          payments: [{ method: 'cash', amountMinor: 23000 }],
        }),
      'INSUFFICIENT_ALLOCATION',
    );
    const pendingView = listGrants(pendingFixture.db)[0]!;
    expect(pendingView).toMatchObject({ grantId: 'g-pending', usable: false, verified: true, localStatus: 'pending' });

    // توقيع غير صالح: يُستورد لكنه غير موثّق وغير قابل للاستخدام
    const badFixture = setupPos({
      grants: [{ grantId: 'g-bad', variantId: VARIANT_SHIRT, qty: 4, status: 'acknowledged' }],
      tamperSignature: true,
    });
    expectPosError(
      () =>
        checkout(badFixture.db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
          payments: [{ method: 'cash', amountMinor: 23000 }],
        }),
      'INSUFFICIENT_ALLOCATION',
    );
    const badView = listGrants(badFixture.db)[0]!;
    expect(badView).toMatchObject({ grantId: 'g-bad', usable: false, verified: false });
    expect(badView.serverStatus).toBe('acknowledged');
    expect(getGrantRow(badFixture.db, 'g-bad').verified).toBe(0);
  });

  it('يوزع الكمية على أكثر من مخصص بالأقدم أولاً مع تقسيم الخصم والضريبة لكل جزء', () => {
    const { db } = setupPos({
      grants: [
        { grantId: 'g-old', variantId: VARIANT_SHIRT, qty: 4, sequence: 1, issuedAt: '2026-01-01T08:00:00.000Z' },
        { grantId: 'g-new', variantId: VARIANT_SHIRT, qty: 4, sequence: 2, issuedAt: '2026-01-02T08:00:00.000Z' },
      ],
    });
    // استهلك 3 من المخصص القديم أولاً
    checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 3 }],
      payments: [{ method: 'cash', amountMinor: 69000 }],
    });
    expect(getGrantAvailableForVariant(db, VARIANT_SHIRT)).toBe(5);

    // شراء 3 مع خصم 900 على 69000 (أقل من 5% = 3450)
    const result = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 3, discountMinor: 900 }],
      payments: [{ method: 'cash', amountMinor: 68100 }],
    });
    const detail = getSaleDetail(db, result.saleId);
    // القديم متبقٍ 1 → جزء بكمية 1، والجديد 2
    expect(detail.lines).toHaveLength(2);
    expect(detail.lines.map((l) => [l.grantId, l.qty, l.discountMinor])).toEqual([
      ['g-old', 1, 300],
      ['g-new', 2, 600],
    ]);
    // كل جزء يحسب ضريبته بشكل مستقل بنفس معادلة الخادم
    for (const line of detail.lines) {
      const effective = 23000 * line.qty - line.discountMinor;
      const split = splitInclusiveTax(effective, 1400);
      expect(line.totalMinor).toBe(effective);
      expect(line.netMinor).toBe(split.netMinor);
      expect(line.taxMinor).toBe(split.taxMinor);
    }
    expect(result.totalMinor).toBe(68100);
    expect(result.subtotalMinor).toBe(detail.lines.reduce((sum, l) => sum + l.netMinor, 0));
    expect(result.taxMinor).toBe(detail.lines.reduce((sum, l) => sum + l.taxMinor, 0));

    const event = getOutboxRows(db).filter((row) => row.type === 'sale.created').at(-1)!;
    const payload = parseOutboxPayload(event);
    expect(payload.lines).toEqual([
      { variantId: VARIANT_SHIRT, qty: 1, unitPriceMinor: 23000, discountMinor: 300, grantId: 'g-old' },
      { variantId: VARIANT_SHIRT, qty: 2, unitPriceMinor: 23000, discountMinor: 600, grantId: 'g-new' },
    ]);

    // المتاح الآن: القديم 0 والجديد 2
    expect(getGrantAvailableForVariant(db, VARIANT_SHIRT)).toBe(2);
    expect(getGrantRow(db, 'g-old').server_remaining_qty).toBe(4);
    expect(getOutboxRows(db).filter((r) => r.type === 'sale.created')).toHaveLength(2);
  });

  it('يمنع الاستهلاك المزدوج عند تكرار نفس الصنف في سلة واحدة بشكل ذري', () => {
    const { db } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 2 }],
    });

    // بندان لنفس الصنف بمجموع 3 يتجاوزان المخصص (2)
    const err = expectPosError(
      () =>
        checkout(db, {
          lines: [
            { variantId: VARIANT_SHIRT, qty: 2 },
            { variantId: VARIANT_SHIRT, qty: 1 },
          ],
          payments: [{ method: 'cash', amountMinor: 69000 }],
        }),
      'INSUFFICIENT_ALLOCATION',
    );
    expect(err.details).toMatchObject({ requested: 1, available: 0 });
    expect(db.prepare('SELECT COUNT(*) AS c FROM sales').get()).toEqual({ c: 0 });
    expect(db.prepare('SELECT COUNT(*) AS c FROM sale_lines').get()).toEqual({ c: 0 });
    expect(getOutboxRows(db).filter((r) => r.type === 'sale.created')).toHaveLength(0);
    expect(getGrantAvailableForVariant(db, VARIANT_SHIRT)).toBe(2);

    // بندان بمجموع 2 مسموحان ويُسندان لنفس المخصص
    const ok = checkout(db, {
      lines: [
        { variantId: VARIANT_SHIRT, qty: 1 },
        { variantId: VARIANT_SHIRT, qty: 1 },
      ],
      payments: [{ method: 'cash', amountMinor: 46000 }],
    });
    const detail = getSaleDetail(db, ok.saleId);
    expect(detail.lines).toHaveLength(2);
    expect(detail.lines.every((l) => l.grantId === 'g1' && l.qty === 1)).toBe(true);
    expect(getGrantAvailableForVariant(db, VARIANT_SHIRT)).toBe(0);

    // أي بيع إضافي يُرفض رغم أن الخادم لم يخصم بعد (server_remaining_qty لا يزال 2)
    expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
          payments: [{ method: 'cash', amountMinor: 23000 }],
        }),
      'INSUFFICIENT_ALLOCATION',
    );
    expect(getGrantRow(db, 'g1').server_remaining_qty).toBe(2);
  });

  it('يدير البيع الآجل والحد الائتماني محلياً بما يشمل الآجل غير المزامن', () => {
    const { db } = setupPos({ grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 10 }] });

    // بلا دفعة وبلا عميل
    expectPosError(() => checkout(db, { lines: [{ variantId: VARIANT_SHIRT, qty: 1 }], payments: [] }), 'PAYMENT_REQUIRED');
    // دفعة جزئية بلا عميل
    expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
          payments: [{ method: 'cash', amountMinor: 10000 }],
        }),
      'CREDIT_REQUIRES_CUSTOMER',
    );
    // عميل بلا حد ائتماني
    expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
          payments: [],
          customerId: CUSTOMER_ID,
        }),
      'CREDIT_LIMIT_EXCEEDED',
    );
    // عميل غير موجود
    expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
          payments: [],
          customerId: 'cust-missing',
        }),
      'CUSTOMER_NOT_FOUND',
    );

    // ضبط الحد الائتماني للعميل الثاني على 150000 (1,500.00) لاختبار الحد بدقة
    db.prepare('UPDATE customers SET credit_limit_minor = 150000 WHERE id = ?').run(SECOND_CUSTOMER);
    const first = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 4 }],
      payments: [{ method: 'cash', amountMinor: 20000 }],
      customerId: SECOND_CUSTOMER,
    });
    // 4 × 23000 = 92000؛ مدفوع 20000؛ آجل 72000
    expect(first.receivableMinor).toBe(72000);
    expect(first.paidMinor).toBe(20000);
    expect(first.changeMinor).toBe(0);
    const detail = getSaleDetail(db, first.saleId);
    expect(detail.customerName).toBe('سارة أحمد');
    expect(detail.receivableMinor).toBe(72000);
    const payload = parseOutboxPayload(getOutboxRows(db).filter((r) => r.type === 'sale.created').at(-1)!);
    expect(payload.customerId).toBe(SECOND_CUSTOMER);
    expect(payload.customerOpId).toBeUndefined();

    // رصيد العميل لا يتغير محلياً قبل المزامنة
    const balanceBefore = db.prepare('SELECT balance_minor FROM customers WHERE id = ?').get(SECOND_CUSTOMER) as {
      balance_minor: number;
    };
    expect(balanceBefore.balance_minor).toBe(0);

    // الآجل المعلق غير المزامن (72000) يُخصم من المتاح: 150000 - 72000 = 78000
    const second = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
      payments: [],
      customerId: SECOND_CUSTOMER,
    });
    expect(second.receivableMinor).toBe(23000);

    // الآن الآجل المعلق 95000 والمتاح 55000؛ محاولة آجل 92000 (4 قطع) تُرفض
    const err = expectPosError(
      () =>
        checkout(db, {
          lines: [{ variantId: VARIANT_SHIRT, qty: 4 }],
          payments: [],
          customerId: SECOND_CUSTOMER,
        }),
      'CREDIT_LIMIT_EXCEEDED',
    );
    expect(err.details).toMatchObject({ requestedMinor: 92000, availableMinor: 55000 });

    // البيع النقدي الكامل لنفس العميل لا يتأثر بالحد الائتماني
    const cashSale = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
      payments: [{ method: 'card', amountMinor: 23000 }],
      customerId: SECOND_CUSTOMER,
    });
    expect(cashSale.receivableMinor).toBe(0);
    expect(cashSale.changeMinor).toBe(0);
  });

  it('يتحقق من الكتالوج المحلي: البحث بالباركود والكميات المتاحة والكتالوج', () => {
    const { db } = setupPos({ grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 3 }] });
    const all = searchCatalog(db, '', { limit: 50 });
    expect(all).toHaveLength(3);
    const shirt = all.find((v) => v.variantId === VARIANT_SHIRT)!;
    expect(shirt).toMatchObject({
      productName: 'قميص قطني',
      sku: 'SKU-SHIRT-M',
      taxRateBp: 1400,
      availableQty: 3,
      status: 'active',
    });
    const onlyAvailable = searchCatalog(db, '', { onlyAvailable: true, limit: 50 });
    expect(onlyAvailable.map((v) => v.variantId).sort()).toEqual([VARIANT_SHIRT]);
    const found = searchCatalog(db, 'وشاح', { limit: 50 });
    expect(found.map((v) => v.variantId)).toEqual([VARIANT_SCARF]);
    expect(found[0]!.availableQty).toBe(0);
  });
});
