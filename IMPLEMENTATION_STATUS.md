# حالة التنفيذ — تقرير صادق

آخر تحديث: **18 ديسمبر 2026**.

هذا الملف يجيب على سؤال واحد: **ما الذي يعمل فعلاً، وما الذي لم يُتحقق منه بعد، وما الثغرات المعروفة؟** لا تُعتبر أي خانة «متحقق» إلا إذا كان هناك تشغيل فعلي أو اختبار آلي ناجح يشهد لها.

---

## 1. ملخص التحقق الفعلي (آخر تشغيل)

| الفحص | الأمر | النتيجة الفعلية |
| --- | --- | --- |
| فحص الأنواع | `npm run typecheck` | ✅ exit 0 — جميع مساحات العمل |
| اختبارات المجال | `npm test` → `@erp/domain` | ✅ 1 ملف / 16 اختباراً |
| اختبارات المزامنة | `npm test` → `@erp/synchronization` | ✅ 1 ملف / 5 اختبارات |
| اختبارات الخادم | `npm test` → `@erp/backend` | ✅ 6 ملفات / 38 اختباراً |
| اختبارات نقطة البيع | `npm run test:pos` | ✅ 4 ملفات / 26 اختباراً |
| البناء الكامل | `npm run build` | ✅ exit 0 — backend + web + POS |
| فحوصات الدخان الساكنة | `node tests/smoke.mjs` | ✅ 44/44 |
| الدخان + مخرجات البناء | `node tests/smoke.mjs --built` | ✅ 49/49 |
| مولّد الأسرار (طباعة) | `node scripts/generate-secrets.mjs` | ✅ exit 0 (لم يعدّل أي ملف) |

**إجمالي الاختبارات الناجحة: 85 اختباراً في 12 ملفاً.** لا توجد اختبارات فاشلة أو متخطاة.

التفاصيل والملاحظات في [documentation/08-testing.md](documentation/08-testing.md).

---

## 2. مصفوفة المتطلبات

الرموز: ✅ منفَّذ ومتحقق منه آلياً — 🟡 منفَّذ ومتحقق منه جزئياً (تفاصيل في العمود) — ⬜ غير متحقق / ثغرة معروفة.

### 2.1 البنية العامة

| المتطلب | الحالة | ملفات التنفيذ | دليل التحقق |
| --- | --- | --- | --- |
| مستودع أحادي (Monorepo) بمساحات محددة | ✅ | `package.json` (workspaces)، `apps/{backend,web,pos-desktop}`، `packages/{shared-types,domain,validation,api-contracts,ui,localization,synchronization}`، `infrastructure`، `documentation`، `scripts`، `tests` | `smoke.mjs` (وجود المجلدات)، `typecheck`، `build` |
| خادم Node/Express/TS + MongoDB/Mongoose | ✅ | `apps/backend/src/**` | `typecheck`, اختبارات الخادم 38، `build` |
| واجهة ويب React/TS/Vite عربية RTL | 🟡 | `apps/web/src/**` | `typecheck` + `vite build` ناجح؛ **لا اختبارات متصفح/مكونات** |
| تطبيق POS Electron + React + TS + SQLite مشفّرة | 🟡 | `apps/pos-desktop/src/**` | 26 اختباراً للمنطق الرئيسي + `electron-vite build`؛ **لم تُبنَ حزمة التثبيت ولم تُختبر الواجهة/الطباعة فعلياً** |
| لغة عربية فقط في الواجهات والرسائل والإيصالات والأخطاء | 🟡 | نصوص عربية في `apps/web`، `apps/pos-desktop`، رسائل `AppError` في الخادم، تقارير/PDF | مراجعة الكود والاختبارات التي تتحقق من رسائل عربية؛ **لا فحص آلي شامل لكل نص** |
| المبالغ أعداد صحيحة بالوحدة الصغرى والضريبة بنقاط أساس | ✅ | `packages/domain/src/index.ts` (`splitInclusiveTax`)، مخططات الخادم والويب و POS | 16 اختبار مجال (منها فصل الضريبة)، اختبارات الخادم و POS |
| خطوط عربية (`Cairo`، `Amiri`) | ✅ | `assets/fonts/`، `apps/web`، `apps/pos-desktop`، نسخها في Dockerfile الخادم | `smoke.mjs` (وجود الخطوط)، `build` (الخطوط في مخرجات POS) |

