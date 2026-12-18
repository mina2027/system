import { Router, type Request } from 'express';
import express from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import {
  fileCategorySchema,
  fileRelationSchema,
  fileUploadInitSchema,
  objectIdSchema,
} from '@erp/validation';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import { asyncHandler, assertBranchAccess, ok, paginated, parsePage, toSearchRegex } from '../../shared/http.js';
import { env } from '../../config/env.js';
import { fileModels, type FileModels } from './models.js';
import {
  abortUpload,
  completeUpload,
  getFileBucket,
  getUploadStatus,
  initUpload,
  logFileAccess,
  purgeFile,
  restoreFile,
  runFileBackup,
  saveChunk,
  serializeBackupRecord,
  serializeFile,
  serializeUploadSession,
  softDeleteFile,
  type ActorMeta,
} from './service.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const filesRouter = Router();
filesRouter.use(authenticate);

function actorFrom(req: Request): ActorMeta {
  return {
    userId: req.user!.id,
    userName: req.user!.fullName,
    ip: req.ip,
    userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
  };
}

async function guardedFile(req: Request, id: string, action: string) {
  const { FileMetadata } = fileModels();
  if (!Types.ObjectId.isValid(id)) throw notFound('الملف غير موجود', 'FILE_NOT_FOUND');
  const meta = await FileMetadata.findById(id).lean();
  if (!meta) throw notFound('الملف غير موجود', 'FILE_NOT_FOUND');
  const branchId = meta.branchId ? String(meta.branchId) : undefined;
  try {
    assertBranchAccess(req.user!, branchId);
  } catch (error) {
    await logFileAccess({
      fileId: meta._id,
      action,
      actor: actorFrom(req),
      branchId,
      allowed: false,
      reason: 'BRANCH_FORBIDDEN',
    });
    throw error;
  }
  return meta;
}

// ---------------------------------------------------------------------------
// الرفع المجزأ القابل للاستئناف
// ---------------------------------------------------------------------------

filesRouter.post(
  '/uploads/init',
  requirePermission('files.write'),
  asyncHandler(async (req, res) => {
    const body = fileUploadInitSchema.parse(req.body);
    if (body.branchId) assertBranchAccess(req.user!, body.branchId);
    const session = await initUpload(body, actorFrom(req));
    ok(res, session, 201);
  }),
);

filesRouter.get(
  '/uploads/:uploadId',
  requirePermission('files.write'),
  asyncHandler(async (req, res) => {
    ok(res, await getUploadStatus(req.params.uploadId, actorFrom(req)));
  }),
);

filesRouter.put(
  '/uploads/:uploadId/chunks/:index',
  requirePermission('files.write'),
  express.raw({ type: () => true, limit: env.UPLOAD_CHUNK_BYTES + 65536 }),
  asyncHandler(async (req, res) => {
    const index = Number(req.params.index);
    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (buffer.length === 0) throw badRequest('جزء الملف فارغ', 'EMPTY_CHUNK');
    const session = await saveChunk(req.params.uploadId, index, buffer, actorFrom(req));
    ok(res, session);
  }),
);

filesRouter.post(
  '/uploads/:uploadId/complete',
  requirePermission('files.write'),
  asyncHandler(async (req, res) => {
    const file = await completeUpload(req.params.uploadId, actorFrom(req));
    ok(res, file, 201);
  }),
);

filesRouter.post(
  '/uploads/:uploadId/abort',
  requirePermission('files.write'),
  asyncHandler(async (req, res) => {
    ok(res, await abortUpload(req.params.uploadId, actorFrom(req)));
  }),
);

// ---------------------------------------------------------------------------
// النسخ الاحتياطي والإحصاءات
// ---------------------------------------------------------------------------

filesRouter.get(
  '/backups',
  requirePermission('files.read'),
  asyncHandler(async (_req, res) => {
    const { FileBackupRecord } = fileModels();
    const records = await FileBackupRecord.find().sort({ startedAt: -1 }).limit(100).lean();
    ok(res, records.map(serializeBackupRecord));
  }),
);

