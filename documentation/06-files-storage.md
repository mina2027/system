# تخزين الملفات في GridFS

## 1. نظرة عامة

الملفات (صور منتجات، مستندات، مرفقات) تُخزَّن في قاعدة MongoDB **مستقلة** اسمها `erp_file_storage`، منفصلة عن قاعدة العمل `retail_erp`. هذا يعزل البيانات كبيرة الحجم عن المعاملات التشغيلية، ويسمح بنسخ احتياطي واستعادة مستقلين.

- **المكتبة:** MongoDB GridFS عبر Mongoose.
- **قاعدة الملفات:** `erp_file_storage` (أو ما يحدده `FILE_MONGODB_URI`؛ إن لم يُحدد يُشتق من `MONGODB_URI` مع استبدال اسم القاعدة).
- **الدلاء (Buckets):**
  - `erp_files`: الملفات النهائية والصور المصغرة.
  - `erp_upload_chunks`: الأجزاء المؤقتة أثناء الرفع.
- **المجموعات:** `file_metadata`، `file_versions`، `file_relations`، `file_access_logs`، `file_upload_sessions`، `file_processing_jobs`، `file_deletion_jobs`، `file_backup_records`.

> إذا كان اسم قاعدة الملفات مختلفاً عن `erp_file_storage` يسجّل الخادم تحذيراً واضحاً عند الاتصال.

## 2. دورة حياة الملف

```text
initUpload ──► in_progress ──(كل الأجزاء)──► assembling ──► quarantined
                                                               │
                                              file.finalize job │ (ClamAV + Sharp)
                                                               ▼
                                                     scanning ──► active
                                                         │
                                                         └──► infected (ممنوع التنزيل)

active ──(حذف ناعم)──► deleted ──(بعد 7 أيام)──► purged
   ▲                        │
   └────(استعادة)───────────┘
```

## 3. الرفع المجزأ القابل للاستئناف

### 3.1 بدء الرفع

`POST /api/files/uploads/init` بصلاحية `files.write`:

الحقول الأساسية: `filename`، `mimeType`، `sizeBytes`، `category`، واختيارياً `ownerType`، `ownerId`، `branchId`، `sha256`، `description`، `versionOf`، `changeNote`، `chunkSize`.

الخطوات:

1. رفض الملفات الأكبر من `UPLOAD_MAX_BYTES` (الافتراضي 100 ميجابايت) بكود `FILE_TOO_LARGE`.
2. تنقية اسم الملف (`sanitizeFilename`): إزالة المسارات وأحرف التحكم والأحرف غير المسموحة، بحد أقصى 200 حرف.
3. رفض الامتدادات والأنواع الخطرة (`BLOCKED_EXTENSIONS` و`BLOCKED_MIMES`): exe، bat، cmd، ps1، js، jar، sh، dll، msi، php، وغيرها → `FILE_TYPE_NOT_ALLOWED`.
4. عند `versionOf`: التأكد من وجود الملف الأصلي وغير محذوف.
5. إنشاء جلسة `uploadId = up_<random>` بحالة `in_progress`، ومدة صلاحية 24 ساعة، و`chunkSize` افتراضي 4 ميجابايت (`UPLOAD_CHUNK_BYTES`)، وحساب `totalChunks`.
6. تسجيل `upload_init` في سجل الوصول.

الاستجابة تتضمن `uploadedChunks` و`missingChunks` لتمكين الاستئناف.

### 3.2 رفع الأجزاء

`PUT /api/files/uploads/:uploadId/chunks/:index`:

- الجسم خام (`express.raw`) بحد أقصى `UPLOAD_CHUNK_BYTES + 64KB`.
- التحقق من ملكية الجلسة (`UPLOAD_FORBIDDEN`)، وأنها `in_progress`، وغير منتهية الصلاحية (`UPLOAD_SESSION_EXPIRED` 410).
- التحقق من رقم الجزء (`INVALID_CHUNK_INDEX`) وحجمه المتوقع بالضبط (`INVALID_CHUNK_SIZE`).
- يُخزَّن الجزء في `erp_upload_chunks` باسم `<uploadId>:<index padded>`؛ إعادة رفع نفس الجزء تستبدله بأمان.
- تحديث `uploadedChunks` و`receivedBytes` واستجابة الحالة.

`GET /api/files/uploads/:uploadId` يعيد حالة الجلسة والأجزاء الناقصة. `POST /api/files/uploads/:uploadId/abort` يلغي الجلسة.

### 3.3 إكمال الرفع

`POST /api/files/uploads/:uploadId/complete`:

1. حجز الجلسة ذرّياً (`in_progress → assembling`) لمنع الإكمال المزدوج؛ إن فشل الحجز → `UPLOAD_SESSION_CLOSED`.
2. التحقق من وجود كل الأجزاء؛ وإلا إرجاع الجلسة إلى `in_progress` و409 `UPLOAD_INCOMPLETE` مع `missingChunks`.
3. فحص بصمة النوع الفعلي من أول جزء باستخدام `file-type`:
   - النوع الفعلي يجب أن يطابق المعلن (مع استثناءات Office/zip وaliasات معروفة).
   - صورة معلنة بمحتوى غير صورة → `INVALID_MIME_SIGNATURE`.
   - نوع فعلي محظور → `FILE_TYPE_NOT_ALLOWED`.
4. تجميع الأجزاء بالترتيب في `erp_files` باسم `<fileId>:v<version>` وحساب SHA-256 أثناء التجميع.
5. التحقق من الحجم الفعلي (`SIZE_MISMATCH`) والبصمة المتوقعة إن أُرسلت (`CHECKSUM_MISMATCH` 422).
6. حذف الأجزاء المؤقتة.
7. إنشاء/تحديث `file_metadata` بحالة `quarantined` و`scanStatus: pending`، وإنشاء `file_versions` (النسخة الحالية `isCurrent`).
8. إنشاء `file_processing_jobs` وإدراج مهمة `file.finalize` بمفتاح `file-finalize:<fileId>:<version>`.
9. تسجيل `upload_complete` أو `version_upload` في سجل الوصول.

### 3.4 الإصدارات

- `POST /api/files/:id/versions/init` يبدأ رفع نسخة جديدة لنفس `fileId` مع `versionOf`.
- عند الإكمال: تُعلَّم النسخ السابقة `isCurrent = false`، وتُضاف نسخة جديدة، ويُحدَّث الملف الرئيسي إلى النسخة الجديدة (مع إعادة ضبط حالة الفحص إلى `pending`).
- `GET /api/files/:id` يعرض كل الإصدارات والعلاقات.

## 4. الفحص والمعالجة (`file.finalize`)

المهمة تعمل داخل عملية الخادم، وقابلة لإعادة المحاولة، وتتعامل مع الحالة `active` كـ «منجز» (Idempotent).

### 4.1 فحص ClamAV

- إذا كان `CLAMAV_HOST` مضبوطاً: يُرسل الملف عبر بروتوكول INSTREAM إلى ClamAV (المنفذ `CLAMAV_PORT`، الافتراضي 3310) مع مهلة 120 ثانية.
- `FOUND` → `scanStatus: infected` وحالة الملف `infected`، ويُمنع التنزيل نهائياً.
- `OK` → `clean`.
- أي خطأ في الفحص → تُعاد المهمة للطابور وتعود حالة الملف إلى `quarantined` مع `scanStatus: error`.
- **بدون `CLAMAV_HOST`:** يُسجَّل `scanStatus: skipped` و`scanEngine: none` مع سبب واضح في السجل، ثم يُنشَّط الملف. هذا هو الوضع الافتراضي في بيئة التطوير.

> **غير متحقق:** لم يُجرَّب الفحص ضد خادم ClamAV حقيقي في هذه البيئة. الاختبارات تغطي مسار التخطي والحجر والتنشيط.

### 4.2 الصور المصغرة

- تُولَّد فقط للصور (وليس SVG).
- باستخدام Sharp: تدوير حسب EXIF، تصغير بلا تكبير، WebP بجودة 80، `limitInputPixels = 100M`.
- المقاسات: `small` 160px، `medium` 480px، `large` 960px.
- تُخزَّن في `erp_files` بأسماء `thumb-<size>-<fileId>` وتُسجَّل في `thumbnails` مع الأبعاد والحجم.
- فشل توليد مصغرة واحدة لا يفشل الملف؛ يُسجَّل تحذير.

### 4.3 التنشيط

- بعد نجاح الفحص (أو تخطيه) والمعالجة: `status = active`، `processedAt`، وتسجيل `activated`.
- الملف النشط فقط قابل للتنزيل أو العرض.

## 5. التنزيل والعرض

`GET /api/files/:id/download` و`GET /api/files/:id/thumbnail/:size`:

- يتطلبان صلاحية `files.read` ونطاق الفرع.
- الملف يجب أن يكون `active`؛ وإلا 403 `FILE_NOT_AVAILABLE` مع رسالة مناسبة (قيد الفحص، مصاب، غير متاح).
- يدعم `Range` للملفات الكاملة (206 + `Content-Range`)، ويُرفض النطاق غير الصالح بـ 416.
- ترويسات: `Content-Type`، `Content-Disposition` (inline/attachment مع اسم UTF-8)، `X-Content-Type-Options: nosniff`، `Cache-Control: private, max-age=300`.
- الصور المصغرة لا تدعم Range.
- كل تنزيل يُسجَّل في `file_access_logs` ويزيد `downloadCount`.

