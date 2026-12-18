# سياسة تخصيص المخزون للأجهزة غير المتصلة

## 1. المبدأ

المخزون المركزي هو المرجع الوحيد للكميات. جهاز نقطة البيع **لا يبيع من مخزون الفرع العام**، بل من مخصصات (Allocations) موقّعة صادرة لهذا الجهاز تحديداً. هذا يمنع البيع المزدوج عند انقطاع الاتصال: كل قطعة مباعة دون اتصال تكون قد خُصّصت مسبقاً لهذا الجهاز، ولا يمكن لجهاز آخر بيعها.

القواعد الحاكمة:

1. **فرع واحد = مخزن واحد:** كل فرع يملك مخزناً واحداً (`warehouseName` في نموذج الفرع)، وأرصدة المخزون مفتاحية بـ `(branchId, variantId)`.
2. **التخصيص لكل جهاز على حدة**، وليس لكل فرع أو لكل وردية.
3. **العمل دون اتصال غير محدود زمنياً:** لا تنتهي صلاحية المخصصات بمجرد مرور الوقت، والقيد الوحيد هو الكمية المتبقية فيها.
4. **لا تُسحب المخصصات تلقائياً** من جهاز بسبب طول غيابه عن الاتصال. فحص الأجهزة غير المتصلة (`devices-offline-check`) يسجّل تنبيهاً تشغيلياً فقط.
5. **المنح المعلّقة غير قابلة للاستخدام** حتى تُوقّع وتُتحقق محلياً ويُقرّها الجهاز للخادم.
6. **الكميات أعداد صحيحة** في كل المراحل، وكل حركة مخزون أو منحة تُسجَّل بمفتاح عدم تكرار (Idempotency Key).

## 2. معادلة المتاح

دالة المجال النقية في `packages/domain/src/index.ts`:

```text
availableQty = physicalQty − allocatedQty − holdQty − otherReservedQty
```

| الحد | المعنى |
| --- | --- |
| `physicalQty` | الكمية الفعلية في مخزن الفرع |
| `allocatedQty` | مجموع المتبقي في مخصصات الأجهزة غير المستهلك |
| `holdQty` | كميات محجوزة الجودة/الفحص (غير قابلة للبيع) |
| `otherReservedQty` | حجوزات أخرى (تحويلات معلقة، أوامر، إلخ) |

لا يُصدر الخادم منحة تتجاوز `availableQty`. عند الإنشاء تُحدَّث `allocatedQty` ذرّياً، وعند الاستهلاك تُخصم الكمية من `physicalQty` و`allocatedQty` معاً. هذا يجعل مجموع (المباع + المخصص + المحجوز + المتاح) ثابتاً في أي لحظة.

> **ملاحظة:** التخصيص لا يغيّر `physicalQty`؛ البضاعة تبقى في مخزن الفرع حتى تُباع فعلياً. المتاح للبيع عبر أجهزة أخرى هو ما يتبقى بعد خصم المخصصات.

## 3. التوزيع المتساوي الحتمي

دالة `distributeEqually(totalQty, devices)` في `@erp/domain`:

```text
1. رشّح الأجهزة المؤهلة (active فقط).
2. رتّبها تصاعدياً بـ registrationSeq ثم deviceId (فاصل حتمي).
3. base = floor(totalQty / n)
4. remainder = totalQty mod n
5. أول remainder جهاز في الترتيب يأخذ base + 1، والباقي يأخذ base.
6. استبعد أي جهاز حصته صفر.
```

خصائص مهمة:

- **حتمية:** نفس المدخلات تعطي نفس التوزيع دائماً، بلا عشوائية.
- **الباقي للأسبق تسجيلاً:** لا يُوزَّع الباقي عشوائياً ولا يُهمل.
- **الحد الأدنى:** لا تُنشأ منحة بكمية صفر.

## 4. دورة حياة المنحة

```text
pending ──(إقرار الجهاز)──► acknowledged ──(استهلاك جزئي)──► active ──(استهلاك كامل)──► settled
   │                              │
   └────────────(إلغاء إداري)─────┴──────────────────────────────────────────────────► revoked
```

| الحالة | المعنى | قابلة للبيع محلياً؟ |
| --- | --- | --- |
| `pending` | أُنشئت على الخادم ولم يقرّها الجهاز بعد | **لا** |
| `acknowledged` | استلمها الجهاز، تحقّق من توقيعها، وأقرّها للخادم | نعم |
| `active` | استُهلك جزء منها | نعم (المتبقي فقط) |
| `settled` | استُهلكت بالكامل | لا (المتبقي صفر) |
| `revoked` | أُلغيت إدارياً (ملغاة أو مفقودة) | لا |

