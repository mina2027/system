import type { DB } from '../db/database.js';
import type { DailyReport, HourlySalesPoint, TopProductRow } from '../../shared/types.js';
import { endOfLocalDay, localDateString, startOfLocalDay } from './util.js';

function rangeIso(from?: string, to?: string): { fromIso: string; toIso: string; fromDate: string; toDate: string } {
  const today = localDateString();
  const fromDate = from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : today;
  const toDate = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : today;
  return {
    fromIso: startOfLocalDay(fromDate).toISOString(),
    toIso: endOfLocalDay(toDate).toISOString(),
    fromDate,
    toDate,
  };
}

export function dailyReport(db: DB, from?: string, to?: string): DailyReport {
  const range = rangeIso(from, to);
  const sales = db
    .prepare(
      `SELECT COUNT(*) AS invoice_count,
              COALESCE(SUM(total_minor), 0) AS gross_sales,
              COALESCE(SUM(discount_minor), 0) AS discount,
              COALESCE(SUM(subtotal_minor), 0) AS net_sales,
              COALESCE(SUM(tax_minor), 0) AS tax,
              COALESCE(SUM(cash_net_minor), 0) AS cash_sales,
              COALESCE(SUM(card_net_minor), 0) AS card_sales,
              COALESCE(SUM(other_net_minor), 0) AS other_sales,
              COALESCE(SUM(receivable_minor), 0) AS credit_sales
       FROM sales WHERE status != 'void' AND occurred_at >= ? AND occurred_at <= ?`,
    )
    .get(range.fromIso, range.toIso) as {
    invoice_count: number;
    gross_sales: number;
    discount: number;
    net_sales: number;
    tax: number;
    cash_sales: number;
    card_sales: number;
    other_sales: number;
    credit_sales: number;
  };
  const returns = db
    .prepare(
      `SELECT COUNT(*) AS return_count,
              COALESCE(SUM(total_minor), 0) AS total_refunds,
              COALESCE(SUM(CASE WHEN refund_method = 'cash' THEN total_minor ELSE 0 END), 0) AS cash_refunds
       FROM returns WHERE status NOT IN ('rejected', 'cancelled') AND occurred_at >= ? AND occurred_at <= ?`,
    )
    .get(range.fromIso, range.toIso) as { return_count: number; total_refunds: number; cash_refunds: number };
  return {
    from: range.fromDate,
    to: range.toDate,
    invoiceCount: Number(sales.invoice_count) || 0,
    returnCount: Number(returns.return_count) || 0,
    grossSalesMinor: Number(sales.gross_sales) || 0,
    discountMinor: Number(sales.discount) || 0,
    netSalesMinor: Number(sales.net_sales) || 0,
    taxMinor: Number(sales.tax) || 0,
    cashSalesMinor: Number(sales.cash_sales) || 0,
    cardSalesMinor: Number(sales.card_sales) || 0,
    otherSalesMinor: Number(sales.other_sales) || 0,
    creditSalesMinor: Number(sales.credit_sales) || 0,
    cashRefundsMinor: Number(returns.cash_refunds) || 0,
    totalRefundsMinor: Number(returns.total_refunds) || 0,
  };
}

export function hourlySales(db: DB, from?: string, to?: string): HourlySalesPoint[] {
  const range = rangeIso(from, to);
  const rows = db
    .prepare(
      `SELECT strftime('%H', occurred_at, 'localtime') AS hour,
              COALESCE(SUM(total_minor), 0) AS total_minor,
              COUNT(*) AS invoices
       FROM sales WHERE status != 'void' AND occurred_at >= ? AND occurred_at <= ?
       GROUP BY hour ORDER BY hour ASC`,
    )
    .all(range.fromIso, range.toIso) as Array<{ hour: string; total_minor: number; invoices: number }>;
  return rows.map((row) => ({
    hour: String(row.hour ?? '00').padStart(2, '0'),
    totalMinor: Number(row.total_minor) || 0,
    invoices: Number(row.invoices) || 0,
  }));
}

export function topProducts(db: DB, from?: string, to?: string, limit = 10): TopProductRow[] {
  const range = rangeIso(from, to);
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = db
    .prepare(
      `SELECT sl.variant_id AS variant_id, sl.sku AS sku, sl.product_name AS product_name,
              sl.color_name AS color_name, sl.size_name AS size_name,
              COALESCE(SUM(sl.qty - sl.returned_qty), 0) AS qty,
              COALESCE(SUM(sl.total_minor - sl.returned_total_minor), 0) AS total_minor
       FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
       WHERE s.status != 'void' AND s.occurred_at >= ? AND s.occurred_at <= ?
       GROUP BY sl.variant_id, sl.sku, sl.product_name, sl.color_name, sl.size_name
       HAVING COALESCE(SUM(sl.qty - sl.returned_qty), 0) > 0
       ORDER BY qty DESC, total_minor DESC LIMIT ?`,
    )
    .all(range.fromIso, range.toIso, safeLimit) as Array<{
    variant_id: string;
    sku: string;
    product_name: string;
    color_name: string | null;
    size_name: string | null;
    qty: number;
    total_minor: number;
  }>;
  return rows.map((row) => ({
    variantId: row.variant_id,
    sku: row.sku,
    productName: row.product_name,
    colorName: row.color_name,
    sizeName: row.size_name,
    qty: Number(row.qty) || 0,
    totalMinor: Number(row.total_minor) || 0,
  }));
}
