# الخادم الخلفي وواجهة البرمجة

## 1. التشغيل

- مدخل الخادم: `apps/backend/src/server.ts` (التطوير: `npm run dev -w @erp/backend`، الإنتاج: `node apps/backend/dist/server.js`).
- عند الإقلاع: الاتصال بقاعدة العمل ثم قاعدة الملفات، ثم تهيئة أولية (`seedDatabase`: الأدوار، شجرة الحسابات، الفرع الرئيسي `MAIN`، حساب المدير إن لم يوجد)، ثم بدء الاستماع، ثم تشغيل النظام الخلفي (`startBackground`).
- فحوصات الصحة:
  - `GET /health/live` → `{ status: 'ok', time }`
  - `GET /health/ready` → 200 عند جاهزية قاعدتي MongoDB، وإلا 503 مع `{ status: 'not_ready', checks: { mongo, fileStorage } }`
- توثيق OpenAPI: `GET /api/docs.json` وواجهة Swagger UI على `/api/docs`.

## 2. صيغة الطلبات والاستجابات

- **النجاح:** `{ "data": ... }` (مع 201 للإنشاء).
- **الخطأ:**
  ```json
  {
    "error": {
      "code": "INSUFFICIENT_STOCK",
      "message": "رسالة عربية واضحة",
      "details": { "...": "..." },
      "correlationId": "uuid"
    }
  }
  ```
- كل طلب يحمل معرّف ارتباط (`x-correlation-id`) يُعاد في الترويسة وفي جسم الخطأ لتسهيل تتبع السجلات.
- أخطاء التحقق (Zod) تعيد 400 بالكود `VALIDATION_ERROR` مع تفاصيل الحقول.
- القيم المكررة في قاعدة البيانات تعيد 409 بالكود `DUPLICATE_KEY`، والمفاتيح الفريدة غير الصالحة 400 `INVALID_IDENTIFIER`.

## 3. المصادقة والجلسات

| الخطوة | التفاصيل |
| --- | --- |
| تسجيل الدخول | `POST /api/auth/login` بالبريد/اسم المستخدم وكلمة المرور → `{ user, accessToken, expiresIn, csrfToken }` مع كوكي `erp_rt` (`httpOnly`، المسار `/api/auth`) وكوكي `erp_csrf` (المسار `/`) |
| استخدام الـ API | ترويسة `Authorization: Bearer <accessToken>` |
| تجديد الجلسة | `POST /api/auth/refresh` يتطلب كوكي `erp_rt` + ترويسة `x-csrf-token` مطابقة لكوكي `erp_csrf`؛ يُدوَّر رمز التحديث ويُكشف إعادة استخدام رمز قديم (`SESSION_REVOKED`) |
| الخروج | `POST /api/auth/logout` يلغي الجلسة ويمسح الكوكيز |
| قفل الحساب | 5 محاولات فاشلة متتالية → قفل 15 دقيقة (`ACCOUNT_LOCKED` 423) |
| CSRF | حارس عام لكل `/api` للطلبات غير الآمنة: إذا وُجدت كوكي جلسة (`erp_rt` أو `erp_csrf`) وجب تطابق ترويسة `x-csrf-token` مع كوكي `erp_csrf` وإلا 403 `CSRF_FAILED`. الطلبات المحمولة بـ Bearer فقط (مثل نقطة البيع) لا تتأثر |
| سياسة كلمة المرور | 10–128 حرفاً، حرف لاتيني واحد على الأقل، ورقم واحد على الأقل؛ منع كلمة المرور الجديدة من مطابقة القديمة (`SAME_PASSWORD`) |
| حدود المعدل | تسجيل الدخول وتسجيل الأجهزة: 20 محاولة/15 دقيقة لكل IP (تُتجاهل المحاولات الناجحة)؛ حد عام 1200 طلب/دقيقة |

## 4. الأدوار والصلاحيات

الأدوار (في `@erp/shared-types` → `ROLE_CODES`): `admin`، `manager`، `accountant`، `cashier`، `warehouse`، `auditor`.

الصلاحيات (مفاتيح `PERMISSIONS`) تشمل:

