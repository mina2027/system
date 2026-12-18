import { splitInclusiveTax } from '@erp/domain';
import type { SaleDetail } from '../../../shared/types';

export interface CartLineMathInput {
  unitPriceMinor: number;
  qty: number;
  discountMinor: number;
  taxRateBp: number;
}

export interface LineMathResult {
  netMinor: number;
  taxMinor: number;
  totalMinor: number;
}

/** نفس معادلة الخادم لحساب بند فاتورة (شامل أو غير شامل الضريبة) */
export function computeLineMath(line: CartLineMathInput, pricesIncludeTax: boolean): LineMathResult {
  const gross = line.unitPriceMinor * line.qty;
  const discount = Math.max(0, Math.min(line.discountMinor, gross));
  const effective = gross - discount;
  if (pricesIncludeTax) {
    const split = splitInclusiveTax(effective, line.taxRateBp);
    return { netMinor: split.netMinor, taxMinor: split.taxMinor, totalMinor: effective };
  }
  const taxMinor = Math.round((effective * line.taxRateBp) / 10000);
  return { netMinor: effective, taxMinor, totalMinor: effective + taxMinor };
}

export interface CartTotals {
  grossMinor: number;
  discountMinor: number;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
}

export function computeCartTotals(lines: CartLineMathInput[], pricesIncludeTax: boolean): CartTotals {
  let grossMinor = 0;
  let discountMinor = 0;
  let subtotalMinor = 0;
  let taxMinor = 0;
  let totalMinor = 0;
  for (const line of lines) {
    const math = computeLineMath(line, pricesIncludeTax);
    grossMinor += line.unitPriceMinor * line.qty;
    discountMinor += line.discountMinor;
    subtotalMinor += math.netMinor;
    taxMinor += math.taxMinor;
    totalMinor += math.totalMinor;
  }
  return { grossMinor, discountMinor, subtotalMinor, taxMinor, totalMinor };
}

/** الحد الأقصى للخصم على بند وفق نسبة الحد المسموح (بالنقاط الأساسية) */
export function maxLineDiscountMinor(unitPriceMinor: number, qty: number, maxDiscountBp: number): number {
  const gross = unitPriceMinor * qty;
  return Math.floor((gross * maxDiscountBp) / 10000);
}

export interface RefundEstimate {
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
}

/**
 * تقدير قيمة الاسترداد لمرتجع جزئي/كلي — مطابق لمعادلة الخادم في إنشاء المرتجع.
 * selected: خريطة saleLineId → الكمية المرتجعة.
 */
export function estimateReturnRefund(sale: SaleDetail, selected: Map<string, number>): RefundEstimate {
  let subtotalMinor = 0;
  let taxMinor = 0;
  let totalMinor = 0;
  for (const line of sale.lines) {
    const qty = selected.get(line.id) ?? 0;
    if (qty <= 0) continue;
    const remainingQty = line.qty - line.returnedQty;
    if (qty > remainingQty) continue;
    const remainingTotal = Math.max(0, line.totalMinor - line.returnedTotalMinor);
    const remainingNet = Math.max(0, line.netMinor - line.returnedNetMinor);
    const remainingTax = Math.max(0, line.taxMinor - line.returnedTaxMinor);
    let refundTotal: number;
    let refundNet: number;
    let refundTax: number;
    if (qty === remainingQty) {
      refundTotal = remainingTotal;
      refundNet = remainingNet;
      refundTax = remainingTax;
    } else {
      refundTotal = Math.min(remainingTotal, Math.round((line.totalMinor * qty) / line.qty));
      refundNet =
        line.totalMinor > 0 ? Math.min(remainingNet, Math.round((refundTotal * line.netMinor) / line.totalMinor)) : 0;
      refundTax = Math.max(0, Math.min(remainingTax, refundTotal - refundNet));
      refundNet = refundTotal - refundTax;
    }
    subtotalMinor += refundNet;
    taxMinor += refundTax;
    totalMinor += refundTotal;
  }
  return { subtotalMinor, taxMinor, totalMinor };
}
