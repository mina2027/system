import type { DB } from '../db/database.js';
import type { CatalogVariantView } from '../../shared/types.js';
import { getConfig } from './bootstrap.js';

interface CatalogRow {
  product_id: string;
  product_name: string;
  variant_id: string;
  sku: string;
  barcode: string | null;
  color_name: string | null;
  size_name: string | null;
  retail_price_minor: number;
  tax_rate_bp: number | null;
  category_name: string | null;
  brand_name: string | null;
  status: string;
  image_file_id: string | null;
  available_qty: number;
}

const AVAILABLE_QTY_EXPR = `
  COALESCE((
    SELECT SUM(MAX(0, g.server_remaining_qty - COALESCE((
      SELECT SUM(sl.qty) FROM sale_lines sl
      JOIN sales s ON s.id = sl.sale_id
      LEFT JOIN outbox o ON o.op_id = s.op_id
      WHERE sl.grant_id = g.grant_id AND s.status != 'void'
        AND (o.op_id IS NULL OR o.status NOT IN ('done', 'cancelled'))
    ), 0)))
    FROM grants g
    WHERE g.variant_id = v.id AND g.verified = 1
      AND g.local_status IN ('acknowledged', 'active')
  ), 0)
`;

const BASE_SELECT = `
  SELECT v.product_id AS product_id, p.name AS product_name, v.id AS variant_id, v.sku AS sku,
         v.barcode AS barcode, v.color_name AS color_name, v.size_name AS size_name,
         v.retail_price_minor AS retail_price_minor, p.tax_rate_bp AS tax_rate_bp,
         c.name AS category_name, b.name AS brand_name, p.status AS status,
         p.image_file_id AS image_file_id, ${AVAILABLE_QTY_EXPR} AS available_qty
  FROM variants v
  JOIN products p ON p.id = v.product_id
  LEFT JOIN categories c ON c.id = p.category_id
  LEFT JOIN brands b ON b.id = p.brand_id
`;

function mapRow(row: CatalogRow, defaultTaxRateBp: number): CatalogVariantView {
  return {
    productId: row.product_id,
    productName: row.product_name,
    variantId: row.variant_id,
    sku: row.sku,
    barcode: row.barcode,
    colorName: row.color_name,
    sizeName: row.size_name,
    retailPriceMinor: row.retail_price_minor,
    taxRateBp: typeof row.tax_rate_bp === 'number' ? row.tax_rate_bp : defaultTaxRateBp,
    availableQty: Number(row.available_qty) || 0,
    categoryName: row.category_name,
    brandName: row.brand_name,
    status: row.status,
    imageFileId: row.image_file_id,
  };
}

export interface SearchCatalogOptions {
  onlyAvailable?: boolean;
  limit?: number;
}

/** بحث الكتالوج المحلي (اسم، كود، SKU، باركود، لون، مقاس) */
export function searchCatalog(db: DB, queryInput: string, options: SearchCatalogOptions = {}): CatalogVariantView[] {
  const query = String(queryInput ?? '').trim();
  const limit = Math.max(1, Math.min(200, options.limit ?? 60));
  const clauses: string[] = [`p.status = 'active'`];
  const params: unknown[] = [];
  if (query) {
    const like = `%${query.replace(/[%_]/g, (m) => `\\${m}`)}%`;
    clauses.push(
      `(p.name LIKE ? ESCAPE '\\' OR p.code LIKE ? ESCAPE '\\' OR v.sku LIKE ? ESCAPE '\\'
        OR COALESCE(v.barcode, '') LIKE ? ESCAPE '\\' OR COALESCE(v.color_name, '') LIKE ? ESCAPE '\\'
        OR COALESCE(v.size_name, '') LIKE ? ESCAPE '\\')`,
    );
    params.push(like, like, like, like, like, like);
  }
  if (options.onlyAvailable) {
    clauses.push(`(${AVAILABLE_QTY_EXPR}) > 0`);
  }
  params.push(limit);
  const rows = db
    .prepare(
      `${BASE_SELECT} WHERE ${clauses.join(' AND ')}
       ORDER BY available_qty DESC, p.name ASC, v.sku ASC LIMIT ?`,
    )
    .all(...params) as CatalogRow[];
  const defaultTax = getConfig(db).vatRateBp;
  return rows.map((row) => mapRow(row, defaultTax));
}

export function findVariantByBarcode(db: DB, barcodeInput: string): CatalogVariantView | null {
  const code = String(barcodeInput ?? '').trim();
  if (!code) return null;
  const row = db
    .prepare(
      `${BASE_SELECT} WHERE v.barcode = ? OR v.sku = ? COLLATE NOCASE
       ORDER BY CASE WHEN v.barcode = ? THEN 0 ELSE 1 END LIMIT 1`,
    )
    .get(code, code, code) as CatalogRow | undefined;
  return row ? mapRow(row, getConfig(db).vatRateBp) : null;
}

export function getVariantView(db: DB, variantId: string): CatalogVariantView | null {
  const row = db.prepare(`${BASE_SELECT} WHERE v.id = ?`).get(variantId) as CatalogRow | undefined;
  return row ? mapRow(row, getConfig(db).vatRateBp) : null;
}

export function getCatalogCounts(db: DB): { products: number; variants: number } {
  const products = (db.prepare('SELECT COUNT(*) AS c FROM products').get() as { c: number }).c;
  const variants = (db.prepare('SELECT COUNT(*) AS c FROM variants').get() as { c: number }).c;
  return { products: Number(products) || 0, variants: Number(variants) || 0 };
}