- **النظام:** `dashboard.view`، `settings.read/write`، `users.read/write`، `roles.read/write`، `audit.read`، `sync.read/manage`
- **الفروع والأجهزة:** `branches.read/write`، `devices.read/write/revoke`
- **الكتالوج والتسعير:** `catalog.read/write`، `pricing.read/write/approve`
- **المخزون:** `inventory.read/adjust/transfer/count`
- **المخصصات:** `allocation.read/issue/revoke`
- **المبيعات:** `sales.read/create/void/return/return.approve`
- **المشتريات:** `procurement.read/write/approve/receive`، `suppliers.read/write`
- **العملاء:** `customers.read/write`، `customer-groups.*`
- **النقدية:** `cash.read/manage`
- **المحاسبة:** `accounting.read/post/close/manage`
- **الموارد البشرية:** `hr.read/write`، `payroll.run`
- **الملفات والتقارير:** `files.read/write/delete`، `reports.view/export`

كل مسار محمي بـ `requireAuth` + `requirePermission(...)`، والمستخدمون المقيّدون بفروع (`branchIds`) لا يرون أو يعدّلون إلا بيانات فروعهم (تُعيد محاولة الوصول لفرع آخر 403).

## 5. الوحدات والمسارات

| الوحدة | المسار الأساسي | ملاحظات |
| --- | --- | --- |
| المصادقة والمستخدمون والأدوار | `/api/auth`، `/api/users`، `/api/roles` | تسجيل دخول/خروج/تحديث/تغيير كلمة مرور، إدارة المستخدمين والأدوار المخصصة |
| الإعدادات والفروع والأجهزة | `/api/settings`، `/api/branches`، `/api/devices` | لكل فرع مخزن واحد (`warehouseName`)؛ تسجيل أجهزة نقطة البيع ورموز التسجيل وصلاحياتها |
| الكتالوج والتسعير | `/api/catalog`، `/api/pricing` | علامات تجارية، تصنيفات، منتجات، ألوان/مقاسات، باركود، قوائم أسعار، تغييرات الأسعار واعتمادها |
| المخزون | `/api/inventory` | أرصدة، حركات، تحويلات، جرد، تسويات، متوسط تكلفة مرجّح |
| المخصصات | `/api/allocations` | منح الأجهزة، الإقرار، السحب/الإلغاء، تقارير المخصصات |
| المبيعات والمرتجعات | `/api/sales` | فواتير (`POST /invoices` مع `Idempotency-Key`)، إلغاء، مرتجعات واعتماد الفحص |
| العملاء والمجموعات | `/api/customers`، `/api/customer-groups` | أرصدة، حدود ائتمانية، نقاط ولاء، سدادات |
| الموردون والمشتريات | `/api/suppliers`، `/api/procurement` | أوامر شراء، استلام، فواتير شراء ومردودات، مدفوعات |
| الورديات والنقدية | `/api/shifts` | فتح/إغلاق وردية، حركات نقدية، عدّ نقدي وفروقات، تقارير ورديات |
| المحاسبة | `/api/accounting` | دليل الحسابات، قيود اليومية (`/vouchers`)، الفترات والإقفال، التقارير المالية |
| الموارد البشرية | `/api/hr` | موظفون، حضور/انصراف، إجازات، رواتب ومسير رواتب |
| الملفات | `/api/files` | رفع مجزأ، تنزيل، نسخ (Versions)، حذف ناعم، نسخ احتياطي |
| المزامنة | `/api/sync` | تسجيل عام، مسارات جهاز نقطة البيع، مسارات الإدارة |
| التقارير ولوحة المعلومات | `/api/reports`، `/api/dashboard` | تقارير تشغيلية ومالية وتصدير Excel/PDF |
| التدقيق والمهام | `/api/audit`، `/api/jobs` | سجل تدقيق، مراقبة طابور المهام |

## 6. مسارات المزامنة بالتفصيل