المتبقي في المنحة:

```text
remainingQty = grantedQty − consumedQty − revokedQty
```

### 4.1 التوقيع

كل منحة تُوقَّع على الخادم بمفتاح **Ed25519** غير متماثل (`signAllocationPayload` في `apps/backend/src/shared/crypto.ts`). الحمولة الموقّعة هي JSON قانوني (مفاتيح مرتبة) يتضمن:

`grantId`، `deviceId`، `branchId`، `variantId`، `qty`، `contractVersion`، `issuedAt`، `sequence`.

- إصدار العقد الحالي: `ALLOCATION_CONTRACT_VERSION = 1`.
- المفتاح العام يُعاد للجهاز عند التسجيل (`POST /api/sync/enroll`) ويُخزَّن في قاعدة الجهاز المشفرة.
- الجهاز يتحقق من التوقيع قبل الاستيراد (`verifyGrantSignature`)، والمنحة التي يفشل توقيعها تُسجَّل كغير موثوقة (`verified = 0`) ولا تُستخدم أبداً.
- في الإنتاج يجب تثبيت `ALLOCATION_PRIVATE_KEY` (Base64 لـ PKCS8 PEM) حتى لا يتغير المفتاح بين النسخ؛ الخادم يرفض الإقلاع في الإنتاج بدونه.

### 4.2 التسلسل لكل جهاز

لكل جهاز عدّاد منح مستقل (`nextCounter('allocation_seq:<deviceId>')`)، والمنحة تحمل `sequence` متزايداً. قيد فريد `(deviceId, sequence)` يمنع التكرار. هذا يسمح للجهاز باكتشاف أي منحة مفقودة أو معاد إرسالها.

## 5. إصدار المنح

### 5.1 يدوياً

`POST /api/allocations/grants` بصلاحية `allocation.issue`.

داخل معاملة MongoDB (`issueGrantWithinTransaction`):

1. الجهاز يجب أن يكون `active` أو `pending`، وإلا 409 `DEVICE_NOT_ACTIVE`.
2. تحديث ذري لرصيد المخزون بشرط `availableQty >= qty` (`$expr` على `physicalQty − allocatedQty − holdQty − otherReservedQty`).
3. إن لم يتحقق الشرط: 409 `INSUFFICIENT_STOCK` مع `{ requested, available }`.
4. زيادة `allocatedQty` بالمقدار المطلوب.
5. توليد `sequence`، توقيع الحمولة، إنشاء المنحة بحالة `pending` و`contractVersion: 1`.
6. تسجيل تدقيق `allocation.issue`.

### 5.2 جهاز جديد (التسجيل)

1. المدير ينشئ الجهاز: `POST /api/devices` → جهاز بحالة `pending`، رمز تسجيل بصيغة `XXXX-XXXX-XXXX` يُخزَّن **مُجزَّأً** (Hash) وينتهي بعد 24 ساعة.
2. الجهاز يستدعي `POST /api/sync/enroll` (بدون مصادقة مستخدم) بالرمز.
3. الخادم يتحقق من الرمز، يفعّل الجهاز، يرفع `tokenVersion`، يصدر رمز جهاز بالصيغة `dev_<deviceId>.<tokenVersion>.<secret>` (يُخزَّن هاشه فقط)، ويضع مهمة `allocation.new-device` في الطابور بمفتاح `allocation-new-device:<deviceId>`.
4. الاستجابة تتضمن `{ device, token, publicKey, contractVersion, schemaVersion, serverTime }`.
5. المعالج `distributeAllAvailableToNewDevice(deviceId)` ينشئ منحة مصدرها `enrollment` **لكل رصيد متاح > 0** في فرع الجهاز، بكامل الكمية المتاحة.

هذه هي السياسة المطلوبة: الجهاز الجديد يحصل على كل المخزون المتاح غير المخصص مسبقاً لأجهزة أخرى. لا يلمس ذلك مخصصات الأجهزة القائمة.

### 5.3 مخزون جديد (استلام أو تحويل)

عند استلام بضاعة (`goods_receipt`) أو إتمام تحويل بين الفروع، يُوضع في الطابور:

- `allocation.distribute-new-stock` بمفتاح `distribute:grn:<receiptNo>` أو `distribute:transfer:<transferNo>`.
- الحمولة: `{ branchId, lines: [{ variantId, qty? }], sourceType, sourceId }`.

المعالج `distributeNewStock`:

