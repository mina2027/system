import { Schema, model, type InferSchemaType } from 'mongoose';

export const MOVEMENT_TYPES = [
  'opening',
  'receipt',
  'sale',
  'pos_sale',
  'return_restock',
  'transfer_in',
  'transfer_out',
  'adjustment',
  'count',
  'damaged',
  'hold',
  'hold_release',
  'allocation_issue',
  'allocation_settle',
  'allocation_revoke',
  'invoice_void',
] as const;

const stockBalanceSchema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    warehouseId: { type: Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    variantId: { type: Schema.Types.ObjectId, ref: 'Variant', required: true, index: true },
    physicalQty: { type: Number, default: 0, min: 0 },
    allocatedQty: { type: Number, default: 0 },
    holdQty: { type: Number, default: 0 },
    otherReservedQty: { type: Number, default: 0 },
    avgCostMinor: { type: Number, default: 0, min: 0 },
    lastMovementAt: { type: Date },
  },
  { timestamps: true },
);
stockBalanceSchema.index({ branchId: 1, variantId: 1 }, { unique: true });
stockBalanceSchema.index({ variantId: 1, branchId: 1 });

export type StockBalance = InferSchemaType<typeof stockBalanceSchema>;
export const StockBalanceModel = model('StockBalance', stockBalanceSchema);

const stockMovementSchema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    warehouseId: { type: Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    variantId: { type: Schema.Types.ObjectId, ref: 'Variant', required: true, index: true },
    type: { type: String, enum: MOVEMENT_TYPES, required: true, index: true },
    qtyDelta: { type: Number, required: true },
    unitCostMinor: { type: Number, default: 0 },
    referenceType: { type: String },
    referenceId: { type: String },
    deviceId: { type: Schema.Types.ObjectId, ref: 'PosDevice' },
    note: { type: String },
    idempotencyKey: { type: String },
    balancePhysicalAfter: { type: Number },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false },
);
stockMovementSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
stockMovementSchema.index({ branchId: 1, variantId: 1, createdAt: -1 });
stockMovementSchema.index({ variantId: 1, createdAt: -1 });
stockMovementSchema.index({ referenceType: 1, referenceId: 1 });

export type StockMovement = InferSchemaType<typeof stockMovementSchema>;
/** سجل حركات المخزون لإضافي فقط (Append-only) — لا توجد مسارات تعديل أو حذف */
export const StockMovementModel = model('StockMovement', stockMovementSchema);

const stockTransferSchema = new Schema(
  {
    transferNo: { type: String, required: true, unique: true },
    fromBranchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    toBranchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    lines: [
      {
        _id: false,
        variantId: { type: Schema.Types.ObjectId, ref: 'Variant', required: true },
        qty: { type: Number, required: true, min: 1 },
        unitCostMinor: { type: Number, default: 0 },
      },
    ],
    totalQty: { type: Number, required: true },
    totalCostMinor: { type: Number, default: 0 },
    notes: { type: String },
    status: { type: String, enum: ['posted'], default: 'posted' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },
    postedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);

export const StockTransferModel = model('StockTransfer', stockTransferSchema);

const stockCountSchema = new Schema(
  {
    countNo: { type: String, required: true, unique: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    lines: [
      {
        _id: false,
        variantId: { type: Schema.Types.ObjectId, ref: 'Variant', required: true },
        systemQty: { type: Number, required: true },
        countedQty: { type: Number, required: true },
        differenceQty: { type: Number, required: true },
        avgCostMinor: { type: Number, default: 0 },
        valueDifferenceMinor: { type: Number, default: 0 },
      },
    ],
    totalValueDifferenceMinor: { type: Number, default: 0 },
    notes: { type: String },
    status: { type: String, enum: ['posted'], default: 'posted' },
    journalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },
    postedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);

export const StockCountModel = model('StockCount', stockCountSchema);

const qualityHoldSchema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    variantId: { type: Schema.Types.ObjectId, ref: 'Variant', required: true, index: true },
    qty: { type: Number, required: true, min: 1 },
    reason: { type: String, required: true },
    status: { type: String, enum: ['active', 'released'], default: 'active', index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },
    releasedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    releasedAt: { type: Date },
    releaseNote: { type: String },
  },
  { timestamps: true },
);

export const QualityHoldModel = model('QualityHold', qualityHoldSchema);
