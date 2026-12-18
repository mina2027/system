# منظومة إدارة التجزئة (Retail ERP) — ملابس متعددة الفروع مع نقاط بيع تعمل دون اتصال

نظام متكامل لإدارة شركة تجزئة ملابس متعددة الفروع: خادم مركزي (API + عمال خلفيون داخل العملية نفسها)، واجهة ويب عربية (RTL)، وتطبيق نقطة بيع مكتبي (Electron + React + SQLite مشفّرة) يعمل دون اتصال ويزامن الخادم عند عودة الاتصال.

- **اللغة:** كل واجهات المستخدم والرسائل والتقارير والفواتير والإيصالات بالعربية فقط.
- **المبالغ:** أعداد صحيحة بالوحدة الصغرى للعملة (قروش) في كل الطبقات: `*Minor`.
- **الضريبة:** نقاط أساس (`bp`)؛ 1400 = 14%، والأسعار شاملة الضريبة مع دالة تقسيم موحدة `splitInclusiveTax`.

---

## المكونات

| المسار | الوصف |
| --- | --- |
| `apps/backend` | خادم Node.js/Express/TypeScript مع MongoDB (Mongoose)، يضم المسارات البرمجية والعمال الخلفيين والموزّعات داخل نفس العملية |
| `apps/web` | تطبيق ويب React + TypeScript + Vite (RTL) لإدارة الفروع والمخزون والمبيعات والمشتريات والحسابات والموارد البشرية والملفات والتقارير |
| `apps/pos-desktop` | تطبيق نقطة البيع Electron + React + TypeScript مع قاعدة SQLite مشفّرة (SQLCipher) وصندوق صادر (Outbox) للمزامنة |
| `packages/shared-types` | أنواع مشتركة، الأدوار والصلاحيات |
| `packages/domain` | منطق المجال النقي: الضريبة الشاملة، قواعد المرتجعات، التحقق من المبالغ |
| `packages/validation` | مخططات Zod المشتركة |
| `packages/api-contracts` | عقود واجهة البرمجة |
| `packages/ui` | مكتبة مكونات واجهة عربية RTL (خط Cairo/Amiri) |
| `packages/localization` | تنسيق العملة والأرقام والتواريخ العربية |
| `packages/synchronization` | عقد المزامنة: أنواع الأحداث، التوقيع، أكواد التعارض ورسائلها |
| `infrastructure` | Dockerfiles، Docker Compose (بلا حاوية عامل منفصلة)، إعداد Nginx، سكربتات النسخ الاحتياطي والاستعادة |
| `scripts` | توليد الأسرار، نسخ MongoDB الاحتياطي على Windows |
| `documentation` | التوثيق العربي التفصيلي |
| `tests` | فحوصات الدخان الثابتة لبنية المشروع وعقوده (`tests/smoke.mjs`) |
| `assets/fonts` | خطوط التقارير (Cairo للويب، Amiri لملفات PDF) |

> **ملاحظة معمارية مهمة:** لا توجد حاوية `worker` ولا أمر تشغيل منفصل للعمال. `startBackground()` في `apps/backend/src/background/index.ts` يُستدعى داخل عملية الخادم في `src/server.ts` ويشغّل طابور المهام (Job Queue) والموزّعات (Schedulers) مع أقفال في قاعدة البيانات.

---

## المتطلبات

- **Node.js 22** (تم التطوير والاختبار على 22.17.0) و npm 10.
- **MongoDB 7** يعمل كمجموعة نسخ (Replica Set) بعقدة واحدة على الأقل — المعاملات متعددة المستندات تتطلب `replSet`. يمكن تشغيله محلياً أو عبر Docker Compose المرفق.
- **Docker + Docker Compose** (للنشر الإنتاجي أو لتشغيل MongoDB محلياً).
- نظام التشغيل: Windows / Linux / macOS للتطوير، وLinux للنشر.

---

## التشغيل السريع (بيئة تطوير)

### 1) تثبيت الاعتماديات

```bash
npm install
```

### 2) إعداد متغيرات البيئة

```bash
# Linux/macOS
cp .env.example .env
# Windows PowerShell
Copy-Item .env.example .env
```

