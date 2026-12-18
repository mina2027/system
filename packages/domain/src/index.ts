/**
 * منطق نطاق نقي (بدون قاعدة بيانات) يُستخدم في الخادم ونقطة البيع والاختبارات.
 * كل المبالغ بالوحدة الصغرى للعملة. كل الكميات أعداد صحيحة.
 */

export type Minor = number;

export function assertInteger(value: number, name: string): void {
  if (!Number.isInteger(value)) {
    throw new Error(`القيمة ${name} يجب أن تكون عدداً صحيحاً`);
  }
}

export function assertMinor(value: number, name = 'amount'): void {
  assertInteger(value, name);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`المبلغ ${name} خارج النطاق الآمن`);
  }
}

export function sumMinor(values: number[]): number {
  return values.reduce((acc, v) => {
    assertMinor(v);
    return acc + v;
  }, 0);
}

export function multiplyQty(unitAmount: number, qty: number): number {
  assertMinor(unitAmount);
  assertInteger(qty, 'qty');
  if (qty < 0) throw new Error('الكمية يجب ألا تكون سالبة');
  return unitAmount * qty;
}

export function clampDiscount(amount: number, discount: number): number {
  assertMinor(amount);
  assertMinor(discount);
  if (discount < 0) throw new Error('الخصم يجب ألا يكون سالباً');
  return Math.min(discount, amount);
}

/** معدل الضريبة بنقاط الأساس: 14% = 1400 */
export function assertRateBp(rateBp: number): void {
  assertInteger(rateBp, 'rateBp');
  if (rateBp < 0 || rateBp > 10000) throw new Error('معدل الضريبة غير صالح');
}

/** يفصل مبلغاً شاملاً للضريبة إلى صافي + ضريبة */
export function splitInclusiveTax(totalMinor: number, rateBp: number): { netMinor: number; taxMinor: number } {
  assertMinor(totalMinor);
  assertRateBp(rateBp);
  if (totalMinor < 0) throw new Error('المبلغ يجب ألا يكون سالباً');
  const taxMinor = Math.round((totalMinor * rateBp) / (10000 + rateBp));
  return { netMinor: totalMinor - taxMinor, taxMinor };
}

/** يحسب الضريبة على مبلغ صافٍ (غير شامل) */
export function taxOnNet(netMinor: number, rateBp: number): number {
  assertMinor(netMinor);
  assertRateBp(rateBp);
  return Math.round((netMinor * rateBp) / 10000);
}

export function percentOfMinor(amountMinor: number, rateBp: number): number {
  assertMinor(amountMinor);
  assertRateBp(rateBp);
  return Math.round((amountMinor * rateBp) / 10000);
}

// ---------------------------------------------------------------------------
// توزيع المخزون على أجهزة نقاط البيع
// ---------------------------------------------------------------------------

export interface AllocationDevice {
  deviceId: string;
  /** ترتيب تسجيل الجهاز؛ يُستخدم للترتيب الحتمي عند وجود باقٍ */
  registrationSeq: number;
  eligible: boolean;
}

export interface AllocationShare {
  deviceId: string;
  qty: number;
}

/**
 * توزيع متساوٍ حتمي لكمية على الأجهزة المؤهلة.
 * الباقي يُوزع وحدة واحدة لكل جهاز حسب ترتيب التسجيل ثم المعرّف.
 * لا يُعيد أجهزة بحصة صفرية.
 */
export function distributeEqually(totalQty: number, devices: AllocationDevice[]): AllocationShare[] {
  assertInteger(totalQty, 'totalQty');
  if (totalQty < 0) throw new Error('الكمية الموزعة يجب ألا تكون سالبة');
  const eligible = devices
    .filter((d) => d.eligible)
    .slice()
    .sort((a, b) =>
      a.registrationSeq === b.registrationSeq
        ? a.deviceId.localeCompare(b.deviceId)
        : a.registrationSeq - b.registrationSeq,
    );
  if (eligible.length === 0 || totalQty === 0) return [];
  const base = Math.floor(totalQty / eligible.length);
  const remainder = totalQty % eligible.length;
  const shares: AllocationShare[] = [];
  eligible.forEach((device, index) => {
    const qty = base + (index < remainder ? 1 : 0);
    if (qty > 0) shares.push({ deviceId: device.deviceId, qty });
  });
  return shares;
}

