import { Schema, model } from 'mongoose';
import { logger } from '../shared/logger.js';
import { instanceId } from '../infrastructure/queue/job-queue.js';

/**
 * أقفال الموزّع (Scheduler locks) مخزنة في MongoDB لضمان عدم تكرار تنفيذ
 * المهام المجدولة عند تشغيل أكثر من نسخة من الخادم.
 */
const schedulerLockSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    lockedBy: { type: String, required: true },
    lockedUntil: { type: Date, required: true },
    lastRunAt: { type: Date },
  },
  { timestamps: true, versionKey: false },
);

export const SchedulerLockModel = model('SchedulerLock', schedulerLockSchema);

/**
 * يحاول الحصول على قفل للمفتاح المحدد. يعيد true إذا تم الحصول عليه.
 */
export async function acquireSchedulerLock(key: string, ttlMs: number): Promise<boolean> {
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + ttlMs);
  try {
    const result = await SchedulerLockModel.findOneAndUpdate(
      { key, lockedUntil: { $lte: now } },
      { $set: { lockedBy: instanceId, lockedUntil, lastRunAt: now } },
      { upsert: true, new: true },
    );
    return Boolean(result);
  } catch (error: any) {
    if (error?.code === 11000) return false; // القفل محجوز من نسخة أخرى
    throw error;
  }
}

export async function releaseSchedulerLock(key: string): Promise<void> {
  await SchedulerLockModel.updateOne({ key, lockedBy: instanceId }, { $set: { lockedUntil: new Date(0) } }).catch(
    (error) => logger.warn({ err: error, key }, 'تعذر تحرير قفل الموزّع'),
  );
}

/**
 * ينفذ دالة ضمن قفل موزّع. إذا كان القفل محجوزاً لا تنفذ الدالة وتعيد null.
 */
export async function runWithSchedulerLock<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<T | null> {
  const acquired = await acquireSchedulerLock(key, ttlMs);
  if (!acquired) return null;
  try {
    return await fn();
  } finally {
    await releaseSchedulerLock(key);
  }
}
