#!/usr/bin/env node
/**
 * توليد أسرار إنتاج آمنة لنظام إدارة التجزئة.
 * الاستخدام:
 *   node scripts/generate-secrets.mjs            # يطبع أسراراً جديدة
 *   node scripts/generate-secrets.mjs --write    # يحدّث ملف .env الموجود (أو .env.example إن لم يوجد)
 *
 * ملاحظة: تشغيل --write على .env يستبدل الأسرار القديمة؛ إذا كانت قاعدة البيانات تحتوي
 * على بيانات مشفرة بمفتاح ENCRYPTION_MASTER_KEY القديم فستفقد القدرة على فك تشفيرها.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

function secret(bytes = 48) {
  return randomBytes(bytes).toString('base64url');
}

function generate() {
  // مفتاح توقيع المخصصات (Ed25519) بصيغة PKCS8 PEM مشفرة Base64 — يجب أن يبقى ثابتاً بين النسخ
  const allocationPrivateKeyPem = generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
  return {
    JWT_ACCESS_SECRET: secret(48),
    JWT_REFRESH_SECRET: secret(48),
    ALLOCATION_SIGNING_SECRET: secret(48),
    ALLOCATION_PRIVATE_KEY: Buffer.from(allocationPrivateKeyPem, 'utf8').toString('base64'),
    // 32 بايت مشفرة Base64 (متطلب خادم الخلفي)
    ENCRYPTION_MASTER_KEY: randomBytes(32).toString('base64'),
    ADMIN_PASSWORD: `Erp-${randomBytes(9).toString('base64url')}!7`,
  };
}

const values = generate();
const write = process.argv.includes('--write');

if (!write) {
  console.log('# الصق هذه القيم في ملف .env قبل أول تشغيل في الإنتاج:');
  for (const [key, value] of Object.entries(values)) {
    console.log(`${key}=${value}`);
  }
  process.exit(0);
}

const envPath = [join(rootDir, '.env'), join(rootDir, '.env.example')].find((p) => existsSync(p));
if (!envPath) {
  console.error('لم يُعثر على .env أو .env.example في جذر المشروع');
  process.exit(1);
}
if (envPath.endsWith('.env.example')) {
  console.error('لا يوجد ملف .env؛ انسخ .env.example إلى .env أولاً ثم أعد المحاولة');
  process.exit(1);
}

let content = readFileSync(envPath, 'utf8');
for (const [key, value] of Object.entries(values)) {
  const pattern = new RegExp(`^${key}=.*$`, 'm');
  if (pattern.test(content)) {
    content = content.replace(pattern, `${key}=${value}`);
  } else {
    content += `\n${key}=${value}`;
  }
}
writeFileSync(envPath, content, 'utf8');
console.log(`تم تحديث الأسرار في ${envPath}`);
console.log('تذكّر: ADMIN_PASSWORD الجديد مطبوع أدناه — احفظه في مكان آمن:');
console.log(values.ADMIN_PASSWORD);
