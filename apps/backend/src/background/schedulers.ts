import { env } from '../config/env.js';
import { logger } from '../shared/logger.js';
import { enqueueJob, getQueueStats } from '../infrastructure/queue/job-queue.js';
import { AuthSessionModel } from '../modules/identity/models.js';
import { PosDeviceModel } from '../modules/organization/models.js';
import { applyBackupRetention, cleanupExpiredUploads } from '../modules/files/service.js';
import { runWithSchedulerLock } from './scheduler-lock.js';

const TICK_INTERVAL_MS = 30_000;
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

let timer: NodeJS.Timeout | null = null;
let running = false;
let activeTick: Promise<void> | null = null;
const lastTickKeys = new Map<string, string>();

function cairoClock(date = new Date()): { dateKey: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return {
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
  };
}

async function cleanupExpiredUploadsTask(): Promise<void> {
  const slot = Math.floor(Date.now() / (10 * 60 * 1000));
  const key = `uploads-cleanup:${slot}`;
  await runWithSchedulerLock(key, 9 * 60 * 1000, async () => {
    const result = await cleanupExpiredUploads();
    if (result.aborted > 0) {
      logger.info(result, 'تنظيف جلسات الرفع المنتهية');
    }
  });
}

async function devicesOfflineCheckTask(): Promise<void> {
  const slot = Math.floor(Date.now() / (5 * 60 * 1000));
  const key = `devices-offline-check:${slot}`;
  await runWithSchedulerLock(key, 4 * 60 * 1000, async () => {
    const cutoff = new Date(Date.now() - 15 * 60 * 1000);
    const offline = await PosDeviceModel.countDocuments({
      status: 'active',
      $or: [{ lastSeenAt: { $lt: cutoff } }, { lastSeenAt: { $exists: false } }],
    });
    if (offline > 0) {
      // الأجهزة غير المتصلة لا تُسحب مخصصاتها إطلاقاً؛ مجرد تنبيه تشغيلي
      logger.warn({ offlineDevices: offline }, 'توجد أجهزة نقطة بيع نشطة لم تتصل منذ أكثر من 15 دقيقة');
    }
  });
}

async function jobsMonitorTask(): Promise<void> {
  const slot = Math.floor(Date.now() / (5 * 60 * 1000));
  const key = `jobs-monitor:${slot}`;
  await runWithSchedulerLock(key, 4 * 60 * 1000, async () => {
    const stats = await getQueueStats();
    if (stats.stats.dead > 0) {
      logger.warn({ deadJobs: stats.stats.dead, sample: stats.deadJobs }, 'توجد مهام خلفية فاشلة نهائياً تحتاج مراجعة');
    }
  });
}

async function dailyBackupTask(): Promise<void> {
  const now = cairoClock();
  if (now.hour !== env.BACKUP_CRON_HOUR) return;
  const key = `daily-backup:${now.dateKey}`;
  if (lastTickKeys.get('daily-backup') === now.dateKey) return;
  await runWithSchedulerLock(key, SIX_HOURS_MS, async () => {
    await enqueueJob(
      'file.backup',
      { note: `نسخة احتياطية مجدولة بتاريخ ${now.dateKey}`, userName: 'النسخ الاحتياطي المجدول' },
      { idempotencyKey: `daily-file-backup:${now.dateKey}`, maxAttempts: 3 },
    );
    lastTickKeys.set('daily-backup', now.dateKey);
  });
}

async function backupRetentionTask(): Promise<void> {
  const now = cairoClock();
  const retentionHour = (env.BACKUP_CRON_HOUR + 1) % 24;
  if (now.hour !== retentionHour) return;
  const key = `backup-retention:${now.dateKey}`;
  if (lastTickKeys.get('backup-retention') === now.dateKey) return;
  await runWithSchedulerLock(key, SIX_HOURS_MS, async () => {
    const result = await applyBackupRetention();
    if (result.removed > 0) logger.info(result, 'تطبيق سياسة الاحتفاظ بالنسخ الاحتياطية');
    lastTickKeys.set('backup-retention', now.dateKey);
  });
}

async function expiredSessionsTask(): Promise<void> {
  const now = cairoClock();
  const key = `sessions-cleanup:${now.dateKey}`;
  if (lastTickKeys.get('sessions-cleanup') === now.dateKey) return;
  await runWithSchedulerLock(key, SIX_HOURS_MS, async () => {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const result = await AuthSessionModel.deleteMany({ expiresAt: { $lt: cutoff } });
    if (result.deletedCount > 0) logger.info({ removed: result.deletedCount }, 'تنظيف جلسات الدخول المنتهية');
    lastTickKeys.set('sessions-cleanup', now.dateKey);
  });
}

async function runTick(): Promise<void> {
  const tasks: Array<{ name: string; fn: () => Promise<void> }> = [
    { name: 'uploads-cleanup', fn: cleanupExpiredUploadsTask },
    { name: 'devices-offline-check', fn: devicesOfflineCheckTask },
    { name: 'jobs-monitor', fn: jobsMonitorTask },
    { name: 'daily-backup', fn: dailyBackupTask },
    { name: 'backup-retention', fn: backupRetentionTask },
    { name: 'sessions-cleanup', fn: expiredSessionsTask },
  ];
  for (const task of tasks) {
    if (!running) return;
    try {
      await task.fn();
    } catch (error) {
      logger.error({ err: error, task: task.name }, 'فشل تنفيذ مهمة مجدولة');
    }
  }
}

function tick(): void {
  if (!running || activeTick) return;
  activeTick = runTick().finally(() => {
    activeTick = null;
  });
}

export function startSchedulers(): void {
  if (running || !env.SCHEDULERS_ENABLED) return;
  running = true;
  timer = setInterval(tick, TICK_INTERVAL_MS);
  timer.unref?.();
  setImmediate(tick);
  logger.info({ backupHour: env.BACKUP_CRON_HOUR, retentionDays: env.BACKUP_RETENTION_DAYS }, 'تم تشغيل الموزّعات المجدولة');
}

export async function stopSchedulers(): Promise<void> {
  running = false;
  if (timer) clearInterval(timer);
  timer = null;
  if (activeTick) {
    await Promise.race([activeTick, new Promise((resolve) => setTimeout(resolve, 10_000))]);
  }
  logger.info('تم إيقاف الموزّعات المجدولة');
}

/** للاختبارات: تنفيذ دورة موزّعات واحدة فوراً */
export async function runSchedulerTickOnce(): Promise<void> {
  await runTick();
}