| الطريقة | المسار | المصادقة | الوظيفة |
| --- | --- | --- | --- |
| POST | `/api/sync/enroll` | لا (رمز التسجيل) | تفعيل الجهاز، إصدار رمز الجهاز، إرجاع المفتاح العام وإصدارات العقد |
| GET | `/api/sync/bootstrap` | رمز الجهاز | لقطة أولية كاملة: الإعدادات، الكتالوج، العملاء، الكاشير + PIN المشفر، المخصصات |
| POST | `/api/sync/events` | رمز الجهاز | استقبال دفعة أحداث بتسلسل صارم وإرجاع إقرارات (`processed/duplicate/conflict/failed`) |
| GET | `/api/sync/state` | رمز الجهاز | الحالة الحالية: `expectedSeq`، عدد المخصصات المعلقة، إصدار الكتالوج، التعارضات المفتوحة |
| GET | `/api/sync/grants` | رمز الجهاز | لقطة المخصصات (المعلقة والنشطة) + التعارضات المفتوحة |
| POST | `/api/sync/allocation-ack` | رمز الجهاز | إقرار استلام منح (pending → acknowledged) لتصبح قابلة للاستخدام محلياً |
| GET | `/api/sync/conflicts` | مدير (`sync.read`) | قائمة تعارضات المزامنة |
| POST | `/api/sync/conflicts/:id/resolve` | مدير (`sync.manage`) | حل التعارض (`retry` أو `cancel`) مع ملاحظة |
| GET | `/api/sync/events` | مدير (`sync.read`) | سجل أحداث المزامنة |
| GET | `/api/sync/overview` | مدير (`sync.read`) | نظرة عامة على حالة الأجهزة والمزامنة |

### قواعد معالجة الدفعات

- إعادة إرسال `opId` موجود مسبقاً → إقرار `duplicate` دون إعادة التنفيذ.
- يجب أن يساوي `seq` المتوقع (`lastSeq + 1`)، وإلا يُسجَّل تعارض `SYNC_SEQUENCE_GAP` دون تقديم تسلسل الجهاز ودون تنفيذ الحدث.
- خطأ عمل (مثل `INSUFFICIENT_STOCK` أو تجاوز حد ائتماني) → إقرار `conflict` مع حفظ التعارض في `SyncConflict` وتقديم تسلسل الجهاز (لأن الخادم تجاوز الحدث).
- خطأ خادم (5xx) → إقرار `failed` وإيقاف الدفعة؛ يعيد الجهاز المحاولة لاحقاً بنفس المعرّف والتسلسل.
- انحراف الوقت عن وقت الخادم بأكثر من 5 دقائق → يُضبط وقت الحدث (`timestampAdjusted`) دون رفضه.
- حل التعارض: `retry` غير مسموح لتعارضات الفجوة (`CONFLICT_NOT_RETRYABLE` 409)، والتعارض المحلول مسبقاً يعيد `CONFLICT_ALREADY_RESOLVED` 409.

## 7. الأخطاء الشائعة

| الكود | HTTP | المعنى |
| --- | --- | --- |
| `UNAUTHENTICATED` | 401 | لا رمز وصول صالح |
| `FORBIDDEN` / `BRANCH_FORBIDDEN` | 403 | لا صلاحية أو خارج نطاق الفرع |
| `CSRF_FAILED` | 403 | ترويسة CSRF مفقودة أو غير مطابقة |
| `ACCOUNT_LOCKED` | 423 | قفل مؤقت بعد محاولات فاشلة |
| `VALIDATION_ERROR` | 400 | مدخلات غير صالحة |
| `INSUFFICIENT_STOCK` | 409 | المخزون المتاح لا يكفي |
| `DISCOUNT_LIMIT_EXCEEDED` | 403 | الخصم يتجاوز حد الكاشير |
| `PRICE_CHANGE_REQUIRES_APPROVAL` | 400 | سعر مختلف عن المعتمد دون اعتماد |
| `OVERPAYMENT_NOT_ALLOWED` | 400 | دفعة غير نقدية تتجاوز المتبقي |
| `CREDIT_LIMIT_EXCEEDED` | 409 | تجاوز الحد الائتماني للعميل |
| `INVOICE_VOID` / `INVOICE_HAS_RETURNS` / `INVOICE_ALREADY_VOID` | 409 | قيود على إلغاء الفواتير |
| `ENROLLMENT_CODE_INVALID` / `ENROLLMENT_CODE_EXPIRED` | 400/410 حسب الحالة | رمز تسجيل جهاز غير صالح أو منتهي |
| `DEVICE_SUSPENDED` / `DEVICE_REVOKED` | 403 | حالة الجهاز تمنع المزامنة |
| `RATE_LIMITED` | 429 | تجاوز حد الطلبات |
