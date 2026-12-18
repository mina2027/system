# دليل التشغيل والصيانة (Runbook)

هذا الدليل موجّه لمن يشغّل المنظومة يومياً: مراقبة الصحة، التعامل مع المهام الخلفية، النسخ الاحتياطي والاستعادة، الأجهزة غير المتصلة، تعارضات المزامنة، والمشاكل الشائعة.

> **نطاق التحقق:** الأوامر المحلية (الاختبارات، البناء، الفحص الساكن) نُفّذت فعلياً. أوامر Docker Compose والسكربتات البرمجية للنسخ الاحتياطي **لم تُنفَّذ** لعدم توفر Docker في بيئة الإعداد. راجع [07-deployment.md](07-deployment.md).

---

## 1. التشغيل اليومي

### 1.1 بيئة الإنتاج (Docker Compose)

```bash
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml up -d --build
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml ps
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml logs -f --tail=200 backend
```

الخدمات الثلاث: `mongo` ثم `backend` ثم `web`. لا توجد خدمة عامل (worker) منفصلة؛ العمال والموزّعات يعملون داخل عملية `backend`.

### 1.2 بيئة التطوير

```bash
npm run dev          # backend (tsx watch :4000) + web (Vite :5173)
npm run dev:pos      # تطبيق نقطة البيع (Electron)
npm run seed         # اختياري: التهيئة الابتدائية (تُنفَّذ تلقائياً عند إقلاع الخادم)
```

### 1.3 فحوصات الصحة

| الفحص | المسار | النجاح | الفشل |
| --- | --- | --- | --- |
| الحياة | `GET /health/live` | 200 `{ status: 'ok' }` | لا استجابة (العملية متوقفة) |
| الجاهزية | `GET /health/ready` | 200 `{ status: 'ready', checks: { mongo: true, fileStorage: true } }` | 503 مع تحديد القاعدة غير المتصلة |
| توثيق API | `/api/docs` و`/api/docs.json` | صفحة Swagger / JSON | — |

فحص جاهزية `backend` في Compose يستدعي `/health/ready`؛ و`web` يستدعي `/`. إذا كان `backend` غير جاهز فلن تُقدَّم الواجهة (اعتماد `service_healthy`).

### 1.4 الإيقاف والتحديث

- الإيقاف المتدرج ينتظر حتى 10 ثوانٍ لإغلاق الاتصالات ثم يوقف العمال (`stopBackground`) ويغلق قاعدة الملفات وقاعدة النظام. في Docker: `docker compose stop` ثم `down` (تجنّب `down -v`).
- التحديث: `docker compose ... up -d --build` بعد نسخة احتياطية من MongoDB.
- تغيير `ENCRYPTION_MASTER_KEY` يعطّل فك أسرار TOTP المخزنة. تغيير مفتاح Ed25519 (`ALLOCATION_PRIVATE_KEY`) يُبطل تحقق الأجهزة من المنح الجديدة (تحتاج إعادة تسجيل أو إعادة توزيع مفاتيح).

---

## 2. النظام الخلفي (العمال والموزّعات)

### 2.1 نظرة عامة

- طابور المهام: مجموعة `jobs` في MongoDB مع آليات قفل (`lockedBy`, `lockedAt`)، محاولات، `runAt`، مفاتيح عدم تكرار (`idempotencyKey`)، وحالات `queued|running|completed|failed|dead`. عند إقلاع الخادم تُعاد المهام التي بقيت `running` أكثر من 5 دقائق (بعد تعطل سابق) إلى `queued`.
- التزامن الافتراضي: `JOBS_CONCURRENCY=4`.
- الموزّعات: تعمل كل 30 ثانية (`TICK_INTERVAL_MS`) مع أقفال موزّعة في قاعدة البيانات (`runWithSchedulerLock`)؛ تُعطَّل بـ `SCHEDULERS_ENABLED=false`.

### 2.2 أنواع المهام المسجّلة

