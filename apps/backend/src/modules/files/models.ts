import { Schema, type Model } from 'mongoose';
import { getFileConnection } from '../../infrastructure/db/file-db.js';

/**
 * نماذج بيانات الملفات — تُسجَّل على اتصال قاعدة البيانات المستقلة erp_file_storage.
 * أسماء المجموعات مطابقة للمواصفة:
 * file_metadata, file_versions, file_relations, file_access_logs,
 * file_upload_sessions, file_processing_jobs, file_deletion_jobs, file_backup_records
 */

const thumbnailSchema = new Schema(
  {
    size: { type: String, enum: ['small', 'medium', 'large'], required: true },
    gridFsId: { type: Schema.Types.ObjectId, required: true },
    mimeType: { type: String, default: 'image/webp' },
    width: { type: Number },
    height: { type: Number },
    bytes: { type: Number },
  },
  { _id: false },
);

const fileMetadataSchema = new Schema(
  {
    filename: { type: String, required: true },
    sanitizedFilename: { type: String, required: true },
    mimeType: { type: String, required: true },
    declaredMimeType: { type: String, required: true },
    extension: { type: String, default: '' },
    sizeBytes: { type: Number, required: true, min: 0 },
    sha256: { type: String, required: true, index: true },
    category: { type: String, required: true, default: 'general', index: true },
    ownerType: { type: String, default: '' },
    ownerId: { type: Schema.Types.ObjectId },
    branchId: { type: Schema.Types.ObjectId, index: true },
    gridFsId: { type: Schema.Types.ObjectId, required: true },
    version: { type: Number, default: 1 },
    currentVersionId: { type: Schema.Types.ObjectId },
    status: {
      type: String,
      enum: ['quarantined', 'scanning', 'active', 'infected', 'failed', 'deleted', 'purged'],
      default: 'quarantined',
      index: true,
    },
    scanStatus: { type: String, enum: ['pending', 'clean', 'infected', 'skipped', 'error'], default: 'pending' },
    scanEngine: { type: String, default: '' },
    scanDetail: { type: String },
    scannedAt: { type: Date },
    processedAt: { type: Date },
    thumbnails: { type: [thumbnailSchema], default: [] },
    description: { type: String },
    metadata: { type: Schema.Types.Mixed },
    uploadedBy: { type: Schema.Types.ObjectId },
    uploadedByName: { type: String },
    downloadCount: { type: Number, default: 0 },
    deletedAt: { type: Date },
    deletedBy: { type: Schema.Types.ObjectId },
    deleteReason: { type: String },
    purgedAt: { type: Date },
    backupCount: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false, collection: 'file_metadata' },
);
fileMetadataSchema.index({ createdAt: -1 });
fileMetadataSchema.index({ ownerType: 1, ownerId: 1 });
fileMetadataSchema.index({ category: 1, status: 1 });

const fileVersionSchema = new Schema(
  {
    fileId: { type: Schema.Types.ObjectId, required: true, index: true },
    version: { type: Number, required: true },
    gridFsId: { type: Schema.Types.ObjectId, required: true },
    sizeBytes: { type: Number, required: true },
    sha256: { type: String, required: true },
    mimeType: { type: String, required: true },
    filename: { type: String, required: true },
    changeNote: { type: String },
    isCurrent: { type: Boolean, default: true },
    uploadedBy: { type: Schema.Types.ObjectId },
    uploadedByName: { type: String },
  },
  { timestamps: true, versionKey: false, collection: 'file_versions' },
);
fileVersionSchema.index({ fileId: 1, version: 1 }, { unique: true });

const fileRelationSchema = new Schema(
  {
    fileId: { type: Schema.Types.ObjectId, required: true, index: true },
    entityType: { type: String, required: true, index: true },
    entityId: { type: Schema.Types.ObjectId, required: true, index: true },
    relationType: { type: String, default: 'attachment' },
    branchId: { type: Schema.Types.ObjectId },
    createdBy: { type: Schema.Types.ObjectId },
    createdByName: { type: String },
  },
  { timestamps: true, versionKey: false, collection: 'file_relations' },
);
fileRelationSchema.index({ fileId: 1, entityType: 1, entityId: 1, relationType: 1 }, { unique: true });
fileRelationSchema.index({ entityType: 1, entityId: 1 });

const fileAccessLogSchema = new Schema(
  {
    fileId: { type: Schema.Types.ObjectId, index: true },
    uploadId: { type: String },
    action: { type: String, required: true, index: true },
    userId: { type: Schema.Types.ObjectId },
    userName: { type: String },
    ip: { type: String },
    userAgent: { type: String },
    branchId: { type: Schema.Types.ObjectId },
    allowed: { type: Boolean, default: true },
    reason: { type: String },
    detail: { type: Schema.Types.Mixed },
  },
  { timestamps: true, versionKey: false, collection: 'file_access_logs' },
);
fileAccessLogSchema.index({ createdAt: -1 });