### 2.2 العمال الخلفيون داخل عملية الخادم

| المتطلب | الحالة | ملفات التنفيذ | دليل التحقق |
| --- | --- | --- | --- |
| لا حاوية/أمر worker منفصل | ✅ | `apps/backend/src/server.ts`، `src/background/index.ts` | `smoke.mjs` (لا `worker.ts`، لا أمر worker، Compose بثلاث خدمات فقط) |
| طابور مهام دائم (Mongo) مع أقفال ومحاولات وIdempotency | ✅ | `src/infrastructure/queue/job-queue.ts` | تُستدعى `registerBackgroundHandlers()` ثم `drainJobs()` عبر المساعد `runPendingJobs()` في اختبارات الخادم (مثل توزيع المخزون الجديد وإنهاء الملفات) |
| موزّعات مجدولة مع أقفال قاعدة بيانات | 🟡 | `src/background/schedulers.ts` | مراجعة كود + `typecheck`؛ **لا اختبار آلي مباشر للموزّعات** (منطق التوقيت والقاهرة) |
| استعادة المهام العالقة عند الإقلاع | 🟡 | `job-queue.ts` (إعادة `running` الأقدم من 5 دقائق إلى `queued`) | مراجعة كود؛ غير مغطى باختبار مخصص |
| تشغيل تلقائي مع الخادم وإيقاف متدرج | 🟡 | `server.ts` (`startBackground`/`stopBackground`، إشارات، مهلة 10 ثوانٍ) | `smoke.mjs` + مراجعة كود؛ **لم يُشغَّل الخادم المبني فعلياً مع MongoDB حقيقي في هذه الجلسة** |
| المهام المسجلة: تخصيص جهاز جديد، توزيع مخزون جديد، إنهاء ملف، تنظيف ملف، نسخ احتياطي ملفات | ✅ | `src/background/handlers.ts` + `modules/{allocation,files}` | اختبارات المخصصات والملفات (تُنفّذ نفس دوال الخدمة/المهام)؛ مسار النسخ اليومي المجدول غير مختبر زمنياً |

### 2.3 سياسة المخصصات دون اتصال

| المتطلب | الحالة | ملفات التنفيذ | دليل التحقق |
| --- | --- | --- | --- |
| المخزون المركزي هو المرجع | ✅ | `modules/inventory/**`، `modules/allocation/**` | اختبارات `allocation.test.ts` و`sales.test.ts` |
| مخزن واحد لكل فرع | ✅ | `modules/organization/models.ts` (`warehouseName`)، مفاتيح الرصيد `(branchId, variantId)` | مراجعة كود + اختبارات التوزيع |
| تخصيص لكل جهاز | ✅ | `AllocationGrant` فريد `(deviceId, sequence)` | `allocation.test.ts` |
| توزيع تلقائي متساوٍ حتمي للبضاعة الجديدة والباقي حسب ترتيب التسجيل | ✅ | `distributeEqually` في `packages/domain` + `distributeNewStock` | 3 اختبارات مجال + `allocation.test.ts` (اختبار التوزيع) |
| الجهاز الجديد يستلم كامل المتاح عند التسجيل | ✅ | `enrollDevice` → مهمة `allocation.new-device` → `distributeAllAvailableToNewDevice` | `allocation.test.ts` (اختبار الجهاز الجديد واستبعاد حجوزات الجودة) |
| المنح المعلّقة غير قابلة للاستخدام قبل الإقرار | ✅ | `consumeAllocationWithinTransaction` + `listUsableGrantsForVariant` في POS | `allocation.test.ts` + `checkout.test.ts` + اختبارات POS للمزامنة |
| عدم سحب المخصصات تلقائياً | ✅ | `revokeDevice` (لا سحب) + `revokeGrant` صريح فقط | `allocation.test.ts` (اختبار إلغاء تفويض الجهاز) |
| عمل دون اتصال غير محدود زمنياً | ✅ (منطق) | لا مؤقت على المنح؛ POS محلي | اختبارات POS؛ **لم يُختبر على مدى أيام بأجهزة حقيقية** |
| المرتجعات لا تصبح قابلة للبيع إلا بعد الفحص/الاعتماد | ✅ | `createReturnWithinTransaction`، `decideReturn`، حركة `return_restock` | `sales.test.ts` (اختبارات المرتجع والرفض وإعادة الإدخال) |
| معادلة المتاح: فعلي − مخصص − جودة − حجوزات أخرى | ✅ | `computeAvailableQty` + شرط `$expr` الذري | اختبارات المجال + اختبارات التوزيع/الاستهلاك |
| توقيع المنح Ed25519 والتحقق منها على الجهاز | ✅ | `shared/crypto.ts`، `core/grants.ts` في POS، `@erp/synchronization` | `allocation.test.ts`، `sync.test.ts` في الحزمتين، `checkout.test.ts` (رفض توقيع غير صالح) |
| استهلاك ذري للمخصص وخصم الفعلي والمخصص معاً | ✅ | `consumeAllocationWithinTransaction` | `allocation.test.ts` + `sales.test.ts` |