1. يقرأ الأجهزة **النشطة فقط** في الفرع مرتبة بـ `registrationSeq` ثم `code`.
2. ينتظر رصيد المخزون (لضمان رؤية حركة الاستلام).
3. لكل سطر: كمية التوزيع = `min(qty المطلوبة, المتاح)` إن حُددت، وإلا كل المتاح.
4. يوزّع بالتساوي حتمياً على الأجهزة المؤهلة، ويصدر منحة لكل جهاز بحصة > 0.
5. المصدر `new_stock` للاستلام و`transfer` للتحويل.
6. كل سطر في معاملة مستقلة، والنتيجة `{ issued, variants }`.

> **لا يوجد توزيع تلقائي للمرتجعات على جميع الأجهزة.** المرتجع المعتمد يعيد البضاعة للمخزون المركزي (حركة `return_restock`)، ويُصدر منحة بديلة للجهاز صاحب المرتجع إن كان البيع من نقطة بيع.

## 6. الإقرار والاستخدام محلياً

### 6.1 سحب اللقطات والإقرار

1. الجهاز يستدعي `GET /api/sync/grants` ويستلم `pendingGrants` و`activeGrants` (مع التعارضات المفتوحة).
2. يستورد اللقطة في SQLite داخل معاملة، ويتحقق من توقيع كل منحة بالمفتاح العام المخزَّن.
3. المنح السليمة تبقى بحالة `pending` محلياً، وغير السليمة `verified = 0`.
4. يجمع معرّفات المنح المعلّقة **الموثوقة** فقط ويرسلها إلى `POST /api/sync/allocation-ack`.
5. الخادم يحوّل `pending → acknowledged` ويسجّل `acknowledgedAt`، ويعيد `{ acknowledged, alreadyAcknowledged, notFound }`.
6. الجهاز يحدّث الحالة محلياً إلى `acknowledged` (أو `active` إن كانت المنحة نشطة على الخادم) ويسجّل `last_ack_at`.

إذا فشل الإقرار (شبكة أو خادم)، تبقى المنحة `pending` محلياً وغير قابلة للبيع، وتُعاد المحاولة في المزامنة التالية.

### 6.2 الاستخدام في البيع

في نقطة البيع (`checkout`):

- تُجمع المنح المتاحة للصنف بشرط `verified = 1` و`local_status IN ('acknowledged','active')`، مرتبة بـ `issuedAt` ثم `sequence`.
- المتاح فعلياً = `server_remaining_qty − الكميات الموجودة في فواتير محلية لم تُزامَن بعد` (يمنع بيع نفس الكمية مرتين قبل المزامنة).
- تُخصَّص الكميات على المنح بالترتيب (FIFO)، ويُسجَّل `grant_id` في كل سطر بيع.
- البيع والخصم المحلي وتسجيل حدث `sale.created` في صندوق الصادر يحدثون في **معاملة SQLite واحدة**.

على الخادم عند معالجة `sale.created` (`consumeAllocationWithinTransaction`):

1. المنحة موجودة، وإلا `ALLOCATION_NOT_FOUND`.
2. الجهاز مطابق، وإلا `ALLOCATION_DEVICE_MISMATCH`.
3. الصنف مطابق.
4. الحالة ليست `pending`، وإلا `ALLOCATION_NOT_ACKNOWLEDGED`.
5. الحالة `acknowledged` أو `active`، وإلا `INSUFFICIENT_ALLOCATION`.
6. زيادة `consumedQty` ذرّياً، والحالة تصبح `settled` عند وصول المتبقي إلى صفر وإلا `active`.
7. خصم `physicalQty` و`allocatedQty` من الرصيد، وإذا لم يتطابقا: `INVENTORY_INCONSISTENT`.
8. استخدام `avgCostMinor` لتكلفة البيع في القيد المحاسبي.

### 6.3 المبيعات دون اتصال

- لا يلزم اتصال بالخادم لإتمام البيع؛ يكفي وجود منح موثوقة ومُقرّة في قاعدة الجهاز.
- يمكن البيع حتى استهلاك كامل المخصصات، وبعدها يظهر خطأ `INSUFFICIENT_ALLOCATION` بالكمية المتاحة.
- عند عودة الاتصال يدفع الجهاز الأحداث بالترتيب؛ الخادم يخصم المخصصات ويحدّث الأرصدة والقيد المحاسبي.

## 7. الإلغاء والسحب الإداري

`POST /api/allocations/grants/:id/revoke` بصلاحية `allocation.revoke`:

| الحقل | القاعدة |
| --- | --- |
| `reason` | نص من 5 إلى 300 حرف |
| `revokeType` | `cancelled` (افتراضي) أو `lost` |
| `confirmLoss` | يجب أن يكون `true` مع `lost`، وإلا 400 `CONFIRM_LOSS_REQUIRED` |

