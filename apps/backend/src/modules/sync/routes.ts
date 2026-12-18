import { Router } from 'express';
import { allocationAckSchema, conflictResolutionSchema, syncBatchSchema } from '@erp/validation';
import { badRequest, notFound } from '../../shared/errors.js';
import { asyncHandler, assertBranchAccess, ok, paginated, parsePage } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import { PosDeviceModel } from '../organization/models.js';
import { getSettings } from '../organization/service.js';
import {
  AllocationGrantModel,
  SyncConflictModel,
  SyncEventLogModel,
} from '../allocation/models.js';
import { acknowledgeGrants, serializeGrantForDevice } from '../allocation/service.js';
import { authenticate, requirePermission } from '../identity/middleware.js';
import { authenticateDevice } from './device-auth.js';
import {
  buildBootstrap,
  enrollDevice,
  enrollSchema,
  processSyncBatch,
  resolveSyncConflict,
  serializeConflict,
  serializeSyncLog,
} from './service.js';

/** مسارات عامة (توثيق الجهاز أو بدون توثيق) */
export const syncPublicRouter = Router();

syncPublicRouter.post(
  '/enroll',
  asyncHandler(async (req, res) => {
    const body = enrollSchema.parse(req.body);
    const result = await enrollDevice(body);
    ok(res, result);
  }),
);

const deviceRouter = Router();

deviceRouter.get(
  '/bootstrap',
  authenticateDevice,
  asyncHandler(async (req, res) => {
    const data = await buildBootstrap(req.device!.id);
    await PosDeviceModel.updateOne({ _id: req.device!.id }, { $set: { lastSeenAt: new Date(), lastSyncAt: new Date() } });
    ok(res, data);
  }),
);

deviceRouter.post(
  '/events',
  authenticateDevice,
  asyncHandler(async (req, res) => {
    const body = syncBatchSchema.parse(req.body);
    const result = await processSyncBatch(req.device!.id, body as never);
    ok(res, result);
  }),
);

deviceRouter.get(
  '/state',
  authenticateDevice,
  asyncHandler(async (req, res) => {
    const device = await PosDeviceModel.findById(req.device!.id).lean();
    if (!device) throw notFound('الجهاز غير موجود', 'DEVICE_NOT_FOUND');
    const [pendingGrants, openConflicts, lastLog] = await Promise.all([
      AllocationGrantModel.countDocuments({ deviceId: device._id, status: 'pending' }),
      SyncConflictModel.countDocuments({ deviceId: device._id, status: 'open' }),
      SyncEventLogModel.findOne({ deviceId: device._id }).sort({ seq: -1 }).lean(),
    ]);
    const settings = await getSettings();
    ok(res, {
      serverTime: new Date().toISOString(),
      device: {
        id: String(device._id),
        code: device.code,
        name: device.name,
        branchId: String(device.branchId),
        lastSyncSeq: device.lastSyncSeq ?? 0,
        status: device.status,
      },
      expectedSeq: (device.lastSyncSeq ?? 0) + 1,
      pendingGrants,
      openConflicts,
      catalogVersion: settings.catalogVersion ?? 1,
      lastEventAt: lastLog?.receivedAt,
    });
  }),
);

deviceRouter.get(
  '/grants',
  authenticateDevice,
  asyncHandler(async (req, res) => {
    const deviceId = req.device!.id;
    const pending = await AllocationGrantModel.find({ deviceId, status: 'pending' }).sort({ sequence: 1 }).lean();
    const active = await AllocationGrantModel.find({ deviceId, status: { $in: ['acknowledged', 'active'] } })
      .sort({ sequence: 1 })
      .lean();
    const openConflicts = await SyncConflictModel.find({ deviceId, status: 'open' }).sort({ createdAt: -1 }).limit(100).lean();
    ok(res, {
      serverTime: new Date().toISOString(),
      pendingGrants: pending.map(serializeGrantForDevice),
      activeGrants: active
        .filter((grant) => grant.grantedQty - (grant.consumedQty ?? 0) - (grant.revokedQty ?? 0) > 0)
        .map(serializeGrantForDevice),
      openConflicts: openConflicts.map(serializeConflict),
      expectedSeq: ((await PosDeviceModel.findById(deviceId).lean())?.lastSyncSeq ?? 0) + 1,
    });
  }),
);