### 2.4 المحاسبة

| المتطلب | الحالة | ملفات التنفيذ | دليل التحقق |
| --- | --- | --- | --- |
| قيد مزدوج متوازن فقط | ✅ | `modules/accounting/service.ts` (`postJournal`, `validateJournalLines`) | `accounting.test.ts` + اختبارات المجال |
| ترحيل قابل للتكرار (Idempotent) | ✅ | `idempotencyKey` الفريد في `postJournal` | `accounting.test.ts` + `sales.test.ts` |
| القيد المُرحّل غير قابل للتعديل، تصحيح بقيد عكسي | ✅ | `reverseJournal` | `accounting.test.ts` |
| إقفال الفترات ومنع الترحيل في المغلق | ✅ | `closePeriod`, `reopenPeriod`, `findOpenPeriod` | `accounting.test.ts` |
| فترات شهرية/سنوات مالية | ✅ | `ensureCurrentFiscalYear` + مسارات الفترات | `accounting.test.ts` + التهيئة |
| الترحيل التلقائي: بيع، مرتجع، اعتماد مرتجع، إلغاء فاتورة | ✅ | `modules/sales/service.ts` | `sales.test.ts` |
| الترحيل التلقائي: استلام بضاعة، فاتورة مورد، سداد مورد | 🟡 | `modules/procurement/service.ts` | مراجعة كود؛ **لا اختبار تكاملي مخصص للمشتريات** (السداد لا يمنع تجاوز المستحق) |
| الترحيل التلقائي: تسوية مخزون، جرد، إغلاق وردية | 🟡 | `modules/inventory/service.ts`, `modules/cash/service.ts` | مراجعة كود + جزء من اختبار المزامنة (عجز الوردية)؛ **تسوية المخزون والجرد بلا اختبار مخصص** |
| الترحيل التلقائي: رواتب | 🟡 | `modules/hr/routes.ts` | مراجعة كود؛ **بلا اختبار مخصص** |
| إلغاء منحة مفقودة بقيد خسارة | ✅ | `revokeGrant` | مراجعة كود + `allocation.test.ts` (اختبار الإلغاء الصريح) |
| سندات قبض/صرف/مصروف | ✅ | `createVoucher` | `accounting.test.ts` |
| تقارير: ميزان مراجعة، دخل، ميزانية، تدفق نقدي، دفتر أستاذ | ✅ | `modules/accounting/service.ts` | `accounting.test.ts` (ميزان/دخل/ميزانية)؛ التدفق النقدي ودفتر الأستاذ مراجعة كود |
| **ثغرة:** تحصيل مديونية عميل | ⬜ | لا يوجد مسار مخصص يحصّل من العميل ويخفض `balanceMinor`؛ سند القبض اليدوي لا يحدّث رصيد العميل | موثّق في [04-accounting.md](documentation/04-accounting.md) |

### 2.5 نقطة البيع والمزامنة