export interface InventoryAvailabilityInput {
  physicalQty: number;
  allocatedQty: number;
  holdQty: number;
  otherReservedQty: number;
}

/** المتاح المركزي = الفعلي - مخصصات الأجهزة القائمة - الحجوزات الأخرى - حجز الجودة */
export function computeAvailableQty(input: InventoryAvailabilityInput): number {
  const { physicalQty, allocatedQty, holdQty, otherReservedQty } = input;
  assertInteger(physicalQty, 'physicalQty');
  assertInteger(allocatedQty, 'allocatedQty');
  assertInteger(holdQty, 'holdQty');
  assertInteger(otherReservedQty, 'otherReservedQty');
  return physicalQty - allocatedQty - holdQty - otherReservedQty;
}

export function canIssueAllocation(availableQty: number, requestedQty: number): boolean {
  assertInteger(availableQty, 'availableQty');
  assertInteger(requestedQty, 'requestedQty');
  return requestedQty > 0 && requestedQty <= availableQty;
}

export function remainingAllocation(grantedQty: number, consumedQty: number, returnedQty: number): number {
  assertInteger(grantedQty, 'grantedQty');
  assertInteger(consumedQty, 'consumedQty');
  assertInteger(returnedQty, 'returnedQty');
  return grantedQty - consumedQty - returnedQty;
}

/** التحقق من أن استهلاكاً جديداً لا يتجاوز المتبقي في المنحة */
export function validateAllocationConsumption(
  grantedQty: number,
  consumedQty: number,
  returnedQty: number,
  requestedQty: number,
): { ok: boolean; remaining: number } {
  const remaining = remainingAllocation(grantedQty, consumedQty, returnedQty);
  return { ok: requestedQty > 0 && requestedQty <= remaining, remaining };
}

// ---------------------------------------------------------------------------
// القيود المحاسبية
// ---------------------------------------------------------------------------

export interface JournalLineInput {
  accountId?: string;
  debit: number;
  credit: number;
}

export interface JournalValidationResult {
  valid: boolean;
  totalDebit: number;
  totalCredit: number;
  errors: string[];
}

/** قواعد القيد المزدوج: كل سطر مدين أو دائن (وليس كليهما)، والمجموعان متساويان. */
export function validateJournalLines(lines: JournalLineInput[]): JournalValidationResult {
  const errors: string[] = [];
  let totalDebit = 0;
  let totalCredit = 0;
  if (!Array.isArray(lines) || lines.length < 2) {
    errors.push('JOURNAL_MIN_LINES');
  }
  lines.forEach((line, index) => {
    const debit = Number(line.debit ?? 0);
    const credit = Number(line.credit ?? 0);
    if (!Number.isInteger(debit) || !Number.isInteger(credit)) {
      errors.push(`LINE_${index + 1}_NOT_INTEGER`);
      return;
    }
    if (debit < 0 || credit < 0) errors.push(`LINE_${index + 1}_NEGATIVE`);
    if ((debit > 0 && credit > 0) || (debit === 0 && credit === 0)) {
      errors.push(`LINE_${index + 1}_MUST_BE_ONE_SIDE`);
    }
    totalDebit += debit;
    totalCredit += credit;
  });
  if (totalDebit !== totalCredit) errors.push('UNBALANCED');
  if (totalDebit === 0) errors.push('ZERO_TOTAL');
  return { valid: errors.length === 0, totalDebit, totalCredit, errors };
}

export function isBalanced(lines: JournalLineInput[]): boolean {
  return validateJournalLines(lines).valid;
}

