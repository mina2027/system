# النشر والتشغيل بـ Docker Compose

## 1. الملفات المعنية

| الملف | الغرض |
| --- | --- |
| `infrastructure/docker/docker-compose.yml` | تعريف الخدمات الثلاث: `mongo`، `backend`، `web` |
| `infrastructure/docker/backend.Dockerfile` | بناء وتشغيل الخادم (API + النظام الخلفي في نفس العملية) |
| `infrastructure/docker/web.Dockerfile` | بناء واجهة Vite ثم تقديمها عبر Nginx |
| `infrastructure/nginx/default.conf` | تقديم SPA + وكالة عكسية لـ `/api/` و`/health/` + ترويسات أمان |
| `.dockerignore` | استبعاد `node_modules` والمخرجات والنسخ الاحتياطية من سياق البناء |
| `.env.example` | قالب متغيرات البيئة |
| `scripts/generate-secrets.mjs` | توليد أسرار إنتاج (JWT، Ed25519، تشفير، كلمة مرور المدير) |
| `infrastructure/backup/backup-mongo.sh` / `restore-mongo.sh` | نسخ Mongo احتياطي واستعادته (Linux/macOS) |
| `scripts/backup-mongo.ps1` | نسخ Mongo احتياطي على Windows |
| `.github/workflows/ci.yml` | خط CI: فحص الأنواع، الاختبارات، البناء، فحص الدخان |

> **حالة التحقق:** Docker غير مثبت في بيئة التطوير التي تم فيها إعداد المشروع، لذلك **لم يتم** تنفيذ `docker compose build/up` ولا تشغيل الحاويات ولا سكربتات النسخ الاحتياطي. ما تم التحقق منه هو البناء المحلي (`npm run build`) وفحوصات الدخان الثابتة. اعتبر ملفات Docker «جاهزة للمراجعة» وليست «مختبرة تشغيلياً» حتى تُشغَّل أول مرة في بيئة فيها Docker.

## 2. الخدمات

```text
                 ┌──────────────────────── شبكة erp (bridge) ───────────────────────┐
  المتصفح :8080 ─► web (Nginx :80) ──/api/، /health/──► backend (:4000) ──► mongo (:27017) │
                 │                                        │                     │          │
                 │                                   volume backups       volume mongo-data│
                 └────────────────────────────────────────────────────────────────────────┘
```

| الخدمة | الصورة/البناء | ملاحظات |
| --- | --- | --- |
| `mongo` | `mongo:7.0` | `--replSet rs0 --bind_ip_all`؛ المنفذ 27017 **غير منشور** على المضيف؛ فحص صحة يهيّئ مجموعة النسخ تلقائياً |
| `backend` | `infrastructure/docker/backend.Dockerfile` | `node apps/backend/dist/server.js`؛ يعمل بمستخدم `node` غير الجذري؛ المنفذ 4000 داخلي فقط (`expose`)؛ ينتظر صحة `mongo` |
| `web` | `infrastructure/docker/web.Dockerfile` | Nginx 1.27 Alpine؛ ينتظر صحة `backend`؛ المنفذ المنشور `${WEB_PORT:-8080}:80` |

**لا توجد خدمة `worker` ولا أمر تشغيل منفصل للعمال.** `startBackground()` يعمل داخل عملية `backend` نفسها، والطابور والموزّعات مع أقفال في MongoDB.

### 2.1 تفاصيل مهمة في Compose

- `backend` يقرأ `.env` (`env_file: ../../.env`) ثم يتجاوز:
  - `NODE_ENV=production`
  - `PORT=4000`
  - `MONGODB_URI=mongodb://mongo:27017/retail_erp?replicaSet=rs0`
  - `FILE_MONGODB_URI=mongodb://mongo:27017/erp_file_storage?replicaSet=rs0`
  - `BACKUP_DIR=/app/backups`
  - `TRUST_PROXY=true`
  - `CORS_ORIGINS=${PUBLIC_ORIGIN:-http://localhost:8080}`