| المتطلب | الحالة | ملفات التنفيذ | دليل التحقق |
| --- | --- | --- | --- |
| SQLite مشفّرة (SQLCipher) | ✅ | `pos-desktop/src/main/db/database.ts`، `services/backup.ts` | اختبارات `services.test.ts` (فتح بالمفتاح الصحيح، فشل القراءة النصية، فشل المفتاح الخاطئ) |
| عزل Electron آمن (contextIsolation/sandbox/preload ضيق/CSP) | 🟡 | `src/main/index.ts`، `src/preload/index.ts`، `src/renderer/index.html` | `smoke.mjs` (فحوصات الخيارات وCSP) + مراجعة كود؛ **لم يُشغَّل التطبيق المعبّأ** |
| ترحيلات قاعدة محلية | 🟡 | `db/migrations.ts` | مستخدمة في كل اختبارات POS؛ **لا اختبار ترقية من إصدار أقدم** |
| بيع محلي ذري مع خصم المخصصات والدفعات والائتمان والخصم | ✅ | `core/checkout.ts`, `core/grants.ts` | 10 اختبارات `checkout.test.ts` |
| ورديات ونقدية | ✅ | `core/shifts.ts` | 5 اختبارات `shifts-returns.test.ts` |
| مرتجعات محلية | ✅ | `core/returns.ts` | `shifts-returns.test.ts` |
| صندوق صادر (outbox) وإعادة محاولة أسّية وتعامل مع الفجوات والتعارضات | ✅ | `core/outbox.ts`, `services/sync-engine.ts` | 9 اختبارات `sync-outbox.test.ts` |
| تسجيل الجهاز | ✅ | `services/enrollment.ts` | `services.test.ts` + خادم `sync.test.ts` |
| طباعة الإيصالات على طابعة حقيقية | ⬜ | `ipc.ts` (`sales.print`)، `core/receipts.ts` | بناء الإيصال مغطى منطقياً؛ **الطباعة الفعلية غير مختبرة** |
| نسخ احتياطي محلي مشفّر | ✅ | `services/backup.ts` | `services.test.ts` |
| واجهة POS (11 شاشة عربية) | 🟡 | `src/renderer/**` | `build` ناجح؛ **لا اختبارات مكونات/تفاعل** |

### 2.6 الملفات

| المتطلب | الحالة | ملفات التنفيذ | دليل التحقق |
| --- | --- | --- | --- |
| GridFS في قاعدة منفصلة `erp_file_storage` | ✅ | `infrastructure/db/file-db.ts`، `modules/files/**` | `files.test.ts` (7 اختبارات) |
| رفع مجزأ قابل للاستئناف | ✅ | `initUpload`, `putChunk`, `completeUpload` | `files.test.ts` |
| SHA-256 والتحقق من حجم/بصمة نوع المحتوى | ✅ | `completeUpload` + `file-type` | `files.test.ts` (رفض المحتوى غير المطابق والبصمة الخاطئة) |
| فحص ClamAV | 🟡 | `modules/files/service.ts` (INSTREAM عند `CLAMAV_HOST`) | **مسار التخطي فقط مختبر**؛ **لا خادم ClamAV حقيقي** |
| الحجر الصحي والتنشيط | ✅ | حالة `quarantined` → مهمة `file.finalize` → `active` | `files.test.ts` |
| صور مصغرة Sharp | ✅ | `generateThumbnails` | `files.test.ts` (صورتين) |
| إصدارات وعلاقات وبيانات وصفية | ✅ | `createVersion`, `addRelation`, ... | `files.test.ts` |
| حذف ناعم 7 أيام ثم تنظيف + استعادة + تنظيف فوري | ✅ | `softDelete`, `restore`, `purge` | `files.test.ts` |
| نسخ احتياطي للملفات مع بيان وSHA-256 | 🟡 | `backupFiles` | `files.test.ts` يتحقق من النسخة والبيان؛ **الجدولة اليومية والاحتفاظ غير مختبرين زمنياً** |
| صلاحيات الملفات ونطاق الفرع وسجل الوصول | ✅ | `files/routes.ts`, `files/service.ts` | `files.test.ts` (7) |

### 2.7 الأمان

