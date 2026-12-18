/**
 * الأنواع المشتركة بين العملية الرئيسية وواجهة نقطة البيع.
 * كل المبالغ أعداد صحيحة بالوحدة الصغرى للعملة.
 */
import type { PaymentMethod } from '@erp/shared-types';
import type { SyncEventType } from '@erp/synchronization';

export type { PaymentMethod, SyncEventType };

export interface PosConfig {
  companyName: string;
  legalName?: string;
  taxNumber?: string;
  phone?: string;
  address?: string;
  currency: string;
  currencyFractionDigits: number;
  vatRateBp: number;
  pricesIncludeTax: boolean;
  numberingSystem: 'latn' | 'arab';
  timezone: string;
  receiptFooter: string;
  invoiceFooter?: string;
  maxCashierDiscountBp: number;
  loyaltyPointsPerCurrencyUnit: number;
  catalogVersion: number;
}

export const DEFAULT_CONFIG: PosConfig = {
  companyName: 'متجر الأزياء',
  currency: 'EGP',
  currencyFractionDigits: 2,
  vatRateBp: 1400,
  pricesIncludeTax: true,
  numberingSystem: 'latn',
  timezone: 'Africa/Cairo',
  receiptFooter: 'شكراً لتسوقكم معنا',
  maxCashierDiscountBp: 500,
  loyaltyPointsPerCurrencyUnit: 0,
  catalogVersion: 0,
};

export interface DeviceInfo {
  id: string;
  code: string;
  name: string;
  branchId: string;
  branchName: string;
  registrationSeq: number;
}

export interface EnrollmentStatus {
  enrolled: boolean;
  device?: DeviceInfo;
  baseUrl: string;
  configuredBaseUrl: string;
}

export interface EnrollmentInput {
  baseUrl: string;
  code: string;
  deviceName?: string;
}

export interface EnrollmentResult {
  device: DeviceInfo;
  publicKey: string;
  contractVersion: number;
  schemaVersion: number;
  serverTime: string;
  cashierCount: number;
}

export interface Cashier {
  id: string;
  username: string;
  fullName: string;
  roleCodes: string[];
  hasPin: boolean;
}

export interface CashierSession {
  cashier: Cashier;
  loggedInAt: string;
}

export interface CatalogVariantView {
  productId: string;
  productName: string;
  variantId: string;
  sku: string;
  barcode: string | null;
  colorName: string | null;
  sizeName: string | null;
  retailPriceMinor: number;
  taxRateBp: number;
  availableQty: number;
  categoryName: string | null;
  brandName: string | null;
  status: string;
  imageFileId: string | null;
}

export interface CustomerView {
  id: string;
  code: string | null;
  name: string;
  phone: string | null;
  creditLimitMinor: number;
  balanceMinor: number;
  loyaltyPoints: number;
  serverId: string | null;
  pendingSync: boolean;
}

export interface CheckoutLineInput {
  variantId: string;
  qty: number;
  unitPriceMinor?: number;
  discountMinor?: number;
}

export interface PaymentInput {
  method: PaymentMethod;
  amountMinor: number;
  reference?: string;
}

export interface CheckoutInput {
  lines: CheckoutLineInput[];
  payments: PaymentInput[];
  customerId?: string;
  note?: string;
}

export interface ReceiptLine {
  productName: string;
  colorName: string | null;
  sizeName: string | null;
  sku: string;
  qty: number;
  unitPriceMinor: number;
  discountMinor: number;
  totalMinor: number;
  netMinor: number;
  taxMinor: number;
}

export interface ReceiptPayment {
  method: string;
  amountMinor: number;
  reference?: string | null;
}

export interface Receipt {
  localInvoiceNo: string;
  invoiceNo: string | null;
  occurredAt: string;
  status: string;
  syncStatus: string;
  cashierName: string | null;
  customerName: string | null;
  deviceName: string | null;
  branchName: string | null;
  companyName: string;
  taxNumber: string | null;
  address: string | null;
  phone: string | null;
  receiptFooter: string;
  currency: string;
  currencyFractionDigits: number;
  lines: ReceiptLine[];
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  paidMinor: number;
  changeMinor: number;
  receivableMinor: number;
  payments: ReceiptPayment[];
  copyLabel?: string;
}