- المجلدات الدائمة:
  - `mongo-data` → `/data/db` (قاعدتا `retail_erp` و`erp_file_storage` بما فيهما GridFS).
  - `backend-backups` → `/app/backups` (نسخ ملفات GridFS الدورية).
- فحص صحة `mongo` يحاول `rs.status()`، وإن فشل ينفّذ `rs.initiate({_id:'rs0', members:[{_id:0, host:'mongo:27017'}]})` — تهيئة تلقائية لمجموعة النسخ.
- فحص صحة `backend` يستدعي `/health/ready` عبر `fetch` بداخله.
- فحص صحة `web` يستدعي `http://127.0.0.1/`.
- `restart: unless-stopped` للخدمات الثلاث.

### 2.2 Dockerfile الخادم

- مرحلة بناء `node:22-bookworm-slim` مع أدوات بناء احتياطية (`python3 make g++`).
- تثبيت اعتماديات مساحة `@erp/backend` فقط ثم `npm run build -w @erp/backend` ثم `npm prune --omit=dev`.
- مرحلة التشغيل: نسخ `node_modules` الإنتاجية و`apps/backend/dist` والحزم المشتركة والخطوط `assets/fonts` (مطلوبة لتقارير PDF).
- إنشاء `/app/backups` وملكيته للمستخدم `node`، ثم `USER node`.
- `CMD ["node", "apps/backend/dist/server.js"]`.

### 2.3 Dockerfile الويب و Nginx

- مرحلة بناء `node:22-bookworm-slim`: تثبيت اعتماديات `@erp/web` ثم `npm run build -w @erp/web`.
- مرحلة التشغيل `nginx:1.27-alpine`: نسخ `default.conf` و`apps/web/dist`.
- Nginx:
  - `client_max_body_size 110m`، ضغط gzip للأصول النصية.
  - ترويسات: `X-Content-Type-Options`، `X-Frame-Options`، `Referrer-Policy`، `Permissions-Policy`، وسياسة CSP صارمة (`default-src 'self'` ...).
  - `/health/` → `backend:4000` مع ترويسات `X-Forwarded-*` (لازم مع `trust proxy`).
  - `/api/` → `backend:4000` مع `proxy_request_buffering off` و`proxy_buffering off` وتايم أوت 300 ثانية لرفع الأجزاء وتنزيل الملفات.
  - `/assets/` و`/fonts/` تخزين مؤقت 30 يوماً.
  - باقي المسارات → `try_files $uri $uri/ /index.html` (SPA).

## 3. متغيرات البيئة

### 3.1 متغيرات الخادم (`.env`)

