import { Types } from 'mongoose';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { env } from '../../config/env.js';
import { AppError, badRequest, conflict, notFound } from '../../shared/errors.js';
import { randomToken } from '../../shared/crypto.js';
import { logger } from '../../shared/logger.js';
import { enqueueJob } from '../../infrastructure/queue/job-queue.js';
import {
  FILE_BUCKET,
  UPLOAD_TEMP_BUCKET,
  getGridFSBucket,
} from '../../infrastructure/db/file-db.js';
import type { GridFSBucket } from '../../infrastructure/db/file-db.js';
import { fileModels } from './models.js';

const ALLOWED_TEXT_MIMES = new Set([
  'application/json',
  'application/xml',
  'application/csv',
  'application/sql',
  'application/x-yaml',
  'application/yaml',
  'application/rtf',
]);

const BLOCKED_MIMES = new Set([
  'application/x-msdownload',
  'application/x-msdos-program',
  'application/x-executable',
  'application/x-dosexec',
  'application/vnd.microsoft.portable-executable',
  'application/x-sh',
  'application/x-shellscript',
  'application/x-bat',
  'application/x-msi',
  'application/java-archive',
  'application/x-httpd-php',
  'application/x-php',
]);

const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.scr', '.msi', '.dll', '.ps1', '.vbs', '.vbe', '.js', '.jse',
  '.wsf', '.wsh', '.sh', '.bash', '.jar', '.apk', '.lnk', '.reg', '.pif', '.cpl', '.hta',
]);

const OFFICE_MIMES = new Set([
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/epub+zip',
]);

const MIME_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'application/x-pdf': 'application/pdf',
  'application/acrobat': 'application/pdf',
  'text/xml': 'application/xml',
  'text/json': 'application/json',
  'application/x-zip-compressed': 'application/zip',
};

