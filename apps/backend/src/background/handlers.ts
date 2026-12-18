import { registerJobHandler } from '../infrastructure/queue/job-queue.js';
import { logger } from '../shared/logger.js';
import {
  distributeAllAvailableToNewDevice,
  distributeNewStock,
} from '../modules/allocation/service.js';
import { finalizeFile, purgeFile, runFileBackup } from '../modules/files/service.js';

let registered = false;

/** يسجّل معالجات جميع أنواع المهام الخلفية (تعمل داخل عملية الخادم نفسها) */
export function registerBackgroundHandlers(): void {
  if (registered) return;
  registered = true;

  registerJobHandler('allocation.new-device', async (payload: { deviceId: string }) => {
    if (!payload?.deviceId) throw new Error('allocation.new-device: deviceId مطلوب');
    const result = await distributeAllAvailableToNewDevice(String(payload.deviceId));
    logger.info({ deviceId: payload.deviceId, issued: result.issued }, 'توزيع المخزون المتاح على الجهاز الجديد');
    return result;
  });

  registerJobHandler(
    'allocation.distribute-new-stock',
    async (payload: {
      branchId: string;
      lines: Array<{ variantId: string; qty?: number }>;
      sourceType?: string;
      sourceId?: string;
    }) => {
      if (!payload?.branchId || !Array.isArray(payload.lines)) {
        throw new Error('allocation.distribute-new-stock: branchId و lines مطلوبان');
      }
      const result = await distributeNewStock({
        branchId: String(payload.branchId),
        lines: payload.lines,
        sourceType: payload.sourceType,
        sourceId: payload.sourceId,
      });
      logger.info(
        { branchId: payload.branchId, sourceType: payload.sourceType, sourceId: payload.sourceId, issued: result.issued },
        'توزيع المخزون الجديد على أجهزة نقطة البيع',
      );
      return result;
    },
  );

  registerJobHandler('file.finalize', async (payload: { fileId: string; version?: number; uploadId?: string }) => {
    if (!payload?.fileId) throw new Error('file.finalize: fileId مطلوب');
    const result = await finalizeFile(String(payload.fileId), Number(payload.version ?? 1));
    logger.info({ fileId: payload.fileId, version: payload.version, result }, 'معالجة ملف مرفوع');
    return result;
  });

  registerJobHandler('file.purge', async (payload: { fileId: string; deletionJobId?: string }) => {
    if (!payload?.fileId) throw new Error('file.purge: fileId مطلوب');
    const result = await purgeFile(String(payload.fileId), payload.deletionJobId ? String(payload.deletionJobId) : undefined);
    logger.info({ fileId: payload.fileId, ...result }, 'تنظيف نهائي لملف محذوف');
    return result;
  });

  registerJobHandler('file.backup', async (payload: { note?: string; userId?: string; userName?: string }) => {
    const record = await runFileBackup({
      userId: payload?.userId,
      userName: payload?.userName ?? 'النسخ الاحتياطي المجدول',
      note: payload?.note,
    });
    logger.info({ backupId: (record as any).backupId, fileCount: (record as any).fileCount }, 'اكتمل النسخ الاحتياطي للملفات');
    return record;
  });
}
