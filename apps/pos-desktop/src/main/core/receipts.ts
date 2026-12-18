import type { DB } from '../db/database.js';
import type { Receipt, ReceiptLine, ReceiptPayment } from '../../shared/types.js';
import { getConfig, getDeviceInfo } from './bootstrap.js';
import { notFound } from './errors.js';

interface SaleRow {
  id: string;
  local_invoice_no: string;
  invoice_no: string | null;
  occurred_at: string;
  status: string;
  sync_status: string;
  cashier_name: string | null;
  customer_name: string | null;
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  total_minor: number;
  paid_minor: number;
  change_minor: number;
  receivable_minor: number;
}

interface SaleLineRow {
  product_name: string;
  color_name: string | null;
  size_name: string | null;
  sku: string;
  qty: number;
  unit_price_minor: number;
  discount_minor: number;
  total_minor: number;
  net_minor: number;
  tax_minor: number;
}

export function buildReceipt(db: DB, saleId: string, copyLabel?: string): Receipt {
  const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId) as SaleRow | undefined;
  if (!sale) throw notFound('الفاتورة غير موجودة', 'SALE_NOT_FOUND');
  const lineRows = db
    .prepare('SELECT * FROM sale_lines WHERE sale_id = ? ORDER BY rowid ASC')
    .all(saleId) as SaleLineRow[];
  const paymentRows = db
    .prepare('SELECT method, amount_minor, reference FROM sale_payments WHERE sale_id = ? ORDER BY rowid ASC')
    .all(saleId) as Array<{ method: string; amount_minor: number; reference: string | null }>;
  const config = getConfig(db);
  const device = getDeviceInfo(db);
  const lines: ReceiptLine[] = lineRows.map((row) => ({
    productName: row.product_name,
    colorName: row.color_name,
    sizeName: row.size_name,
    sku: row.sku,
    qty: row.qty,
    unitPriceMinor: row.unit_price_minor,
    discountMinor: row.discount_minor,
    totalMinor: row.total_minor,
    netMinor: row.net_minor,
    taxMinor: row.tax_minor,
  }));
  const payments: ReceiptPayment[] = paymentRows.map((row) => ({
    method: row.method,
    amountMinor: row.amount_minor,
    reference: row.reference,
  }));
  return {
    localInvoiceNo: sale.local_invoice_no,
    invoiceNo: sale.invoice_no,
    occurredAt: sale.occurred_at,
    status: sale.status,
    syncStatus: sale.sync_status,
    cashierName: sale.cashier_name,
    customerName: sale.customer_name,
    deviceName: device?.name ?? null,
    branchName: device?.branchName ?? null,
    companyName: config.companyName,
    taxNumber: config.taxNumber ?? null,
    address: config.address ?? null,
    phone: config.phone ?? null,
    receiptFooter: config.receiptFooter,
    currency: config.currency,
    currencyFractionDigits: config.currencyFractionDigits,
    lines,
    subtotalMinor: sale.subtotal_minor,
    discountMinor: sale.discount_minor,
    taxMinor: sale.tax_minor,
    totalMinor: sale.total_minor,
    paidMinor: sale.paid_minor,
    changeMinor: sale.change_minor,
    receivableMinor: sale.receivable_minor,
    payments,
    copyLabel,
  };
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMinorForReceipt(minor: number, digits: number): string {
  const negative = minor < 0;
  const abs = Math.abs(minor);
  const factor = Math.pow(10, digits);
  const whole = Math.floor(abs / factor);
  const frac = abs % factor;
  const wholeStr = whole.toLocaleString('en-US');
  const fracStr = digits > 0 ? `.${String(frac).padStart(digits, '0')}` : '';
  return `${negative ? '-' : ''}${wholeStr}${fracStr}`;
}

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'نقداً',
  card: 'بطاقة',
  bank_transfer: 'تحويل بنكي',
  wallet: 'محفظة إلكترونية',
  credit: 'آجل',
};

