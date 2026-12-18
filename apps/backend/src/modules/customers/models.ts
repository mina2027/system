import { Schema, model, type InferSchemaType } from 'mongoose';

const customerGroupSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    discountBp: { type: Number, default: 0, min: 0, max: 10000 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
export type CustomerGroup = InferSchemaType<typeof customerGroupSchema>;
export const CustomerGroupModel = model('CustomerGroup', customerGroupSchema);

const customerSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true, index: true },
    email: { type: String, trim: true, lowercase: true },
    groupId: { type: Schema.Types.ObjectId, ref: 'CustomerGroup', index: true },
    creditLimitMinor: { type: Number, default: 0, min: 0 },
    /** رصيد مديونية العميل: موجب = مستحق على العميل، سالب = رصيد له */
    balanceMinor: { type: Number, default: 0 },
    loyaltyPoints: { type: Number, default: 0 },
    address: { type: String },
    notes: { type: String },
    isActive: { type: Boolean, default: true, index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);
customerSchema.index({ name: 1 });

export type Customer = InferSchemaType<typeof customerSchema>;
export const CustomerModel = model('Customer', customerSchema);

const loyaltyTransactionSchema = new Schema(
  {
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
    points: { type: Number, required: true },
    type: { type: String, enum: ['accrual', 'redeem', 'adjustment', 'return_reversal'], required: true },
    referenceType: { type: String },
    referenceId: { type: String },
    reason: { type: String },
    balanceAfter: { type: Number, required: true },
    idempotencyKey: { type: String },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false },
);
loyaltyTransactionSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
loyaltyTransactionSchema.index({ customerId: 1, createdAt: -1 });

export type LoyaltyTransaction = InferSchemaType<typeof loyaltyTransactionSchema>;
export const LoyaltyTransactionModel = model('LoyaltyTransaction', loyaltyTransactionSchema);
