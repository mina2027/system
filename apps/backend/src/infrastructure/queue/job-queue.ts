import { Schema, model, type ClientSession } from 'mongoose';
import { retryDelayMs } from '@erp/synchronization';
import { logger } from '../../shared/logger.js';
import { env } from '../../config/env.js';

const jobSchema = new Schema(
  {
    type: { type: String, required: true, index: true },
    payload: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ['queued', 'running', 'completed', 'failed', 'dead'], default: 'queued', index: true },
    priority: { type: Number, default: 0 },
    runAt: { type: Date, default: () => new Date(), index: true },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    lockedBy: { type: String },
    lockedAt: { type: Date },
    lastError: { type: String },
    result: { type: Schema.Types.Mixed },
    idempotencyKey: { type: String },
    completedAt: { type: Date },
  },
  { timestamps: true },
);
jobSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
jobSchema.index({ status: 1, runAt: 1, priority: -1 });

export type JobDocument = {
  _id: unknown;
  type: string;
  payload: any;
  status: string;
  attempts: number;
  maxAttempts: number;
  idempotencyKey?: string;
  [key: string]: any;
};

export const JobModel = model('Job', jobSchema);

export interface EnqueueOptions {
  idempotencyKey?: string;
  runAt?: Date;
  maxAttempts?: number;
  priority?: number;
  session?: ClientSession;
}

export async function enqueueJob(
  type: string,
  payload: Record<string, unknown>,
  options: EnqueueOptions = {},
): Promise<JobDocument> {
  const doc = {
    type,
    payload,
    status: 'queued',
    priority: options.priority ?? 0,
    runAt: options.runAt ?? new Date(),
    maxAttempts: options.maxAttempts ?? 5,
    attempts: 0,
  };
  if (options.idempotencyKey) {
    try {
      const job = await JobModel.findOneAndUpdate(
        { idempotencyKey: options.idempotencyKey },
        { $setOnInsert: { ...doc, idempotencyKey: options.idempotencyKey } },
        { upsert: true, new: true, session: options.session },
      ).lean();
      return job as unknown as JobDocument;
    } catch (error: any) {
      if (error?.code === 11000) {
        const existing = await JobModel.findOne({ idempotencyKey: options.idempotencyKey })
          .session(options.session ?? null)
          .lean();
        if (existing) return existing as unknown as JobDocument;
      }
      throw error;
    }
  }
  const created = await JobModel.create([doc], options.session ? { session: options.session } : undefined);
  return created[0]!.toObject() as unknown as JobDocument;
}

export type JobHandler = (payload: any, job: JobDocument) => Promise<unknown>;

