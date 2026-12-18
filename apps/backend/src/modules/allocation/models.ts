import { Schema, model, type InferSchemaType } from 'mongoose';

export const ALLOCATION_CONTRACT_VERSION = 1;

const allocationGrantSchema = new Schema(
  {
    deviceId: { type: Schema.Types.ObjectId, ref: 'PosDevice', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    variantId: { type: Schema.Types.ObjectId, ref: 'Variant', required: true, index: true },
    grantedQty: { type: Number, required: true, min: 1 },
    consumedQty: { type: Number, default: 0, min: 0 },
    /** كمية أُبطلت (عودة للمتاح) أو شُطبت (فقدان) — لا تُحتسب ضمن المتبقي */
    revokedQty: { type: Number, default: 0, min: 0 },
    status: {
      type: String,
      enum: ['pending', 'acknowledged', 'active', 'settled', 'revoked'],
      default: 'pending',
      index: true,
    },
    /** تسلسل المخصصات لكل جهاز (يُستخدم في التوقيع وكشف التلاعب) */
    sequence: { type: Number, required: true },
    contractVersion: { type: Number, default: ALLOCATION_CONTRACT_VERSION },
    signature: { type: String, required: true },
    issuedAt: { type: Date, required: true, default: () => new Date() },
    issuedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    acknowledgedAt: { type: Date },
    sourceType: {
      type: String,
      enum: ['enrollment', 'new_stock', 'manual', 'return_restock', 'transfer'],
      default: 'manual',
      index: true,
    },
    sourceId: { type: String },
    note: { type: String },
    revokedAt: { type: Date },
    revokedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    revokeReason: { type: String },
    revokeType: { type: String, enum: ['cancelled', 'lost'] },
    lastConsumedAt: { type: Date },
  },
  { timestamps: true },
);
allocationGrantSchema.index({ deviceId: 1, sequence: 1 }, { unique: true });
allocationGrantSchema.index({ deviceId: 1, variantId: 1, status: 1 });
allocationGrantSchema.index({ branchId: 1, variantId: 1, status: 1 });
allocationGrantSchema.index({ sourceType: 1, sourceId: 1 });

export type AllocationGrant = InferSchemaType<typeof allocationGrantSchema>;
export const AllocationGrantModel = model('AllocationGrant', allocationGrantSchema);

const syncEventLogSchema = new Schema(
  {
    deviceId: { type: Schema.Types.ObjectId, ref: 'PosDevice', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    seq: { type: Number, required: true },
    opId: { type: String, required: true },
    type: { type: String, required: true, index: true },
    status: { type: String, enum: ['processed', 'duplicate', 'conflict', 'failed'], required: true },
    occurredAt: { type: Date },
    receivedAt: { type: Date, required: true, default: () => new Date() },
    timestampAdjusted: { type: Boolean, default: false },
    deviceClockDeltaMs: { type: Number },
    conflictCode: { type: String },
    message: { type: String },
    payload: { type: Schema.Types.Mixed },
    result: { type: Schema.Types.Mixed },
    serverId: { type: String },
    serverReference: { type: String },
  },
  { timestamps: true },
);
syncEventLogSchema.index({ deviceId: 1, seq: 1 }, { unique: true });
syncEventLogSchema.index({ deviceId: 1, opId: 1 }, { unique: true });
syncEventLogSchema.index({ status: 1, receivedAt: -1 });

export type SyncEventLog = InferSchemaType<typeof syncEventLogSchema>;
export const SyncEventLogModel = model('SyncEventLog', syncEventLogSchema);

const syncConflictSchema = new Schema(
  {
    deviceId: { type: Schema.Types.ObjectId, ref: 'PosDevice', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    seq: { type: Number, required: true },
    opId: { type: String, required: true },
    type: { type: String, required: true },
    conflictCode: { type: String, required: true, index: true },
    message: { type: String, required: true },
    payload: { type: Schema.Types.Mixed },
    occurredAt: { type: Date },
    status: { type: String, enum: ['open', 'retrying', 'resolved', 'cancelled'], default: 'open', index: true },
    resolution: { type: String },
    note: { type: String },
    resolvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    resolvedByName: { type: String },
    resolvedAt: { type: Date },
  },
  { timestamps: true },
);
syncConflictSchema.index({ deviceId: 1, opId: 1 }, { unique: true });
syncConflictSchema.index({ status: 1, createdAt: -1 });

export type SyncConflict = InferSchemaType<typeof syncConflictSchema>;
export const SyncConflictModel = model('SyncConflict', syncConflictSchema);