const fileUploadSessionSchema = new Schema(
  {
    uploadId: { type: String, required: true, unique: true },
    filename: { type: String, required: true },
    sanitizedFilename: { type: String, required: true },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    chunkSize: { type: Number, required: true },
    totalChunks: { type: Number, required: true },
    uploadedChunks: { type: [Number], default: [] },
    receivedBytes: { type: Number, default: 0 },
    sha256Expected: { type: String },
    category: { type: String, default: 'general' },
    ownerType: { type: String },
    ownerId: { type: Schema.Types.ObjectId },
    branchId: { type: Schema.Types.ObjectId },
    description: { type: String },
    /** إن كان الرفع نسخة جديدة لملف قائم */
    versionOf: { type: Schema.Types.ObjectId },
    changeNote: { type: String },
    status: {
      type: String,
      enum: ['in_progress', 'assembling', 'completed', 'aborted', 'failed'],
      default: 'in_progress',
      index: true,
    },
    completedFileId: { type: Schema.Types.ObjectId },
    error: { type: String },
    createdBy: { type: Schema.Types.ObjectId },
    createdByName: { type: String },
    expiresAt: { type: Date, required: true, index: true },
  },
  { timestamps: true, versionKey: false, collection: 'file_upload_sessions' },
);
fileUploadSessionSchema.index({ status: 1, expiresAt: 1 });

const fileProcessingJobSchema = new Schema(
  {
    fileId: { type: Schema.Types.ObjectId, required: true, index: true },
    uploadId: { type: String },
    version: { type: Number, default: 1 },
    jobType: { type: String, enum: ['finalize', 'rescan', 'thumbnail'], default: 'finalize' },
    status: { type: String, enum: ['queued', 'processing', 'completed', 'failed'], default: 'queued', index: true },
    attempts: { type: Number, default: 0 },
    lastError: { type: String },
    result: { type: Schema.Types.Mixed },
    startedAt: { type: Date },
    completedAt: { type: Date },
  },
  { timestamps: true, versionKey: false, collection: 'file_processing_jobs' },
);
fileProcessingJobSchema.index({ fileId: 1, jobType: 1, createdAt: -1 });

const fileDeletionJobSchema = new Schema(
  {
    fileId: { type: Schema.Types.ObjectId, required: true, index: true },
    uploadId: { type: String },
    reason: { type: String },
    status: { type: String, enum: ['pending', 'completed', 'failed', 'cancelled'], default: 'pending', index: true },
    scheduledAt: { type: Date, required: true },
    processedAt: { type: Date },
    attempts: { type: Number, default: 0 },
    lastError: { type: String },
    requestedBy: { type: Schema.Types.ObjectId },
    requestedByName: { type: String },
  },
  { timestamps: true, versionKey: false, collection: 'file_deletion_jobs' },
);
fileDeletionJobSchema.index({ status: 1, scheduledAt: 1 });

const fileBackupRecordSchema = new Schema(
  {
    backupId: { type: String, required: true, unique: true },
    type: { type: String, enum: ['files', 'full_manifest'], default: 'files' },
    status: { type: String, enum: ['running', 'completed', 'failed'], default: 'running', index: true },
    startedAt: { type: Date, required: true },
    completedAt: { type: Date },
    fileCount: { type: Number, default: 0 },
    totalBytes: { type: Number, default: 0 },
    targetDir: { type: String },
    manifestPath: { type: String },
    manifestSha256: { type: String },
    createdBy: { type: Schema.Types.ObjectId },
    createdByName: { type: String },
    error: { type: String },
    removedAt: { type: Date },
  },
  { timestamps: true, versionKey: false, collection: 'file_backup_records' },
);

export type FileDoc = Record<string, any>;
export type FileModel = Model<FileDoc>;

export interface FileModels {
  FileMetadata: FileModel;
  FileVersion: FileModel;
  FileRelation: FileModel;
  FileAccessLog: FileModel;
  FileUploadSession: FileModel;
  FileProcessingJob: FileModel;
  FileDeletionJob: FileModel;
  FileBackupRecord: FileModel;
}

export function fileModels(): FileModels {
  const conn = getFileConnection();
  const existing = conn.models as unknown as Record<string, FileModel>;
  const make = (name: string, schema: Schema): FileModel =>
    existing[name] ?? (conn.model(name, schema) as unknown as FileModel);
  return {
    FileMetadata: make('FileMetadata', fileMetadataSchema),
    FileVersion: make('FileVersion', fileVersionSchema),
    FileRelation: make('FileRelation', fileRelationSchema),
    FileAccessLog: make('FileAccessLog', fileAccessLogSchema),
    FileUploadSession: make('FileUploadSession', fileUploadSessionSchema),
    FileProcessingJob: make('FileProcessingJob', fileProcessingJobSchema),
    FileDeletionJob: make('FileDeletionJob', fileDeletionJobSchema),
    FileBackupRecord: make('FileBackupRecord', fileBackupRecordSchema),
  };
}