| المتغير | الافتراضي | الوصف |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` يفعّل فحوصات الأمان الصارمة |
| `PORT` | `4000` | منفذ الخادم |
| `APP_NAME` | `retail-erp` | اسم التطبيق |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017/retail_erp` | قاعدة العمل (مع `?replicaSet=rs0`) |
| `FILE_MONGODB_URI` | مشتق من `MONGODB_URI` باسم `erp_file_storage` | قاعدة الملفات المستقلة |
| `JWT_ACCESS_SECRET` | قيمة تطوير | سر توقيع رموز الوصول (≥ 16 حرفاً) |
| `JWT_REFRESH_SECRET` | قيمة تطوير | سر تجزئة رموز التحديث |
| `ALLOCATION_SIGNING_SECRET` | قيمة تطوير | سر محجوز في المخطط والتحقق (لا يُستخدم حالياً في التوقيع؛ التوقيع بـ Ed25519) |
| `ALLOCATION_PRIVATE_KEY` | فارغ (تطوير: يُولَّد تحت `data/keys`) | مفتاح Ed25519 خاص PKCS8 PEM بترميز Base64؛ **إلزامي في الإنتاج** |
| `ENCRYPTION_MASTER_KEY` | مفتاح تطوير | Base64 لـ 32 بايت بالضبط (تشفير AES-256-GCM لأسرار مثل MFA) |
| `ACCESS_TOKEN_TTL` | `15m` | صلاحية رمز الوصول |
| `REFRESH_TOKEN_TTL_DAYS` | `30` | صلاحية جلسة التحديث بالأيام |
| `CORS_ORIGINS` | `http://localhost:5173,http://localhost:4173` | قائمة أصول مسموحة مفصولة بفواصل |
| `TRUST_PROXY` | `false` | الثقة بترويسات الوكيل العكسي (Nginx) |
| `LOG_LEVEL` | `info` | مستوى سجلات pino |
| `ADMIN_USERNAME` | `admin` | مستخدم المدير الأولي |
| `ADMIN_PASSWORD` | `ChangeMe123!` | كلمة مرور المدير الأولي (تُستخدم فقط عند إنشاء المستخدم أول مرة) |
| `ADMIN_FULL_NAME` | `مدير النظام` | اسم المدير |
| `UPLOAD_MAX_BYTES` | `104857600` | أقصى حجم ملف (100 ميجابايت) |
| `UPLOAD_CHUNK_BYTES` | `4194304` | حجم الجزء الافتراضي (4 ميجابايت) |
| `CLAMAV_HOST` | فارغ | إن وُجد يُفحص الملف عبر INSTREAM وإلا يُسجَّل التخطي |
| `CLAMAV_PORT` | `3310` | منفذ ClamAV |
| `BACKUP_DIR` | `./backups` (في Compose: `/app/backups`) | مجلد نسخ الملفات |
| `BACKUP_RETENTION_DAYS` | `30` | أيام الاحتفاظ بنسخ الملفات |
| `JOBS_CONCURRENCY` | `4` | عدد المهام المتزامنة في الطابور (1–32) |
| `SCHEDULERS_ENABLED` | `true` | تفعيل الموزّعات المجدولة |
| `BACKUP_CRON_HOUR` | `2` | ساعة النسخ اليومي بتوقيت القاهرة (0–23) |
| `REDIS_URL` | فارغ | محجوز وغير مستخدم في الكود الحالي |
| `SEED_DEMO` | `false` | بيانات تجريبية اختيارية للتطوير فقط؛ **يُرفض تشغيل الإنتاج إذا كان `true`** |

### 3.2 متغيرات Compose الإضافية (خارج مخطط الخادم)

| المتغير | الافتراضي | الوصف |
| --- | --- | --- |
| `PUBLIC_ORIGIN` | `http://localhost:8080` | الأصل العام للواجهة (يُمرَّر إلى `CORS_ORIGINS`) |
| `WEB_PORT` | `8080` | منفذ Nginx على المضيف |

### 3.3 تحقق الإنتاج الصارم

عند `NODE_ENV=production` يرفض الخادم الإقلاع (مع رسالة عربية بالقائمة) إذا:

- احتوى `JWT_ACCESS_SECRET` أو `JWT_REFRESH_SECRET` أو `ALLOCATION_SIGNING_SECRET` على `dev-` أو `change-me` أو `please-change`.
- بدأ `ENCRYPTION_MASTER_KEY` بـ `ZGV2` (مفتاح التطوير) أو لم يفك ترميزه إلى 32 بايتاً بالضبط.
- كانت `ADMIN_PASSWORD` تساوي `ChangeMe123!`.
- كان `SEED_DEMO=true`.
- غاب `ALLOCATION_PRIVATE_KEY` أو لم يكن Ed25519 صالحاً بعد فك Base64.

> **تنبيه:** `.env.example` يحتوي قيماً افتراضية للتطوير ولن يبدأ به الخادم في الإنتاج. ولّد أسراراً حقيقية أولاً.

## 4. خطوات النشر