- في بيئة التطوير يمكن ترك القيم الافتراضية.
- **في الإنتاج** ولّد أسراراً حقيقية:
  ```bash
  node scripts/generate-secrets.mjs --write
  ```
  يُنشئ هذا الأمر: `JWT_ACCESS_SECRET`، `JWT_REFRESH_SECRET`، `ALLOCATION_SIGNING_SECRET`، `ALLOCATION_PRIVATE_KEY` (مفتاح Ed25519 لتوقيع مخصصات الأجهزة)، `ENCRYPTION_MASTER_KEY` (32 بايت Base64)، وكلمة مرور المدير. الخادم يرفض الإقلاع في الإنتاج إذا بقيت أي قيمة افتراضية أو إذا غاب `ALLOCATION_PRIVATE_KEY`.

### 3) تشغيل MongoDB كمجموعة نسخ

**الخيار أ — Docker Compose الكامل (خادم + ويب + قاعدة بيانات):**

```bash
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml up -d --build
# الواجهة: http://localhost:8080
```

**الخيار ب — MongoDB فقط للتطوير المحلي:**

```bash
docker run -d --name erp-mongo -p 27017:27017 -v erp-mongo-dev:/data/db mongo:7.0 --replSet rs0 --bind_ip_all
docker exec erp-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]})"
```

تأكد أن `MONGODB_URI` و `FILE_MONGODB_URI` في `.env` يتضمنان `?replicaSet=rs0` كما في `.env.example`.

### 4) التشغيل

```bash
npm run dev          # الخادم (tsx watch على 4000) + واجهة الويب (Vite على 5173)
npm run seed         # (اختياري) تهيئة الأدوار والحسابات والفرع الرئيسي
npm run dev:pos      # تطبيق نقطة البيع (Electron)
```

لتجهيز مثبت Windows وإظهاره في صفحة تنزيل تطبيق نقطة البيع داخل ERP، راجع [`documentation/11-pos-installer.md`](documentation/11-pos-installer.md).

- واجهة الويب للتطوير: `http://localhost:5173` (توكّل `/api` و `/health` إلى `http://localhost:4000`).
- توثيق الـ API التفاعلي (Swagger UI): `http://localhost:4000/api/docs` وملف OpenAPI على `/api/docs.json`.
- فحوصات الصحة: `/health/live` و `/health/ready`.

> **قبل تشغيل نقطة البيع لأول مرة** يجب إعادة بناء الوحدة الأصلية `better-sqlite3-multiple-ciphers` ليتوافق مع ABI الخاص بـ Electron:
> `npm run rebuild -w @erp/pos-desktop`
> هذا الأمر يجعل الوحدة مبنية لـ Electron ولا تصلح بعدها لاختبارات Node (`npm run test:pos`)؛ لإعادة البناء لـ Node استخدم `npm rebuild better-sqlite3-multiple-ciphers`.

### 5) الحساب الأولي

عند أول تشغيل يُنشئ الخادم (Seed تلقائي):

- الأدوار الستة: `admin`، `manager`، `accountant`، `cashier`، `warehouse`، `auditor` (مفاتيح `ROLE_CODES` في `@erp/shared-types`).
- شجرة الحسابات المحاسبية.
- الفرع الرئيسي `MAIN` ومخزنه.
- المدير: `ADMIN_USERNAME` / `ADMIN_PASSWORD` (الافتراضي للتطوير `admin` / `ChangeMe123!`).
- بيانات تجريبية اختيارية فقط عند `SEED_DEMO=true` (يُرفض تركها مفعّلة في الإنتاج — لا تُستخدم في الإنتاج).

سياسة كلمات المرور: 10–128 حرفاً، حرف لاتيني واحد على الأقل، ورقم واحد على الأقل. رمز دخول الكاشير في نقطة البيع (PIN): 4–6 أرقام.

---

## أوامر الجذر

| الأمر | الوظيفة |
| --- | --- |
| `npm run dev` | تشغيل الخادم وواجهة الويب معاً للتطوير |
| `npm run dev:backend` / `npm run dev:web` / `npm run dev:pos` | تشغيل مكون واحد |
| `npm run build` | بناء الخادم (`tsup`) ثم الويب (`vite build`) ثم نقطة البيع (`electron-vite build`) |
| `npm run typecheck` | فحص الأنواع في جميع مساحات العمل |
| `npm test` | اختبارات `@erp/domain` ثم `@erp/synchronization` ثم اختبارات الخادم (MongoDB في الذاكرة كمجموعة نسخ) |
| `npm run test:pos` | اختبارات نقطة البيع (SQLite مشفّرة) |
| `npm run seed` | تهيئة قاعدة البيانات (أدوار، شجرة حسابات، فرع رئيسي، مدير) |
| `npm run start:backend` | تشغيل الخادم المبني (`apps/backend/dist/server.js`) |