| النوع | الغرض | المفتاح/المصدر |
| --- | --- | --- |
| `allocation.new-device` | توزيع كل المتاح على جهاز جديد بعد التسجيل | `allocation-new-device:<deviceId>` |
| `allocation.distribute-new-stock` | توزيع مخزون جديد/تحويل بالتساوي على الأجهزة النشطة | `distribute:grn:<receiptNo>` / `distribute:transfer:<transferNo>` |
| `file.finalize` | فحص ClamAV + صور Sharp + تنشيط الملف | `file-finalize:<fileId>:<version>` |
| `file.purge` | حذف كائنات GridFS بعد الحذف الناعم | `file-purge:<fileId>:<jobId>` |
| `file.backup` | نسخ ملفات GridFS إلى `BACKUP_DIR` | `daily-file-backup:<dateKey>` أو يدوي |

### 2.3 الموزّعات

| الاسم | الدورية | العمل |
| --- | --- | --- |
| `uploads-cleanup` | كل 10 دقائق | إلغاء جلسات الرفع المنتهية (24 ساعة) وحذف أجزاءها المؤقتة |
| `devices-offline-check` | كل 5 دقائق | تسجيل تحذير للأجهزة النشطة التي لم تظهر منذ أكثر من 15 دقيقة (لا يسحب مخصصات) |
| `jobs-monitor` | كل 5 دقائق | تحذير من مهام عالقة/ميتة |
| `daily-backup` | فحص كل 30 ثانية؛ التنفيذ مرة واحدة يومياً عند بلوغ `BACKUP_CRON_HOUR` بتوقيت القاهرة | إدراج `file.backup` |
| `backup-retention` | الساعة التالية بعد `BACKUP_CRON_HOUR` | حذف مجلدات النسخ الأقدم من `BACKUP_RETENTION_DAYS` |
| `sessions-cleanup` | يومياً | حذف جلسات التحديث المنتهية/الملغاة الأقدم من 24 ساعة |

### 2.4 مراقبة الطابور عبر API (مدير النظام فقط)

| الطريقة | المسار | الوظيفة |
| --- | --- | --- |
| GET | `/api/jobs/stats` | إحصاءات الطابور + قائمة المعالجات المسجلة |
| GET | `/api/jobs?status=&type=&page=&pageSize=` | قائمة المهام |
| POST | `/api/jobs/:id/run` | تشغيل مهمة في حالة `queued` فوراً (`JOB_NOT_QUEUED` غير ذلك) |
| POST | `/api/jobs/:id/retry` | إعادة جدولة مهمة `dead`/`failed` (مع `resetAttempts` افتراضياً) |
| GET | `/api/jobs/storage` | إحصاءات مجموعات قاعدة بيانات الملفات |

ملاحظة: `/api/jobs/stats` يعيد `{ ...stats, handlers }` من `getQueueStats()` و`getRegisteredJobTypes()`.

### 2.5 سجل التدقيق

`GET /api/audit?action=&entityType=&entityId=&actorId=&branchId=&from=&to=&search=` بصلاحية `audit.read`. استخدمه لتتبع من أصدر/ألغى منحة، من حلّ تعارضاً، ومن عدّل إعدادات محاسبية.

---

## 3. إجراءات النسخ الاحتياطي والاستعادة

### 3.1 قاعدة MongoDB (تشمل قاعدة العمل والملفات وGridFS)

- سكربت Linux/macOS: `infrastructure/backup/backup-mongo.sh` (يستخدم `mongodump --archive --gzip` عبر `docker compose exec`) ويطبّق احتفاظاً بـ `BACKUP_KEEP_DAYS` (افتراضي 30).
- سكربت Windows: `powershell -ExecutionPolicy Bypass -File scripts/backup-mongo.ps1` (يكتب الأرشيف داخل الحاوية ثم `docker compose cp` لتجنّب إفساد المخرجات الثنائية).
- الاستعادة: أوقف `backend` و`web` أولاً، ثم `infrastructure/backup/restore-mongo.sh <archive>` (`mongorestore --archive --gzip --drop`)، ثم أعد التشغيل.

