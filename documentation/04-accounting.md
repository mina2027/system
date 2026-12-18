# المحاسبة والقيد المزدوج

## 1. المبادئ

1. **كل عملية مالية تُرحَّل بقيد مزدوج متوازن** داخل نفس معاملة قاعدة البيانات الخاصة بالعملية التجارية.
2. **المبالغ أعداد صحيحة** بالوحدة الصغرى (`*Minor`)، ولا تُستخدم الكسور العشرية في أي حساب.
3. **القيد المُرحّل غير قابل للتعديل.** التصحيح يكون بقيد عكسي (Reversal) أو قيد تسوية جديد.
4. **الترحيل قابل للتكرار بأمان (Idempotent):** لكل قيد مفتاح عدم تكرار فريد، وإعادة الترحيل بنفس المفتاح تعيد القيد الأصلي ولا تنشئ قيداً ثانياً.
5. **كل قيد مرتبط بفترة مالية مفتوحة**؛ لا ترحيل في فترة مغلقة أو غير موجودة.

## 2. نموذج البيانات

| المجموعة | الغرض |
| --- | --- |
| `accounts` | دليل الحسابات (كود، اسم، نوع، طبيعة، حساب أب، `isSystem`، `isActive`، `isPostable`) |
| `journal_entries` | رؤوس القيود (رقم، تاريخ، بيان، فرع، حالة posted/reversed، مصدر، مفتاح تكرار، منشئ) |
| `journal_lines` | سطور القيد (حساب، مدين، دائن، بيان) |
| `account_balances` | أرصدة مجمّعة لكل `(accountId, periodId)` تُحدَّث بنفس المعاملة |
| `fiscal_years` / `accounting_periods` | السنوات المالية وفتراتها الشهرية |
| `vouchers` | سندات القبض والصرف والمصروف اليدوية |

القيود لا تُحذف. القيد العكسي يشير إلى الأصل، ويُعلَّم الأصل `status = reversed` مع `reversedBy`.

## 3. الترحيل (`postJournal`)

### 3.1 التحقق

`validateJournalLines` تفرض:

- سطران على الأقل.
- كل سطر يحتوي **إما** مديناً موجباً **أو** دائناً موجباً، وليس الاثنين، وبقيمة عدد صحيح.
- مجموع المدين = مجموع الدائن، والمجموع غير صفري.

أي إخلال يعيد **422 `JOURNAL_UNBALANCED`** مع `{ errors, totalDebit, totalCredit }`.

### 3.2 خطوات الترحيل

1. إن وُجد `idempotencyKey` سابق: إرجاع `{ entry, duplicate: true, periodId }` دون أي تغيير.
2. تحديد الفترة المفتوحة التي يقع فيها التاريخ (`startDate <= date <= endDate`):
   - لا فترة → 400 `NO_FISCAL_PERIOD`.
   - فترة مغلقة/مقفلة → 409 `ACCOUNTING_PERIOD_CLOSED`.
3. التحقق من وجود الحسابات، وأنها نشطة وقابلة للترحيل (`isPostable`)، وأن المبالغ أعداد صحيحة.
4. توليد رقم القيد عبر `nextDocumentNumber('journal', 'JE')`.
5. إنشاء القيد بحالة `posted`.
6. تحديث `AccountBalance` لكل حساب/فترة بـ `$inc` (مرتبة حسب `accountId` لمنع الجمود) داخل نفس جلسة المعاملة.

### 3.3 القيد العكسي (`reverseJournal`)

- يعكس المدين والدائن لكل سطر.
- `sourceType = reversal`، والمفتاح `reversal:<journalEntryId>`.
- يرفض العكس المزدوج: 409 `ALREADY_REVERSED`.
- يعلّم القيد الأصلي `status = reversed` و`reversedBy`.

## 4. الفترات المالية والإقفال

