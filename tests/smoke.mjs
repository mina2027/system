#!/usr/bin/env node
/**
 * فحوصات دخان ثابتة (بدون تشغيل خدمات) لبنية المشروع وعقوده الأساسية.
 * الاستخدام:
 *   node tests/smoke.mjs          # فحوصات المصادر والإعدادات
 *   node tests/smoke.mjs --built  # إضافة التحقق من مخرجات البناء (بعد npm run build)
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const built = process.argv.includes('--built');
let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function read(rel) {
  return readFileSync(join(root, rel), 'utf8');
}

function fileExists(rel) {
  return existsSync(join(root, rel)) && statSync(join(root, rel)).isFile();
}

// ---------------------------------------------------------------------------
// 1) بنية المستودع (Monorepo)
// ---------------------------------------------------------------------------
for (const dir of [
  'apps/backend',
  'apps/web',
  'apps/pos-desktop',
  'packages/shared-types',
  'packages/domain',
  'packages/validation',
  'packages/api-contracts',
  'packages/ui',
  'packages/localization',
  'packages/synchronization',
  'infrastructure/docker',
  'infrastructure/nginx',
  'infrastructure/backup',
  'scripts',
  'documentation',
  'tests',
  'assets/fonts',
]) {
  check(`المجلد موجود: ${dir}`, existsSync(join(root, dir)));
}
check('خط Cairo موجود', fileExists('assets/fonts/Cairo-Variable.ttf'));
check('خط Amiri موجود', fileExists('assets/fonts/Amiri-Regular.ttf'));
check('ملف .env.example موجود', fileExists('.env.example'));

// ---------------------------------------------------------------------------
// 2) العمال الخلفيون داخل عملية الخادم نفسها (لا نقطة دخول منفصلة)
// ---------------------------------------------------------------------------
const serverSource = read('apps/backend/src/server.ts');
check('server.ts يستورد startBackground', serverSource.includes("from './background/index.js'"));
check('server.ts يشغّل startBackground بعد الاستماع', /await startBackground\(\)/.test(serverSource));
check('server.ts يوقف النظام الخلفي بالتدريج', /await stopBackground\(\)/.test(serverSource));
check('background/index.ts موجود', fileExists('apps/backend/src/background/index.ts'));
check('لا توجد نقطة دخول عامل منفصلة', !existsSync(join(root, 'apps/backend/src/worker.ts')));
const backendPkg = JSON.parse(read('apps/backend/package.json'));
check('أوامر الخادم الخلفي لا تتضمن أمر worker منفصل', !Object.keys(backendPkg.scripts ?? {}).some((name) => /worker/i.test(name)));

// ---------------------------------------------------------------------------
// 3) Docker Compose: ثلاث خدمات فقط (mongo, backend, web) بلا حاوية عامل
// ---------------------------------------------------------------------------
const compose = read('infrastructure/docker/docker-compose.yml');
const servicesBlock = compose.split(/^services:\s*$/m)[1]?.split(/^volumes:\s*$/m)[0] ?? '';
const serviceNames = [...servicesBlock.matchAll(/^  ([a-z0-9_-]+):\s*$/gm)].map((m) => m[1]);
check(
  'خدمات docker-compose هي mongo و backend و web فقط',
  JSON.stringify(serviceNames) === JSON.stringify(['mongo', 'backend', 'web']),
  `الموجود: ${serviceNames.join(', ')}`,
);
check('docker-compose لا يعرّف خدمة worker', !/\bworker\b\s*:/i.test(servicesBlock));
check('قاعدة MongoDB تعمل كمجموعة نسخ', /--replSet/.test(compose));
check('منفذ MongoDB غير منشور على المضيف', !/27017:27017/.test(compose));
const backendDockerfile = read('infrastructure/docker/backend.Dockerfile');
check('صورة الخادم تشغّل dist/server.js مباشرة', backendDockerfile.includes('CMD ["node", "apps/backend/dist/server.js"]'));
check('صورة الخادم لا تُشغّل أمر worker', !/worker/i.test(backendDockerfile));
check('صورة الخادم تنسخ الخطوط لتقارير PDF', backendDockerfile.includes('COPY assets/fonts ./assets/fonts'));

// ---------------------------------------------------------------------------
// 4) Nginx: تقديم SPA ووكالة /api و /health
// ---------------------------------------------------------------------------
const nginx = read('infrastructure/nginx/default.conf');
check('nginx يوجه /api/ إلى الخادم', /location \/api\/ \{[\s\S]*?proxy_pass http:\/\/erp_backend;/.test(nginx));
check('nginx يوجه /health/ إلى الخادم', /location \/health\/ \{[\s\S]*?proxy_pass http:\/\/erp_backend;/.test(nginx));
check('nginx يدعم مسارات SPA', nginx.includes('try_files $uri $uri/ /index.html;'));
check('nginx يضبط CSP', nginx.includes('Content-Security-Policy'));

// ---------------------------------------------------------------------------
// 5) توافق .env.example مع مخطط متغيرات البيئة في الخادم
// ---------------------------------------------------------------------------
const envSource = read('apps/backend/src/config/env.ts');
const schemaBlock = envSource.split('const envSchema = z.object({')[1]?.split('});')[0] ?? '';
const schemaKeys = [...schemaBlock.matchAll(/^\s{2}([A-Z][A-Z0-9_]+):/gm)].map((m) => m[1]);
const exampleKeys = new Set(
  read('.env.example')
    .split(/\r?\n/)
    .map((line) => line.match(/^([A-Z][A-Z0-9_]*)=/)?.[1])
    .filter(Boolean),
);
const missingInExample = schemaKeys.filter((key) => !exampleKeys.has(key));
check(
  'كل متغيرات مخطط البيئة موجودة في .env.example',
  schemaKeys.length >= 25 && missingInExample.length === 0,
  `الناقص: ${missingInExample.join(', ') || 'لا شيء'} (عدد المفاتيح: ${schemaKeys.length})`,
);

// ---------------------------------------------------------------------------
// 6) CSP في نقطة البيع وواجهة الويب
// ---------------------------------------------------------------------------
const posHtml = read('apps/pos-desktop/src/renderer/index.html');
check('POS: CSP يمنع المحتوى الخارجي', posHtml.includes("default-src 'self'") && posHtml.includes("script-src 'self'"));
check('POS: واجهة عربية RTL', posHtml.includes('lang="ar"') && posHtml.includes('dir="rtl"'));
const webHtml = read('apps/web/index.html');
check('Web: واجهة عربية RTL', webHtml.includes('lang="ar"') && webHtml.includes('dir="rtl"'));
const posMain = read('apps/pos-desktop/src/main/index.ts');
check('POS: contextIsolation مفعّل', /contextIsolation:\s*true/.test(posMain));
check('POS: nodeIntegration معطّل', /nodeIntegration:\s*false/.test(posMain));
check('POS: sandbox مفعّل', /sandbox:\s*true/.test(posMain));

// ---------------------------------------------------------------------------
// 7) مخرجات البناء (اختياري عبر --built)
// ---------------------------------------------------------------------------
if (built) {
  for (const artifact of [
    'apps/backend/dist/server.js',
    'apps/web/dist/index.html',
    'apps/pos-desktop/out/main/index.js',
    'apps/pos-desktop/out/preload/index.js',
    'apps/pos-desktop/out/renderer/index.html',
  ]) {
    check(`مخرج البناء موجود: ${artifact}`, fileExists(artifact));
  }
}

// ---------------------------------------------------------------------------
const total = passed + failures.length;
if (failures.length > 0) {
  console.error(`فشل ${failures.length} من ${total} فحصاً:`);
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  process.exit(1);
}
console.log(`نجحت جميع فحوصات الدخان (${passed}/${total})${built ? ' مع التحقق من مخرجات البناء' : ''}.`);
