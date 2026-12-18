import { Schema, model, type InferSchemaType } from 'mongoose';

const supplierSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    taxNumber: { type: String, trim: true },
    address: { type: String },
    paymentTermsDays: { type: Number, default: 30, min: 0 },
    /** رصيد مستحق للمورد (موجب = لنا عليه مديونية) */
    balanceMinor: { type: Number, default: 0 },
    notes: { type: String },
    isActive: { type: Boolean, default: true, index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);
supplierSchema.index({ name: 1 });

export type Supplier = InferSchemaType<typeof supplierSchema>;
export const SupplierModel = model('Supplier', supplierSchema);

const poLineSchema = new Schema(
  {
    variantId: { type: Schema.Types.ObjectId, ref: 'Variant', required: true },
    sku: { type: String, required: true },
    productName: { type: String },
    qty: { type: Number, required: true, min: 1 },
    unitCostMinor: { type: Number, required: true, min: 0 },
    receivedQty: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
);

const purchaseOrderSchema = new Schema(
  {
    poNo: { type: String, required: true, unique: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    lines: { type: [poLineSchema], required: true },
    totalMinor: { type: Number, required: true },
    status: {
      type: String,
      enum: ['draft', 'pending_approval', 'approved', 'partially_received', 'received', 'cancelled'],
      default: 'pending_approval',
      index: true,
    },
    expectedDate: { type: Date },
    notes: { type: String },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedByName: { type: String },
    approvedAt: { type: Date },
    cancelledAt: { type: Date },
    cancelReason: { type: String },
  },
  { timestamps: true },
);
purchaseOrderSchema.index({ branchId: 1, createdAt: -1 });

export type PurchaseOrder = InferSchemaType<typeof purchaseOrderSchema>;
export const PurchaseOrderModel = model('PurchaseOrder', purchaseOrderSchema);

const goodsReceiptSchema = new Schema(
  {
    receiptNo: { type: String, required: true, unique: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true, index: true },
    poNo: { type: String },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    lines: [
      {
        _id: false,
        variantId: { type: Schema.Types.ObjectId, ref: 'Variant', required: true },
        sku: { type: String },
        qty: { type: Number, required: true, min: 1 },
        unitCostMinor: { type: Number, required: true, min: 0 },
      },
    ],
    totalMinor: { type: Number, required: true },
    note: { type: String },
    journalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    receivedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    receivedByName: { type: String },
  },
  { timestamps: true },
);

export type GoodsReceipt = InferSchemaType<typeof goodsReceiptSchema>;
export const GoodsReceiptModel = model('GoodsReceipt', goodsReceiptSchema);

const supplierInvoiceSchema = new Schema(
  {
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder' },
    invoiceNo: { type: String, required: true, trim: true },
    invoiceDate: { type: Date, required: true, default: () => new Date() },
    amountMinor: { type: Number, required: true, min: 0 },
    taxMinor: { type: Number, default: 0, min: 0 },
    totalMinor: { type: Number, required: true, min: 0 },
    paidMinor: { type: Number, default: 0, min: 0 },
    dueDate: { type: Date },
    status: { type: String, enum: ['open', 'partially_paid', 'paid'], default: 'open', index: true },
    notes: { type: String },
    journalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },
  },
  { timestamps: true },
);
supplierInvoiceSchema.index({ supplierId: 1, invoiceNo: 1 }, { unique: true });

export type SupplierInvoice = InferSchemaType<typeof supplierInvoiceSchema>;
export const SupplierInvoiceModel = model('SupplierInvoice', supplierInvoiceSchema);

const supplierPaymentSchema = new Schema(
  {
    paymentNo: { type: String, required: true, unique: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    amountMinor: { type: Number, required: true, min: 1 },
    method: { type: String, enum: ['cash', 'bank_transfer', 'card'], required: true },
    reference: { type: String },
    date: { type: Date, required: true },
    notes: { type: String },
    journalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },
  },
  { timestamps: true },
);

export type SupplierPayment = InferSchemaType<typeof supplierPaymentSchema>;
export const SupplierPaymentModel = model('SupplierPayment', supplierPaymentSchema);