export interface CheckoutResult {
  saleId: string;
  opId: string;
  localInvoiceNo: string;
  totalMinor: number;
  subtotalMinor: number;
  taxMinor: number;
  discountMinor: number;
  paidMinor: number;
  changeMinor: number;
  receivableMinor: number;
  occurredAt: string;
  receipt: Receipt;
}

export interface SaleSummary {
  id: string;
  localInvoiceNo: string;
  invoiceNo: string | null;
  occurredAt: string;
  totalMinor: number;
  paidMinor: number;
  status: string;
  syncStatus: string;
  syncConflictCode: string | null;
  syncMessage: string | null;
  cashierName: string | null;
  customerName: string | null;
  itemCount: number;
  shiftId: string | null;
}

export interface SaleDetail extends SaleSummary {
  subtotalMinor: number;
  taxMinor: number;
  discountMinor: number;
  changeMinor: number;
  receivableMinor: number;
  note: string | null;
  deviceId: string | null;
  serverInvoiceId: string | null;
  lines: SaleLineView[];
  payments: ReceiptPayment[];
}

export interface SaleLineView {
  id: string;
  variantId: string;
  sku: string;
  productName: string;
  colorName: string | null;
  sizeName: string | null;
  qty: number;
  returnedQty: number;
  returnedNetMinor: number;
  returnedTaxMinor: number;
  returnedTotalMinor: number;
  unitPriceMinor: number;
  discountMinor: number;
  totalMinor: number;
  taxMinor: number;
  netMinor: number;
  grantId: string | null;
}

export interface ReturnLineInput {
  saleLineId: string;
  qty: number;
}

export interface ReturnInput {
  saleId: string;
  lines: ReturnLineInput[];
  reason: string;
  refundMethod: 'cash' | 'card' | 'bank_transfer' | 'credit';
  note?: string;
}

export interface ReturnView {
  id: string;
  localReturnNo: string;
  returnNo: string | null;
  saleId: string;
  localInvoiceNo: string | null;
  occurredAt: string;
  status: string;
  syncStatus: string;
  reason: string;
  refundMethod: string;
  totalMinor: number;
  syncMessage: string | null;
  lines: Array<{ productName: string; sku: string; qty: number; totalMinor: number }>;
}

export interface ShiftView {
  id: string;
  serverId: string | null;
  openOpId: string;
  cashierId: string;
  cashierName: string;
  registerName: string;
  openingFloatMinor: number;
  countedCashMinor: number | null;
  expectedCashMinor: number | null;
  differenceMinor: number | null;
  status: 'open' | 'closed';
  openedAt: string;
  closedAt: string | null;
  cashSalesMinor: number;
  cardSalesMinor: number;
  otherSalesMinor: number;
  totalSalesMinor: number;
  cashRefundsMinor: number;
  cashInMinor: number;
  cashOutMinor: number;
  invoiceCount: number;
  syncStatus: string;
  note: string | null;
  // الحقول المحسوبة للوردية المفتوحة
  expectedCashNowMinor?: number;
}

export interface CashMovementView {
  id: string;
  shiftId: string;
  direction: 'in' | 'out';
  amountMinor: number;
  reason: string;
  occurredAt: string;
  syncStatus: string;
  opId: string;
  syncMessage: string | null;
}

export interface OpeningShiftInput {
  openingFloatMinor: number;
  registerName?: string;
  notes?: string;
}

export interface ClosingShiftInput {
  countedCashMinor: number;
  note?: string;
}

export interface CashMovementInput {
  direction: 'in' | 'out';
  amountMinor: number;
  reason: string;
}