export function sanitizeFilename(input: string): string {
  const base = path.basename(input.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const cleaned = base.replace(/[<>:"|?*]/g, '_').slice(0, 200);
  return cleaned.length > 0 && cleaned !== '.' && cleaned !== '..' ? cleaned : 'file';
}

export interface ActorMeta {
  userId?: string;
  userName?: string;
  ip?: string;
  userAgent?: string;
}

export async function logFileAccess(entry: {
  fileId?: unknown;
  uploadId?: string;
  action: string;
  actor?: ActorMeta;
  branchId?: unknown;
  allowed?: boolean;
  reason?: string;
  detail?: unknown;
}) {
  try {
    const { FileAccessLog } = fileModels();
    await FileAccessLog.create({
      fileId: entry.fileId || undefined,
      uploadId: entry.uploadId,
      action: entry.action,
      userId: entry.actor?.userId || undefined,
      userName: entry.actor?.userName,
      ip: entry.actor?.ip,
      userAgent: entry.actor?.userAgent,
      branchId: entry.branchId || undefined,
      allowed: entry.allowed !== false,
      reason: entry.reason,
      detail: entry.detail,
    });
  } catch (error) {
    logger.warn({ err: error }, 'تعذر تسجيل سجل وصول للملف');
  }
}

export function serializeFile(doc: Record<string, any>) {
  return {
    id: String(doc._id),
    fileId: String(doc._id),
    filename: doc.filename,
    mimeType: doc.mimeType,
    declaredMimeType: doc.declaredMimeType,
    extension: doc.extension ?? '',
    sizeBytes: doc.sizeBytes,
    sha256: doc.sha256,
    category: doc.category,
    ownerType: doc.ownerType ?? '',
    ownerId: doc.ownerId ? String(doc.ownerId) : '',
    branchId: doc.branchId ? String(doc.branchId) : '',
    version: doc.version ?? 1,
    status: doc.status,
    scanStatus: doc.scanStatus ?? 'pending',
    scanEngine: doc.scanEngine ?? '',
    scannedAt: doc.scannedAt,
    processedAt: doc.processedAt,
    thumbnails: (doc.thumbnails ?? []).map((thumb: Record<string, any>) => ({
      size: thumb.size,
      mimeType: thumb.mimeType ?? 'image/webp',
      width: thumb.width,
      height: thumb.height,
      bytes: thumb.bytes,
    })),
    description: doc.description ?? '',
    uploadedByName: doc.uploadedByName ?? '',
    downloadCount: doc.downloadCount ?? 0,
    deletedAt: doc.deletedAt,
    deleteReason: doc.deleteReason ?? '',
    purgedAt: doc.purgedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function serializeUploadSession(doc: Record<string, any>) {
  const uploaded = new Set<number>(doc.uploadedChunks ?? []);
  const missingChunks: number[] = [];
  for (let i = 0; i < doc.totalChunks; i += 1) {
    if (!uploaded.has(i)) missingChunks.push(i);
  }
  return {
    uploadId: doc.uploadId,
    filename: doc.filename,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    chunkSize: doc.chunkSize,
    totalChunks: doc.totalChunks,
    uploadedChunks: doc.uploadedChunks ?? [],
    missingChunks,
    receivedBytes: doc.receivedBytes ?? 0,
    status: doc.status,
    expiresAt: doc.expiresAt,
    versionOf: doc.versionOf ? String(doc.versionOf) : '',
    createdAt: doc.createdAt,
  };
}

// ---------------------------------------------------------------------------
// رفع مجزأ قابل للاستئناف
// ---------------------------------------------------------------------------

function chunkLength(session: { sizeBytes: number; chunkSize: number; totalChunks: number }, index: number): number {
  if (index < session.totalChunks - 1) return session.chunkSize;
  return session.sizeBytes - session.chunkSize * (session.totalChunks - 1);
}

function tempChunkName(uploadId: string, index: number): string {
  return `${uploadId}:${index.toString().padStart(6, '0')}`;
}

async function deleteGridFsFilesByName(bucket: GridFSBucket, filename: string): Promise<void> {
  const files = await bucket.find({ filename }).toArray();
  for (const file of files) {
    try {
      await bucket.delete(file._id as Types.ObjectId);
    } catch {
      // الملف قد يكون محذوفاً مسبقاً
    }
  }
}

function uploadBufferToGridFs(
  bucket: GridFSBucket,
  filename: string,
  buffer: Buffer,
  metadata?: Record<string, unknown>,
): Promise<Types.ObjectId> {
  return new Promise((resolve, reject) => {
    const id = new Types.ObjectId();
    const stream = bucket.openUploadStreamWithId(id, filename, { metadata });
    stream.on('error', reject);
    stream.on('finish', () => resolve(id));
    stream.end(buffer);
  });
}

async function downloadGridFsBuffer(bucket: GridFSBucket, id: Types.ObjectId | string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of bucket.openDownloadStream(new Types.ObjectId(String(id)))) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function initUpload(
  input: {
    filename: string;
    mimeType: string;
    sizeBytes: number;
    category: string;
    ownerType?: string;
    ownerId?: string;
    branchId?: string;
    sha256?: string;
    description?: string;
    versionOf?: string;
    changeNote?: string;
    chunkSize?: number;
  },
  actor: ActorMeta,
) {
  const { FileUploadSession, FileMetadata } = fileModels();
  if (input.sizeBytes > env.UPLOAD_MAX_BYTES) {
    throw badRequest(
      `حجم الملف يتجاوز الحد الأقصى المسموح (${Math.floor(env.UPLOAD_MAX_BYTES / (1024 * 1024))} ميجابايت)`,
      'FILE_TOO_LARGE',
    );
  }
  const declaredMime = input.mimeType.trim().toLowerCase();
  const filename = sanitizeFilename(input.filename);
  const ext = path.extname(filename).toLowerCase();
  if (BLOCKED_EXTENSIONS.has(ext) || BLOCKED_MIMES.has(declaredMime)) {
    await logFileAccess({ action: 'upload_rejected', actor, allowed: false, reason: 'BLOCKED_FILE_TYPE', detail: { filename, mimeType: declaredMime } });
    throw badRequest('نوع الملف غير مسموح به لأسباب أمنية', 'FILE_TYPE_NOT_ALLOWED');
  }
  if (input.versionOf) {
    const existing = await FileMetadata.findOne({ _id: input.versionOf, status: { $nin: ['deleted', 'purged'] } }).lean();
    if (!existing) throw notFound('الملف الأصلي غير موجود', 'FILE_NOT_FOUND');
  }
  const chunkSize = input.chunkSize ?? env.UPLOAD_CHUNK_BYTES;
  const totalChunks = Math.max(1, Math.ceil(input.sizeBytes / chunkSize));
  const uploadId = `up_${randomToken(18)}`;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const created = await FileUploadSession.create({
    uploadId,
    filename,
    sanitizedFilename: filename,
    mimeType: declaredMime,
    sizeBytes: input.sizeBytes,
    chunkSize,
    totalChunks,
    uploadedChunks: [],
    receivedBytes: 0,
    sha256Expected: input.sha256?.toLowerCase(),
    category: input.category,
    ownerType: input.ownerType,
    ownerId: input.ownerId || undefined,
    branchId: input.branchId || undefined,
    description: input.description,
    versionOf: input.versionOf || undefined,
    changeNote: input.changeNote,
    status: 'in_progress',
    createdBy: actor.userId || undefined,
    createdByName: actor.userName,
    expiresAt,
  });
  await logFileAccess({ uploadId, action: 'upload_init', actor, branchId: input.branchId, detail: { filename, sizeBytes: input.sizeBytes } });
  return serializeUploadSession(created.toObject());
}

async function loadOwnedSession(uploadId: string, actor: ActorMeta): Promise<any> {
  const { FileUploadSession } = fileModels();
  const session = await FileUploadSession.findOne({ uploadId }).lean();
  if (!session) throw notFound('جلسة الرفع غير موجودة', 'UPLOAD_SESSION_NOT_FOUND');
  if (session.createdBy && actor.userId && String(session.createdBy) !== actor.userId) {
    await logFileAccess({ uploadId, action: 'upload_denied', actor, allowed: false, reason: 'UPLOAD_OWNER_MISMATCH' });
    throw new AppError('UPLOAD_FORBIDDEN', 'جلسة الرفع لا تخص المستخدم الحالي', 403);
  }
  if (session.status !== 'in_progress') {
    throw conflict('جلسة الرفع لم تعد قابلة للتعديل', 'UPLOAD_SESSION_CLOSED');
  }
  if (new Date(session.expiresAt).getTime() < Date.now()) {
    throw new AppError('UPLOAD_SESSION_EXPIRED', 'انتهت صلاحية جلسة الرفع؛ ابدأ رفعاً جديداً', 410);
  }
  return session;
}

export async function saveChunk(
  uploadId: string,
  index: number,
  buffer: Buffer,
  actor: ActorMeta,
) {
  const { FileUploadSession } = fileModels();
  const session = await loadOwnedSession(uploadId, actor);
  if (!Number.isInteger(index) || index < 0 || index >= session.totalChunks) {
    throw badRequest('رقم الجزء غير صالح', 'INVALID_CHUNK_INDEX');
  }
  const expectedLength = chunkLength(session, index);
  if (buffer.length !== expectedLength) {
    throw badRequest(
      `حجم الجزء ${index} غير مطابق (المتوقع ${expectedLength} بايت، المستلم ${buffer.length})`,
      'INVALID_CHUNK_SIZE',
    );
  }
  const bucket = getGridFSBucket(UPLOAD_TEMP_BUCKET);
  const name = tempChunkName(uploadId, index);
  await deleteGridFsFilesByName(bucket, name);
  await uploadBufferToGridFs(bucket, name, buffer, { uploadId, index });

  const already = (session.uploadedChunks ?? []).includes(index);
  const inc: Record<string, number> = already ? {} : { receivedBytes: expectedLength };
  const update: Record<string, unknown> = { $addToSet: { uploadedChunks: index } };
  if (Object.keys(inc).length > 0) update.$inc = inc;
  const updated = await FileUploadSession.findOneAndUpdate(
    { uploadId, status: 'in_progress' },
    update,
    { new: true },
  ).lean();
  if (!updated) throw conflict('تغيرت حالة جلسة الرفع', 'UPLOAD_SESSION_CLOSED');
  return serializeUploadSession(updated);
}

export async function getUploadStatus(uploadId: string, actor: ActorMeta) {
  const { FileUploadSession } = fileModels();
  const session = await FileUploadSession.findOne({ uploadId }).lean();
  if (!session) throw notFound('جلسة الرفع غير موجودة', 'UPLOAD_SESSION_NOT_FOUND');
  if (session.createdBy && actor.userId && String(session.createdBy) !== actor.userId) {
    throw new AppError('UPLOAD_FORBIDDEN', 'جلسة الرفع لا تخص المستخدم الحالي', 403);
  }
  return serializeUploadSession(session);
}

export async function abortUpload(uploadId: string, actor: ActorMeta) {
  const { FileUploadSession } = fileModels();
  const session = await loadOwnedSession(uploadId, actor);
  const bucket = getGridFSBucket(UPLOAD_TEMP_BUCKET);
  for (const index of session.uploadedChunks ?? []) {
    await deleteGridFsFilesByName(bucket, tempChunkName(uploadId, index));
  }
  await FileUploadSession.updateOne({ uploadId }, { $set: { status: 'aborted' } });
  await logFileAccess({ uploadId, action: 'upload_abort', actor });
  return { uploadId, status: 'aborted' };
}

function normalizeMime(value: string): string {
  const lower = value.split(';')[0]!.trim().toLowerCase();
  return MIME_ALIASES[lower] ?? lower;
}

export function validateMimeSignature(declaredRaw: string, detected: { mime: string; ext: string } | undefined): string {
  const declared = normalizeMime(declaredRaw);
  if (BLOCKED_MIMES.has(declared)) {
    throw badRequest('نوع الملف غير مسموح به لأسباب أمنية', 'FILE_TYPE_NOT_ALLOWED');
  }
  if (!detected) {
    if (declared.startsWith('text/') || ALLOWED_TEXT_MIMES.has(declared)) {
      return declared;
    }
    throw badRequest(
      `تعذر التحقق من بصمة الملف المعلن (${declared}); المحتوى لا يطابق نوعاً معروفاً`,
      'INVALID_MIME_SIGNATURE',
    );
  }
  const detectedMime = normalizeMime(detected.mime);
  if (BLOCKED_MIMES.has(detectedMime)) {
    throw badRequest('نوع الملف الفعلي غير مسموح به لأسباب أمنية', 'FILE_TYPE_NOT_ALLOWED');
  }
  if (declared === 'application/octet-stream') return detectedMime;
  if (declared === detectedMime) return detectedMime;
  if (OFFICE_MIMES.has(declared) && detectedMime === 'application/zip') return declared;
  if (declared.startsWith('image/') && detectedMime.startsWith('image/')) {
    throw badRequest('محتوى الصورة لا يطابق النوع المعلن', 'INVALID_MIME_SIGNATURE');
  }
  throw badRequest(
    `نوع الملف المعلن (${declared}) لا يطابق المحتوى الفعلي (${detectedMime})`,
    'INVALID_MIME_SIGNATURE',
  );
}

export async function completeUpload(uploadId: string, actor: ActorMeta) {
  const { FileUploadSession, FileMetadata, FileVersion, FileProcessingJob } = fileModels();
  const session = await loadOwnedSession(uploadId, actor);

  // حجز جلسة التجميع ذرّياً لمنع الإكمال المزدوج
  const claimed = await FileUploadSession.findOneAndUpdate(
    { uploadId, status: 'in_progress' },
    { $set: { status: 'assembling' } },
    { new: true },
  ).lean();
  if (!claimed) throw conflict('جلسة الرفع قيد التجميع أو مكتملة', 'UPLOAD_SESSION_CLOSED');

  const tempBucket = getGridFSBucket(UPLOAD_TEMP_BUCKET);
  const chunkDocs = await tempBucket
    .find({ filename: { $regex: `^${uploadId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:` } })
    .toArray();
  const chunkMap = new Map<number, Types.ObjectId>();
  for (const doc of chunkDocs) {
    const match = /:(\d+)$/.exec(doc.filename);
    if (match) chunkMap.set(Number(match[1]), doc._id as Types.ObjectId);
  }
  const missing: number[] = [];
  for (let i = 0; i < session.totalChunks; i += 1) {
    if (!chunkMap.has(i)) missing.push(i);
  }
  if (missing.length > 0) {
    await FileUploadSession.updateOne({ uploadId }, { $set: { status: 'in_progress' } });
    throw new AppError('UPLOAD_INCOMPLETE', `لم تُرفع جميع الأجزاء بعد (المتبقي ${missing.length})`, 409, {
      missingChunks: missing,
    });
  }

  // قراءة الجزء الأول لفحص البصمة الثنائية
  const firstBuffer = await downloadGridFsBuffer(tempBucket, chunkMap.get(0)!);
  const { fileTypeFromBuffer } = await import('file-type');
  const detected = await fileTypeFromBuffer(firstBuffer);
  let effectiveMime: string;
  try {
    effectiveMime = validateMimeSignature(session.mimeType, detected ?? undefined);
  } catch (error) {
    await FileUploadSession.updateOne({ uploadId }, { $set: { status: 'failed', error: (error as Error).message } });
    await logFileAccess({ uploadId, action: 'upload_rejected', actor, allowed: false, reason: (error as Error).message });
    throw error;
  }

  const fileId = session.versionOf ? new Types.ObjectId(String(session.versionOf)) : new Types.ObjectId();
  const existingMeta = session.versionOf
    ? await FileMetadata.findOne({ _id: fileId, status: { $nin: ['deleted', 'purged'] } }).lean()
    : null;
  if (session.versionOf && !existingMeta) {
    await FileUploadSession.updateOne({ uploadId }, { $set: { status: 'failed', error: 'FILE_NOT_FOUND' } });
    throw notFound('الملف الأصلي غير موجود', 'FILE_NOT_FOUND');
  }
  const nextVersion = existingMeta ? (existingMeta.version ?? 1) + 1 : 1;
  const finalBucket = getGridFSBucket(FILE_BUCKET);
  const finalFilename = `${fileId.toString()}:v${nextVersion}`;
  const uploadStream = finalBucket.openUploadStream(finalFilename, {
    metadata: { fileId: fileId.toString(), version: nextVersion, uploadedBy: actor.userId },
  });
  const hash = createHash('sha256');
  let totalBytes = 0;
  try {
    for (let i = 0; i < session.totalChunks; i += 1) {
      const buf = await downloadGridFsBuffer(tempBucket, chunkMap.get(i)!);
      hash.update(buf);
      totalBytes += buf.length;
      if (!uploadStream.write(buf)) await once(uploadStream, 'drain');
    }
    uploadStream.end();
    await once(uploadStream, 'finish');
  } catch (error) {
    uploadStream.destroy();
    await FileUploadSession.updateOne(
      { uploadId },
      { $set: { status: 'failed', error: error instanceof Error ? error.message : String(error) } },
    );
    throw error;
  }
  const gridFsId = uploadStream.id as Types.ObjectId;
  const sha256 = hash.digest('hex');

  if (totalBytes !== session.sizeBytes) {
    await finalBucket.delete(gridFsId).catch(() => undefined);
    await FileUploadSession.updateOne({ uploadId }, { $set: { status: 'failed', error: 'SIZE_MISMATCH' } });
    throw badRequest('الحجم الفعلي للملف لا يطابق الحجم المعلن', 'SIZE_MISMATCH');
  }
  if (session.sha256Expected && session.sha256Expected !== sha256) {
    await finalBucket.delete(gridFsId).catch(() => undefined);
    await FileUploadSession.updateOne({ uploadId }, { $set: { status: 'failed', error: 'CHECKSUM_MISMATCH' } });
    throw new AppError('CHECKSUM_MISMATCH', 'بصمة الملف (SHA-256) لا تطابق البصمة المتوقعة', 422, {
      expected: session.sha256Expected,
      actual: sha256,
    });
  }

  // تنظيف الأجزاء المؤقتة
  for (const chunkId of chunkMap.values()) {
    await tempBucket.delete(chunkId).catch(() => undefined);
  }

  const now = new Date();
  const ext = detected?.ext ?? path.extname(session.filename).replace('.', '').toLowerCase();
  const versionBase = {
    fileId,
    version: nextVersion,
    gridFsId,
    sizeBytes: totalBytes,
    sha256,
    mimeType: effectiveMime,
    filename: session.filename,
    changeNote: session.changeNote,
    isCurrent: true,
    uploadedBy: actor.userId || undefined,
    uploadedByName: actor.userName,
  };

  if (existingMeta) {
    await FileVersion.updateMany({ fileId }, { $set: { isCurrent: false } });
    await FileVersion.create(versionBase);
    await FileMetadata.updateOne(
      { _id: fileId },
      {
        $set: {
          filename: session.filename,
          sanitizedFilename: session.filename,
          mimeType: effectiveMime,
          declaredMimeType: session.mimeType,
          extension: ext,
          sizeBytes: totalBytes,
          sha256,
          gridFsId,
          version: nextVersion,
          status: 'quarantined',
          scanStatus: 'pending',
          scanEngine: '',
          scanDetail: undefined,
          scannedAt: undefined,
          processedAt: undefined,
          thumbnails: [],
          uploadedBy: actor.userId || undefined,
          uploadedByName: actor.userName,
          updatedAt: now,
        },
      },
    );
  } else {
    const created = await FileMetadata.create({
      _id: fileId,
      filename: session.filename,
      sanitizedFilename: session.filename,
      mimeType: effectiveMime,
      declaredMimeType: session.mimeType,
      extension: ext,
      sizeBytes: totalBytes,
      sha256,
      category: session.category,
      ownerType: session.ownerType,
      ownerId: session.ownerId,
      branchId: session.branchId,
      gridFsId,
      version: 1,
      status: 'quarantined',
      scanStatus: 'pending',
      description: session.description,
      uploadedBy: actor.userId || undefined,
      uploadedByName: actor.userName,
    });
    await FileVersion.create({ ...versionBase, fileId: created._id });
  }
  const currentVersion = await FileVersion.findOne({ fileId, version: nextVersion }).lean();
  await FileMetadata.updateOne({ _id: fileId }, { $set: { currentVersionId: currentVersion?._id } });

  await FileUploadSession.updateOne(
    { uploadId },
    { $set: { status: 'completed', completedFileId: fileId, error: undefined } },
  );
  await FileProcessingJob.create({
    fileId,
    uploadId,
    version: nextVersion,
    jobType: existingMeta ? 'finalize' : 'finalize',
    status: 'queued',
  });
  await enqueueJob(
    'file.finalize',
    { fileId: fileId.toString(), version: nextVersion, uploadId },
    { idempotencyKey: `file-finalize:${fileId.toString()}:${nextVersion}` },
  );
  await logFileAccess({
    fileId,
    uploadId,
    action: existingMeta ? 'version_upload' : 'upload_complete',
    actor,
    branchId: session.branchId,
    detail: { filename: session.filename, sha256, sizeBytes: totalBytes, version: nextVersion },
  });

  const meta = await FileMetadata.findById(fileId).lean();
  return serializeFile(meta!);
}

// ---------------------------------------------------------------------------
// فحص ClamAV + المعالجة (Sharp) + التنشيط
// ---------------------------------------------------------------------------

async function scanWithClamAV(gridFsId: Types.ObjectId): Promise<{ clean: boolean; detail: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: env.CLAMAV_HOST!, port: env.CLAMAV_PORT });
    const responses: Buffer[] = [];
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn();
    };
    const timeout = setTimeout(() => finish(() => reject(new Error('CLAMAV_TIMEOUT'))), 120000);
    socket.on('error', (error) => {
      clearTimeout(timeout);
      finish(() => reject(error));
    });
    socket.on('data', (data) => responses.push(data));
    socket.on('end', () => {
      clearTimeout(timeout);
      const text = Buffer.concat(responses).toString('utf8').trim();
      if (/FOUND/i.test(text)) finish(() => resolve({ clean: false, detail: text }));
      else if (/\bOK\b/.test(text)) finish(() => resolve({ clean: true, detail: text }));
      else finish(() => reject(new Error(`CLAMAV_UNEXPECTED_RESPONSE: ${text.slice(0, 200)}`)));
    });
    socket.on('connect', async () => {
      try {
        socket.write('zINSTREAM\0');
        const download = getGridFSBucket(FILE_BUCKET).openDownloadStream(gridFsId);
        for await (const raw of download) {
          const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
          const header = Buffer.alloc(4);
          header.writeUInt32BE(chunk.length, 0);
          if (!socket.write(Buffer.concat([header, chunk]))) {
            await once(socket, 'drain');
          }
        }
        socket.write(Buffer.alloc(4));
      } catch (error) {
        clearTimeout(timeout);
        finish(() => reject(error));
      }
    });
  });
}