## 6. العلاقات والبيانات الوصفية

- `PATCH /api/files/:id`: تعديل الوصف، التصنيف، `ownerType`، `ownerId` (بصلاحية `files.write`).
- `POST /api/files/:id/relations`: ربط الملف بكيان (منتج، فاتورة، مورد...) بنوع علاقة؛ التكرار يعيد العلاقة القائمة.
- `DELETE /api/files/:id/relations/:relationId`: إزالة العلاقة.
- `GET /api/files`: تصفح مع بحث وفلترة (التصنيف، المالك، الفرع). المستخدم المقيّد بفروع يرى ملفات فروعه + الملفات العامة (بلا فرع).
- `GET /api/files/stats`: إحصاءات التخزين.

## 7. الحذف الناعم والاستعادة والتنظيف

### 7.1 الحذف الناعم

`DELETE /api/files/:id` بصلاحية `files.delete`:

- تعيين `status = deleted` مع `deletedAt` و`deletedBy` وسبب الحذف.
- إنشاء `file_deletion_jobs` بحالة `pending` و`scheduledAt = now + 7 أيام`.
- إدراج مهمة `file.purge` مع `runAt = scheduledAt` ومفتاح `file-purge:<fileId>:<jobId>`.
- الملف المحذوف لا يمكن تنزيله أو رفع نسخة جديدة له.

### 7.2 الاستعادة

`POST /api/files/:id/restore`:

- تعمل فقط على ملف `deleted` (`FILE_NOT_DELETED` غير ذلك).
- تعيد الحالة إلى `active` (أو `infected` إن كان مصاباً)، وتلغي مهام الحذف المعلقة.
- تسجّل `restore`.

### 7.3 التنظيف النهائي

`file.purge` (أو `POST /api/files/:id/purge-now` بصلاحية `files.delete`):

- يحذف كائنات GridFS للملف الحالي وكل إصداراته وصوره المصغرة.
- يعلّم `file_metadata` بحالة `purged` و`purgedAt`، ويفرّغ `thumbnails`.
- يحدّث مهمة الحذف إلى `completed`.
- تسجّل `purge` مع عدد الكائنات المحذوفة.

### 7.4 تنظيف جلسات الرفع

مهمة مجدولة كل 10 دقائق (`uploads-cleanup`، بقفل موزّع) تلغي جلسات الرفع المنتهية (`in_progress`/`assembling`/`failed` بعد 24 ساعة)، وتحذف أجزاءها المؤقتة.

## 8. النسخ الاحتياطي للملفات

### 8.1 النسخة اليدوية

`POST /api/files/backups` بصلاحية `files.write` → مهمة `file.backup`، أو تشغيل مباشر من الخدمة.

### 8.2 النسخة المجدولة

- الموزّع اليومي يفحص الساعة بتوقيت القاهرة، وعند بلوغ `BACKUP_CRON_HOUR` (افتراضي 2) يدرج مهمة `file.backup` بمفتاح `daily-file-backup:<dateKey>`.
- سياسة الاحتفاظ تعمل في الساعة التالية (`BACKUP_CRON_HOUR + 1`) وتحذف النسخ الأقدم من `BACKUP_RETENTION_DAYS` (افتراضي 30 يوماً).

### 8.3 مخرجات النسخة

تحت `BACKUP_DIR/files/<backupId>/`:

- ملف لكل ملف بحالة `active` أو `quarantined` أو `infected` باسم `<fileId>__v<version>.bin`.
- `manifest.json` يتضمن: `backupId`، `createdAt`، `note`، وقائمة الملفات (`fileId`، `filename`، `mimeType`، `sizeBytes`، `sha256`، `version`، `category`، `status`، `storedAs`).
- `manifestSha256` يُحفظ في سجل النسخة للتحقق من سلامة البيان.
- `file_backup_records`: `running` → `completed` أو `failed`، مع `fileCount`، `totalBytes`، `targetDir`، `manifestPath`، `error`.
- تزيد `backupCount` لكل ملف مشمول.

> النسخ تُكتب **غير مشفرة** على القرص. يجب حماية مجلد `BACKUP_DIR` بصلاحيات نظام الملفات وتشفير القرص. النسخة لا تشمل الملفات المحذوفة/المنظفة.

## 9. الصلاحيات والوصول