| المتطلب | الحالة | ملفات التنفيذ | دليل التحقق |
| --- | --- | --- | --- |
| RBAC + تقييد الفروع | ✅ | `modules/identity/middleware.ts`, `shared/*` | `security.test.ts` + `files.test.ts` + `allocation.test.ts` |
| bcrypt وسياسة كلمات المرور وقفل الحساب | ✅ | `identity/service.ts` | `security.test.ts` (قفل 5 محاولات، تغيير كلمة المرور) |
| JWT وصول + تحديث دوّار + CSRF | ✅ | `identity/service.ts`, `app.ts` | `security.test.ts` |
| MFA TOTP مشفّر AES-256-GCM | 🟡 | `identity/routes.ts`, `shared/crypto.ts` | مراجعة كود + `typecheck`؛ **لا اختبار مخصص لتدفق TOTP** |
| تحديد المعدل (Rate limit) | 🟡 | `app.ts` | معطّل فعلياً في الاختبارات؛ غير مختبر تحت ضغط حقيقي |
| Helmet/CORS/حدود الجسم/معرف الارتباط | ✅ | `app.ts` | `security.test.ts` (رؤوس الحماية، CORS، الأخطاء العربية) |
| تدقيق (Audit log) | 🟡 | `shared/audit.ts` ومسارات متفرقة | مستخدم في المسارات ومراجَع بالكود؛ **لا اختبار شامل لتغطية كل عملية** |
| تشفير الأسرار الحساسة | ✅ | `shared/crypto.ts` (AES-256-GCM)، تجزئة الكلمات والرموز | `security.test.ts` (تدوير/تجزئة الجلسات) + مراجعة كود |
| فحوصات إنتاج صارمة للبيئة | 🟡 | `config/env.ts` | مراجعة كود + توافق `.env.example` (`smoke.mjs`)؛ **لم يُشغَّل الخادم بـ `NODE_ENV=production` مع قيم سيئة للتأكد عملياً** |
| مصادقة الأجهزة وتدوير الرموز وإلغاء التفويض | ✅ | `sync/device-auth.ts`, `sync/service.ts`, `organization/devices.routes.ts` | `sync.test.ts` + `allocation.test.ts` |
| رؤوس أمان Nginx وCSP | 🟡 | `infrastructure/nginx/default.conf` | `smoke.mjs` (وجود CSP والتوجيه)؛ **لم تُشغَّل Nginx** |

### 2.8 النشر والتشغيل

| المتطلب | الحالة | ملفات التنفيذ | دليل التحقق |
| --- | --- | --- | --- |
| Docker Compose بثلاث خدمات بلا worker | 🟡 | `infrastructure/docker/docker-compose.yml` | `smoke.mjs` (الخدمات الثلاث، replSet، عدم نشر MongoDB)؛ **لم يُشغَّل Docker** |
| Dockerfile للخادم (غير جذر، dist/server.js، خطوط) | 🟡 | `infrastructure/docker/backend.Dockerfile` | `smoke.mjs`؛ **لم تُبنَ الصورة** |
| Dockerfile للويب + Nginx | 🟡 | `infrastructure/docker/web.Dockerfile`, `infrastructure/nginx/default.conf` | `smoke.mjs`؛ **لم تُبنَ الصورة ولم تُشغَّل Nginx** |
| `.env.example` متوافق مع المخطط وموثّق | ✅ | `.env.example`, `documentation/07-deployment.md` | `smoke.mjs` (تطابق ≥25 مفتاحاً) + مراجعة |
| توليد الأسرار | ✅ (توليد) | `scripts/generate-secrets.mjs` | نُفّذ بدون `--write` exit 0؛ **`--write` لم يُنفَّذ لعدم وجود `.env`** |
| سكربتات النسخ الاحتياطي/الاستعادة | ⬜ (غير منفذة) | `infrastructure/backup/{backup,restore}-mongo.sh`, `scripts/backup-mongo.ps1` | **لم تُنفَّذ** (تتطلب Docker وبيانات فعلية) |
| خط CI | 🟡 | `.github/workflows/ci.yml` | لم يُشغَّل على GitHub؛ نفس الأوامر نُفذت محلياً ونجحت |
| توثيق عربي شامل | ✅ | `documentation/01..10` + `README.md` + هذا الملف | مراجعة |

---

## 3. غير متحقق (يجب إكماله قبل اعتبار النظام «إنتاجياً»)