**تنبيه الاستعادة:** استعادة لقطة قديمة تسبق أحداث أجهزة نقاط البيع التي لم تكن قد زامنت بعد؛ بعد الاستعادة قد تظهر تعارضات أو فجوات تسلسل. راجع [03-offline-allocation.md](03-offline-allocation.md).

### 3.2 نسخ ملفات GridFS الدورية (داخل الخادم)

- تُنتج تلقائياً الساعة `BACKUP_CRON_HOUR` (افتراضي 2) بتوقيت القاهرة تحت `BACKUP_DIR/files/<backupId>/` مع `manifest.json` و`manifestSha256`.
- مجلد النسخ في Compose هو حجم دائم `backend-backups` على `/app/backups`.
- النسخ **غير مشفّرة** على القرص؛ احمِ المجلد بصلاحيات نظام الملفات والتشفير.
- يمكن بدء نسخة يدوية: `POST /api/files/backups` أو من الواجهة، ومتابعة السجل عبر `GET /api/files/backups`.
- الاستعادة من نسخة ملفات: انسخ الملفات إلى GridFS أو أعد تشغيل المهمة وفق إجراء موثّق لديك (لا يوجد مسار API جاهز لاستعادة نسخة ملفات كاملة؛ الاستعادة الفعلية للملفات تتم عبر استعادة MongoDB أو أدوات GridFS).

### 3.3 قاعدة نقطة البيع

- `userData/backups/pos-backup-<ISO>.db` تُنشأ من شاشة الإعدادات (`backup.create`).
- النسخة مشفّرة بنفس مفتاح قاعدة الجهاز. بدون ملف `pos-db.key` الصحيح أو `POS_DB_KEY` لا يمكن فتحها.
- انسخ `pos-db.key` (أو مفتاح `POS_DB_KEY` البيئي) في مكان آمن منفصل عن النسخ؛ فقدانه = فقدان البيانات.

### 3.4 جدول النسخ الموصى به

| المكوّن | التكرار | الاحتفاظ | مكان الحفظ |
| --- | --- | --- | --- |
| MongoDB (`mongodump`) | يومي + قبل أي تحديث | 30 يوماً | تخزين خارج المضيف |
| `backend-backups` (ملفات GridFS) | تلقائي يومي | 30 يوماً (`BACKUP_RETENTION_DAYS`) | خارج المضيف |
| قواعد POS | يومي وعند إغلاق الوردية | حسب سياسة الفرع | خارج الجهاز |
| `.env` والأسرار | عند التغيير | دائم | مدير أسرار |

---

## 4. تشغيل الأجهزة والمخصصات

### 4.1 إضافة جهاز جديد

1. الويب → الأجهزة → إنشاء جهاز للفرع المطلوب (`POST /api/devices`) والحصول على رمز `XXXX-XXXX-XXXX` (صالح 24 ساعة).
2. نقطة البيع → شاشة التسجيل → إدخال عنوان الخادم والرمز.
3. الجهاز يستدعي `/api/sync/enroll`، يُفعَّل، تُدرج مهمة `allocation.new-device`، فيستلم كل المتاح غير المخصص ويقرّه بعد التحقق من التوقيع.
4. تحقق من شاشة «المخصصات» في نقطة البيع أو `GET /api/allocations/grants` أن المنح بحالة `acknowledged`.

### 4.2 جهاز مفقود أو مسروق

- **لا تسحب المخصصات تلقائياً.** إن كان الجهاز مفقوداً فعلاً:
  - ألغِ تفويض الجهاز (`POST /api/devices/:id/revoke`) فوراً لمنع أي مزامنة (يرفض الخادم رمزه).
  - استخدم `POST /api/allocations/grants/:id/revoke` لكل منحة نشطة للجهاز:
    - `revokeType: "lost"` مع `confirmLoss: true` إذا كانت البضاعة مفقودة (يخصم الكمية من المخزون ويسجل قيد خسارة `inventoryAdjustment/inventory`).
    - `revokeType: "cancelled"` إذا كانت البضاعة موجودة فعلياً (يعيد الكمية للمتاح دون قيد).