يرفض الخادم المنح `revoked` أو `settled` (`ALLOCATION_NOT_ACTIVE`) والمنح التي لا متبقي فيها (`ALLOCATION_EMPTY`). يُلغى **المتبقي فقط**، ولا تُمس الكميات المستهلكة سابقاً.

### 7.1 إلغاء عادي (`cancelled`)

- يُخصم المتبقي من `allocatedQty` فقط؛ البضاعة تبقى فعلياً في المخزن وتعود متاحة مركزياً.
- حركة مخزون `allocation_revoke` بـ `qtyDelta = 0` ومفتاح `allocation-revoke:<grantId>` (توثيق بلا تغيير كمية).
- لا قيد محاسبي (لا تغيير في قيمة المخزون).

### 7.2 فقد (`lost`)

- يُخصم المتبقي من `physicalQty` و`allocatedQty` معاً.
- حركة `allocation_lost` بـ `qtyDelta = −remaining` ومفتاح `allocation-lost:<grantId>`.
- قيد محاسبي: مدين `inventoryAdjustment` (5100) / دائن `inventory` (1200) بقيمة `remaining × avgCostMinor`، مصدر `allocation_loss`، مفتاح `allocation-loss-journal:<grantId>`.
- يتطلب تأكيداً صريحاً لأن العملية تعترف بخسارة مخزون.

في الحالتين تُحدَّث المنحة: `status = revoked`، `revokedQty += remaining`، `revokedAt`، `revokedBy`، `revokeReason`، `revokeType`. لا يمكن إعادة تفعيل منحة ملغاة؛ الحل هو إصدار منحة جديدة.

## 8. المرتجعات والجودة

1. إنشاء المرتجع (`POST /api/sales/returns`) يسجّل الاسترداد (نقدي/بنكي/آجل) ويُرحّل قيد الاسترداد، لكن **البضاعة لا تصبح قابلة للبيع فوراً**.
2. قرار الفحص (`POST /api/sales/returns/:id/decide`):
   - **قبول:** حركة إرجاع للمخزون (`return_restock`)، وتحديث تكلفة/كمية الرصيد، وإن كان المرتجع من جهاز نقطة بيع تُصدر منحة بديلة مصدرها `return_restock`؛ ويُرحّل قيد إعادة المخزون (مدين المخزون / دائن تكلفة المبيعات).
   - **رفض:** يُعكس قيد الاسترداد بقيد عكسي، وتُعكس نقاط الولاء، ولا تدخل البضاعة للمخزون القابل للبيع.
3. لا تُوزَّع المرتجعات تلقائياً على بقية الأجهزة؛ تبقى في المتاح المركزي إلى أن يُستلم مخزون جديد أو تُصدر منح يدوية/تحويل.

## 9. المزامنة والتسلسل والتعارضات

- لكل جهاز تسلسل أحداث صارم يبدأ من `expectedSeq` الذي يحدده الخادم.
- الدفعات تُرسل بحد أقصى 50 حدثاً، ويجب أن تكون متصلة: `seq = lastSeq + 1`.
- `opId` مكرر → إقرار `duplicate` دون إعادة تنفيذ (سجل `SyncEventLog` فريد على `(deviceId, opId)` و`(deviceId, seq)`).
- فجوة تسلسل → تعارض `SYNC_SEQUENCE_GAP` **دون** تقديم تسلسل الجهاز ودون تنفيذ الحدث. الجهاز يوقف الدفع ويضع `sync_blocked_reason` حتى يحل المدير التعارض.
- خطأ عمل (مثل `INSUFFICIENT_ALLOCATION` أو تجاوز حد ائتماني) → إقرار `conflict`، حفظ `SyncConflict` بحالة `open`، وتقديم تسلسل الجهاز (تجاوز الحدث).
- خطأ خادم 5xx → إقرار `failed` وإيقاف الدفعة؛ يعيد الجهاز المحاولة بنفس المعرّف والتسلسل.
- انحراف وقت الجهاز أكثر من 5 دقائق → يُضبط وقت الحدث (`timestampAdjusted`) دون رفضه.
- حل التعارض من الإدارة: `POST /api/sync/conflicts/:id/resolve` بـ `retry` أو `cancel`. إعادة المحاولة غير مسموحة لفجوات التسلسل (`CONFLICT_NOT_RETRYABLE` 409)، والتعارض المحلول مسبقاً يعيد `CONFLICT_ALREADY_RESOLVED` 409.

التفاصيل الكاملة لصندوق الصادر ومحرك المزامنة في [05-pos-desktop.md](05-pos-desktop.md).

## 10. واجهات البرمجة