- إنشاء سنة مالية يولّد **12 فترة شهرية**.
- عند عدم وجود سنة مالية، ينشئ النظام تلقائياً سنة السنة الحالية (UTC) عند التهيئة أو أول قراءة (`ensureCurrentFiscalYear`).
- السنة الأطول من 400 يوم مرفوضة، وتداخل السنوات يعيد `FISCAL_YEAR_OVERLAP`.
- `POST /api/accounting/periods/:id/close`: فقط من `open` إلى `closed`، وإلا `PERIOD_NOT_OPEN`.
- `POST /api/accounting/periods/:id/reopen`: يرفض الفترة `locked` (`PERIOD_LOCKED`) و`open` (`PERIOD_OPEN`)، ويسمح بإعادة فتح `closed`.
- بعد الإقفال لا يُرحَّل أي قيد جديد في الفترة؛ التصحيح يتطلب إعادة فتحها أو قيداً في فترة لاحقة.

## 5. دليل الحسابات الافتراضي

`seedChartOfAccounts` ينشئ 22 حساباً نظامياً (`isSystem: true`) عند أول تشغيل:

| الكود | الحساب | النوع |
| --- | --- | --- |
| 1000 | النقدية بالصناديق | أصل |
| 1010 | النقدية بالبنوك | أصل |
| 1100 | العملاء (مدينون) | أصل |
| 1200 | المخزون | أصل |
| 1300 | مصروفات مدفوعة مقدماً | أصل |
| 1500 | الأصول الثابتة | أصل |
| 2000 | الموردون (دائنون) | التزام |
| 2100 | ضريبة القيمة المضافة المستحقة | التزام |
| 2200 | رواتب مستحقة | التزام |
| 3000 | رأس المال | حقوق ملكية |
| 3100 | الأرباح المحتجزة | حقوق ملكية |
| 4000 | إيرادات المبيعات | إيراد |
| 4100 | خصومات المبيعات | إيراد (مقابل) |
| 4200 | مردودات المبيعات | إيراد (مقابل) |
| 5000 | تكلفة المبيعات | مصروف |
| 5100 | تسوية المخزون | مصروف |
| 5200 | فروق النقدية (زيادة/عجز) | مصروف |
| 5300 | فروق أسعار الشراء | مصروف |
| 6000 | مصروف الرواتب | مصروف |
| 6100 | مصروف الإيجارات | مصروف |
| 6200 | مصروف المرافق | مصروف |
| 6300 | مصروفات أخرى | مصروف |

### 5.1 ربط الحسابات بالإعدادات

`DEFAULT_ACCOUNT_MAPPINGS` في `apps/backend/src/modules/organization/models.ts`، و`mappedAccount(settings, key)` يقرأ ربط الإعدادات أو يرجع للافتراضي:

| المفتاح | الكود |
| --- | --- |
| `cash` | 1000 |
| `bank` | 1010 |
| `accountsReceivable` | 1100 |
| `inventory` | 1200 |
| `accountsPayable` | 2000 |
| `vatPayable` | 2100 |
| `salesRevenue` | 4000 |
| `salesDiscounts` | 4100 |
| `salesReturns` | 4200 |
| `costOfGoodsSold` | 5000 |
| `inventoryAdjustment` | 5100 |
| `cashShortOver` | 5200 |
| `salariesExpense` | 6000 |
| `salariesPayable` | 2200 |
| `retainedEarnings` | 3100 |
| `purchaseVariance` | 5300 |

يمكن تعديل الربط من الإعدادات دون تغيير الكود، بشرط أن تكون الحسابات نشطة وقابلة للترحيل.

## 6. القيود التلقائية

كل القيود التالية تُرحَّل داخل نفس معاملة العملية، وبمفاتيح عدم تكرار تمنع الازدواج عند إعادة المحاولة أو المزامنة.

### 6.1 فاتورة بيع

المصدر `pos_sale` أو `sale`، المفتاح `invoice-journal:<invoiceNo>`:

| مدين | دائن |
| --- | --- |
| النقدية (`cashNetMinor`) | إيرادات المبيعات (`subtotal + discount`) |
| البنك (`card + bank_transfer + wallet`) | ضريبة القيمة المضافة المستحقة (`tax`) |
| العملاء (`receivableMinor`) | |
| خصومات المبيعات (`discountTotal`) | |

ثم قيد تكلفة المبيعات: **مدين 5000 تكلفة المبيعات / دائن 1200 المخزون** بقيمة `cogsTotal`.

- البيع الآجل يحدّث رصيد العميل مع فحص الحد الائتماني (`CREDIT_LIMIT_EXCEEDED` 409).
- نقاط الولاء تُضاف بمفتاح `loyalty:invoice:<invoiceNo>`.

### 6.2 إنشاء مرتجع بيع

المصدر `sales_return`، المفتاح `return-refund-journal:<returnNo>`:

| مدين | دائن |
| --- | --- |
| مردودات المبيعات 4200 (`subtotal`) | النقدية أو البنك أو العملاء حسب طريقة الاسترداد (`total`) |
| ضريبة القيمة المضافة 2100 (`tax`) | |

- الاسترداد النقدي من الصندوق، والبنكي من البنك، والآجل يُخصم من رصيد العميل.
- **لا يعيد المرتجع البضاعة للمخزون في هذه المرحلة**؛ البضاعة معلّقة للفحص.

### 6.3 اعتماد المرتجع وإعادة المخزون

المصدر `sales_return_restock`، المفتاح `return-restock-journal:<returnNo>`:

- **مدين 1200 المخزون / دائن 5000 تكلفة المبيعات** بقيمة `الكمية × التكلفة`.
- حركة مخزون `return_restock`، ومنحة بديلة للجهاز إن كان المرتجع من نقطة بيع.
- رفض المرتجع يعكس قيد الاسترداد (`reverseJournal`) ويعكس نقاط الولاء، ولا يدخل المخزون.

### 6.4 إلغاء فاتورة

- إعادة المخزون بحركة `invoice_void` (ومنحة بديلة للجهاز إن لزم).
- عكس قيد الفاتورة عبر `reverseJournal`.
- عكس مديونية العميل ونقاط الولاء.
- لا يُسمح بإلغاء فاتورة عليها مرتجعات (`INVOICE_HAS_RETURNS`) أو ملغاة مسبقاً (`INVOICE_ALREADY_VOID`).

### 6.5 استلام بضاعة (GRN)

المصدر `goods_receipt`، المفتاح `grn-journal:<receiptNo>`:

- **مدين 1200 المخزون / دائن 2000 الموردون** بقيمة `totalMinor`.
- زيادة رصيد المورد بـ `totalMinor`.
- إدراج مهمة `allocation.distribute-new-stock` بمفتاح `distribute:grn:<receiptNo>`.

### 6.6 فاتورة مورد

المصدر `supplier_invoice`، المفتاح `supplier-invoice-journal:<supplierId>:<invoiceNo>`:

| الحالة | القيد |
| --- | --- |
| بدون أمر شراء | مدين المخزون (`amount`) + مدين ضريبة القيمة المضافة (`tax`) / دائن الموردون (`total`) |
| مع أمر شراء | مدين ضريبة القيمة المضافة (`tax`) / دائن الموردون (`tax`) — لأن قيمة البضاعة سُجّلت عند الاستلام |

رصيد المورد يزيد بـ `total` بدون أمر شراء، وبـ `tax` فقط مع أمر شراء (لتجنب ازدواج قيمة البضاعة).

### 6.7 سداد مورد

المصدر `supplier_payment`، المفتاح `supplier-payment-journal:<paymentNo>`:

- **مدين 2000 الموردون / دائن النقدية أو البنك** بقيمة الدفعة.
- يُخصم من أقدم الفواتير المفتوحة أولاً (تخصيص FIFO).
- المبلغ غير المخصص لأي فاتورة يبقى دفعة مقدمة (رصيد المورد يصبح سالباً)، ولا يوجد حالياً منع لسداد يتجاوز المستحق.