1. **Docker:** لم يُثبَّت Docker في بيئة الإعداد، لذا لم تُبنَ الصور ولم يُشغَّل `docker compose up` ولا فحوصات الصحة داخل الحاويات. ملفات النشر جاهزة للمراجعة فقط.
2. **حزم تثبيت Electron:** لم يُشغَّل `electron-builder` (NSIS/Portable). المتحقق هو `electron-vite build` فقط. كما أن `better-sqlite3-multiple-ciphers` يحتاج `npm run rebuild -w @erp/pos-desktop` قبل تشغيل Electron.
3. **ClamAV:** لا خادم ClamAV في البيئة؛ فحص الفيروسات الحقيقي غير مختبر.
4. **الطباعة الحرارية والإيصالات والباركود:** لم تُختبر على أجهزة حقيقية.
5. **الواجهات:** لا اختبارات متصفح/E2E أو مكونات لواجهة الويب أو نقطة البيع؛ المتحقق هو فحص الأنواع والبناء.
6. **تعدد الأجهزة الحقيقي:** اختبارات المزامنة تحاكي الخادم/الأجهزة؛ لم تُشغَّل عدة أجهزة Electron فعلية متزامنة ضد خادم واحد عبر أيام.
7. **سكربتات النسخ الاحتياطي والاستعادة** (MongoDB/Shell/PowerShell): لم تُنفَّذ.
8. **إقلاع الخادم الإنتاجي:** لم يُشغَّل الخادم المبني مع MongoDB حقيقي في هذه الجلسة؛ فحوصات `env.ts` الصارمة رُوجعت بالكود.
9. **CI على GitHub:** لم يُشغَّل فعلياً.
10. **مراجعة أمنية خارجية/اختبار اختراق:** لم يُجرَ.

---

## 4. ثغرات وقيود معروفة في المنتج نفسه

- **تحصيل مديونية العملاء:** لا توجد نقطة نهاية مخصصة تحصّل من العميل وتخفض `balanceMinor`؛ المتاح حالياً سند قبض يدوي (يقيّد النقدية/العملاء في الأستاذ دون تحديث رصيد العميل).
- **سداد الموردين:** لا يمنع النظام سداداً يتجاوز المستحق (الفائض يبقى رصيداً مقدماً للمورد).
- **المصادقة متعددة العوامل:** منفّذة في الخادم (تسجيل/تفعيل/تعطيل + تحقق عند الدخول مشفّر AES-256-GCM)، والويب يدعم خطوة إدخال الرمز عند الدخول وعرض حالة التفعيل، لكن **لا توجد واجهة ويب لإعداد/تفعيل TOTP** ولا اختبار آلي مخصص للتدفق.
- **الموزّعات المجدولة:** لا اختبارات آلية لتوقيت القاهرة وقيود الأقفال.
- **`REDIS_URL`:** موجود في المخطط لكنه غير مستخدم (الطابور والأقفال في MongoDB).
- **الملفات غير مشفّرة على القرص:** GridFS ومجلد النسخ الاحتياطي للملفات يعتمدان على حماية القرص/الصلاحيات.
- **تغيير مفتاح Ed25519:** يبطل تحقق الأجهزة القديمة من المنح الجديدة.
- **بيانات تجريبية `SEED_DEMO=true`:** مرفوضة في الإنتاج (فحص في `env.ts`).
- **مستودع Git:** المجلد ليس مستودع Git (لا commits)؛ ملفات السجلات القديمة `npm-install.log` و`npm-install-2.log` ما زالت في الجذر ويمكن حذفها.

---

## 5. الخطوات التالية الموصى بها (بالأولوية)

1. تثبيت Docker وبناء/تشغيل `infrastructure/docker/docker-compose.yml` والتحقق من `/health/ready`، ثم تنفيذ سكربتات النسخ والاستعادة.
2. تشغيل `npm run rebuild -w @erp/pos-desktop` ثم `npm run dev:pos` واختبار التسجيل والدخول والبيع والطباعة فعلياً، ثم بناء حزم Electron وتجربتها على جهاز Windows نظيف.
3. إضافة نقطة نهاية لتحصيل مديونية العملاء تحدّث `Customer.balanceMinor` وتُرحّل قيد قبض.
4. إضافة اختبارات تكامل للمشتريات (استلام/فاتورة/سداد)، وتسوية المخزون، والجرد، والرواتب، وتدفق TOTP.
5. إضافة اختبارات E2E/مكونات مختارة للوحة ويب وشاشة البيع في POS.
6. اختبار ClamAV حقيقي في بيئة اختبار، والتحقق من رفض الملفات المصابة.
7. تشغيل CI على GitHub، ثم اختبار سيناريو عدة أجهزة حقيقية مع انقطاع شبكة وقطع اتصال.
