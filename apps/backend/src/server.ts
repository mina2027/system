import http from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './shared/logger.js';
import { connectMongo, disconnectMongo } from './infrastructure/db/mongo.js';
import { closeFileDb, connectFileDb } from './infrastructure/db/file-db.js';
import { seedDatabase } from './bootstrap/seed.js';
import { startBackground, stopBackground } from './background/index.js';

let shuttingDown = false;

async function shutdown(server: http.Server, signal: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'بدء إيقاف الخادم بالتدريج');
  const forceTimer = setTimeout(() => {
    logger.warn('تجاوز إيقاف الخادم المهلة المحددة؛ إغلاق الاتصالات المعلقة');
    server.closeAllConnections?.();
  }, 10_000);
  forceTimer.unref?.();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  clearTimeout(forceTimer);
  try {
    await stopBackground();
  } catch (error) {
    logger.error({ err: error }, 'خطأ أثناء إيقاف النظام الخلفي');
  }
  try {
    await closeFileDb();
  } catch (error) {
    logger.error({ err: error }, 'خطأ أثناء إغلاق قاعدة بيانات الملفات');
  }
  try {
    await disconnectMongo();
  } catch (error) {
    logger.error({ err: error }, 'خطأ أثناء إغلاق قاعدة بيانات النظام');
  }
  logger.info('تم إيقاف الخادم بالكامل');
  process.exit(exitCode);
}

async function main(): Promise<void> {
  await connectMongo();
  await connectFileDb();
  await seedDatabase();

  const app = createApp();
  const server = http.createServer(app);
  server.requestTimeout = 120_000;
  server.headersTimeout = 65_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(env.PORT, () => resolve());
  });

  // العمال الخلفيون والموزّعات تعمل داخل عملية الخادم نفسها
  await startBackground();

  logger.info(
    { port: env.PORT, env: env.NODE_ENV, apiDocs: `http://localhost:${env.PORT}/api/docs` },
    'خادم نظام إدارة التجزئة جاهز لاستقبال الطلبات',
  );

  process.on('SIGINT', () => void shutdown(server, 'SIGINT'));
  process.on('SIGTERM', () => void shutdown(server, 'SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'وعد مرفوض غير معالج');
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'استثناء غير ملتقط؛ سيتم إيقاف الخادم');
    void shutdown(server, 'uncaughtException', 1);
  });
}

main().catch((error) => {
  logger.fatal({ err: error }, 'فشل تشغيل الخادم');
  process.exit(1);
});
