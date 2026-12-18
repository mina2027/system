import { Schema, Types, model, type InferSchemaType } from 'mongoose';

const invoiceLineSchema = new Schema(
  {
    lineId: { type: Schema.Types.ObjectId, required: true, default: () => new Types.ObjectId() },
    variantId: { type: Schema.Types.ObjectId, ref: 'Variant', required: true },
    sku: { type: String, required: true },
    productName: { type: String, required: true },
    colorName: { type: String },
    sizeName: { type: String },
    qty: { type: Number, required: true, min: 1 },
    listPriceMinor: { type: Number, required: true, min: 0 },
    unitPriceMinor: { type: Number, required: true, min: 0 },
    discountMinor: { type: Number, default: 0, min: 0 },
    taxRateBp: { type: Number, default: 0 },
    /** الصافي بدون ضريبة */
    netMinor: { type: Number, required: true },
    taxMinor: { type: Number, required: true },
    /** الإجمالي شامل الضريبة بعد الخصم */
    totalMinor: { type: Number, required: true },
    unitCostMinor: { type: Number, default: 0 },
    cogsMinor: { type: Number, default: 0 },
    grantId: { type: Schema.Types.ObjectId, ref: 'AllocationGrant' },
    returnedQty: { type: Number, default: 0, min: 0 },
    returnedNetMinor: { type: Number, default: 0 },
    returnedTaxMinor: { type: Number, default: 0 },
    returnedTotalMinor: { type: Number, default: 0 },
  },
  { _id: false },
);

const invoicePaymentSchema = new Schema(
  {
    method: { type: String, enum: ['cash', 'card', 'bank_transfer', 'credit', 'wallet'], required: true },
    amountMinor: { type: Number, required: true, min: 0 },
    appliedMinor: { type: Number, required: true, min: 0 },
    reference: { type: String },
  },
  { _id: false },
);

const salesInvoiceSchema = new Schema(
  {
    invoiceNo: { type: String, required: true, unique: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    channel: { type: String, enum: ['backoffice', 'pos'], default: 'backoffice', index: true },
    deviceId: { type: Schema.Types.ObjectId, ref: 'PosDevice', index: true },
    shiftId: { type: Schema.Types.ObjectId, ref: 'Shift', index: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', index: true },
    customerName: { type: String },
    lines: { type: [invoiceLineSchema], required: true },
    discountMinor: { type: Number, default: 0 },
    /** صافي الإيراد بعد الخصم وقبل الضريبة */
    subtotalMinor: { type: Number, required: true },
    taxMinor: { type: Number, default: 0 },
    totalMinor: { type: Number, required: true },
    cogsMinor: { type: Number, default: 0 },
    payments: { type: [invoicePaymentSchema], default: [] },
    paidMinor: { type: Number, default: 0 },
    changeMinor: { type: Number, default: 0 },
    receivableMinor: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['posted', 'void', 'partially_returned', 'fully_returned'],
      default: 'posted',
      index: true,
    },
    note: { type: String },
    idempotencyKey: { type: String },
    journalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },
    occurredAt: { type: Date, required: true },
    receivedAt: { type: Date, required: true, default: () => new Date() },
    timestampAdjusted: { type: Boolean, default: false },
    voidedAt: { type: Date },
    voidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    voidedByName: { type: String },
    voidReason: { type: String },
    voidJournalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    localInvoiceNo: { type: String },
  },
  { timestamps: true },
);
salesInvoiceSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
salesInvoiceSchema.index({ branchId: 1, occurredAt: -1 });
salesInvoiceSchema.index({ customerId: 1, occurredAt: -1 });
salesInvoiceSchema.index({ createdAt: -1 });

export type SalesInvoice = InferSchemaType<typeof salesInvoiceSchema>;
export const SalesInvoiceModel = model('SalesInvoice', salesInvoiceSchema);

const returnLineSchema = new Schema(
  {
    lineId: { type: Schema.Types.ObjectId, required: true },
    variantId: { type: Schema.Types.ObjectId, ref: 'Variant', required: true },
    sku: { type: String, required: true },
    productName: { type: String, required: true },
    qty: { type: Number, required: true, min: 1 },
    unitPriceMinor: { type: Number, required: true },
    netMinor: { type: Number, required: true },
    taxMinor: { type: Number, required: true },
    totalMinor: { type: Number, required: true },
    costMinor: { type: Number, default: 0 },
    grantId: { type: Schema.Types.ObjectId, ref: 'AllocationGrant' },
  },
  { _id: false },
);

const salesReturnSchema = new Schema(
  {
    returnNo: { type: String, required: true, unique: true },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'SalesInvoice', required: true, index: true },
    invoiceNo: { type: String, required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    channel: { type: String, enum: ['backoffice', 'pos'], default: 'backoffice' },
    deviceId: { type: Schema.Types.ObjectId, ref: 'PosDevice' },
    shiftId: { type: Schema.Types.ObjectId, ref: 'Shift' },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer' },
    lines: { type: [returnLineSchema], required: true },
    subtotalMinor: { type: Number, required: true },
    taxMinor: { type: Number, default: 0 },
    totalMinor: { type: Number, required: true },
    cogsReversalMinor: { type: Number, default: 0 },
    reason: { type: String, required: true },
    refundMethod: { type: String, enum: ['cash', 'card', 'bank_transfer', 'credit'], required: true },
    status: {
      type: String,
      enum: ['pending_inspection', 'approved', 'rejected', 'restocked', 'refunded', 'cancelled'],
      default: 'pending_inspection',
      index: true,
    },
    note: { type: String },
    loyaltyPointsReversed: { type: Number, default: 0 },
    idempotencyKey: { type: String },
    refundJournalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    restockJournalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    rejectionJournalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    inspectionNote: { type: String },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    decidedByName: { type: String },
    decidedAt: { type: Date },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },
    occurredAt: { type: Date, required: true },
    receivedAt: { type: Date, required: true, default: () => new Date() },
    createdAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true, versionKey: false },
);
salesReturnSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
salesReturnSchema.index({ branchId: 1, createdAt: -1 });
salesReturnSchema.index({ status: 1, createdAt: -1 });

export type SalesReturn = InferSchemaType<typeof salesReturnSchema>;
export const SalesReturnModel = model('SalesReturn', salesReturnSchema);
