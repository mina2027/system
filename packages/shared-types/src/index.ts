/**
 * أنواع مشتركة بين التطبيقات. المصطلحات البرمجية بالإنجليزية، والنصوص الظاهرة للمستخدم بالعربية.
 * جميع المبالغ المالية أعداد صحيحة بالوحدة الصغرى للعملة (قرش/هللة) لتجنب أخطاء الفاصلة العائمة.
 */

export type Minor = number;

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ApiSuccess<T> {
  data: T;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    correlationId?: string;
  };
}

export interface AuthUser {
  id: string;
  username: string;
  fullName: string;
  email?: string;
  roleCodes: string[];
  permissions: string[];
  branchIds: string[];
  mustChangePassword: boolean;
  mfaEnabled: boolean;
}

export interface AuthSessionResponse {
  user: AuthUser;
  accessToken: string;
  expiresIn: number;
  csrfToken: string;
}

export type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
export type PaymentMethod = 'cash' | 'card' | 'bank_transfer' | 'credit' | 'wallet';
export type DeviceStatus = 'pending' | 'active' | 'suspended' | 'revoked' | 'lost';
export type AllocationStatus =
  | 'pending'
  | 'acknowledged'
  | 'active'
  | 'settled'
  | 'revoked'
  | 'expired';
export type InvoiceStatus = 'posted' | 'void' | 'partially_returned' | 'fully_returned';
export type ReturnStatus =
  | 'pending_inspection'
  | 'approved'
  | 'rejected'
  | 'restocked'
  | 'refunded'
  | 'cancelled';
export type PurchaseOrderStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'partially_received'
  | 'received'
  | 'cancelled';
export type JournalStatus = 'posted' | 'reversed';
export type FiscalPeriodStatus = 'open' | 'closed' | 'locked';
export type FileStatus =
  | 'uploading'
  | 'quarantined'
  | 'scanning'
  | 'processing'
  | 'active'
  | 'failed'
  | 'deleted';
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'dead';
export type ShiftStatus = 'open' | 'closed' | 'approved';
export type SyncEventStatus = 'processed' | 'duplicate' | 'conflict' | 'failed';
export type ProductStatus = 'active' | 'inactive' | 'discontinued';
export type PriceRequestStatus = 'pending' | 'approved' | 'rejected';

export interface ProductDTO {
  id: string;
  code: string;
  name: string;
  description?: string;
  categoryId?: string;
  categoryName?: string;
  brandId?: string;
  brandName?: string;
  seasonId?: string;
  collectionId?: string;
  style?: string;
  model?: string;
  status: ProductStatus;
  taxRateBp: number;
  imageFileId?: string;
  variants: VariantDTO[];
  createdAt: string;
}

export interface VariantDTO {
  id: string;
  productId: string;
  sku: string;
  barcode?: string;
  colorName?: string;
  sizeName?: string;
  retailPriceMinor: number;
  costPriceMinor: number;
  isActive: boolean;
}

export interface InventoryBalanceDTO {
  branchId: string;
  branchName?: string;
  variantId: string;
  sku?: string;
  productName?: string;
  physicalQty: number;
  allocatedQty: number;
  holdQty: number;
  otherReservedQty: number;
  availableQty: number;
  avgCostMinor: number;
}

export interface DeviceDTO {
  id: string;
  code: string;
  name: string;
  branchId: string;
  branchName?: string;
  status: DeviceStatus;
  lastSeenAt?: string;
  lastSyncSeq: number;
  appVersion?: string;
  enrolledAt?: string;
}

export interface AllocationDTO {
  id: string;
  deviceId: string;
  deviceName?: string;
  branchId: string;
  variantId: string;
  sku?: string;
  grantedQty: number;
  consumedQty: number;
  returnedQty: number;
  remainingQty: number;
  status: AllocationStatus;
  contractVersion: number;
  issuedAt: string;
  acknowledgedAt?: string;
  signature: string;
}

export interface SalesInvoiceLineDTO {
  id?: string;
  variantId: string;
  sku: string;
  productName: string;
  colorName?: string;
  sizeName?: string;
  qty: number;
  unitPriceMinor: number;
  discountMinor: number;
  taxRateBp: number;
  taxMinor: number;
  lineTotalMinor: number;
  unitCostMinor: number;
}

export interface SalesInvoiceDTO {
  id: string;
  invoiceNo: string;
  branchId: string;
  branchName?: string;
  deviceId?: string;
  cashierName?: string;
  customerId?: string;
  customerName?: string;
  lines: SalesInvoiceLineDTO[];
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  paidMinor: number;
  status: InvoiceStatus;
  channel: 'pos' | 'backoffice';
  createdAt: string;
}

export interface SyncStatusDTO {
  deviceId: string;
  deviceName: string;
  branchName: string;
  status: DeviceStatus;
  lastSeenAt?: string;
  lastSeq: number;
  pendingServerEvents: number;
  conflicts: number;
  allocationsPending: number;
}

