import { defineConfig } from 'vitest/config';
import os from 'node:os';
import path from 'node:path';

/**
 * بيئة الاختبارات: قاعدة MongoDB في الذاكرة (Replica Set لدعم المعاملات)
 * ومجلد نسخ احتياطي مؤقت. لا تستخدم هذه القيم في الإنتاج.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 60000,
    hookTimeout: 180000,
    sequence: { concurrent: false },
    fileParallelism: false,
    pool: 'forks',
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      UPLOAD_CHUNK_BYTES: '65536',
      UPLOAD_MAX_BYTES: '5242880',
      BACKUP_DIR: path.join(os.tmpdir(), 'erp-backend-test-backups'),
      // مفتاح توقيع اختباري ثابت (Ed25519 PKCS8 بترميز base64) — للاختبارات فقط
      ALLOCATION_PRIVATE_KEY:
        'LS0tLS1CRUdJTiBQUklWQVRFIEtFWS0tLS0tCk1DNENBUUF3QlFZREsyVndCQ0lFSUFlSTc3U1l1cVFGanV4OEhuS0tTaDFqdjhiWDJlbVROdzlCRDdOb3BaMWEKLS0tLS1FTkQgUFJJVkFURSBLRVktLS0tLQo=',
    },
  },
});