```bash
# 1) من جذر المستودع: جهّز ملف البيئة
cp .env.example .env

# 2) ولّد الأسرار واكتبها في .env (يستبدل القيم الافتراضية)
node scripts/generate-secrets.mjs --write
#    اطبع ADMIN_PASSWORD الجديد واحفظه في مكان آمن قبل أن تفقد المخرجات.

# 3) عدّل ما يلزم في .env:
#    - PUBLIC_ORIGIN=https://erp.example.com (أو عنوان الخادم الفعلي)
#    - WEB_PORT إن لزم
#    - ADMIN_USERNAME / ADMIN_FULL_NAME
#    - BACKUP_CRON_HOUR / BACKUP_RETENTION_DAYS / UPLOAD_MAX_BYTES

# 4) شغّل الخدمات
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml up -d --build

# 5) تحقق من الصحة والسجلات
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml ps
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml logs -f backend
```

- الواجهة: `http://<host>:${WEB_PORT}` (الافتراضي 8080).
- توثيق API عبر نفس الأصل: `http://<host>:${WEB_PORT}/api/docs` (Swagger UI) و`/api/docs.json`.
- الدخول الأول: `ADMIN_USERNAME` / `ADMIN_PASSWORD` الجديد. يُنشأ المدير والأدوار وشجرة الحسابات والفرع الرئيسي `MAIN` تلقائياً عند أول إقلاع.
- للوصول المباشر إلى API لأغراض التشخيص فقط يمكن إضافة `ports: ["127.0.0.1:4000:4000"]` لخدمة `backend`؛ لا يُنصح بكشفه للعامة.

### 4.1 HTTPS

- في الإنتاج الحقيقي ضع وكيلاً عكسياً أمام Nginx (أو Load Balancer) يقدّم TLS/HTTPS.
- الكوكيز تُعلَّم `Secure` تلقائياً عندما `NODE_ENV=production`، لذا يجب أن يصل المتصفح عبر HTTPS.
- اضبط `PUBLIC_ORIGIN` على نفس الأصل العام الذي يفتحه المستخدمون.

### 4.2 التحديث

```bash
git pull          # عند العمل من مستودع
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml up -d --build
```

- الترحيلات في MongoDB تُدار بالتهيئة/Seed التلقائية عند الإقلاع.
- غيّر `ENCRYPTION_MASTER_KEY` بحذر: فقدانه يعني عدم القدرة على فك الأسرار المخزنة به.

### 4.3 الإيقاف

```bash
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml down
# لا تستخدم -v إلا إذا أردت حذف البيانات والنسخ الدائمة
```

## 5. النسخ الاحتياطي والاستعادة

### 5.1 نسخ MongoDB (يشمل قاعدتي العمل والملفات)

`backup-mongo.sh` (Linux/macOS):

```bash
bash infrastructure/backup/backup-mongo.sh
```

- يستخدم `docker compose exec -T mongo mongodump --uri="mongodb://127.0.0.1:27017/?replicaSet=rs0" --archive --gzip` ويكتب إلى `backups/mongo/mongo-<UTC timestamp>.archive.gz`.
- يحذف الأرشيفات الأقدم من `BACKUP_KEEP_DAYS` (افتراضي 30، و`0` للتعطيل).
- يمكن تخصيص `BACKUP_OUT_DIR` و`BACKUP_KEEP_DAYS` و`ENV_FILE`.

`backup-mongo.ps1` (Windows):

```powershell
powershell -ExecutionPolicy Bypass -File scripts/backup-mongo.ps1
```

- يكتب الأرشيف داخل الحاوية ثم ينسخه بـ `docker compose cp` (لتجنب إفساد PowerShell للمخرجات الثنائية)، ويتحقق أن الحجم > 0، ثم يطبّق الاحتفاظ.