### 10.1 إدارة المخصصات — `/api/allocations`

| الطريقة | المسار | الصلاحية | الوظيفة |
| --- | --- | --- | --- |
| GET | `/grants` | `allocation.read` | قائمة المنح (تصفح، فلاتر: deviceId، variantId، status، sourceType، نطاق الفرع) |
| GET | `/summary` | `allocation.read` | ملخص المخصصات |
| POST | `/grants` | `allocation.issue` | إصدار منحة يدوية |
| POST | `/grants/:id/revoke` | `allocation.revoke` | إلغاء/فقد المتبقي من منحة |

### 10.2 الأجهزة والمزامنة

| الطريقة | المسار | المصادقة | الوظيفة |
| --- | --- | --- | --- |
| POST | `/api/devices` | مستخدم `devices.write` | إنشاء جهاز بحالة pending ورمز تسجيل |
| POST | `/api/devices/:id/enrollment-code` | `devices.write` | إصدار رمز تسجيل جديد |
| POST | `/api/devices/:id/revoke` | `devices.revoke` | إلغاء تفويض الجهاز |
| POST | `/api/devices/:id/suspend` | `devices.write` | إيقاف مؤقت |
| POST | `/api/sync/enroll` | رمز التسجيل | تفعيل الجهاز وإصدار رمز الجهاز والمفتاح العام |
| GET | `/api/sync/grants` | رمز الجهاز | لقطة المنح المعلقة والنشطة |
| POST | `/api/sync/allocation-ack` | رمز الجهاز | إقرار المنح المعلقة |
| GET | `/api/sync/state` | رمز الجهاز | `expectedSeq` وعدد المنح المعلقة وإصدار الكتالوج |
| POST | `/api/sync/events` | رمز الجهاز | دفعة أحداث بتسلسل صارم |

## 11. الأخطاء الشائعة

| الكود | HTTP | المعنى |
| --- | --- | --- |
| `DEVICE_NOT_ACTIVE` | 409 | الجهاز ليس نشطاً/معلقاً عند إصدار منحة |
| `INSUFFICIENT_STOCK` | 409 | المتاح في المخزن أقل من الكمية المطلوبة (يتضمن `requested` و`available`) |
| `ALLOCATION_NOT_FOUND` | 409 | المنحة غير موجودة أو لا تخص الصنف |
| `ALLOCATION_DEVICE_MISMATCH` | 409 | المنحة تخص جهازاً آخر |
| `ALLOCATION_NOT_ACKNOWLEDGED` | 409 | المنحة ما زالت pending ولم يقرّها الجهاز |
| `INSUFFICIENT_ALLOCATION` | 409 | المتبقي في المنحة لا يكفي |
| `ALLOCATION_NOT_ACTIVE` | 409 | محاولة إلغاء منحة ملغاة أو مسوّاة |
| `ALLOCATION_EMPTY` | 409 | لا متبقي في المنحة لإلغائه |
| `CONFIRM_LOSS_REQUIRED` | 400 | إلغاء نوع lost دون `confirmLoss: true` |
| `SYNC_SEQUENCE_GAP` | — (تعارض) | فجوة تسلسل توقف الدفع حتى الحل الإداري |
| `CONFLICT_NOT_RETRYABLE` | 409 | لا يمكن retry لتعارض فجوة التسلسل |

## 12. الاختبارات المرتبطة

| الملف | ما يغطيه |
| --- | --- |
| `packages/domain/test/domain.test.ts` | التوزيع المتساوي، الباقي الحتمي، معادلة المتاح |
| `packages/synchronization/test/sync.test.ts` | الحمولة القانونية للتوقيع، كشف فجوات التسلسل، تأخير إعادة المحاولة |
| `apps/backend/test/allocation.test.ts` | الإصدار، التوزيع على الأجهزة، الإقرار، الاستهلاك، الإلغاء، الفقد والقيد المحاسبي |
| `apps/backend/test/sync.test.ts` | دفعات المزامنة، التكرار، الفجوات، حل التعارضات، تسجيل الجهاز |
| `apps/pos-desktop/test/checkout.test.ts` | البيع المحلي، استهلاك المنح، منع المنح المعلقة، الائتمان، الخصم |
| `apps/pos-desktop/test/sync-outbox.test.ts` | صندوق الصادر، تطبيق الإقرارات، الفجوات والتعارضات، سحب المنح والإقرار |

لم يُختبر بعد: تشغيل عدة أجهزة حقيقية متزامنة ضد خادم واحد، وسلوك الشبكة المتقطع على مدى أيام. راجع [08-testing.md](08-testing.md) للحالة الفعلية.
