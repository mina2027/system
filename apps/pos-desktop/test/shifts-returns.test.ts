import { describe, expect, it } from 'vitest';
import { splitInclusiveTax } from '@erp/domain';
import { listCashiers, loginCashier, logoutCashier, requireSession } from '../src/main/core/auth.js';
import { checkout, getSaleDetail } from '../src/main/core/checkout.js';
import {
  addCashMovement,
  closeShift,
  expectedCashForShift,
  getOpenShift,
  listCashMovements,
  listShiftHistory,
  openShift,
} from '../src/main/core/shifts.js';
import { createReturn, getReturn, listReturns } from '../src/main/core/returns.js';
import { VARIANT_SHIRT } from './helpers.js';
import { expectPosError, getOutboxRows, parseOutboxPayload, setupPos } from './utils.js';

const SECOND_CUSTOMER = 'cust-2';

describe('نقطة البيع — الورديات والنقدية', () => {
  it('يفتح وردية واحدة فقط ويتحقق من الجلسة والمبلغ', () => {
    const { db } = setupPos({ openShift: false, login: false });
    const actor = { id: 'cashier-1', username: 'ahmed', fullName: 'أحمد الكاشير' };

    expect(listCashiers(db).map((c) => c.username).sort()).toEqual(['ahmed', 'mona']);
    expect(getOpenShift(db)).toBeNull();

    // تسجيل الدخول: رمز خاطئ / مستخدم غير موجود / صيغة غير صالحة
    expectPosError(() => loginCashier(db, 'ahmed', '9999'), 'INVALID_CREDENTIALS');
    expectPosError(() => loginCashier(db, 'ghost', '1234'), 'INVALID_CREDENTIALS');
    expectPosError(() => loginCashier(db, 'ahmed', '12'), 'INVALID_CREDENTIALS');
    expectPosError(() => requireSession(db), 'NOT_AUTHENTICATED');

    const session = loginCashier(db, 'AHMED', '1234');
    expect(session.cashier.fullName).toBe('أحمد الكاشير');

    expectPosError(() => openShift(db, actor, { openingFloatMinor: -1 }), 'INVALID_AMOUNT');
    expectPosError(() => openShift(db, actor, { openingFloatMinor: 10.5 }), 'INVALID_AMOUNT');

    const shift = openShift(db, actor, { openingFloatMinor: 25000, registerName: '  كاشير رئيسي  ' });
    expect(shift).toMatchObject({
      status: 'open',
      registerName: 'كاشير رئيسي',
      openingFloatMinor: 25000,
      expectedCashNowMinor: 25000,
      invoiceCount: 0,
    });
    // Outbox: shift.opened بمعرّف opId نفسه
    const rows = getOutboxRows(db);
    expect(rows.map((r) => r.type)).toEqual(['shift.opened']);
    expect(rows[0]!.op_id).toBe(shift.openOpId);
    expect(parseOutboxPayload(rows[0]!)).toMatchObject({
      localShiftId: shift.id,
      openingFloatMinor: 25000,
      registerName: 'كاشير رئيسي',
      cashierUsername: 'ahmed',
    });

    // وردية ثانية مرفوضة
    expectPosError(() => openShift(db, actor, { openingFloatMinor: 0 }), 'SHIFT_ALREADY_OPEN');

    logoutCashier(db);
    expectPosError(() => requireSession(db), 'NOT_AUTHENTICATED');
  });

  it('يحسب النقدية المتوقعة مع المبيعات النقدية والحركات والمرتجعات ثم يغلق الوردية', () => {
    const { db, shiftId } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 10 }],
      openingFloatMinor: 10000,
    });

    // بيع نقدي: 2 × 23000 = 46000، العميل دفع 50000 والباقي 4000 → صافي النقد 46000
    checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 50000 }],
    });
    // بيع بالبطاقة لا يؤثر على النقدية
    checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
      payments: [{ method: 'card', amountMinor: 23000 }],
    });

    let shift = getOpenShift(db)!;
    expect(shift.expectedCashNowMinor).toBe(10000 + 46000);
    expect(shift.totalSalesMinor).toBe(69000);
    expect(shift.cashSalesMinor).toBe(46000);
    expect(shift.cardSalesMinor).toBe(23000);
    expect(shift.invoiceCount).toBe(2);

    // حركات نقدية
    expectPosError(
      () => addCashMovement(db, { direction: 'in', amountMinor: 0, reason: 'إيداع' }),
      'INVALID_AMOUNT',
    );
    expectPosError(
      () => addCashMovement(db, { direction: 'in', amountMinor: 5000, reason: ' ' }),
      'REASON_REQUIRED',
    );
    expectPosError(
      () => addCashMovement(db, { direction: 'sideways' as 'in', amountMinor: 5000, reason: 'سبب' }),
      'INVALID_DIRECTION',
    );

    const cashIn = addCashMovement(db, { direction: 'in', amountMinor: 5000, reason: 'إيداع عهدة' });
    const cashOut = addCashMovement(db, { direction: 'out', amountMinor: 3000, reason: 'مصروف توصيل' });
    expect(cashIn.syncStatus).toBe('pending');
    expect(getOutboxRows(db).filter((r) => r.type === 'cash.movement')).toHaveLength(2);

    shift = getOpenShift(db)!;
    expect(shift.cashInMinor).toBe(5000);
    expect(shift.cashOutMinor).toBe(3000);
    expect(shift.expectedCashNowMinor).toBe(10000 + 46000 + 5000 - 3000);

    const movements = listCashMovements(db, shiftId);
    expect(movements).toHaveLength(2);
    expect(movements.map((m) => m.reason).sort()).toEqual(['إيداع عهدة', 'مصروف توصيل']);

    // مرتجع نقدي لفاتورة البطاقة (23000) يُنقص النقدية المتوقعة
    const cardSale = db
      .prepare(`SELECT id FROM sales WHERE card_net_minor = 23000`)
      .get() as { id: string };
    const cardLine = getSaleDetail(db, cardSale.id).lines[0]!;
    const refund = createReturn(db, {
      saleId: cardSale.id,
      lines: [{ saleLineId: cardLine.id, qty: 1 }],
      reason: 'عيب في الخياطة',
      refundMethod: 'cash',
    });
    expect(refund.totalMinor).toBe(23000);
    expect(getOpenShift(db)!.cashRefundsMinor).toBe(23000);
    expect(expectedCashForShift(db, shiftId)).toBe(10000 + 46000 + 5000 - 3000 - 23000);

    // إغلاق بمبلغ معدود يختلف عن المتوقع
    const expectedBeforeClose = expectedCashForShift(db, shiftId);
    expectPosError(() => closeShift(db, { countedCashMinor: -5 }), 'INVALID_AMOUNT');
    const closed = closeShift(db, {
      countedCashMinor: expectedBeforeClose - 1500,
      note: 'فرق عجز بسيط',
    });
    expect(closed).toMatchObject({
      status: 'closed',
      countedCashMinor: expectedBeforeClose - 1500,
      expectedCashMinor: expectedBeforeClose,
      differenceMinor: -1500,
      note: 'فرق عجز بسيط',
    });
    expect(closed.closedAt).toBeTruthy();

    // لا وردية مفتوحة بعد الإغلاق
    expect(getOpenShift(db)).toBeNull();
    expectPosError(() => closeShift(db, { countedCashMinor: 0 }), 'SHIFT_NOT_OPEN');
    expectPosError(
      () => addCashMovement(db, { direction: 'in', amountMinor: 1000, reason: 'متأخر' }),
      'SHIFT_NOT_OPEN',
    );

    // حدث shift.closed في الصادر
    const lastRow = getOutboxRows(db).at(-1)!;
    expect(lastRow.type).toBe('shift.closed');
    const payload = parseOutboxPayload(lastRow);
    expect(payload.shiftOpId).toBe(closed.openOpId);
    expect(payload.countedCashMinor).toBe(expectedBeforeClose - 1500);
    expect(payload.note).toBe('فرق عجز بسيط');

    // السجل يعرض الوردية المغلقة
    const history = listShiftHistory(db);
    expect(history).toHaveLength(1);
    expect(history[0]!.id).toBe(shiftId);
    expect(history[0]!.status).toBe('closed');
    expect(history[0]!.expectedCashNowMinor).toBe(expectedBeforeClose);
  });
});

