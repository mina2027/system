import mongoose, { type ClientSession } from 'mongoose';
import { env } from '../../config/env.js';
import { logger } from '../../shared/logger.js';

let connected = false;

export async function connectMongo(uri: string = env.MONGODB_URI): Promise<void> {
  if (connected) return;
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, {
    maxPoolSize: 25,
    minPoolSize: 2,
    serverSelectionTimeoutMS: 15000,
    socketTimeoutMS: 60000,
  });
  connected = true;
  logger.info({ db: mongoose.connection.name }, 'تم الاتصال بقاعدة بيانات النظام');
}

export async function disconnectMongo(): Promise<void> {
  if (!connected) return;
  await mongoose.disconnect();
  connected = false;
}

export function isMongoConnected(): boolean {
  return mongoose.connection.readyState === 1;
}

export function getMongoDb() {
  return mongoose.connection.db;
}

/**
 * ينفذ العملية داخل معاملة MongoDB. تتطلب أن يكون الخادم ضمن Replica Set (حتى نسخة واحدة).
 * أي استثناء داخل الدالة يؤدي إلى التراجع الكامل.
 */
export async function withTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result: T | undefined;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    if (result === undefined) {
      throw new Error('TRANSACTION_RETURNED_UNDEFINED');
    }
    return result;
  } finally {
    await session.endSession();
  }
}
