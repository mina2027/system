import mongoose, { type Connection } from 'mongoose';
import { env } from '../../config/env.js';
import { logger } from '../../shared/logger.js';

const { GridFSBucket } = mongoose.mongo;
type GridFSBucketInstance = InstanceType<typeof GridFSBucket>;

let fileConnection: Connection | null = null;

export const FILE_DB_NAME = 'erp_file_storage';
export const FILE_BUCKET = 'erp_files';
export const UPLOAD_TEMP_BUCKET = 'erp_upload_chunks';

export async function connectFileDb(uri: string = env.FILE_MONGODB_URI): Promise<Connection> {
  if (fileConnection && fileConnection.readyState === 1) return fileConnection;
  const connection = mongoose.createConnection(uri, {
    maxPoolSize: 15,
    serverSelectionTimeoutMS: 15000,
  });
  await connection.asPromise();
  if (connection.name !== FILE_DB_NAME) {
    logger.warn(
      { expected: FILE_DB_NAME, actual: connection.name },
      'قاعدة بيانات الملفات ليست بالاسم المطلوب erp_file_storage',
    );
  }
  fileConnection = connection;
  logger.info({ db: connection.name }, 'تم الاتصال بقاعدة بيانات الملفات المستقلة');
  return connection;
}

export function getFileConnection(): Connection {
  if (!fileConnection) throw new Error('FILE_DB_NOT_CONNECTED');
  return fileConnection;
}

export function getFileDb() {
  const db = getFileConnection().db;
  if (!db) throw new Error('FILE_DB_NOT_READY');
  return db;
}

export function getGridFSBucket(bucketName: string = FILE_BUCKET): GridFSBucketInstance {
  return new GridFSBucket(getFileDb(), { bucketName });
}

export type GridFSBucket = GridFSBucketInstance;

export async function closeFileDb(): Promise<void> {
  if (!fileConnection) return;
  await fileConnection.close();
  fileConnection = null;
}
