import { describe, expect, it } from 'vitest';
import {
  canIssueAllocation,
  computeAvailableQty,
  distributeEqually,
  expectedShiftCash,
  remainingAllocation,
  splitInclusiveTax,
  validateAllocationConsumption,
  validateJournalLines,
  validateReturnRequest,
} from '../src/index.js';

describe('توزيع المخصصات', () => {
  it('يوزع بالتساوي ويوزع الباقي حسب ترتيب التسجيل', () => {
    const shares = distributeEqually(10, [
      { deviceId: 'b', registrationSeq: 2, eligible: true },
      { deviceId: 'a', registrationSeq: 1, eligible: true },
      { deviceId: 'c', registrationSeq: 3, eligible: true },
    ]);
    expect(shares).toEqual([
      { deviceId: 'a', qty: 4 },
      { deviceId: 'b', qty: 3 },
      { deviceId: 'c', qty: 3 },
    ]);
  });

  it('نتيجة التوزيع لا تعتمد على ترتيب الإدخال', () => {
    const devices = [
      { deviceId: 'z', registrationSeq: 3, eligible: true },
      { deviceId: 'x', registrationSeq: 1, eligible: true },
      { deviceId: 'y', registrationSeq: 2, eligible: true },
    ];
    const one = distributeEqually(7, devices);
    const two = distributeEqually(7, [...devices].reverse());
    expect(one).toEqual(two);
  });

  it('يستبعد الأجهزة غير المؤهلة ويحافظ على المجموع', () => {
    const shares = distributeEqually(9, [
      { deviceId: 'a', registrationSeq: 1, eligible: true },
      { deviceId: 'b', registrationSeq: 2, eligible: false },
      { deviceId: 'c', registrationSeq: 3, eligible: true },
    ]);
    expect(shares.reduce((s, x) => s + x.qty, 0)).toBe(9);
    expect(shares.some((s) => s.deviceId === 'b')).toBe(false);
  });

  it('يرفض الكميات السالبة', () => {
    expect(() => distributeEqually(-1, [{ deviceId: 'a', registrationSeq: 1, eligible: true }])).toThrow();
  });
});

describe('المتاح المركزي', () => {
  it('يطرح المخصصات والحجوزات', () => {
    expect(
      computeAvailableQty({ physicalQty: 100, allocatedQty: 40, holdQty: 5, otherReservedQty: 5 }),
    ).toBe(50);
  });
  it('يمنع تجاوز المتاح عند الإصدار', () => {
    expect(canIssueAllocation(10, 10)).toBe(true);
    expect(canIssueAllocation(10, 11)).toBe(false);
    expect(canIssueAllocation(-1, 1)).toBe(false);
  });
  it('يحسب المتبقي في المنحة ويمنع تجاوز الاستهلاك', () => {
    expect(remainingAllocation(10, 3, 2)).toBe(5);
    expect(validateAllocationConsumption(10, 3, 2, 5).ok).toBe(true);
    expect(validateAllocationConsumption(10, 3, 2, 6).ok).toBe(false);
  });
});

describe('القيود المحاسبية', () => {
  it('يقبل قيداً متوازناً', () => {
    const result = validateJournalLines([
      { debit: 11400, credit: 0 },
      { debit: 0, credit: 10000 },
      { debit: 0, credit: 1400 },
    ]);
    expect(result.valid).toBe(true);
    expect(result.totalDebit).toBe(11400);
    expect(result.totalCredit).toBe(11400);
  });
  it('يرفض قيداً غير متوازن', () => {
    const result = validateJournalLines([
      { debit: 100, credit: 0 },
      { debit: 0, credit: 90 },
    ]);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('UNBALANCED');
  });
  it('يرفض سطراً مديناً ودائناً معاً', () => {
    const result = validateJournalLines([
      { debit: 100, credit: 100 },
      { debit: 0, credit: 100 },
    ]);
    expect(result.valid).toBe(false);
  });
});

describe('الضريبة الشاملة', () => {
  it('فصل الضريبة يعيد مجموعاً مطابقاً', () => {
    for (const total of [1, 99, 100, 11400, 123457]) {
      const { netMinor, taxMinor } = splitInclusiveTax(total, 1400);
      expect(netMinor + taxMinor).toBe(total);
      expect(taxMinor).toBeGreaterThanOrEqual(0);
    }
    expect(splitInclusiveTax(11400, 1400)).toEqual({ netMinor: 10000, taxMinor: 1400 });
  });
});

describe('المرتجعات', () => {
  const sold = [
    { lineId: 'l1', qty: 2 },
    { lineId: 'l2', qty: 1 },
  ];
  it('يقبل إرجاعاً جزئياً صحيحاً', () => {
    const result = validateReturnRequest(sold, [{ lineId: 'l1', qty: 1 }], [{ lineId: 'l1', qty: 1 }]);
    expect(result.valid).toBe(true);
  });
  it('يرفض تجاوز الكمية المباعة', () => {
    const result = validateReturnRequest(sold, [], [{ lineId: 'l1', qty: 3 }]);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('RETURN_EXCEEDS_SOLD');
  });
  it('يجمع الأسطر المكررة قبل التحقق', () => {
    const result = validateReturnRequest(sold, [], [
      { lineId: 'l1', qty: 1 },
      { lineId: 'l1', qty: 1 },
    ]);
    expect(result.valid).toBe(true);
    expect(result.normalized).toEqual([{ lineId: 'l1', qty: 2 }]);
  });
  it('يرفض بنداً غير موجود في الفاتورة', () => {
    const result = validateReturnRequest(sold, [], [{ lineId: 'x', qty: 1 }]);
    expect(result.errors).toContain('LINE_NOT_IN_INVOICE');
  });
});

describe('نقدية الوردية', () => {
  it('يحسب المتوقع والفرق', () => {
    expect(
      expectedShiftCash({
        openingFloatMinor: 50000,
        cashSalesMinor: 120000,
        cashRefundsMinor: 10000,
        cashInMinor: 5000,
        cashOutMinor: 20000,
      }),
    ).toBe(145000);
  });
});
