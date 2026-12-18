import dotenv from 'dotenv';
import { createPrivateKey } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });

const boolEnv = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((value) => (value === undefined ? defaultValue : value.toLowerCase() === 'true'));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  APP_NAME: z.string().default('retail-erp'),
  MONGODB_URI: z.string().min(10).default('mongodb://127.0.0.1:27017/retail_erp'),
  FILE_MONGODB_URI: z.string().optional(),
  JWT_ACCESS_SECRET: z.string().min(16).default('dev-access-secret-please-change-0000000000'),
  JWT_REFRESH_SECRET: z.string().min(16).default('dev-refresh-secret-please-change-000000000'),
  ALLOCATION_SIGNING_SECRET: z.string().min(16).default('dev-allocation-secret-please-change-0000'),
  ALLOCATION_PRIVATE_KEY: z.string().optional(),
  ENCRYPTION_MASTER_KEY: z.string().default('ZGV2LW1hc3Rlci1rZXktMzItYnl0ZXMtbG9uZy0wMDE='),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:4173'),
  TRUST_PROXY: boolEnv(false),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  ADMIN_USERNAME: z.string().default('admin'),
  ADMIN_PASSWORD: z.string().default('ChangeMe123!'),
  ADMIN_FULL_NAME: z.string().default('مدير النظام'),
  UPLOAD_MAX_BYTES: z.coerce.number().int().min(1024).default(104857600),
  UPLOAD_CHUNK_BYTES: z.coerce.number().int().min(65536).default(4194304),
  CLAMAV_HOST: z.string().optional(),
  CLAMAV_PORT: z.coerce.number().int().default(3310),
  BACKUP_DIR: z.string().default('./backups'),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  JOBS_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
  SCHEDULERS_ENABLED: boolEnv(true),
  BACKUP_CRON_HOUR: z.coerce.number().int().min(0).max(23).default(2),
  REDIS_URL: z.string().optional(),
  SEED_DEMO: boolEnv(false),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('إعدادات البيئة غير صالحة:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
const raw = parsed.data;

if (raw.NODE_ENV === 'production') {
  const unsafe: string[] = [];
  const looksPlaceholder = (value: string) =>
    value.includes('dev-') || value.includes('change-me') || value.includes('please-change');
  if (looksPlaceholder(raw.JWT_ACCESS_SECRET)) unsafe.push('JWT_ACCESS_SECRET');
  if (looksPlaceholder(raw.JWT_REFRESH_SECRET)) unsafe.push('JWT_REFRESH_SECRET');
  if (looksPlaceholder(raw.ALLOCATION_SIGNING_SECRET)) unsafe.push('ALLOCATION_SIGNING_SECRET');
  if (raw.ENCRYPTION_MASTER_KEY.startsWith('ZGV2')) unsafe.push('ENCRYPTION_MASTER_KEY');
  if (raw.ADMIN_PASSWORD === 'ChangeMe123!') unsafe.push('ADMIN_PASSWORD');
  if (raw.SEED_DEMO) unsafe.push('SEED_DEMO (يجب تعطيل البيانات التجريبية في الإنتاج)');
  if (!raw.ALLOCATION_PRIVATE_KEY) {
    // بدون مفتاح ثابت ستُولَّد مفاتيح جديدة عند كل إعادة تشغيل وترفض الأجهزة التوقيعات
    unsafe.push('ALLOCATION_PRIVATE_KEY');
  } else {
    try {
      const pem = Buffer.from(raw.ALLOCATION_PRIVATE_KEY, 'base64').toString('utf8');
      const key = createPrivateKey(pem);
      if (key.asymmetricKeyType !== 'ed25519') unsafe.push('ALLOCATION_PRIVATE_KEY (يجب أن يكون Ed25519)');
    } catch {
      unsafe.push('ALLOCATION_PRIVATE_KEY (غير صالح)');
    }
  }
  if (unsafe.length > 0) {
    // eslint-disable-next-line no-console
    console.error(`إعدادات إنتاج غير آمنة: ${unsafe.join(', ')}`);
    process.exit(1);
  }
}

function deriveFileUri(uri: string): string {
  try {
    const url = new URL(uri);
    url.pathname = '/erp_file_storage';
    return url.toString();
  } catch {
    return 'mongodb://127.0.0.1:27017/erp_file_storage';
  }
}

const masterKey = Buffer.from(raw.ENCRYPTION_MASTER_KEY, 'base64');
if (masterKey.length !== 32) {
  // eslint-disable-next-line no-console
  console.error('ENCRYPTION_MASTER_KEY يجب أن يكون 32 بايت مشفرة Base64');
  process.exit(1);
}

export const env = {
  ...raw,
  FILE_MONGODB_URI: raw.FILE_MONGODB_URI || deriveFileUri(raw.MONGODB_URI),
  CORS_ORIGIN_LIST: raw.CORS_ORIGINS.split(',')
    .map((value) => value.trim())
    .filter(Boolean),
  ENCRYPTION_KEY: masterKey,
  BACKUP_DIR: path.resolve(process.cwd(), raw.BACKUP_DIR),
  IS_PROD: raw.NODE_ENV === 'production',
  IS_TEST: raw.NODE_ENV === 'test',
} as const;

export type Env = typeof env;