filesRouter.post(
  '/backups',
  requirePermission('files.write'),
  asyncHandler(async (req, res) => {
    const body = z.object({ note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
    const record = await runFileBackup({ userId: req.user!.id, userName: req.user!.fullName, note: body.note });
    ok(res, serializeBackupRecord(record), 201);
  }),
);

filesRouter.get(
  '/stats',
  requirePermission('files.read'),
  asyncHandler(async (_req, res) => {
    const { FileMetadata } = fileModels();
    const byStatus = await FileMetadata.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 }, bytes: { $sum: '$sizeBytes' } } },
    ]);
    const byCategory = await FileMetadata.aggregate([
      { $match: { status: { $nin: ['purged'] } } },
      { $group: { _id: '$category', count: { $sum: 1 }, bytes: { $sum: '$sizeBytes' } } },
    ]);
    ok(res, {
      byStatus: byStatus.map((row) => ({ status: row._id, count: row.count, bytes: row.bytes })),
      byCategory: byCategory.map((row) => ({ category: row._id, count: row.count, bytes: row.bytes })),
    });
  }),
);

// ---------------------------------------------------------------------------
// القائمة والتفاصيل
// ---------------------------------------------------------------------------

filesRouter.get(
  '/',
  requirePermission('files.read'),
  asyncHandler(async (req, res) => {
    const { FileMetadata } = fileModels();
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (req.query.includeDeleted !== 'true') filter.status = { $nin: ['deleted', 'purged'] };
    else filter.status = { $ne: 'purged' };
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    if (typeof req.query.category === 'string' && req.query.category) filter.category = req.query.category;
    if (typeof req.query.ownerType === 'string' && req.query.ownerType) filter.ownerType = req.query.ownerType;
    if (typeof req.query.ownerId === 'string' && req.query.ownerId) filter.ownerId = req.query.ownerId;
    const branchId = page.branchId ?? (typeof req.query.branchId === 'string' ? req.query.branchId : undefined);
    if (branchId) {
      assertBranchAccess(req.user!, branchId);
      filter.branchId = branchId;
    } else if (!req.user!.roleCodes.includes('admin') && req.user!.branchIds.length > 0) {
      filter.$or = [{ branchId: { $in: req.user!.branchIds } }, { branchId: null }, { branchId: { $exists: false } }];
    }
    if (page.search) {
      const rx = toSearchRegex(page.search);
      filter.$and = [{ $or: [{ filename: rx }, { description: rx }, { tags: rx }] }];
    }
    const [rows, total] = await Promise.all([
      FileMetadata.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      FileMetadata.countDocuments(filter),
    ]);
    ok(res, paginated(rows.map(serializeFile), total, page.page, page.pageSize));
  }),
);

filesRouter.get(
  '/:id',
  requirePermission('files.read'),
  asyncHandler(async (req, res) => {
    const meta = await guardedFile(req, req.params.id!, 'view');
    const { FileVersion, FileRelation } = fileModels();
    const [versions, relations] = await Promise.all([
      FileVersion.find({ fileId: meta._id }).sort({ version: -1 }).lean(),
      FileRelation.find({ fileId: meta._id }).sort({ createdAt: -1 }).lean(),
    ]);
    ok(res, {
      ...serializeFile(meta),
      versions: versions.map((version) => ({
        id: String(version._id),
        version: version.version,
        sizeBytes: version.sizeBytes,
        sha256: version.sha256,
        mimeType: version.mimeType,
        filename: version.filename,
        changeNote: version.changeNote ?? '',
        isCurrent: Boolean(version.isCurrent),
        uploadedByName: version.uploadedByName ?? '',
        createdAt: version.createdAt,
      })),
      relations: relations.map((relation) => ({
        id: String(relation._id),
        entityType: relation.entityType,
        entityId: String(relation.entityId),
        relationType: relation.relationType,
        createdByName: relation.createdByName ?? '',
        createdAt: relation.createdAt,
      })),
    });
  }),
);

// ---------------------------------------------------------------------------
// التنزيل والعرض
// ---------------------------------------------------------------------------