// ---------------------------------------------------------------------------
// المرتجعات
// ---------------------------------------------------------------------------

export interface SoldLineQty {
  lineId: string;
  qty: number;
}

export interface ReturnLineRequest {
  lineId: string;
  qty: number;
}

export interface ReturnValidationResult {
  valid: boolean;
  errors: string[];
  normalized: Array<{ lineId: string; qty: number }>;
}

/**
 * يمنع إرجاع كمية تتجاوز المباع، ويمنع تجاوز إجمالي المرتجعات السابقة،
 * ويجمع الأسطر المكررة في الطلب الواحد.
 */
export function validateReturnRequest(
  sold: SoldLineQty[],
  previouslyReturned: SoldLineQty[],
  requested: ReturnLineRequest[],
): ReturnValidationResult {
  const errors: string[] = [];
  const soldMap = new Map<string, number>();
  for (const line of sold) {
    if (!Number.isInteger(line.qty) || line.qty < 0) {
      errors.push('INVALID_SOLD_QTY');
      continue;
    }
    soldMap.set(line.lineId, (soldMap.get(line.lineId) ?? 0) + line.qty);
  }
  const returnedMap = new Map<string, number>();
  for (const line of previouslyReturned) {
    returnedMap.set(line.lineId, (returnedMap.get(line.lineId) ?? 0) + line.qty);
  }
  const requestMap = new Map<string, number>();
  for (const line of requested) {
    if (!Number.isInteger(line.qty) || line.qty <= 0) {
      errors.push('INVALID_RETURN_QTY');
      continue;
    }
    requestMap.set(line.lineId, (requestMap.get(line.lineId) ?? 0) + line.qty);
  }
  if (requestMap.size === 0) errors.push('EMPTY_RETURN');
  const normalized: Array<{ lineId: string; qty: number }> = [];
  for (const [lineId, qty] of requestMap) {
    const soldQty = soldMap.get(lineId);
    if (soldQty === undefined) {
      errors.push('LINE_NOT_IN_INVOICE');
      continue;
    }
    const already = returnedMap.get(lineId) ?? 0;
    if (already + qty > soldQty) {
      errors.push('RETURN_EXCEEDS_SOLD');
      continue;
    }
    normalized.push({ lineId, qty });
  }
  return { valid: errors.length === 0, errors, normalized };
}

// ---------------------------------------------------------------------------
// النقدية والوردية
// ---------------------------------------------------------------------------

export interface ShiftCashInput {
  openingFloatMinor: number;
  cashSalesMinor: number;
  cashRefundsMinor: number;
  cashInMinor: number;
  cashOutMinor: number;
}

export function expectedShiftCash(input: ShiftCashInput): number {
  const { openingFloatMinor, cashSalesMinor, cashRefundsMinor, cashInMinor, cashOutMinor } = input;
  [openingFloatMinor, cashSalesMinor, cashRefundsMinor, cashInMinor, cashOutMinor].forEach((v, i) =>
    assertMinor(v, `shiftCash[${i}]`),
  );
  return openingFloatMinor + cashSalesMinor - cashRefundsMinor + cashInMinor - cashOutMinor;
}

export function shiftDifference(expectedMinor: number, countedMinor: number): number {
  assertMinor(expectedMinor, 'expected');
  assertMinor(countedMinor, 'counted');
  return countedMinor - expectedMinor;
}

// ---------------------------------------------------------------------------
// التسعير
// ---------------------------------------------------------------------------

export function isPriceEffective(effectiveFrom: Date | string, at: Date | string = new Date()): boolean {
  const from = new Date(effectiveFrom).getTime();
  const when = new Date(at).getTime();
  if (Number.isNaN(from) || Number.isNaN(when)) return false;
  return from <= when;
}

export function assertPositivePrice(priceMinor: number): void {
  assertMinor(priceMinor, 'price');
  if (priceMinor <= 0) throw new Error('السعر يجب أن يكون أكبر من صفر');
}