export interface GrantView {
  grantId: string;
  variantId: string;
  productName: string | null;
  sku: string | null;
  grantedQty: number;
  reservedLocalQty: number;
  remainingQty: number;
  serverStatus: string;
  localStatus: string;
  usable: boolean;
  verified: boolean;
  sourceType: string | null;
  issuedAt: string;
  sequence: number;
}

export interface ConflictView {
  id: string;
  opId: string;
  type: string;
  code: string;
  message: string;
  status: string;
  seq: number;
  createdAt: string;
  occurredAt: string | null;
  payload: Record<string, unknown> | null;
}

export interface OutboxEventView {
  opId: string;
  seq: number;
  type: string;
  status: string;
  attempts: number;
  lastError: string | null;
  conflictCode: string | null;
  createdAt: string;
  occurredAt: string;
}

export interface SyncStatusView {
  enrolled: boolean;
  online: boolean;
  running: boolean;
  baseUrl: string;
  deviceCode: string | null;
  deviceName: string | null;
  branchName: string | null;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  lastServerSeq: number;
  nextOutboxSeq: number;
  catalogVersion: number;
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
  usableGrantCount: number;
  pendingAckGrantCount: number;
  unverifiedGrantCount: number;
  lastPullAt: string | null;
}

export interface SyncRunResult {
  ok: boolean;
  pushed: number;
  processed: number;
  duplicates: number;
  conflicts: number;
  failed: number;
  pulledGrants: number;
  acknowledgedGrants: number;
  catalogUpdated: boolean;
  message?: string;
}

export interface DailyReport {
  from: string;
  to: string;
  invoiceCount: number;
  returnCount: number;
  grossSalesMinor: number;
  discountMinor: number;
  netSalesMinor: number;
  taxMinor: number;
  cashSalesMinor: number;
  cardSalesMinor: number;
  otherSalesMinor: number;
  creditSalesMinor: number;
  cashRefundsMinor: number;
  totalRefundsMinor: number;
}

export interface HourlySalesPoint {
  hour: string;
  totalMinor: number;
  invoices: number;
}

export interface TopProductRow {
  variantId: string;
  sku: string;
  productName: string;
  colorName: string | null;
  sizeName: string | null;
  qty: number;
  totalMinor: number;
}

export interface SyncRunSummary {
  lastRunAt: string | null;
  lastResult: SyncRunResult | null;
}

export interface AppInfo {
  appVersion: string;
  electronVersion: string | null;
  platform: string;
  databasePath: string;
  encrypted: boolean;
}

export interface PrinterInfoView {
  name: string;
  isDefault: boolean;
}

export interface BackupInfo {
  fileName: string;
  path: string;
  sizeBytes: number;
  createdAt: string;
}

export type PosMethod =
  | 'system.info'
  | 'enrollment.status'
  | 'enrollment.enroll'
  | 'enrollment.setBaseUrl'
  | 'auth.cashiers'
  | 'auth.login'
  | 'auth.logout'
  | 'auth.current'
  | 'catalog.search'
  | 'catalog.byBarcode'
  | 'customers.search'
  | 'customers.create'
  | 'shifts.current'
  | 'shifts.open'
  | 'shifts.close'
  | 'shifts.movements'
  | 'shifts.addMovement'
  | 'shifts.history'
  | 'sales.checkout'
  | 'sales.list'
  | 'sales.get'
  | 'sales.receipt'
  | 'sales.print'
  | 'returns.create'
  | 'returns.list'
  | 'grants.list'
  | 'sync.status'
  | 'sync.run'
  | 'sync.conflicts'
  | 'sync.outbox'
  | 'reports.daily'
  | 'reports.hourly'
  | 'reports.topProducts'
  | 'settings.get'
  | 'settings.save'
  | 'backup.create'
  | 'backup.list'
  | 'printer.list';

export interface PosErrorShape {
  code: string;
  message: string;
  details?: unknown;
}

export type PosIpcResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: PosErrorShape };

export interface PosBridge {
  call(method: PosMethod, payload?: unknown): Promise<PosIpcResult>;
  onSyncEvent(callback: (payload: { type: string; data?: unknown }) => void): () => void;
}