/** توليد HTML عربي RTL لطباعة الإيصال (حجم 80مم) */
export function renderReceiptHtml(receipt: Receipt): string {
  const digits = receipt.currencyFractionDigits;
  const money = (value: number) => `${formatMinorForReceipt(value, digits)} ${receipt.currency}`;
  const linesHtml = receipt.lines
    .map(
      (line) => `
      <tr>
        <td class="item">
          ${escapeHtml(line.productName)}
          ${line.colorName || line.sizeName ? `<div class="sub">${escapeHtml([line.colorName, line.sizeName].filter(Boolean).join(' / '))}</div>` : ''}
          <div class="sub">${escapeHtml(line.sku)} × ${line.qty} @ ${formatMinorForReceipt(line.unitPriceMinor, digits)}</div>
          ${line.discountMinor > 0 ? `<div class="sub">خصم: ${formatMinorForReceipt(line.discountMinor, digits)}</div>` : ''}
        </td>
        <td class="amount">${formatMinorForReceipt(line.totalMinor, digits)}</td>
      </tr>`,
    )
    .join('');
  const paymentsHtml = receipt.payments
    .map(
      (payment) =>
        `<tr><td>${escapeHtml(PAYMENT_METHOD_LABELS[payment.method] ?? payment.method)}</td><td class="amount">${formatMinorForReceipt(payment.amountMinor, digits)}</td></tr>`,
    )
    .join('');
  const time = new Date(receipt.occurredAt).toLocaleString('ar-EG', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<title>إيصال ${escapeHtml(receipt.localInvoiceNo)}</title>
<style>
  @font-face { font-family: 'Cairo'; src: local('Cairo'), local('Segoe UI'), local('Tahoma'); }
  * { box-sizing: border-box; }
  body { font-family: 'Cairo', 'Segoe UI', Tahoma, sans-serif; direction: rtl; margin: 0; padding: 8px;
         width: 80mm; color: #111; font-size: 12px; }
  h1 { font-size: 16px; margin: 0 0 2px; text-align: center; }
  .center { text-align: center; }
  .muted { color: #444; font-size: 10px; }
  .sep { border-top: 1px dashed #333; margin: 6px 0; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 2px 0; vertical-align: top; }
  .item { padding-left: 6px; }
  .sub { font-size: 10px; color: #444; }
  .amount { text-align: left; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .totals td { font-size: 12px; padding: 1px 0; }
  .grand td { font-size: 15px; font-weight: 700; padding-top: 4px; }
  .copy { text-align: center; font-size: 10px; color: #444; margin-bottom: 4px; }
  .footer { text-align: center; margin-top: 8px; font-size: 11px; }
</style>
</head>
<body>
  ${receipt.copyLabel ? `<div class="copy">${escapeHtml(receipt.copyLabel)}</div>` : ''}
  <h1>${escapeHtml(receipt.companyName)}</h1>
  <div class="center muted">
    ${receipt.branchName ? `${escapeHtml(receipt.branchName)}<br/>` : ''}
    ${receipt.address ? `${escapeHtml(receipt.address)}<br/>` : ''}
    ${receipt.phone ? `هاتف: ${escapeHtml(receipt.phone)}<br/>` : ''}
    ${receipt.taxNumber ? `الرقم الضريبي: ${escapeHtml(receipt.taxNumber)}` : ''}
  </div>
  <div class="sep"></div>
  <table>
    <tr><td>رقم الإيصال: ${escapeHtml(receipt.localInvoiceNo)}</td><td class="amount">${escapeHtml(receipt.invoiceNo ?? '')}</td></tr>
    <tr><td>التاريخ: ${escapeHtml(time)}</td></tr>
    <tr><td>الكاشير: ${escapeHtml(receipt.cashierName ?? '-')}</td></tr>
    ${receipt.customerName ? `<tr><td>العميل: ${escapeHtml(receipt.customerName)}</td></tr>` : ''}
    ${!receipt.invoiceNo ? `<tr><td class="muted" colspan="2">إيصال محلي — بانتظار المزامنة مع الخادم</td></tr>` : ''}
  </table>
  <div class="sep"></div>
  <table>
    ${linesHtml}
  </table>
  <div class="sep"></div>
  <table class="totals">
    <tr><td>الإجمالي قبل الضريبة</td><td class="amount">${formatMinorForReceipt(receipt.subtotalMinor, digits)}</td></tr>
    ${receipt.discountMinor > 0 ? `<tr><td>الخصم</td><td class="amount">${formatMinorForReceipt(receipt.discountMinor, digits)}</td></tr>` : ''}
    <tr><td>الضريبة (ق.م.أ)</td><td class="amount">${formatMinorForReceipt(receipt.taxMinor, digits)}</td></tr>
    <tr class="grand"><td>الإجمالي</td><td class="amount">${money(receipt.totalMinor)}</td></tr>
  </table>
  <div class="sep"></div>
  <table class="totals">
    ${paymentsHtml}
    ${receipt.changeMinor > 0 ? `<tr><td>الباقي</td><td class="amount">${formatMinorForReceipt(receipt.changeMinor, digits)}</td></tr>` : ''}
    ${receipt.receivableMinor > 0 ? `<tr><td>آجل (مستحق على العميل)</td><td class="amount">${formatMinorForReceipt(receipt.receivableMinor, digits)}</td></tr>` : ''}
  </table>
  ${receipt.status === 'void' ? `<div class="sep"></div><div class="center"><strong>فاتورة ملغاة</strong></div>` : ''}
  <div class="footer">${escapeHtml(receipt.receiptFooter)}</div>
</body>
</html>`;
}
