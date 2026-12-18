import { Schema, model, type InferSchemaType } from 'mongoose';

export const DEFAULT_ACCOUNT_MAPPINGS = {
  cash: '1000',
  bank: '1010',
  accountsReceivable: '1100',
  inventory: '1200',
  accountsPayable: '2000',
  vatPayable: '2100',
  salesRevenue: '4000',
  salesDiscounts: '4100',
  salesReturns: '4200',
  costOfGoodsSold: '5000',
  inventoryAdjustment: '5100',
  cashShortOver: '5200',
  salariesExpense: '6000',
  salariesPayable: '2200',
  retainedEarnings: '3100',
  purchaseVariance: '5300',
} as const;

const companySettingsSchema = new Schema(
  {
    _id: { type: String, default: 'company' },
    name: { type: String, required: true, default: 'شركة التجزئة' },
    legalName: { type: String },
    taxNumber: { type: String },
    commercialRegister: { type: String },
    phone: { type: String },
    email: { type: String },
    address: { type: String },
    currency: { type: String, default: 'EGP' },
    currencyFractionDigits: { type: Number, default: 2 },
    vatRateBp: { type: Number, default: 1400 },
    pricesIncludeTax: { type: Boolean, default: true },
    numberingSystem: { type: String, enum: ['latn', 'arab'], default: 'latn' },
    timezone: { type: String, default: 'Africa/Cairo' },
    invoiceFooter: { type: String },
    receiptFooter: { type: String },
    maxCashierDiscountBp: { type: Number, default: 500 },
    loyaltyPointsPerCurrencyUnit: { type: Number, default: 1 },
    logoFileId: { type: Schema.Types.ObjectId },
    catalogVersion: { type: Number, default: 1 },
    accountMappings: {
      type: Schema.Types.Mixed,
      default: () => ({ ...DEFAULT_ACCOUNT_MAPPINGS }),
    },
  },
  { timestamps: true, versionKey: false },
);

export type CompanySettings = InferSchemaType<typeof companySettingsSchema>;
export const CompanySettingsModel = model('CompanySettings', companySettingsSchema);

const branchSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    address: { type: String },
    phone: { type: String },
    managerName: { type: String },
    isActive: { type: Boolean, default: true },
    warehouseId: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
  },
  { timestamps: true },
);

export type Branch = InferSchemaType<typeof branchSchema>;
export const BranchModel = model('Branch', branchSchema);

const warehouseSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    /** فرع واحد = مخزن واحد: فهرس فريد على الفرع */
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, unique: true, index: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);

export type Warehouse = InferSchemaType<typeof warehouseSchema>;
export const WarehouseModel = model('Warehouse', warehouseSchema);

const fiscalYearSchema = new Schema(
  {
    year: { type: Number, required: true, unique: true },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    status: { type: String, enum: ['open', 'closed', 'locked'], default: 'open' },
    closedAt: { type: Date },
    closedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

export type FiscalYear = InferSchemaType<typeof fiscalYearSchema>;
export const FiscalYearModel = model('FiscalYear', fiscalYearSchema);

const fiscalPeriodSchema = new Schema(
  {
    fiscalYearId: { type: Schema.Types.ObjectId, ref: 'FiscalYear', required: true, index: true },
    year: { type: Number, required: true },
    month: { type: Number, required: true, min: 1, max: 12 },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    status: { type: String, enum: ['open', 'closed', 'locked'], default: 'open' },
    closedAt: { type: Date },
    closedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    closeNote: { type: String },
  },
  { timestamps: true },
);
fiscalPeriodSchema.index({ fiscalYearId: 1, month: 1 }, { unique: true });
fiscalPeriodSchema.index({ startDate: 1, endDate: 1 });

export type FiscalPeriod = InferSchemaType<typeof fiscalPeriodSchema>;
export const FiscalPeriodModel = model('FiscalPeriod', fiscalPeriodSchema);

const posDeviceSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    status: {
      type: String,
      enum: ['pending', 'active', 'suspended', 'revoked', 'lost'],
      default: 'pending',
      index: true,
    },
    registrationSeq: { type: Number, required: true },
    enrollmentCodeHash: { type: String },
    enrollmentCodeExpiresAt: { type: Date },
    tokenHash: { type: String, index: true, sparse: true },
    tokenVersion: { type: Number, default: 0 },
    deviceInfo: { type: Schema.Types.Mixed },
    notes: { type: String },
    registeredBy: { type: Schema.Types.ObjectId, ref: 'User' },
    enrolledAt: { type: Date },
    lastSeenAt: { type: Date },
    lastSyncSeq: { type: Number, default: 0 },
    appVersion: { type: String },
    revokedAt: { type: Date },
    revokeReason: { type: String },
    catalogVersion: { type: Number, default: 0 },
    pendingOutbox: { type: Number, default: 0 },
    lastSyncAt: { type: Date },
    enrollmentCodeCreatedAt: { type: Date },
  },
  { timestamps: true },
);

export type PosDevice = InferSchemaType<typeof posDeviceSchema>;
export const PosDeviceModel = model('PosDevice', posDeviceSchema);