### 6.8 تسوية مخزون

المصدر `inventory_adjustment`، المفتاح `adj-journal:<documentNo>`:

- زيادة كمية: **مدين المخزون / دائن 5100 تسوية المخزون**.
- نقص كمية: **مدين 5100 / دائن المخزون**.
- القيمة = `|الكمية| × avgCostMinor`.

### 6.9 جرد المخزون

المصدر `stock_count`، المفتاح `count-journal:<countNo>`:

- فرق القيمة بين الرصيد الدفتري والجرد الفعلي يُرحَّل مقابل 5100 (ربح أو خسارة جرد).

### 6.10 إغلاق وردية

المصدر `shift_close`، المفتاح `shift-close-journal:<shiftId>`، ويُرحَّل **فقط عند وجود فرق** بين النقدية المعدودة والمتوقعة:

| الحالة | القيد |
| --- | --- |
| زيادة | مدين النقدية / دائن 5200 فروق النقدية |
| عجز | مدين 5200 / دائن النقدية |

### 6.11 مسير رواتب

المصدر `payroll`، المفتاح `payroll-journal:<month>`:

- **مدين 6000 مصروف الرواتب / دائن 2200 رواتب مستحقة** بإجمالي الصافي.
- مسير واحد لكل شهر (`PAYROLL_ALREADY_RUN`).

### 6.12 فقد مخصصات

المصدر `allocation_loss`، المفتاح `allocation-loss-journal:<grantId>`:

- **مدين 5100 / دائن 1200 المخزون** بقيمة `المتبقي × avgCostMinor`.
- يُرحَّل فقط عند إلغاء منحة نوعها `lost` مع `confirmLoss: true` (انظر [03-offline-allocation.md](03-offline-allocation.md)).

### 6.13 السندات اليدوية

`POST /api/accounting/vouchers`:

| النوع | البادئة | القيد |
| --- | --- | --- |
| `receipt` (سند قبض) | RC | مدين حساب النقدية / دائن الحساب المقابل |
| `payment` (سند صرف) | PM | مدين الحساب المقابل / دائن حساب النقدية |
| `expense` (سند مصروف) | EX | مدين الحساب المقابل / دائن حساب النقدية |

- الحسابان يجب أن يختلفا (`SAME_ACCOUNT`).
- المفتاح `voucher:<voucherNo>`.

> **قيد معروف:** لا توجد حالياً نقطة نهاية مخصصة لتحصيل مديونية عميل تُحدّث رصيد العميل الفرعي تلقائياً. سند القبض اليدوي يقيّد النقدية مقابل حساب العملاء في دفتر الأستاذ، لكنه لا يخفّض حقل `balanceMinor` للعميل. أي تحصيلات عملاء يجب أن تُدار يدوياً حتى تُضاف هذه الوظيفة.

## 7. التقارير المالية

| التقرير | المسار | المنطق |
| --- | --- | --- |
| ميزان المراجعة | `GET /api/accounting/trial-balance?from&to&branchId` | أرصدة كل حساب من القيود في المدى + إجماليات + `balanced` |
| قائمة الدخل | `GET /api/accounting/income-statement?from&to&branchId` | الإيرادات = دائن − مدين، المصروفات = مدين − دائن، `grossProfit = totalRevenue − COGS(5000)`، `netIncome` |
| الميزانية العمومية | `GET /api/accounting/balance-sheet?asOf&branchId` | أرصدة تراكمية حتى التاريخ، `totalAssets`، `totalLiabilities`، `totalEquity` (يشمل `retainedEarningsCurrent = netIncome`)، `balanced` |
| التدفق النقدي | `GET /api/accounting/cash-flow?from&to` | حركة حسابي النقدية والبنك، رصيد افتتاحي قبل `from`، تدفقات/تدفقات خارجة لكل `sourceType`، `openingCashMinor`، `closingCashMinor`، `netChangeMinor`، `bySource` |
| دفتر الأستاذ | `GET /api/accounting/general-ledger?accountId&from&to` | رصيد افتتاحي، حركات جارية برصيد تراكمي، رصيد ختامي |

