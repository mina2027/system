import { Schema, model, type InferSchemaType } from 'mongoose';

const accountSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: ['asset', 'liability', 'equity', 'revenue', 'expense'], required: true, index: true },
    parentId: { type: Schema.Types.ObjectId, ref: 'Account', default: null },
    isPostable: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true },
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export type Account = InferSchemaType<typeof accountSchema>;
export const AccountModel = model('Account', accountSchema);

const journalLineSchema = new Schema(
  {
    accountId: { type: Schema.Types.ObjectId, ref: 'Account', required: true },
    accountCode: { type: String, required: true },
    accountName: { type: String, required: true },
    debitMinor: { type: Number, default: 0, min: 0 },
    creditMinor: { type: Number, default: 0, min: 0 },
    description: { type: String },
  },
  { _id: false },
);

const journalEntrySchema = new Schema(
  {
    entryNo: { type: String, required: true, unique: true },
    date: { type: Date, required: true, index: true },
    periodId: { type: Schema.Types.ObjectId, ref: 'FiscalPeriod', required: true, index: true },
    fiscalYearId: { type: Schema.Types.ObjectId, ref: 'FiscalYear', required: true },
    description: { type: String, required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', index: true },
    sourceType: { type: String, required: true, index: true },
    sourceId: { type: String, index: true },
    lines: { type: [journalLineSchema], required: true },
    totalDebitMinor: { type: Number, required: true },
    totalCreditMinor: { type: Number, required: true },
    status: { type: String, enum: ['posted', 'reversed'], default: 'posted' },
    reversalOf: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    reversedBy: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    idempotencyKey: { type: String },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },
    postedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);
journalEntrySchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
journalEntrySchema.index({ date: 1, branchId: 1 });
journalEntrySchema.index({ 'lines.accountId': 1, date: 1 });
journalEntrySchema.index({ sourceType: 1, sourceId: 1 });

export type JournalEntry = InferSchemaType<typeof journalEntrySchema>;
export const JournalEntryModel = model('JournalEntry', journalEntrySchema);

const accountBalanceSchema = new Schema(
  {
    accountId: { type: Schema.Types.ObjectId, ref: 'Account', required: true },
    accountCode: { type: String, required: true },
    accountType: { type: String, required: true },
    periodId: { type: Schema.Types.ObjectId, ref: 'FiscalPeriod', required: true },
    fiscalYearId: { type: Schema.Types.ObjectId, ref: 'FiscalYear', required: true },
    debitMinor: { type: Number, default: 0 },
    creditMinor: { type: Number, default: 0 },
    netMinor: { type: Number, default: 0 },
  },
  { timestamps: true },
);
accountBalanceSchema.index({ accountId: 1, periodId: 1 }, { unique: true });
accountBalanceSchema.index({ periodId: 1 });

export type AccountBalance = InferSchemaType<typeof accountBalanceSchema>;
export const AccountBalanceModel = model('AccountBalance', accountBalanceSchema);

const voucherSchema = new Schema(
  {
    voucherNo: { type: String, required: true, unique: true },
    type: { type: String, enum: ['receipt', 'payment', 'expense'], required: true },
    date: { type: Date, required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    amountMinor: { type: Number, required: true, min: 1 },
    cashAccountId: { type: Schema.Types.ObjectId, ref: 'Account', required: true },
    counterAccountId: { type: Schema.Types.ObjectId, ref: 'Account', required: true },
    description: { type: String, required: true },
    reference: { type: String },
    journalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry', required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },
  },
  { timestamps: true },
);

export type Voucher = InferSchemaType<typeof voucherSchema>;
export const VoucherModel = model('Voucher', voucherSchema);