- أعد تسجيل جهاز بديل؛ سيحصل على المتاح المتبقي.

### 4.3 جهاز منقطع عن الاتصال

- لا يتوقف البيع المحلي؛ يستمر حتى نفاد المخصصات.
- `devices-offline-check` يسجّل تحذيراً إذا لم يظهر الجهاز > 15 دقيقة. راجع السجلات أو `/api/sync/overview`.
- عند عودة الاتصال يدفع الجهاز أحداثه بالترتيب. إذا رفض الخادم حدثاً (تعارض عمل) يظهر في `/api/sync/conflicts`.

### 4.4 تعارضات المزامنة

| الحالة | الإجراء |
| --- | --- |
| تعارض عمل مفتوح (مثل `INSUFFICIENT_ALLOCATION`، تجاوز حد ائتماني، سعر تغيّر) | راجع التفاصيل: `GET /api/sync/conflicts`، ثم `POST /api/sync/conflicts/:id/resolve` بصلاحية `sync.manage` والجسم `{ resolution: "retry" | "cancel", note }` (الملاحظة 3–300 حرف) |
| فجوة تسلسل `SYNC_SEQUENCE_GAP` | **غير قابلة لإعادة المحاولة** (409 `CONFLICT_NOT_RETRYABLE`). الجهاز يوقف الدفع. الحل: التحقق من سلامة قاعدة الجهاز/نسختها الاحتياطية، ثم إلغاء التعارض (`resolution: "cancel"`) لتحرير الجهاز أو إعادة تسجيله إن لزم |
| إعادة المحاولة لجهاز غير نشط | 409 `DEVICE_NOT_ACTIVE`؛ أعد تفعيل الجهاز أولاً |
| تعارض محلول مسبقاً | 409 `CONFLICT_ALREADY_RESOLVED` |

### 4.5 مراقبة المزامنة للإدارة

`GET /api/sync/overview` يعرض ملخص الأجهزة والمزامنة. `GET /api/sync/events` و`GET /api/sync/conflicts` للتفاصيل.

---

## 5. مراقبة الملفات والتخزين

- `GET /api/files/stats` و`GET /api/jobs/storage` لمراقبة أحجام المجموعات.
- إذا امتلأ قرص GridFS أو مجلد النسخ تتوقف الرفعات/النسخ؛ راقب مساحة القرص.
- ملفات عالقة في `quarantined`/`scanning`: راجع سجلات `file.finalize` في `/api/jobs?type=file.finalize`. إذا فشل الفحص بسبب ClamAV غير متاح (ومع ذلك `CLAMAV_HOST` مضبوط) ستظهر المهمة فاشلة ويعود الملف محجوراً؛ صحّح الاتصال بـ ClamAV ثم أعد المحاولة عبر `/api/jobs/:id/retry`.
- الحذف الناعم يبقي الملف 7 أيام قبل التنظيف (`file.purge`)؛ التنظيف الفوري عبر `POST /api/files/:id/purge-now` بصلاحية `files.delete`.

---

## 6. المشاكل الشائعة

