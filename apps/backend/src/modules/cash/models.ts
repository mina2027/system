import { Schema, model, type InferSchemaType } from 'mongoose';

const shiftSchema = new Schema(
  {
    shiftNo: { type: String, required: true, unique: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    deviceId: { type: Schema.Types.ObjectId, ref: 'PosDevice', index: true },
    cashierId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    cashierName: { type: String, required: true },
    registerName: { type: String },
    status: { type: String, enum: ['open', 'closed', 'approved'], default: 'open', index: true },
    openedAt: { type: Date, required: true },
    closedAt: { type: Date },
    openingFloatMinor: { type: Number, required: true, min: 0 },
    cashSalesMinor: { type: Number, default: 0 },
    cardSalesMinor: { type: Number, default: 0 },
    otherSalesMinor: { type: Number, default: 0 },
    totalSalesMinor: { type: Number, default: 0 },
    totalReturnsMinor: { type: Number, default: 0 },
    cashRefundsMinor: { type: Number, default: 0 },
    cashInMinor: { type: Number, default: 0 },
    cashOutMinor: { type: Number, default: 0 },
    invoiceCount: { type: Number, default: 0 },
    returnCount: { type: Number, default: 0 },
    expectedCashMinor: { type: Number },
    countedCashMinor: { type: Number },
    differenceMinor: { type: Number },
    closingNote: { type: String },
    closedByDeviceId: { type: Schema.Types.ObjectId, ref: 'PosDevice' },
    journalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    openedByOpId: { type: String },
    closedByOpId: { type: String },
    approvedAt: { type: Date },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedByName: { type: String },
    notes: { type: String },
  },
  { timestamps: true },
);
shiftSchema.index({ branchId: 1, status: 1 });
shiftSchema.index({ deviceId: 1, status: 1 });

export type Shift = InferSchemaType<typeof shiftSchema>;
export const ShiftModel = model('Shift', shiftSchema);

const cashMovementSchema = new Schema(
  {
    movementNo: { type: String },
    shiftId: { type: Schema.Types.ObjectId, ref: 'Shift', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    deviceId: { type: Schema.Types.ObjectId, ref: 'PosDevice' },
    direction: { type: String, enum: ['in', 'out'], required: true },
    amountMinor: { type: Number, required: true, min: 1 },
    reason: { type: String, required: true },
    occurredAt: { type: Date, required: true, default: () => new Date() },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },
    idempotencyKey: { type: String },
    journalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
  },
  { timestamps: true },
);
cashMovementSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });

export type CashMovement = InferSchemaType<typeof cashMovementSchema>;
export const CashMovementModel = model('CashMovement', cashMovementSchema);