فحوصات إضافية:

```bash
node tests/smoke.mjs --built   # بعد npm run build
node scripts/generate-secrets.mjs
```

---

## الاختبارات — الوضع الفعلي

| الحزمة | الملفات | الاختبارات | ما تغطيه |
| --- | --- | --- | --- |
| `@erp/domain` | 1 | 16 | الضريبة الشاملة والتقريب، قواعد المرتجعات، التحقق من المبالغ |
| `@erp/synchronization` | 1 | 5 | التوقيع القانوني للمنح، تسلسل الأحداث وكشف الفجوات، تأخير إعادة المحاولة |
| `@erp/backend` | 6 | 38 | المخصصات (التوزيع المتساوي، الردود، الإقرار، التوقيع)، المبيعات والمرتجعات والإلغاء والمدفوعات، المزامنة (التسلسل، الفجوات، التكرار، حل التعارضات)، المحاسبة (القيد المزدوج، الإقفال، التقارير)، الملفات (GridFS، الرفع المجزأ، الفحص، الحجر، الحذف الناعم)، الأمان (JWT، تدوير التحديث، CSRF، القفل بعد المحاولات، RBAC) |
| `@erp/pos-desktop` | 4 | 26 | البيع المحلي واستهلاك المخصصات والائتمان والخصومات، الورديات والنقدية، المرتجعات، صندوق الصادر وتطبيق استجابات المزامنة، محرك المزامنة عبر HTTP، النسخ الاحتياطي المشفر واستعادته، تسجيل الجهاز |

الإجمالي المُنفَّذ فعلياً: **12 ملف اختبار / 85 اختباراً ناجحاً** (16 + 5 + 38 + 26)، إضافة إلى **44/44** فحص دخان ساكن و**49/49** مع التحقق من مخرجات البناء.

راجع [`documentation/08-testing.md`](documentation/08-testing.md) و [`IMPLEMENTATION_STATUS.md`](IMPLEMENTATION_STATUS.md) لمعرفة ما تم التحقق منه فعلياً وما لم يُتحقق منه (مثل بناء حزم التثبيت لـ Electron أو تشغيل Docker Compose على بيئة فيها Docker).

---

## التوثيق

- [`documentation/README.md`](documentation/README.md) — فهرس التوثيق.
- [`documentation/01-architecture.md`](documentation/01-architecture.md) — المعمارية العامة.
- [`documentation/02-backend-api.md`](documentation/02-backend-api.md) — الخادم والمصادقة والوحدات.
- [`documentation/03-offline-allocation.md`](documentation/03-offline-allocation.md) — سياسة المخصصات غير المتصلة.
- [`documentation/04-accounting.md`](documentation/04-accounting.md) — المحاسبة والقيد المزدوج.
- [`documentation/05-pos-desktop.md`](documentation/05-pos-desktop.md) — تطبيق نقطة البيع والمزامنة.
- [`documentation/06-files-storage.md`](documentation/06-files-storage.md) — الملفات والنسخ الاحتياطي.
- [`documentation/07-deployment.md`](documentation/07-deployment.md) — النشر والنسخ الاحتياطي والاستعادة.
- [`documentation/08-testing.md`](documentation/08-testing.md) — الاختبارات.
- [`documentation/09-security.md`](documentation/09-security.md) — الأمان.
- [`documentation/10-operations-runbook.md`](documentation/10-operations-runbook.md) — دليل التشغيل اليومي.
- [`IMPLEMENTATION_STATUS.md`](IMPLEMENTATION_STATUS.md) — قائمة الحالة الصادقة.

---

## الترخيص والاستخدام

مشروع داخلي خاص (`private: true`) لشركة التجزئة. راجع `documentation/09-security.md` قبل الإنتاج، خصوصاً قائمة التحقق النهائية وتدوير الأسرار.