| العرض | الفحص | الحل |
| --- | --- | --- |
| الخادم لا يقلع في الإنتاج | سجل الإقلاع يذكر قائمة المتغيرات غير الآمنة | نفّذ `node scripts/generate-secrets.mjs --write` على `.env` حقيقي، واضبط `ALLOCATION_PRIVATE_KEY` و`ENCRYPTION_MASTER_KEY` |
| `/health/ready` يعيد 503 | `checks.mongo` / `checks.fileStorage` | تحقق من `mongo` ومجموعة النسخ (`rs.status()`) ومن `FILE_MONGODB_URI` |
| فشل `transaction` أو أخطاء replica set | MongoDB ليس replica set | شغّل `mongod --replSet rs0` وهيِّئ المجموعة (يفعلها فحص Compose تلقائياً) |
| طلبات المتصفح ترفض CORS | `CORS_ORIGINS` لا يطابق أصل الواجهة | اضبط `PUBLIC_ORIGIN`/`CORS_ORIGINS` وأعد التشغيل |
| 403 `CSRF_FAILED` في الويب | كوكي/ترويسة CSRF غير متطابقتين | أعد تحميل الصفحة وسجّل الدخول؛ تأكد أن الواجهة والـ API على نفس الأصل |
| 423 `ACCOUNT_LOCKED` | 5 محاولات فاشلة | انتظر 15 دقيقة أو أعد تعيين كلمة المرور عبر مسؤول |
| نقطة البيع لا تعمل وتظهر رسالة مفتاح | ملف `pos-db.key` أو `POS_DB_KEY` غير صالح | أعد المفتاح الصحيح؛ بدون المفتاح لا يمكن فتح القاعدة |
| نقطة البيع تظهر «تعذر الاتصال» | إعدادات العنوان/الشبكة | تحقق من `base_url` عبر `enrollment.setBaseUrl` أو شاشة الإعدادات، وأن الجهاز يستطيع الوصول للخادم |
| خطأ `DEVICE_REVOKED`/`DEVICE_SUSPENDED` | حالة الجهاز في الويب | أعد تفعيل الجهاز أو أعد تسجيله برمز جديد |
| بيع محلي يفشل `INSUFFICIENT_ALLOCATION` | نفاد المخصصات على الجهاز | زامن الجهاز؛ إن وُجد مخزون متاح أصدر منحة يدوية (`POST /api/allocations/grants`) أو أعد التسجيل |
| كل الأجهزة استلمت صفراً من مخزون جديد | لا أجهزة نشطة في الفرع أو المتاح صفر | تحقق من حالة الأجهزة (`active`) ومن الرصيد المتاح في المخزن ثم نفّذ توزيعاً يدوياً/تحويلاً |
| مهمة عالقة في `running` | توقف الخادم بشكل غير طبيعي | أعد تشغيل الخادم (آلية القفل/الاسترجاع تعيد الجدولة بحسب `job-queue.ts`)، أو راقب `/api/jobs` و`/api/jobs/stats` |
| أخطاء 500 متكررة | ابحث في السجل بـ `correlationId` الظاهر للمستخدم | صحّح السبب الجذري وأعد المحاولة |

---

## 7. قائمة فحص دورية

**يومياً**

- [ ] `docker compose ps` (الحاويات `healthy`).
- [ ] نجاح مهمة النسخ الاحتياطي اليومي لـ MongoDB (أو السكربت) ووجود ملف أرشيف جديد.
- [ ] فحص `GET /api/jobs/stats` (مهام `failed`/`dead`).
- [ ] مراجعة `/api/sync/conflicts` المفتوحة، ومراجعة أجهزة منقطعة > 15 دقيقة (تحذيرات `devices-offline-check`).

**أسبوعياً**

- [ ] اختبار استعادة أحدث نسخة MongoDB في بيئة اختبار (وليس الإنتاج مباشرة).
- [ ] مراجعة `GET /api/audit` للعمليات الحساسة (إلغاء منح، تعديل حسابات، صلاحيات).
- [ ] مراجعة مساحة القرص لـ `mongo-data` و`backend-backups`.
- [ ] مراجعة جلسات نقاط البيع/النسخ المحلية.

**شهرياً / عند التغييرات**

- [ ] تدوير `ADMIN_PASSWORD` وأي حسابات إدارية غير مستخدمة.
- [ ] مراجعة الصلاحيات والأدوار والمستخدمين المعطلين.
- [ ] التحقق من إغلاق الفترات المحاسبية المكتملة (`POST /api/accounting/periods/:id/close`) ومراجعة التقارير.
- [ ] مراجعة إصدارات Node/التطبيقات والاعتماديات وتحديث الصور الأساسية.
- [ ] نسخة احتياطية خارج المضيف + اختبار استعادة قبل أي ترقية كبيرة.