**يشمل `mongodump` بدون `--db` كل قواعد الخادم**، أي `retail_erp` و`erp_file_storage` (بما فيها كائنات GridFS للملفات). أما `backend-backups` (ملفات النسخ الاحتياطي للملفات التي ينتجها الخادم) فهي مجلد دائم منفصل يُنصح بنسخه على مستوى المضيف/التخزين.

### 5.2 الاستعادة

```bash
# أوقف الخادم والواجهة أولاً لمنع الكتابة أثناء الاستعادة
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml stop backend web

bash infrastructure/backup/restore-mongo.sh backups/mongo/mongo-20260101T020000Z.archive.gz

# أعد التشغيل
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml start backend web
```

- `restore-mongo.sh` ينفّذ `mongorestore --archive --gzip --drop` داخل حاوية `mongo`، فيستبدل البيانات الحالية للمجموعات الموجودة في الأرشيف.
- **تحذير:** الاستعادة تحدث فرقاً بين بيانات الأجهزة (SQLite) والخادم؛ بعد الاستعادة يجب حل تعارضات المزامنة أو إيقاف الأجهزة مؤقتاً، وقد يلزم إعادة تفعيل بعض المزامنات يدوياً.

### 5.3 نسخ ملفات GridFS الدوري

- الخادم ينتج نسخة يومياً الساعة `BACKUP_CRON_HOUR` بتوقيت القاهرة تحت `BACKUP_DIR/files/<backupId>/` (ملفات `.bin` + `manifest.json`)، ويحذف ما تجاوز `BACKUP_RETENTION_DAYS` في الساعة التالية.
- يمكن تشغيل نسخة فورية من الواجهة أو `POST /api/files/backups`.
- حجم `backend-backups` قابل للنمو؛ راقبه ضمن خطة التخزين.

## 6. CI

`.github/workflows/ci.yml` (على `ubuntu-latest`، Node 22، مهلة 30 دقيقة):

1. `npm ci`
2. `npm run typecheck`
3. `npm test` (اختبارات domain + synchronization + backend مع MongoDB في الذاكرة)
4. `npm run test:pos`
5. `npm run build`
6. `node tests/smoke.mjs`

لم يُشغَّل هذا الخط على GitHub فعلياً ضمن هذه الجلسة؛ تم تنفيذ نفس الأوامر محلياً (باستثناء Docker وبناء حزمة Electron النهائية).

## 7. قائمة تحقق قبل الإنتاج

- [ ] `.env` حقيقي غير مشتق من القيم الافتراضية، و`NODE_ENV=production`.
- [ ] `ALLOCATION_PRIVATE_KEY` ثابت ومحفوظ في إدارة أسرار، ومشترك بين كل نسخ الخادم.
- [ ] `ENCRYPTION_MASTER_KEY` 32 بايت Base64 ومحفوظ بأمان.
- [ ] `ADMIN_PASSWORD` قوي ومحفوظ؛ ويفضّل تغييره بعد أول دخول.
- [ ] HTTPS مفعّل، و`PUBLIC_ORIGIN` يطابق الأصل العام.
- [ ] `CLAMAV_HOST` مضبوط إن كان فحص الفيروسات مطلوباً (وإلا فسجّل قبول المخاطر).
- [ ] حجم `mongo-data` و`backend-backups` تحت المراقبة، ونسخ `mongodump` مجدولة ومختبرة استعادتها.
- [ ] منافذ `mongo` و`backend` غير منشورة على الإنترنت.
- [ ] جدار ناري/شبكة يقيّد الوصول إلى `WEB_PORT`.
- [ ] خطة تحديث الأجهزة: بعد أي تغيير في `ALLOCATION_PRIVATE_KEY` سترفض الأجهزة القديمة المنح الجديدة وتعامل كما لو أنها تحتاج إعادة تسجيل.

التفاصيل الأمنية الكاملة في [09-security.md](09-security.md)، والتشغيل اليومي في [10-operations-runbook.md](10-operations-runbook.md).
