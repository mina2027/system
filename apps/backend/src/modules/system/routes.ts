import { Router, type Request, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import { asyncHandler, ok, paginated, parsePage, toSearchRegex } from '../../shared/http.js';
import { authenticate, requirePermission } from '../identity/middleware.js';
import { AuditLogModel } from '../identity/models.js';
import { JobModel, getQueueStats, getRegisteredJobTypes, runJobById } from '../../infrastructure/queue/job-queue.js';
import { getFileConnection } from '../../infrastructure/db/file-db.js';

export const auditRouter = Router();
auditRouter.use(authenticate);

auditRouter.get(
  '/',
  requirePermission('audit.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.action === 'string' && req.query.action) filter.action = req.query.action;
    if (typeof req.query.entityType === 'string' && req.query.entityType) filter.entityType = req.query.entityType;
    if (typeof req.query.entityId === 'string' && req.query.entityId) filter.entityId = req.query.entityId;
    if (typeof req.query.actorId === 'string' && req.query.actorId) filter.actorId = req.query.actorId;
    if (typeof req.query.branchId === 'string' && req.query.branchId) filter.branchId = req.query.branchId;
    if (typeof req.query.from === 'string' || typeof req.query.to === 'string') {
      const range: Record<string, Date> = {};
      if (typeof req.query.from === 'string' && req.query.from) {
        const from = new Date(req.query.from);
        if (!Number.isNaN(from.getTime())) range.$gte = from;
      }
      if (typeof req.query.to === 'string' && req.query.to) {
        const to = new Date(req.query.to);
        if (!Number.isNaN(to.getTime())) range.$lte = to;
      }
      if (Object.keys(range).length > 0) filter.at = range;
    }
    if (page.search) {
      const rx = toSearchRegex(page.search);
      filter.$or = [{ action: rx }, { entityType: rx }, { actorName: rx }, { entityId: rx }];
    }
    const [rows, total] = await Promise.all([
      AuditLogModel.find(filter)
        .sort({ at: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      AuditLogModel.countDocuments(filter),
    ]);
    ok(
      res,
      paginated(
        rows.map((row) => ({
          id: String(row._id),
          actorId: row.actorId ? String(row.actorId) : '',
          actorName: row.actorName ?? '',
          action: row.action,
          entityType: row.entityType,
          entityId: row.entityId ?? '',
          branchId: row.branchId ? String(row.branchId) : '',
          before: row.before ?? null,
          after: row.after ?? null,
          ip: row.ip ?? '',
          correlationId: row.correlationId ?? '',
          at: row.at,
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

// ---------------------------------------------------------------------------
// مراقبة المهام الخلفية (تعمل داخل عملية الخادم)
// ---------------------------------------------------------------------------

export const jobsRouter = Router();
jobsRouter.use(authenticate);

function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user?.roleCodes.includes('admin')) return next(forbidden('هذا الإجراء متاح لمدير النظام فقط'));
  next();
}

jobsRouter.get(
  '/stats',
  requireAdmin,
  asyncHandler(async (_req, res) => {
    ok(res, { ...(await getQueueStats()), handlers: getRegisteredJobTypes() });
  }),
);

jobsRouter.get(
  '/',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    if (typeof req.query.type === 'string' && req.query.type) filter.type = req.query.type;
    const [rows, total] = await Promise.all([
      JobModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      JobModel.countDocuments(filter),
    ]);
    ok(
      res,
      paginated(
        rows.map((job) => ({
          id: String(job._id),
          type: job.type,
          status: job.status,
          priority: job.priority,
          attempts: job.attempts,
          maxAttempts: job.maxAttempts,
          runAt: job.runAt,
          lockedBy: job.lockedBy ?? '',
          lastError: job.lastError ?? '',
          result: job.result ?? null,
          idempotencyKey: job.idempotencyKey ?? '',
          completedAt: job.completedAt,
          createdAt: job.createdAt,
          updatedAt: job.updatedAt,
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

jobsRouter.post(
  '/:id/run',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const job = await JobModel.findById(req.params.id).lean();
    if (!job) throw notFound('المهمة غير موجودة', 'JOB_NOT_FOUND');
    if (job.status !== 'queued') throw badRequest('لا يمكن تشغيل مهمة ليست في حالة انتظار', 'JOB_NOT_QUEUED');
    await runJobById(String(job._id));
    const fresh = await JobModel.findById(job._id).lean();
    ok(res, { id: String(job._id), status: fresh?.status ?? job.status, result: fresh?.result ?? null });
  }),
);

jobsRouter.post(
  '/:id/retry',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = z.object({ resetAttempts: z.boolean().optional() }).parse(req.body ?? {});
    const job = await JobModel.findById(req.params.id);
    if (!job) throw notFound('المهمة غير موجودة', 'JOB_NOT_FOUND');
    if (job.status !== 'dead' && job.status !== 'failed') {
      throw badRequest('الإعادة متاحة فقط للمهام الفاشلة', 'JOB_NOT_FAILED');
    }
    job.status = 'queued';
    job.runAt = new Date();
    job.lastError = undefined;
    if (body.resetAttempts !== false) job.attempts = 0;
    await job.save();
    ok(res, { id: String(job._id), status: job.status });
  }),
);

jobsRouter.get(
  '/storage',
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const conn = getFileConnection();
    const db = conn.db;
    if (!db) throw notFound('قاعدة بيانات الملفات غير متصلة');
    const collections = await db.listCollections().toArray();
    const stats: Array<{ name: string; count: number }> = [];
    for (const collection of collections) {
      if (/\.(files|chunks)$/.test(collection.name)) continue;
      const count = await db.collection(collection.name).estimatedDocumentCount();
      stats.push({ name: collection.name, count });
    }
    ok(res, { dbName: conn.name, collections: stats });
  }),
);