describe('نقطة البيع — المرتجعات المحلية', () => {
  it('ينشئ مرتجعاً جزئياً بحساب الاسترداد ثم يمنع تجاوز الكمية المتبقية', () => {
    const { db } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 10 }],
      openingFloatMinor: 10000,
    });
    const sale = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 3 }],
      payments: [{ method: 'cash', amountMinor: 69000 }],
    });
    const detail = getSaleDetail(db, sale.saleId);
    const line = detail.lines[0]!;

    // تحقق من المدخلات
    expectPosError(
      () =>
        createReturn(db, {
          saleId: sale.saleId,
          lines: [{ saleLineId: line.id, qty: 1 }],
          reason: 'لا',
          refundMethod: 'cash',
        }),
      'REASON_REQUIRED',
    );
    expectPosError(
      () =>
        createReturn(db, {
          saleId: sale.saleId,
          lines: [{ saleLineId: line.id, qty: 1 }],
          reason: 'مقاس غير مناسب',
          refundMethod: 'wallet' as 'cash',
        }),
      'INVALID_REFUND_METHOD',
    );
    expectPosError(
      () =>
        createReturn(db, {
          saleId: sale.saleId,
          lines: [],
          reason: 'مقاس غير مناسب',
          refundMethod: 'cash',
        }),
      'EMPTY_RETURN',
    );
    expectPosError(
      () =>
        createReturn(db, {
          saleId: 'sale-missing',
          lines: [{ saleLineId: line.id, qty: 1 }],
          reason: 'مقاس غير مناسب',
          refundMethod: 'cash',
        }),
      'INVOICE_NOT_FOUND',
    );
    expectPosError(
      () =>
        createReturn(db, {
          saleId: sale.saleId,
          lines: [{ saleLineId: 'line-missing', qty: 1 }],
          reason: 'مقاس غير مناسب',
          refundMethod: 'cash',
        }),
      'SALE_LINE_NOT_FOUND',
    );

    // مرتجع 1 من 3: الثلث بالضبط
    const first = createReturn(db, {
      saleId: sale.saleId,
      lines: [{ saleLineId: line.id, qty: 1 }],
      reason: 'مقاس غير مناسب',
      refundMethod: 'cash',
      note: 'حالة جيدة',
    });
    expect(first).toMatchObject({
      localReturnNo: 'RET-POS-000001',
      status: 'pending_inspection',
      syncStatus: 'pending',
      refundMethod: 'cash',
      totalMinor: 23000,
      localInvoiceNo: sale.localInvoiceNo,
    });
    expect(first.lines).toEqual([
      { productName: 'قميص قطني', sku: 'SKU-SHIRT-M', qty: 1, totalMinor: 23000 },
    ]);
    const split = splitInclusiveTax(23000, 1400);
    const row = db.prepare('SELECT subtotal_minor, tax_minor, total_minor, shift_id, shift_op_id FROM returns WHERE id = ?').get(first.id) as {
      subtotal_minor: number;
      tax_minor: number;
      total_minor: number;
      shift_id: string;
      shift_op_id: string;
    };
    expect(row).toMatchObject({ subtotal_minor: split.netMinor, tax_minor: split.taxMinor, total_minor: 23000 });
    expect(row.shift_id).toBeTruthy();
    expect(row.shift_op_id).toBeTruthy();

    let updatedSale = getSaleDetail(db, sale.saleId);
    expect(updatedSale.status).toBe('partially_returned');
    expect(updatedSale.lines[0]!.returnedQty).toBe(1);
    expect(updatedSale.lines[0]!.returnedTotalMinor).toBe(23000);

    // الحدث في الصادر
    const event = getOutboxRows(db).filter((r) => r.type === 'return.created').at(-1)!;
    expect(parseOutboxPayload(event)).toMatchObject({
      invoiceOpId: sale.opId,
      localInvoiceNo: sale.localInvoiceNo,
      reason: 'مقاس غير مناسب',
      refundMethod: 'cash',
      lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
    });

    // تجاوز المتبقي (2) مرفوض ولا يغيّر الحالة
    const err = expectPosError(
      () =>
        createReturn(db, {
          saleId: sale.saleId,
          lines: [{ saleLineId: line.id, qty: 3 }],
          reason: 'محاولة تجاوز',
          refundMethod: 'cash',
        }),
      'RETURN_EXCEEDS_SOLD',
    );
    expect(err.details).toMatchObject({ requestedQty: 3, remainingQty: 2 });

    // مرتجع كامل للمتبقي
    const rest = createReturn(db, {
      saleId: sale.saleId,
      lines: [{ saleLineId: line.id, qty: 2 }],
      reason: 'إرجاع باقي الكمية',
      refundMethod: 'card',
    });
    expect(rest.totalMinor).toBe(46000);
    expect(rest.localReturnNo).toBe('RET-POS-000002');
    updatedSale = getSaleDetail(db, sale.saleId);
    expect(updatedSale.status).toBe('fully_returned');
    expect(updatedSale.lines[0]!.returnedQty).toBe(3);
    expect(updatedSale.lines[0]!.returnedTotalMinor).toBe(69000);

    // الفاتورة المرتجعة بالكامل لا تقبل مرتجعاً جديداً
    expectPosError(
      () =>
        createReturn(db, {
          saleId: sale.saleId,
          lines: [{ saleLineId: line.id, qty: 1 }],
          reason: 'مرتجع إضافي',
          refundMethod: 'cash',
        }),
      'INVOICE_NOT_RETURNABLE',
    );

    // القوائم والاستعلام
    const list = listReturns(db, { saleId: sale.saleId });
    expect(list.map((r) => r.localReturnNo)).toEqual(['RET-POS-000002', 'RET-POS-000001']);
    expect(getReturn(db, first.id).reason).toBe('مقاس غير مناسب');
    expectPosError(() => getReturn(db, 'missing'), 'RETURN_NOT_FOUND');

    // النقدية المتوقعة: 10000 + 69000 - 23000 (المرتجع النقدي فقط)
    expect(getOpenShift(db)!.expectedCashNowMinor).toBe(10000 + 69000 - 23000);
    expect(getOpenShift(db)!.cashRefundsMinor).toBe(23000);
  });

  it('يحافظ على اتساق الضريبة والصافي في المرتجعات الجزئية ذات الخصم', () => {
    const { db } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 10 }],
    });
    // 3 قطع بخصم 1000: 69000 - 1000 = 68000
    const sale = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 3, discountMinor: 1000 }],
      payments: [{ method: 'cash', amountMinor: 68000 }],
    });
    const line = getSaleDetail(db, sale.saleId).lines[0]!;
    const netTotal = line.netMinor;
    const taxTotal = line.taxMinor;
    const total = line.totalMinor;

    const first = createReturn(db, {
      saleId: sale.saleId,
      lines: [{ saleLineId: line.id, qty: 1 }],
      reason: 'استبدال جزئي',
      refundMethod: 'cash',
    });
    const afterFirst = db.prepare('SELECT * FROM returns WHERE id = ?').get(first.id) as {
      subtotal_minor: number;
      tax_minor: number;
      total_minor: number;
    };
    // 68000 / 3 = 22666.67 → 22667
    expect(afterFirst.total_minor).toBe(Math.round((total * 1) / 3));
    expect(afterFirst.subtotal_minor + afterFirst.tax_minor).toBe(afterFirst.total_minor);
    expect(afterFirst.subtotal_minor).toBeGreaterThanOrEqual(0);
    expect(afterFirst.tax_minor).toBeGreaterThanOrEqual(0);

    // إرجاع المتبقي (2) يعيد بالضبط ما تبقى من صافي وضريبة وإجمالي
    const second = createReturn(db, {
      saleId: sale.saleId,
      lines: [{ saleLineId: line.id, qty: 2 }],
      reason: 'إرجاع المتبقي',
      refundMethod: 'cash',
    });
    const afterSecond = db.prepare('SELECT * FROM returns WHERE id = ?').get(second.id) as {
      subtotal_minor: number;
      tax_minor: number;
      total_minor: number;
    };
    expect(afterFirst.total_minor + afterSecond.total_minor).toBe(total);
    expect(afterFirst.subtotal_minor + afterSecond.subtotal_minor).toBe(netTotal);
    expect(afterFirst.tax_minor + afterSecond.tax_minor).toBe(taxTotal);
    expect(afterSecond.subtotal_minor + afterSecond.tax_minor).toBe(afterSecond.total_minor);
    // لا انحراف تقريب: المتبقي في الفاتورة صفر
    const detail = getSaleDetail(db, sale.saleId);
    expect(detail.lines[0]!.returnedTotalMinor).toBe(total);
    expect(detail.lines[0]!.returnedNetMinor).toBe(netTotal);
    expect(detail.lines[0]!.returnedTaxMinor).toBe(taxTotal);
  });

  it('يتطلب عميلاً للاسترداد كرصيد ويمنع الإرجاع عند غياب وردية أو جلسة', () => {
    const { db } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 10 }],
    });
    // فاتورة نقدية بلا عميل
    const cashSale = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
      payments: [{ method: 'cash', amountMinor: 23000 }],
    });
    const cashLine = getSaleDetail(db, cashSale.saleId).lines[0]!;
    expectPosError(
      () =>
        createReturn(db, {
          saleId: cashSale.saleId,
          lines: [{ saleLineId: cashLine.id, qty: 1 }],
          reason: 'إرجاع كرصيد',
          refundMethod: 'credit',
        }),
      'CREDIT_REQUIRES_CUSTOMER',
    );

    // فاتورة آجلة على عميل: الاسترداد كرصيد مسموح
    const creditSale = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 10000 }],
      customerId: SECOND_CUSTOMER,
    });
    const creditLine = getSaleDetail(db, creditSale.saleId).lines[0]!;
    const creditReturn = createReturn(db, {
      saleId: creditSale.saleId,
      lines: [{ saleLineId: creditLine.id, qty: 1 }],
      reason: 'خصم كرصيد للعميل',
      refundMethod: 'credit',
    });
    expect(creditReturn.refundMethod).toBe('credit');
    expect(creditReturn.totalMinor).toBe(23000);
    // الاسترداد كرصيد لا يؤثر على النقدية المتوقعة
    expect(getOpenShift(db)!.cashRefundsMinor).toBe(0);
    // رصيد العميل لا يتغير محلياً قبل إقرار الخادم
    const customer = db.prepare('SELECT balance_minor FROM customers WHERE id = ?').get(SECOND_CUSTOMER) as {
      balance_minor: number;
    };
    expect(customer.balance_minor).toBe(0);

    // بعد إغلاق الوردية يُمنع الإرجاع
    const floatExpected = getOpenShift(db)!.expectedCashNowMinor!;
    closeShift(db, { countedCashMinor: floatExpected });
    expectPosError(
      () =>
        createReturn(db, {
          saleId: cashSale.saleId,
          lines: [{ saleLineId: cashLine.id, qty: 1 }],
          reason: 'بعد الإغلاق',
          refundMethod: 'cash',
        }),
      'SHIFT_NOT_OPEN',
    );

    logoutCashier(db);
    expectPosError(
      () =>
        createReturn(db, {
          saleId: cashSale.saleId,
          lines: [{ saleLineId: cashLine.id, qty: 1 }],
          reason: 'بعد الخروج',
          refundMethod: 'cash',
        }),
      'NOT_AUTHENTICATED',
    );
  });
});