| الصلاحية | الاستخدام |
| --- | --- |
| `files.read` | القوائم، التفاصيل، التنزيل، الصور المصغرة، الإحصاءات، النسخ |
| `files.write` | بدء الرفع، الأجزاء، الإكمال، التعديل، العلاقات، الاستعادة، بدء نسخة |
| `files.delete` | الحذف الناعم، التنظيف الفوري |

- كل ملف مرتبط بفرع اختياري. المستخدم المقيّد بفروع لا يصل إلى ملفات فرع آخر (`BRANCH_FORBIDDEN`).
- جلسة الرفع مقيّدة بمنشئها (`UPLOAD_FORBIDDEN`).
- كل محاولة وصول (نجحت أو فشلت) تُسجَّل في `file_access_logs` مع المستخدم، IP، الإجراء، والسبب.

## 10. واجهات البرمجة

| الطريقة | المسار | الوظيفة |
| --- | --- | --- |
| POST | `/api/files/uploads/init` | بدء جلسة رفع |
| GET | `/api/files/uploads/:uploadId` | حالة الجلسة |
| PUT | `/api/files/uploads/:uploadId/chunks/:index` | رفع جزء |
| POST | `/api/files/uploads/:uploadId/complete` | تجميع وإكمال |
| POST | `/api/files/uploads/:uploadId/abort` | إلغاء الجلسة |
| GET | `/api/files` | قائمة الملفات |
| GET | `/api/files/stats` | إحصاءات |
| GET | `/api/files/:id` | تفاصيل + إصدارات + علاقات |
| GET | `/api/files/:id/download` | تنزيل/عرض (Range) |
| GET | `/api/files/:id/thumbnail/:size` | صورة مصغرة |
| PATCH | `/api/files/:id` | تعديل الوصف/التصنيف/المالك |
| POST | `/api/files/:id/versions/init` | بدء نسخة جديدة |
| POST | `/api/files/:id/relations` | إضافة علاقة |
| DELETE | `/api/files/:id/relations/:relationId` | حذف علاقة |
| POST | `/api/files/:id/restore` | استعادة محذوف |
| DELETE | `/api/files/:id` | حذف ناعم (7 أيام) |
| POST | `/api/files/:id/purge-now` | حذف نهائي فوري |
| GET | `/api/files/backups` | سجل النسخ |
| POST | `/api/files/backups` | بدء نسخة |

## 11. الأخطاء الشائعة

| الكود | HTTP | المعنى |
| --- | --- | --- |
| `FILE_TOO_LARGE` | 400 | يتجاوز الحد الأقصى |
| `FILE_TYPE_NOT_ALLOWED` | 400 | امتداد/نوع محظور |
| `INVALID_MIME_SIGNATURE` | 400 | المحتوى لا يطابق النوع المعلن |
| `UPLOAD_SESSION_NOT_FOUND` | 404 | جلسة رفع غير موجودة |
| `UPLOAD_FORBIDDEN` | 403 | الجلسة تخص مستخدماً آخر |
| `UPLOAD_SESSION_CLOSED` | 409 | الجلسة مكتملة/قيد التجميع |
| `UPLOAD_SESSION_EXPIRED` | 410 | انتهت صلاحية الجلسة |
| `UPLOAD_INCOMPLETE` | 409 | أجزاء ناقصة (يتضمن `missingChunks`) |
| `INVALID_CHUNK_INDEX` / `INVALID_CHUNK_SIZE` | 400 | جزء غير صالح |
| `SIZE_MISMATCH` | 400 | الحجم الفعلي مختلف |
| `CHECKSUM_MISMATCH` | 422 | SHA-256 غير مطابق |
| `FILE_NOT_AVAILABLE` | 403 | الملف ليس نشطاً (قيد الفحص/مصاب) |
| `FILE_ALREADY_DELETED` | 409 | حذف ملف محذوف مسبقاً |
| `FILE_NOT_DELETED` | 409 | استعادة ملف غير محذوف |
| `THUMBNAIL_NOT_FOUND` | 404 | لا توجد مصغرة بهذا المقاس |

## 12. الاختبارات والحالة

`apps/backend/test/files.test.ts` يغطي: بدء الرفع، رفع الأجزاء والاستئناف، رفض النوع/البصمة، تجميع الملف في GridFS، تخطي الفحص بدون ClamAV والتنشيط، الحجر الصحي، الحذف الناعم والاستعادة، تنزيل الملف، والنسخ الاحتياطي.

**غير متحقق آلياً أو يدوياً:**

- فحص ClamAV فعلي ضد خادم حقيقي.
- ملفات كبيرة جداً (قرب 100 ميجابايت) وأداء التجميع.
- استعادة نسخة ملفات على بيئة إنتاج فعلية.
- تخزين خارجي (S3/Blob) — غير منفّذ؛ التخزين GridFS فقط.