export const PERMISSIONS = {
  DASHBOARD_VIEW: 'dashboard.view',
  SETTINGS_READ: 'settings.read',
  SETTINGS_WRITE: 'settings.write',
  BRANCHES_READ: 'branches.read',
  BRANCHES_WRITE: 'branches.write',
  USERS_READ: 'users.read',
  USERS_WRITE: 'users.write',
  ROLES_READ: 'roles.read',
  ROLES_WRITE: 'roles.write',
  DEVICES_READ: 'devices.read',
  DEVICES_WRITE: 'devices.write',
  DEVICES_REVOKE: 'devices.revoke',
  CATALOG_READ: 'catalog.read',
  CATALOG_WRITE: 'catalog.write',
  PRICING_READ: 'pricing.read',
  PRICING_WRITE: 'pricing.write',
  PRICING_APPROVE: 'pricing.approve',
  INVENTORY_READ: 'inventory.read',
  INVENTORY_ADJUST: 'inventory.adjust',
  INVENTORY_TRANSFER: 'inventory.transfer',
  INVENTORY_COUNT: 'inventory.count',
  ALLOCATION_READ: 'allocation.read',
  ALLOCATION_ISSUE: 'allocation.issue',
  ALLOCATION_REVOKE: 'allocation.revoke',
  SALES_READ: 'sales.read',
  SALES_CREATE: 'sales.create',
  SALES_VOID: 'sales.void',
  SALES_RETURN: 'sales.return',
  SALES_RETURN_APPROVE: 'sales.return.approve',
  PROCUREMENT_READ: 'procurement.read',
  PROCUREMENT_WRITE: 'procurement.write',
  PROCUREMENT_APPROVE: 'procurement.approve',
  PROCUREMENT_RECEIVE: 'procurement.receive',
  ACCOUNTING_READ: 'accounting.read',
  ACCOUNTING_POST: 'accounting.post',
  ACCOUNTING_CLOSE: 'accounting.close',
  ACCOUNTING_MANAGE: 'accounting.manage',
  CASH_READ: 'cash.read',
  CASH_MANAGE: 'cash.manage',
  CUSTOMERS_READ: 'customers.read',
  CUSTOMERS_WRITE: 'customers.write',
  SUPPLIERS_READ: 'suppliers.read',
  SUPPLIERS_WRITE: 'suppliers.write',
  HR_READ: 'hr.read',
  HR_WRITE: 'hr.write',
  PAYROLL_RUN: 'payroll.run',
  FILES_READ: 'files.read',
  FILES_WRITE: 'files.write',
  FILES_DELETE: 'files.delete',
  REPORTS_VIEW: 'reports.view',
  REPORTS_EXPORT: 'reports.export',
  SYNC_READ: 'sync.read',
  SYNC_MANAGE: 'sync.manage',
  AUDIT_READ: 'audit.read',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: Permission[] = Object.values(PERMISSIONS);

export const ROLE_CODES = {
  ADMIN: 'admin',
  MANAGER: 'manager',
  ACCOUNTANT: 'accountant',
  CASHIER: 'cashier',
  WAREHOUSE: 'warehouse',
  AUDITOR: 'auditor',
} as const;

export const ROLE_PERMISSIONS: Record<string, Permission[]> = {
  admin: ALL_PERMISSIONS,
  manager: ALL_PERMISSIONS.filter(
    (p) =>
      ![
        PERMISSIONS.USERS_WRITE,
        PERMISSIONS.ROLES_WRITE,
        PERMISSIONS.SETTINGS_WRITE,
        PERMISSIONS.ACCOUNTING_CLOSE,
      ].includes(p as never),
  ),
  accountant: [
    PERMISSIONS.DASHBOARD_VIEW,
    PERMISSIONS.ACCOUNTING_READ,
    PERMISSIONS.ACCOUNTING_POST,
    PERMISSIONS.ACCOUNTING_MANAGE,
    PERMISSIONS.ACCOUNTING_CLOSE,
    PERMISSIONS.CASH_READ,
    PERMISSIONS.CASH_MANAGE,
    PERMISSIONS.SALES_READ,
    PERMISSIONS.PROCUREMENT_READ,
    PERMISSIONS.SUPPLIERS_READ,
    PERMISSIONS.CUSTOMERS_READ,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.REPORTS_EXPORT,
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.FILES_READ,
    PERMISSIONS.CATALOG_READ,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.ALLOCATION_READ,
  ],
  cashier: [
    PERMISSIONS.DASHBOARD_VIEW,
    PERMISSIONS.SALES_READ,
    PERMISSIONS.SALES_CREATE,
    PERMISSIONS.SALES_RETURN,
    PERMISSIONS.CASH_READ,
    PERMISSIONS.CASH_MANAGE,
    PERMISSIONS.CUSTOMERS_READ,
    PERMISSIONS.CUSTOMERS_WRITE,
    PERMISSIONS.CATALOG_READ,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.FILES_READ,
  ],
  warehouse: [
    PERMISSIONS.DASHBOARD_VIEW,
    PERMISSIONS.CATALOG_READ,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_ADJUST,
    PERMISSIONS.INVENTORY_TRANSFER,
    PERMISSIONS.INVENTORY_COUNT,
    PERMISSIONS.ALLOCATION_READ,
    PERMISSIONS.PROCUREMENT_READ,
    PERMISSIONS.PROCUREMENT_RECEIVE,
    PERMISSIONS.SUPPLIERS_READ,
    PERMISSIONS.FILES_READ,
    PERMISSIONS.FILES_WRITE,
    PERMISSIONS.REPORTS_VIEW,
  ],
  auditor: [
    PERMISSIONS.DASHBOARD_VIEW,
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.ACCOUNTING_READ,
    PERMISSIONS.SALES_READ,
    PERMISSIONS.PROCUREMENT_READ,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.ALLOCATION_READ,
    PERMISSIONS.SYNC_READ,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.REPORTS_EXPORT,
    PERMISSIONS.FILES_READ,
    PERMISSIONS.CATALOG_READ,
    PERMISSIONS.CUSTOMERS_READ,
    PERMISSIONS.SUPPLIERS_READ,
  ],
};