async function streamDownload(
  req: Request,
  res: any,
  meta: Record<string, any>,
  action: string,
) {
  if (meta.status !== 'active') {
    await logFileAccess({
      fileId: meta._id,
      action,
      actor: actorFrom(req),
      branchId: meta.branchId,
      allowed: false,
      reason: `FILE_${String(meta.status).toUpperCase()}`,
    });
    throw forbidden(
      meta.status === 'quarantined' || meta.status === 'scanning'
        ? 'الملف قيد الفحص ولم يُفعَّل بعد'
        : meta.status === 'infected'
          ? 'الملف مصاب ببرمجية ضارة ولا يمكن تنزيله'
          : 'الملف غير متاح للتنزيل',
      'FILE_NOT_AVAILABLE',
    );
  }
  const bucket = getFileBucket();
  let gridFsId = new Types.ObjectId(String(meta.gridFsId));
  const thumbSize = typeof req.query.thumb === 'string' ? req.query.thumb : undefined;
  if (action === 'thumbnail' || thumbSize) {
    const size = action === 'thumbnail' ? String((req.params as Record<string, string>).size) : thumbSize;
    const thumb = (meta.thumbnails ?? []).find((item: Record<string, any>) => item.size === size);
    if (!thumb) throw notFound('لا توجد صورة مصغرة بهذا المقاس', 'THUMBNAIL_NOT_FOUND');
    gridFsId = new Types.ObjectId(String(thumb.gridFsId));
  }
  const fileInfo: any = await bucket.find({ _id: gridFsId }).next();
  if (!fileInfo) throw notFound('محتوى الملف غير موجود في المخزن', 'FILE_CONTENT_MISSING');

  const isThumb = action === 'thumbnail' || Boolean(thumbSize);
  const mimeType = isThumb
    ? meta.thumbnails.find((item: Record<string, any>) => String(item.gridFsId) === gridFsId.toString())?.mimeType ?? 'image/webp'
    : meta.mimeType;
  const downloadName = isThumb ? `thumb-${meta.filename}.webp` : meta.filename;

  res.setHeader('Content-Type', mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader(
    'Content-Disposition',
    `${req.query.download === '1' || action === 'download' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
  );

  const range = req.headers.range;
  let start = 0;
  let end = fileInfo.length - 1;
  let statusCode = 200;
  if (typeof range === 'string' && !isThumb) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (match) {
      if (match[1]) start = Number(match[1]);
      if (match[2]) end = Number(match[2]);
      if (!match[1] && match[2]) {
        start = Math.max(0, fileInfo.length - Number(match[2]));
        end = fileInfo.length - 1;
      }
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= fileInfo.length) {
        res.status(416).setHeader('Content-Range', `bytes */${fileInfo.length}`);
        res.end();
        return;
      }
      end = Math.min(end, fileInfo.length - 1);
      statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileInfo.length}`);
    }
  }
  res.setHeader('Content-Length', String(end - start + 1));
  res.status(statusCode);

  await logFileAccess({
    fileId: meta._id,
    action: isThumb ? 'thumbnail' : 'download',
    actor: actorFrom(req),
    branchId: meta.branchId,
    detail: { range: range ?? null },
  });
  if (!isThumb) {
    const { FileMetadata } = fileModels();
    await FileMetadata.updateOne({ _id: meta._id }, { $inc: { downloadCount: 1 } }).catch(() => undefined);
  }
  const stream = bucket.openDownloadStream(gridFsId, { start, end: end + 1 });
  stream.on('error', () => {
    if (!res.headersSent) res.status(500).json({ error: { code: 'STREAM_ERROR', message: 'تعذر قراءة الملف' } });
    else res.end();
  });
  stream.pipe(res);
}

filesRouter.get(
  '/:id/download',
  requirePermission('files.read'),
  asyncHandler(async (req, res) => {
    const meta = await guardedFile(req, req.params.id!, 'download');
    await streamDownload(req, res, meta, 'download');
  }),
);

filesRouter.get(
  '/:id/thumbnail/:size',
  requirePermission('files.read'),
  asyncHandler(async (req, res) => {
    const meta = await guardedFile(req, req.params.id!, 'thumbnail');
    await streamDownload(req, res, meta, 'thumbnail');
  }),
);

// ---------------------------------------------------------------------------
// التعديل والإصدارات والعلاقات والحذف
// ---------------------------------------------------------------------------

filesRouter.patch(
  '/:id',
  requirePermission('files.write'),
  asyncHandler(async (req, res) => {
    const meta = await guardedFile(req, req.params.id!, 'update');
    const body = z
      .object({
        description: z.string().trim().max(300).optional(),
        category: fileCategorySchema.optional(),
        ownerType: z.string().trim().max(60).optional(),
        ownerId: objectIdSchema.optional(),
      })
      .parse(req.body);
    const { FileMetadata } = fileModels();
    const updated = await FileMetadata.findByIdAndUpdate(
      meta._id,
      {
        $set: {
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.category !== undefined ? { category: body.category } : {}),
          ...(body.ownerType !== undefined ? { ownerType: body.ownerType } : {}),
          ...(body.ownerId !== undefined ? { ownerId: body.ownerId } : {}),
        },
      },
      { new: true },
    ).lean();
    await logFileAccess({ fileId: meta._id, action: 'update', actor: actorFrom(req), branchId: meta.branchId, detail: body });
    ok(res, serializeFile(updated!));
  }),
);

