import { connectMongo, disconnectMongo } from '../infrastructure/db/mongo.js';
import { closeFileDb, connectFileDb } from '../infrastructure/db/file-db.js';
import { seedDatabase } from '../bootstrap/seed.js';
import { logger } from '../shared/logger.js';

async function run() {
  try {
    await connectMongo();
    await connectFileDb();
    await seedDatabase();
    logger.info('اكتملت التهيئة الأولية لقاعدة البيانات بنجاح');
  } finally {
    await closeFileDb().catch(() => undefined);
    await disconnectMongo().catch(() => undefined);
  }
}

run()
  .then(() => process.exit(0))
  .catch((error) => {
    logger.error({ err: error }, 'فشلت التهيئة الأولية لقاعدة البيانات');
    process.exit(1);
  });