const THUMBNAIL_SIZES: Array<{ size: 'small' | 'medium' | 'large'; width: number }> = [
  { size: 'small', width: 160 },
  { size: 'medium', width: 480 },
  { size: 'large', width: 960 },
];

async function generateThumbnails(fileId: Types.ObjectId, gridFsId: Types.ObjectId, mimeType: string) {
  if (!mimeType.startsWith('image/') || mimeType === 'image/svg+xml') return [];
  const bucket = getGridFSBucket(FILE_BUCKET);
  const source = await downloadGridFsBuffer(bucket, gridFsId);
  const sharp = (await import('sharp')).default;
  const thumbs: Array<Record<string, unknown>> = [];
  for (const target of THUMBNAIL_SIZES) {
    try {
      const { data, info } = await sharp(source, { failOn: 'none', limitInputPixels: 100_000_000 })
        .rotate()
        .resize({ width: target.width, withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer({ resolveWithObject: true });
      const thumbId = await uploadBufferToGridFs(bucket, `thumb-${target.size}-${fileId.toString()}`, data, {
        fileId: fileId.toString(),
        type: 'thumbnail',
        size: target.size,
      });
      thumbs.push({
        size: target.size,
        gridFsId: thumbId,
        mimeType: 'image/webp',
        width: info.width,
        height: info.height,
        bytes: data.length,
      });
    } catch (error) {
      logger.warn({ err: error, fileId: fileId.toString(), size: target.size }, 'تعذر توليد الصورة المصغرة');
    }
  }
  return thumbs;
}

/** معالجة الملف بعد الرفع: فحص فيروسات، صور مصغرة، ثم نقل من الحجر الصحي إلى نشط */
export async function finalizeFile(fileId: string, version = 1): Promise<Record<string, unknown>> {
  const { FileMetadata, FileProcessingJob } = fileModels();
  const meta = await FileMetadata.findById(fileId);
  if (!meta) throw notFound('الملف غير موجود', 'FILE_NOT_FOUND');
  if (meta.status === 'purged' || meta.status === 'deleted') {
    return { skipped: true, status: meta.status };
  }
  if (meta.status === 'active' && meta.version === version) {
    return { skipped: true, status: 'active' };
  }
  const jobRecord = await FileProcessingJob.findOne({ fileId: meta._id, version, jobType: 'finalize' }).sort({ createdAt: -1 });
  if (jobRecord) {
    jobRecord.status = 'processing';
    jobRecord.attempts = (jobRecord.attempts ?? 0) + 1;
    jobRecord.startedAt = new Date();
    await jobRecord.save();
  }
  try {
    meta.status = 'scanning';
    await meta.save();

    let scanStatus: 'clean' | 'infected' | 'skipped' = 'skipped';
    let scanEngine = 'none';
    let scanDetail = 'لم يُضبط محرك ClamAV في البيئة (CLAMAV_HOST) — تم تخطي الفحص مع تسجيل ذلك';
    if (env.CLAMAV_HOST) {
      scanEngine = 'clamav';
      const result = await scanWithClamAV(meta.gridFsId as Types.ObjectId);
      scanStatus = result.clean ? 'clean' : 'infected';
      scanDetail = result.detail;
    }
    meta.scanStatus = scanStatus;
    meta.scanEngine = scanEngine;
    meta.scanDetail = scanDetail;
    meta.scannedAt = new Date();

    if (scanStatus === 'infected') {
      meta.status = 'infected';
      await meta.save();
      await logFileAccess({ fileId: meta._id, action: 'scan_infected', branchId: meta.branchId, allowed: false, reason: scanDetail });
      if (jobRecord) {
        jobRecord.status = 'completed';
        jobRecord.completedAt = new Date();
        jobRecord.result = { scanStatus, status: 'infected' };
        await jobRecord.save();
      }
      return { scanStatus, status: 'infected', detail: scanDetail };
    }

    if (meta.status !== 'deleted' && meta.status !== 'purged') {
      const thumbs = await generateThumbnails(meta._id as Types.ObjectId, meta.gridFsId as Types.ObjectId, meta.mimeType);
      meta.thumbnails = thumbs as never;
    }
    meta.status = 'active';
    meta.processedAt = new Date();
    await meta.save();
    await logFileAccess({
      fileId: meta._id,
      action: 'activated',
      branchId: meta.branchId,
      detail: { scanStatus, thumbnails: (meta.thumbnails ?? []).length },
    });
    if (jobRecord) {
      jobRecord.status = 'completed';
      jobRecord.completedAt = new Date();
      jobRecord.result = { scanStatus, status: 'active', thumbnails: (meta.thumbnails ?? []).length };
      await jobRecord.save();
    }
    return { scanStatus, status: 'active', thumbnails: (meta.thumbnails ?? []).length };
  } catch (error) {
    meta.status = 'quarantined';
    meta.scanStatus = 'error';
    meta.scanEngine = env.CLAMAV_HOST ? 'clamav' : 'none';
    meta.scanDetail = error instanceof Error ? error.message : String(error);
    await meta.save().catch(() => undefined);
    if (jobRecord) {
      jobRecord.status = 'failed';
      jobRecord.lastError = error instanceof Error ? error.message : String(error);
      await jobRecord.save().catch(() => undefined);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// الحذف الناعم والتنظيف النهائي
// ---------------------------------------------------------------------------

export async function softDeleteFile(fileId: string, reason: string, actor: ActorMeta) {
  const { FileMetadata, FileDeletionJob } = fileModels();
  const meta = await FileMetadata.findById(fileId).lean();
  if (!meta) throw notFound('الملف غير موجود', 'FILE_NOT_FOUND');
  if (meta.status === 'deleted' || meta.status === 'purged') {
    throw conflict('الملف محذوف بالفعل', 'FILE_ALREADY_DELETED');
  }
  const now = new Date();
  const graceMs = 7 * 24 * 60 * 60 * 1000;
  const scheduledAt = new Date(now.getTime() + graceMs);
  await FileMetadata.updateOne(
    { _id: fileId },
    { $set: { status: 'deleted', deletedAt: now, deletedBy: actor.userId || undefined, deleteReason: reason } },
  );
  const deletionJob = await FileDeletionJob.create({
    fileId,
    reason,
    status: 'pending',
    scheduledAt,
    requestedBy: actor.userId || undefined,
    requestedByName: actor.userName,
  });
  await enqueueJob(
    'file.purge',
    { fileId, deletionJobId: String(deletionJob._id) },
    { idempotencyKey: `file-purge:${fileId}:${String(deletionJob._id)}`, runAt: scheduledAt },
  );
  await logFileAccess({ fileId, action: 'soft_delete', actor, branchId: meta.branchId, detail: { reason, scheduledAt } });
  return { fileId, status: 'deleted', scheduledPurgeAt: scheduledAt };
}

export async function restoreFile(fileId: string, actor: ActorMeta) {
  const { FileMetadata, FileDeletionJob } = fileModels();
  const meta = await FileMetadata.findById(fileId).lean();
  if (!meta) throw notFound('الملف غير موجود', 'FILE_NOT_FOUND');
  if (meta.status !== 'deleted') throw conflict('الملف ليس محذوفاً', 'FILE_NOT_DELETED');
  await FileMetadata.updateOne(
    { _id: fileId },
    { $set: { status: meta.scanStatus === 'infected' ? 'infected' : 'active', deletedAt: undefined, deletedBy: undefined, deleteReason: undefined } },
  );
  await FileDeletionJob.updateMany({ fileId, status: 'pending' }, { $set: { status: 'cancelled', processedAt: new Date() } });
  await logFileAccess({ fileId, action: 'restore', actor, branchId: meta.branchId });
  const fresh = await FileMetadata.findById(fileId).lean();
  return serializeFile(fresh!);
}

/** حذف نهائي لملف (GridFS + النسخ + الصور المصغرة) */
export async function purgeFile(fileId: string, deletionJobId?: string): Promise<{ purged: boolean }> {
  const { FileMetadata, FileVersion, FileDeletionJob, FileProcessingJob } = fileModels();
  const meta = await FileMetadata.findById(fileId).lean();
  if (!meta) return { purged: false };
  const bucket = getGridFSBucket(FILE_BUCKET);
  const versions = await FileVersion.find({ fileId }).lean();
  const ids = new Set<string>();
  if (meta.gridFsId) ids.add(String(meta.gridFsId));
  for (const version of versions) ids.add(String(version.gridFsId));
  for (const thumb of meta.thumbnails ?? []) ids.add(String(thumb.gridFsId));
  for (const id of ids) {
    try {
      await bucket.delete(new Types.ObjectId(id));
    } catch {
      // غير موجود مسبقاً
    }
  }
  if (meta.status !== 'purged') {
    await FileMetadata.updateOne(
      { _id: fileId },
      { $set: { status: 'purged', purgedAt: new Date(), thumbnails: [] } },
    );
  }
  if (deletionJobId) {
    await FileDeletionJob.updateOne(
      { _id: deletionJobId },
      { $set: { status: 'completed', processedAt: new Date() }, $inc: { attempts: 1 } },
    );
  } else {
    await FileDeletionJob.updateMany(
      { fileId, status: 'pending' },
      { $set: { status: 'completed', processedAt: new Date() } },
    );
  }
  await logFileAccess({ fileId, action: 'purge', detail: { deletedObjects: ids.size } });
  return { purged: true };
}

/** تنظيف جلسات الرفع المنتهية والأجزاء المؤقتة */
export async function cleanupExpiredUploads(): Promise<{ aborted: number; chunksRemoved: number }> {
  const { FileUploadSession } = fileModels();
  const now = new Date();
  const expired = await FileUploadSession.find({
    status: { $in: ['in_progress', 'assembling', 'failed'] },
    expiresAt: { $lt: now },
  }).lean();
  const bucket = getGridFSBucket(UPLOAD_TEMP_BUCKET);
  let chunksRemoved = 0;
  for (const session of expired) {
    for (const index of session.uploadedChunks ?? []) {
      try {
        await deleteGridFsFilesByName(bucket, tempChunkName(session.uploadId, index));
        chunksRemoved += 1;
      } catch {
        // تجاهل
      }
    }
    await FileUploadSession.updateOne({ _id: session._id }, { $set: { status: 'aborted', uploadedChunks: [] } });
  }
  return { aborted: expired.length, chunksRemoved };
}

// ---------------------------------------------------------------------------
// النسخ الاحتياطي للملفات
// ---------------------------------------------------------------------------

export async function runFileBackup(input: { userId?: string; userName?: string; note?: string } = {}) {
  const { FileBackupRecord, FileMetadata } = fileModels();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupId = `files-${stamp}-${randomUUID().slice(0, 6)}`;
  const targetDir = path.join(env.BACKUP_DIR, 'files', backupId);
  await mkdir(targetDir, { recursive: true });
  const record = await FileBackupRecord.create({
    backupId,
    type: 'files',
    status: 'running',
    startedAt: new Date(),
    targetDir,
    createdBy: input.userId || undefined,
    createdByName: input.userName,
  });
  try {
    const files = await FileMetadata.find({ status: { $in: ['active', 'quarantined', 'infected'] } }).lean();
    const bucket = getGridFSBucket(FILE_BUCKET);
    const manifest: Array<Record<string, unknown>> = [];
    let totalBytes = 0;
    for (const file of files) {
      const target = path.join(targetDir, `${String(file._id)}__v${file.version ?? 1}.bin`);
      await pipeline(bucket.openDownloadStream(new Types.ObjectId(String(file.gridFsId))), createWriteStream(target));
      totalBytes += file.sizeBytes ?? 0;
      manifest.push({
        fileId: String(file._id),
        filename: file.filename,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        version: file.version ?? 1,
        category: file.category,
        status: file.status,
        storedAs: path.basename(target),
      });
    }
    const manifestBody = JSON.stringify(
      { backupId, createdAt: new Date().toISOString(), note: input.note ?? '', files: manifest },
      null,
      2,
    );
    const manifestPath = path.join(targetDir, 'manifest.json');
    await writeFile(manifestPath, manifestBody, 'utf8');
    const manifestSha256 = createHash('sha256').update(manifestBody).digest('hex');
    await FileMetadata.updateMany(
      { _id: { $in: files.map((f) => f._id) } },
      { $inc: { backupCount: 1 } },
    );
    await FileBackupRecord.updateOne(
      { _id: record._id },
      {
        $set: {
          status: 'completed',
          completedAt: new Date(),
          fileCount: files.length,
          totalBytes,
          manifestPath,
          manifestSha256,
        },
      },
    );
    await logFileAccess({ action: 'backup', detail: { backupId, fileCount: files.length, totalBytes } });
    const fresh = await FileBackupRecord.findById(record._id).lean();
    return fresh!;
  } catch (error) {
    await FileBackupRecord.updateOne(
      { _id: record._id },
      { $set: { status: 'failed', completedAt: new Date(), error: error instanceof Error ? error.message : String(error) } },
    );
    throw error;
  }
}

export async function applyBackupRetention(): Promise<{ removed: number }> {
  const { FileBackupRecord } = fileModels();
  const cutoff = new Date(Date.now() - env.BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const old = await FileBackupRecord.find({ status: 'completed', completedAt: { $lt: cutoff }, removedAt: null }).lean();
  let removed = 0;
  for (const record of old) {
    if (record.targetDir && record.targetDir.startsWith(env.BACKUP_DIR)) {
      await rm(record.targetDir, { recursive: true, force: true }).catch(() => undefined);
    }
    await FileBackupRecord.updateOne({ _id: record._id }, { $set: { removedAt: new Date() } });
    removed += 1;
  }
  return { removed };
}

export function serializeBackupRecord(doc: Record<string, any>) {
  return {
    id: String(doc._id),
    backupId: doc.backupId,
    type: doc.type,
    status: doc.status,
    startedAt: doc.startedAt,
    completedAt: doc.completedAt,
    fileCount: doc.fileCount ?? 0,
    totalBytes: doc.totalBytes ?? 0,
    manifestPath: doc.manifestPath ?? '',
    manifestSha256: doc.manifestSha256 ?? '',
    createdByName: doc.createdByName ?? '',
    error: doc.error ?? '',
    removedAt: doc.removedAt,
  };
}

export function getFileBucket(): GridFSBucket {
  return getGridFSBucket(FILE_BUCKET);
}

void os;
void randomUUID;