filesRouter.post(
  '/:id/versions/init',
  requirePermission('files.write'),
  asyncHandler(async (req, res) => {
    const meta = await guardedFile(req, req.params.id!, 'version_init');
    if (meta.status === 'deleted' || meta.status === 'purged') {
      throw badRequest('لا يمكن رفع نسخة جديدة لملف محذوف', 'FILE_DELETED');
    }
    const body = z
      .object({
        filename: z.string().trim().min(1).max(255).optional(),
        mimeType: z.string().trim().min(3).max(150),
        sizeBytes: z.number().int().positive().max(env.UPLOAD_MAX_BYTES),
        sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
        changeNote: z.string().trim().max(300).optional(),
      })
      .parse(req.body);
    const session = await initUpload(
      {
        filename: body.filename ?? meta.filename,
        mimeType: body.mimeType,
        sizeBytes: body.sizeBytes,
        category: meta.category,
        ownerType: meta.ownerType,
        ownerId: meta.ownerId ? String(meta.ownerId) : undefined,
        branchId: meta.branchId ? String(meta.branchId) : undefined,
        sha256: body.sha256,
        versionOf: String(meta._id),
        changeNote: body.changeNote,
      },
      actorFrom(req),
    );
    ok(res, session, 201);
  }),
);

filesRouter.post(
  '/:id/relations',
  requirePermission('files.write'),
  asyncHandler(async (req, res) => {
    const meta = await guardedFile(req, req.params.id!, 'relate');
    const body = fileRelationSchema.parse(req.body);
    const { FileRelation } = fileModels();
    const existing = await FileRelation.findOne({
      fileId: meta._id,
      entityType: body.entityType,
      entityId: body.entityId,
      relationType: body.relationType,
    }).lean();
    if (existing) {
      ok(res, {
        id: String(existing._id),
        entityType: existing.entityType,
        entityId: String(existing.entityId),
        relationType: existing.relationType,
      });
      return;
    }
    const relation = await FileRelation.create({
      fileId: meta._id,
      entityType: body.entityType,
      entityId: body.entityId,
      relationType: body.relationType,
      branchId: meta.branchId,
      createdBy: req.user!.id,
      createdByName: req.user!.fullName,
    });
    await logFileAccess({
      fileId: meta._id,
      action: 'relate',
      actor: actorFrom(req),
      branchId: meta.branchId,
      detail: { entityType: body.entityType, entityId: body.entityId },
    });
    ok(res, {
      id: String(relation._id),
      entityType: relation.entityType,
      entityId: String(relation.entityId),
      relationType: relation.relationType,
    }, 201);
  }),
);

filesRouter.delete(
  '/:id/relations/:relationId',
  requirePermission('files.write'),
  asyncHandler(async (req, res) => {
    const meta = await guardedFile(req, req.params.id!, 'unrelate');
    const { FileRelation } = fileModels();
    const deleted = await FileRelation.deleteOne({ _id: req.params.relationId, fileId: meta._id });
    if (deleted.deletedCount === 0) throw notFound('العلاقة غير موجودة');
    await logFileAccess({ fileId: meta._id, action: 'unrelate', actor: actorFrom(req), branchId: meta.branchId });
    ok(res, { removed: true });
  }),
);

filesRouter.post(
  '/:id/restore',
  requirePermission('files.write'),
  asyncHandler(async (req, res) => {
    const meta = await guardedFile(req, req.params.id!, 'restore');
    ok(res, await restoreFile(String(meta._id), actorFrom(req)));
  }),
);

filesRouter.delete(
  '/:id',
  requirePermission('files.delete'),
  asyncHandler(async (req, res) => {
    const meta = await guardedFile(req, req.params.id!, 'delete');
    const reason =
      typeof req.query.reason === 'string' && req.query.reason.trim().length > 0
        ? req.query.reason.trim().slice(0, 300)
        : 'حذف بواسطة المستخدم';
    const result = await softDeleteFile(String(meta._id), reason, actorFrom(req));
    ok(res, result);
  }),
);

filesRouter.post(
  '/:id/purge-now',
  requirePermission('files.delete'),
  asyncHandler(async (req, res) => {
    const meta = await guardedFile(req, req.params.id!, 'purge');
    if (meta.status !== 'deleted') {
      throw badRequest('يجب حذف الملف (حذفاً ناعماً) قبل الحذف النهائي', 'FILE_NOT_DELETED');
    }
    ok(res, await purgeFile(String(meta._id)));
  }),
);

void logFileAccess;
void serializeUploadSession;
void serializeFile;
export type { FileModels };