deviceRouter.post(
  '/allocation-ack',
  authenticateDevice,
  asyncHandler(async (req, res) => {
    const body = allocationAckSchema.parse(req.body);
    const result = await acknowledgeGrants(req.device!.id, body.grantIds);
    ok(res, result);
  }),
);

export const syncDeviceRouter = deviceRouter;

/** مسارات الإدارة (مستخدم النظام) */
export const syncAdminRouter = Router();
syncAdminRouter.use(authenticate);

syncAdminRouter.get(
  '/conflicts',
  requirePermission('sync.read', 'devices.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.deviceId === 'string' && req.query.deviceId) filter.deviceId = req.query.deviceId;
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    if (typeof req.query.branchId === 'string' && req.query.branchId) {
      assertBranchAccess(req.user!, req.query.branchId);
      filter.branchId = req.query.branchId;
    } else if (!req.user!.roleCodes.includes('admin') && req.user!.branchIds.length > 0) {
      filter.branchId = { $in: req.user!.branchIds };
    }
    const [rows, total] = await Promise.all([
      SyncConflictModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      SyncConflictModel.countDocuments(filter),
    ]);
    const devices = await PosDeviceModel.find({ _id: { $in: rows.map((row) => row.deviceId) } })
      .select('code name')
      .lean();
    const deviceMap = new Map(devices.map((device) => [String(device._id), device]));
    ok(
      res,
      paginated(
        rows.map((row) => ({
          ...serializeConflict(row),
          deviceCode: deviceMap.get(String(row.deviceId))?.code ?? '',
          deviceName: deviceMap.get(String(row.deviceId))?.name ?? '',
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

syncAdminRouter.post(
  '/conflicts/:id/resolve',
  requirePermission('sync.manage'),
  asyncHandler(async (req, res) => {
    const body = conflictResolutionSchema.parse(req.body);
    const record = await SyncConflictModel.findById(req.params.id).lean();
    if (!record) throw notFound('التعارض غير موجود', 'CONFLICT_NOT_FOUND');
    assertBranchAccess(req.user!, record.branchId ? String(record.branchId) : undefined);
    const result = await resolveSyncConflict(req.params.id, body, { id: req.user!.id, fullName: req.user!.fullName });
    await auditFromRequest(req, 'sync.conflict_resolve', 'SyncConflict', req.params.id, {
      before: { status: record.status, conflictCode: record.conflictCode },
      after: { resolution: body.resolution, status: result.conflict.status, note: body.note },
    });
    ok(res, { conflict: serializeConflict(result.conflict), retryResult: (result as any).retryResult ?? null });
  }),
);

syncAdminRouter.get(
  '/events',
  requirePermission('sync.read', 'devices.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.deviceId === 'string' && req.query.deviceId) filter.deviceId = req.query.deviceId;
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    if (typeof req.query.type === 'string' && req.query.type) filter.type = req.query.type;
    const [rows, total] = await Promise.all([
      SyncEventLogModel.find(filter)
        .sort({ receivedAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      SyncEventLogModel.countDocuments(filter),
    ]);
    ok(res, paginated(rows.map(serializeSyncLog), total, page.page, page.pageSize));
  }),
);

syncAdminRouter.get(
  '/overview',
  requirePermission('sync.read', 'devices.read'),
  asyncHandler(async (_req, res) => {
    const [openConflicts, conflictsToday, eventsByStatus, deviceCounts, pendingAcks] = await Promise.all([
      SyncConflictModel.countDocuments({ status: 'open' }),
      SyncConflictModel.countDocuments({ createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } }),
      SyncEventLogModel.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      PosDeviceModel.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      AllocationGrantModel.countDocuments({ status: 'pending' }),
    ]);
    ok(res, {
      openConflicts,
      conflictsToday,
      eventsByStatus: Object.fromEntries(eventsByStatus.map((row) => [row._id, row.count])),
      devicesByStatus: Object.fromEntries(deviceCounts.map((row) => [row._id, row.count])),
      pendingAllocationGrants: pendingAcks,
    });
  }),
);
