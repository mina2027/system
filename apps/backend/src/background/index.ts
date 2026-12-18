import { logger } from '../shared/logger.js';
import { startJobWorkers, stopJobWorkers } from '../infrastructure/queue/job-queue.js';
import { registerBackgroundHandlers } from './handlers.js';
import { startSchedulers, stopSchedulers } from './schedulers.js';

export { registerBackgroundHandlers } from './handlers.js';
export { startSchedulers, stopSchedulers, runSchedulerTickOnce } from './schedulers.js';
export { SchedulerLockModel, acquireSchedulerLock, releaseSchedulerLock, runWithSchedulerLock } from './scheduler-lock.js';

/**
 * يشغّل العمال الخلفيين والموزّعات داخل عملية الخادم نفسها.
 * لا توجد عمليات أو حاويات منفصلة للعمال.
 */
export async function startBackground(): Promise<void> {
  registerBackgroundHandlers();
  await startJobWorkers();
  startSchedulers();
  logger.info('النظام الخلفي (المهام + الموزّعات) يعمل داخل عملية الخادم');
}

export async function stopBackground(): Promise<void> {
  await stopSchedulers();
  await stopJobWorkers();
  logger.info('تم إيقاف النظام الخلفي بالكامل');
}