const handlers = new Map<string, JobHandler>();
const instanceId = `backend-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
let timer: NodeJS.Timeout | null = null;
let started = false;
let activeCount = 0;
const activePromises = new Set<Promise<void>>();

export function registerJobHandler(type: string, handler: JobHandler): void {
  handlers.set(type, handler);
}

export function getRegisteredJobTypes(): string[] {
  return [...handlers.keys()];
}

async function claimNextJob(): Promise<JobDocument | null> {
  const now = new Date();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const job = await JobModel.findOneAndUpdate(
      { status: 'queued', runAt: { $lte: now } },
      { $set: { status: 'running', lockedBy: instanceId, lockedAt: now }, $inc: { attempts: 1 } },
      { sort: { priority: -1, runAt: 1 }, new: true },
    ).lean();
    if (job) return job as unknown as JobDocument;
    return null;
  }
  return null;
}

async function executeJob(job: JobDocument): Promise<void> {
  const handler = handlers.get(job.type);
  const jobId = job._id;
  try {
    if (!handler) throw new Error(`NO_HANDLER_FOR_JOB_TYPE:${job.type}`);
    const result = await handler(job.payload, job);
    await JobModel.updateOne(
      { _id: jobId, status: 'running', lockedBy: instanceId },
      {
        $set: { status: 'completed', result: result ?? null, completedAt: new Date() },
        $unset: { lockedBy: '', lockedAt: '' },
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const attempts = job.attempts ?? 1;
    const maxAttempts = job.maxAttempts ?? 5;
    const willRetry = attempts < maxAttempts;
    logger.error(
      { jobId: String(jobId), type: job.type, attempts, maxAttempts, err: error },
      'فشل تنفيذ مهمة خلفية',
    );
    await JobModel.updateOne(
      { _id: jobId, status: 'running', lockedBy: instanceId },
      {
        $set: {
          status: willRetry ? 'queued' : 'dead',
          runAt: new Date(Date.now() + retryDelayMs(attempts)),
          lastError: message.slice(0, 1000),
        },
        $unset: { lockedBy: '', lockedAt: '' },
      },
    );
  }
}

function tick(): void {
  if (!started) return;
  const concurrency = env.JOBS_CONCURRENCY;
  while (activeCount < concurrency) {
    activeCount += 1;
    let promise!: Promise<void>;
    promise = (async () => {
      let processed = false;
      try {
        const job = await claimNextJob();
        if (job) {
          processed = true;
          await executeJob(job);
        }
      } catch (error) {
        logger.error({ err: error }, 'خطأ في حلقة معالجة المهام الخلفية');
      } finally {
        activeCount -= 1;
        activePromises.delete(promise);
        if (processed && started) setImmediate(tick);
      }
    })();
    activePromises.add(promise);
  }
}

export async function startJobWorkers(): Promise<void> {
  if (started) return;
  started = true;
  // استعادة المهام العالقة من عملية سابقة (تعطل مفاجئ)
  const staleBefore = new Date(Date.now() - 5 * 60 * 1000);
  const recovered = await JobModel.updateMany(
    { status: 'running', lockedAt: { $lt: staleBefore } },
    { $set: { status: 'queued', runAt: new Date() }, $unset: { lockedBy: '', lockedAt: '' } },
  );
  if (recovered.modifiedCount > 0) {
    logger.warn({ count: recovered.modifiedCount }, 'تمت استعادة مهام خلفية معلقة بعد تعطل سابق');
  }
  timer = setInterval(tick, 1000);
  setImmediate(tick);
  logger.info(
    { concurrency: env.JOBS_CONCURRENCY, handlers: [...handlers.keys()] },
    'تم تشغيل معالجات المهام الخلفية داخل عملية الخادم',
  );
}

export async function stopJobWorkers(timeoutMs = 15000): Promise<void> {
  if (!started) return;
  started = false;
  if (timer) clearInterval(timer);
  timer = null;
  if (activePromises.size > 0) {
    await Promise.race([
      Promise.allSettled([...activePromises]),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }
  // إعادة أي مهمة ما زالت محجوزة لهذه العملية إلى الطابور دون استهلاك محاولة
  await JobModel.updateMany(
    { status: 'running', lockedBy: instanceId },
    {
      $set: { status: 'queued', runAt: new Date() },
      $unset: { lockedBy: '', lockedAt: '' },
      $inc: { attempts: -1 },
    },
  );
  logger.info('تم إيقاف معالجات المهام الخلفية');
}

export async function getQueueStats() {
  const rows = await JobModel.aggregate([
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  const stats: Record<string, number> = { queued: 0, running: 0, completed: 0, failed: 0, dead: 0 };
  for (const row of rows) stats[row._id] = row.count;
  const deadJobs = await JobModel.find({ status: { $in: ['dead', 'failed'] } })
    .sort({ updatedAt: -1 })
    .limit(20)
    .select('type status attempts lastError updatedAt')
    .lean();
  return { stats, deadJobs, activeInProcess: activeCount, instanceId };
}

export async function runJobById(jobId: string): Promise<void> {
  const job = await JobModel.findOneAndUpdate(
    { _id: jobId, status: 'queued' },
    { $set: { status: 'running', lockedBy: instanceId, lockedAt: new Date() }, $inc: { attempts: 1 } },
    { new: true },
  ).lean();
  if (job) await executeJob(job as unknown as JobDocument);
}

/** مساعد للاختبارات: تنفيذ جميع المهام الجاهزة فوراً دون مؤقت */
export async function drainJobs(maxIterations = 100): Promise<void> {
  for (let i = 0; i < maxIterations; i += 1) {
    const job = await claimNextJob();
    if (!job) return;
    await executeJob(job);
  }
}

export { instanceId };