كل التقارير تقبل فلترة الفرع (`branchId`) عند الاقتضاء، وتُعيد أرقاماً صحيحة بالوحدة الصغرى. تصدير Excel/PDF متاح من وحدة التقارير (`/api/reports`) وليس من مسارات المحاسبة.

## 8. واجهات البرمجة والصلاحيات

| الطريقة | المسار | الصلاحية |
| --- | --- | --- |
| GET | `/api/accounting/accounts` | `accounting.read` أو `settings.read` |
| POST | `/api/accounting/accounts` | `accounting.manage` |
| PATCH | `/api/accounting/accounts/:id` | `accounting.manage` |
| GET | `/api/accounting/journal` | `accounting.read` |
| POST | `/api/accounting/journal` | `accounting.post` |
| POST | `/api/accounting/journal/:id/reverse` | `accounting.post` |
| GET | `/api/accounting/trial-balance` | `accounting.read` أو `reports.view` |
| GET | `/api/accounting/income-statement` | `accounting.read` أو `reports.view` |
| GET | `/api/accounting/balance-sheet` | `accounting.read` أو `reports.view` |
| GET | `/api/accounting/cash-flow` | `accounting.read` أو `reports.view` |
| GET | `/api/accounting/general-ledger` | `accounting.read` أو `reports.view` |
| GET | `/api/accounting/periods` | `accounting.read` أو `settings.read` |
| POST | `/api/accounting/periods/:id/close` | `accounting.close` |
| POST | `/api/accounting/periods/:id/reopen` | `accounting.close` |
| GET | `/api/accounting/vouchers` | `accounting.read` |
| POST | `/api/accounting/vouchers` | `accounting.post` |

قيود إضافية:

- لا يمكن تعطيل حساب عليه حركات (`ACCOUNT_IN_USE`).
- لا يمكن تغيير طبيعة حساب نظامي (`SYSTEM_ACCOUNT`).
- كل عمليات الإنشاء/التعديل/العكس/الإقفال تُسجَّل في سجل التدقيق.

## 9. الأخطاء الشائعة

| الكود | HTTP | المعنى |
| --- | --- | --- |
| `JOURNAL_UNBALANCED` | 422 | القيد غير متوازن أو سطر غير صالح |
| `NO_FISCAL_PERIOD` | 400 | لا فترة مالية تغطي تاريخ القيد |
| `ACCOUNTING_PERIOD_CLOSED` | 409 | الفترة مغلقة/مقفلة |
| `ALREADY_REVERSED` | 409 | القيد معكوس مسبقاً |
| `PERIOD_NOT_OPEN` | 409 | إقفال فترة غير مفتوحة |
| `PERIOD_LOCKED` | 409 | محاولة إعادة فتح فترة مقفلة |
| `PERIOD_OPEN` | 409 | إعادة فتح فترة مفتوحة أصلاً |
| `FISCAL_YEAR_OVERLAP` | 409 | تداخل سنة مالية |
| `ACCOUNT_IN_USE` | 409 | تعطيل حساب عليه حركات |
| `SYSTEM_ACCOUNT` | 409 | تعديل غير مسموح لحساب نظامي |
| `SAME_ACCOUNT` | 400 | حسابا السند متطابقان |

## 10. الاختبارات المرتبطة

`apps/backend/test/accounting.test.ts` يغطي: توازن القيود ورفض غير المتوازن، عدم تكرار الترحيل، تحديث الأرصدة، القيد العكسي، إقفال الفترات، السندات، التقارير المالية، والترحيل التلقائي لفاتورة بيع ومرتجع.

التفاصيل الكاملة وحالة التحقق في [08-testing.md](08-testing.md).
