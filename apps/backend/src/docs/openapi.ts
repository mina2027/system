/**
 * وصف OpenAPI مختصر لواجهة البرمجة. التفاصيل الكاملة للحقول موجودة في
 * حزم @erp/validation و @erp/shared-types وفي documentation/API.md
 */

interface EndpointDef {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  tag: string;
  summary: string;
  security?: 'bearer' | 'device' | 'none';
  body?: boolean;
}

const endpoints: EndpointDef[] = [
  // المصادقة والمستخدمون
  { method: 'post', path: '/auth/login', tag: 'المصادقة', summary: 'تسجيل الدخول', security: 'none', body: true },
  { method: 'post', path: '/auth/refresh', tag: 'المصادقة', summary: 'تجديد رمز الوصول (يتطلب رمز CSRF)', security: 'none' },
  { method: 'post', path: '/auth/logout', tag: 'المصادقة', summary: 'تسجيل الخروج', security: 'none' },
  { method: 'get', path: '/auth/me', tag: 'المصادقة', summary: 'بيانات المستخدم الحالي' },
  { method: 'post', path: '/auth/change-password', tag: 'المصادقة', summary: 'تغيير كلمة المرور', body: true },
  { method: 'post', path: '/auth/mfa/setup', tag: 'المصادقة', summary: 'بدء إعداد التحقق بخطوتين' },
  { method: 'post', path: '/auth/mfa/enable', tag: 'المصادقة', summary: 'تفعيل التحقق بخطوتين', body: true },
  { method: 'post', path: '/auth/mfa/disable', tag: 'المصادقة', summary: 'تعطيل التحقق بخطوتين', body: true },
  { method: 'get', path: '/auth/sessions', tag: 'المصادقة', summary: 'جلسات المستخدم' },
  { method: 'delete', path: '/auth/sessions/{id}', tag: 'المصادقة', summary: 'إلغاء جلسة' },
  { method: 'get', path: '/auth/login-history', tag: 'المصادقة', summary: 'سجل الدخول' },
  { method: 'get', path: '/users', tag: 'المستخدمون', summary: 'قائمة المستخدمين' },
  { method: 'post', path: '/users', tag: 'المستخدمون', summary: 'إنشاء مستخدم', body: true },
  { method: 'get', path: '/users/{id}', tag: 'المستخدمون', summary: 'تفاصيل مستخدم' },
  { method: 'patch', path: '/users/{id}', tag: 'المستخدمون', summary: 'تعديل مستخدم', body: true },
  { method: 'post', path: '/users/{id}/reset-password', tag: 'المستخدمون', summary: 'إعادة تعيين كلمة المرور', body: true },
  { method: 'get', path: '/roles', tag: 'الأدوار', summary: 'قائمة الأدوار' },
  { method: 'get', path: '/roles/permissions', tag: 'الأدوار', summary: 'قائمة الصلاحيات' },
  { method: 'post', path: '/roles', tag: 'الأدوار', summary: 'إنشاء دور', body: true },
  { method: 'patch', path: '/roles/{code}', tag: 'الأدوار', summary: 'تعديل دور', body: true },
  // الإعدادات والفروع
  { method: 'get', path: '/settings/company', tag: 'الإعدادات', summary: 'إعدادات الشركة' },
  { method: 'put', path: '/settings/company', tag: 'الإعدادات', summary: 'تحديث إعدادات الشركة', body: true },
  { method: 'get', path: '/settings/fiscal-years', tag: 'الإعدادات', summary: 'السنوات المالية' },
  { method: 'post', path: '/settings/fiscal-years', tag: 'الإعدادات', summary: 'إنشاء سنة مالية', body: true },
  { method: 'get', path: '/settings/periods', tag: 'الإعدادات', summary: 'الفترات المحاسبية' },
  { method: 'get', path: '/branches', tag: 'الفروع', summary: 'قائمة الفروع' },
  { method: 'post', path: '/branches', tag: 'الفروع', summary: 'إنشاء فرع مع مخزن', body: true },
  { method: 'get', path: '/branches/{id}', tag: 'الفروع', summary: 'تفاصيل فرع' },
  { method: 'patch', path: '/branches/{id}', tag: 'الفروع', summary: 'تعديل فرع', body: true },
  // الأجهزة والمزامنة
  { method: 'get', path: '/devices', tag: 'الأجهزة', summary: 'قائمة أجهزة نقطة البيع' },
  { method: 'post', path: '/devices', tag: 'الأجهزة', summary: 'تسجيل جهاز جديد (بانتظار التسجيل)', body: true },
  { method: 'post', path: '/devices/{id}/enrollment-code', tag: 'الأجهزة', summary: 'إصدار رمز تسجيل جديد' },
  { method: 'post', path: '/devices/{id}/revoke', tag: 'الأجهزة', summary: 'إلغاء تفويض الجهاز (لا يسحب المخصصات)', body: true },
  { method: 'post', path: '/devices/{id}/suspend', tag: 'الأجهزة', summary: 'إيقاف/استئناف الجهاز مؤقتاً' },
  { method: 'post', path: '/sync/enroll', tag: 'المزامنة', summary: 'تسجيل الجهاز باستخدام رمز التسجيل', security: 'none', body: true },
  { method: 'get', path: '/sync/bootstrap', tag: 'المزامنة', summary: 'البيانات الأولية للجهاز (كتالوج، مخصصات، إعدادات)', security: 'device' },
  { method: 'post', path: '/sync/events', tag: 'المزامنة', summary: 'إرسال دفعة أحداث المزامنة (idempotent بتسلسل صارم)', security: 'device', body: true },
  { method: 'get', path: '/sync/state', tag: 'المزامنة', summary: 'حالة المزامنة للجهاز', security: 'device' },
  { method: 'get', path: '/sync/grants', tag: 'المزامنة', summary: 'مخصصات الجهاز (المعلقة والنشطة)', security: 'device' },
  { method: 'post', path: '/sync/allocation-ack', tag: 'المزامنة', summary: 'إقرار الجهاز باستلام المخصصات بعد التحقق من التوقيع', security: 'device', body: true },
  { method: 'get', path: '/sync/conflicts', tag: 'المزامنة', summary: 'تعارضات المزامنة' },
  { method: 'post', path: '/sync/conflicts/{id}/resolve', tag: 'المزامنة', summary: 'حل تعارض مزامنة', body: true },
  { method: 'get', path: '/sync/events', tag: 'المزامنة', summary: 'سجل أحداث المزامنة' },
  { method: 'get', path: '/sync/overview', tag: 'المزامنة', summary: 'لوحة مراقبة المزامنة' },
  // الكتالوج والتسعير
  { method: 'get', path: '/catalog/products', tag: 'الكتالوج', summary: 'قائمة المنتجات' },
  { method: 'post', path: '/catalog/products', tag: 'الكتالوج', summary: 'إنشاء منتج مع متغيراته', body: true },
  { method: 'get', path: '/catalog/products/{id}', tag: 'الكتالوج', summary: 'تفاصيل منتج' },
  { method: 'patch', path: '/catalog/products/{id}', tag: 'الكتالوج', summary: 'تعديل منتج', body: true },
  { method: 'delete', path: '/catalog/products/{id}', tag: 'الكتالوج', summary: 'تعطيل منتج' },
  { method: 'post', path: '/catalog/products/{id}/variants', tag: 'الكتالوج', summary: 'إضافة متغير لمنتج', body: true },
  { method: 'patch', path: '/catalog/variants/{id}', tag: 'الكتالوج', summary: 'تعديل متغير', body: true },
  { method: 'get', path: '/catalog/categories', tag: 'الكتالوج', summary: 'التصنيفات' },
  { method: 'post', path: '/catalog/categories', tag: 'الكتالوج', summary: 'إنشاء تصنيف', body: true },
  { method: 'get', path: '/catalog/brands', tag: 'الكتالوج', summary: 'الماركات' },
  { method: 'post', path: '/catalog/brands', tag: 'الكتالوج', summary: 'إنشاء ماركة', body: true },
  { method: 'get', path: '/pricing/requests', tag: 'التسعير', summary: 'طلبات تغيير الأسعار' },
  { method: 'post', path: '/pricing/requests', tag: 'التسعير', summary: 'طلب تغيير سعر', body: true },
  { method: 'post', path: '/pricing/requests/{id}/approve', tag: 'التسعير', summary: 'اعتماد تغيير السعر', body: true },
  { method: 'get', path: '/pricing/history', tag: 'التسعير', summary: 'سجل تغييرات الأسعار' },
  // المخزون والمخصصات
  { method: 'get', path: '/inventory/balances', tag: 'المخزون', summary: 'أرصدة المخزون مع الكمية المتاحة' },
  { method: 'get', path: '/inventory/balances/summary', tag: 'المخزون', summary: 'ملخص المخزون لكل فرع' },
  { method: 'get', path: '/inventory/movements', tag: 'المخزون', summary: 'حركات المخزون' },
  { method: 'post', path: '/inventory/adjustments', tag: 'المخزون', summary: 'تسوية مخزون', body: true },
  { method: 'get', path: '/inventory/transfers', tag: 'المخزون', summary: 'التحويلات بين الفروع' },
  { method: 'post', path: '/inventory/transfers', tag: 'المخزون', summary: 'إنشاء تحويل مخزون', body: true },
  { method: 'post', path: '/inventory/transfers/{id}/receive', tag: 'المخزون', summary: 'استلام تحويل', body: true },
  { method: 'post', path: '/inventory/transfers/{id}/cancel', tag: 'المخزون', summary: 'إلغاء تحويل', body: true },
  { method: 'get', path: '/inventory/counts', tag: 'المخزون', summary: 'جرد المخزون' },
  { method: 'post', path: '/inventory/counts', tag: 'المخزون', summary: 'إنشاء جرد', body: true },
  { method: 'get', path: '/inventory/holds', tag: 'المخزون', summary: 'حجوزات الجودة' },
  { method: 'post', path: '/inventory/holds', tag: 'المخزون', summary: 'إنشاء حجز جودة', body: true },
  { method: 'post', path: '/inventory/holds/{id}/release', tag: 'المخزون', summary: 'الإفراج عن حجز جودة', body: true },
  { method: 'get', path: '/allocations', tag: 'المخصصات', summary: 'مخصصات أجهزة نقطة البيع' },
  { method: 'get', path: '/allocations/summary', tag: 'المخصصات', summary: 'ملخص المخصصات حسب الجهاز' },
  { method: 'post', path: '/allocations/issue', tag: 'المخصصات', summary: 'إصدار مخصص يدوي لجهاز', body: true },
  { method: 'post', path: '/allocations/distribute', tag: 'المخصصات', summary: 'توزيع متساوٍ لمخزون جديد على الأجهزة', body: true },
  { method: 'post', path: '/allocations/{id}/revoke', tag: 'المخصصات', summary: 'إلغاء/شطب مخصص (لا يتم تلقائياً أبداً)', body: true },
  // المبيعات والعملاء
  { method: 'get', path: '/sales/invoices', tag: 'المبيعات', summary: 'فواتير البيع' },
  { method: 'post', path: '/sales/invoices', tag: 'المبيعات', summary: 'إنشاء فاتورة بيع (قناة الكاشير)', body: true },
  { method: 'get', path: '/sales/invoices/{id}', tag: 'المبيعات', summary: 'تفاصيل فاتورة' },
  { method: 'post', path: '/sales/invoices/{id}/void', tag: 'المبيعات', summary: 'إلغاء فاتورة مع قيد عكسي', body: true },
  { method: 'get', path: '/sales/returns', tag: 'المرتجعات', summary: 'المرتجعات' },
  { method: 'post', path: '/sales/returns', tag: 'المرتجعات', summary: 'تسجيل مرتجع', body: true },
  { method: 'get', path: '/sales/returns/{id}', tag: 'المرتجعات', summary: 'تفاصيل مرتجع' },
  { method: 'post', path: '/sales/returns/{id}/decide', tag: 'المرتجعات', summary: 'قبول/رفض المرتجع (لا يعاد للمخزون إلا بعد الفحص والاعتماد)', body: true },
  { method: 'get', path: '/customers', tag: 'العملاء', summary: 'العملاء' },
  { method: 'post', path: '/customers', tag: 'العملاء', summary: 'إنشاء عميل', body: true },
  { method: 'get', path: '/customers/{id}', tag: 'العملاء', summary: 'تفاصيل عميل' },
  { method: 'patch', path: '/customers/{id}', tag: 'العملاء', summary: 'تعديل عميل', body: true },
  { method: 'post', path: '/customers/{id}/payments', tag: 'العملاء', summary: 'تحصيل دفعة من عميل', body: true },
  { method: 'post', path: '/customers/{id}/loyalty', tag: 'العملاء', summary: 'تعديل نقاط الولاء', body: true },
  { method: 'get', path: '/customer-groups', tag: 'العملاء', summary: 'مجموعات العملاء' },
  { method: 'post', path: '/customer-groups', tag: 'العملاء', summary: 'إنشاء مجموعة عملاء', body: true },
  // المشتريات والموردون
  { method: 'get', path: '/suppliers', tag: 'الموردون', summary: 'الموردون' },
  { method: 'post', path: '/suppliers', tag: 'الموردون', summary: 'إنشاء مورد', body: true },
  { method: 'get', path: '/suppliers/{id}', tag: 'الموردون', summary: 'تفاصيل مورد' },
  { method: 'patch', path: '/suppliers/{id}', tag: 'الموردون', summary: 'تعديل مورد', body: true },
  { method: 'get', path: '/procurement/purchase-orders', tag: 'المشتريات', summary: 'أوامر الشراء' },
  { method: 'post', path: '/procurement/purchase-orders', tag: 'المشتريات', summary: 'إنشاء أمر شراء', body: true },
  { method: 'get', path: '/procurement/purchase-orders/{id}', tag: 'المشتريات', summary: 'تفاصيل أمر شراء' },
  { method: 'post', path: '/procurement/purchase-orders/{id}/approve', tag: 'المشتريات', summary: 'اعتماد أمر الشراء (فصل صلاحيات)', body: true },
  { method: 'post', path: '/procurement/purchase-orders/{id}/cancel', tag: 'المشتريات', summary: 'إلغاء أمر شراء', body: true },
  { method: 'post', path: '/procurement/purchase-orders/{id}/receive', tag: 'المشتريات', summary: 'استلام بضاعة (يُنشئ إذن استلام ويوزع المخزون)', body: true },
  { method: 'get', path: '/procurement/goods-receipts', tag: 'المشتريات', summary: 'إذون الاستلام' },
  { method: 'get', path: '/procurement/supplier-invoices', tag: 'المشتريات', summary: 'فواتير الموردين' },
  { method: 'post', path: '/procurement/supplier-invoices', tag: 'المشتريات', summary: 'تسجيل فاتورة مورد', body: true },
  { method: 'get', path: '/procurement/supplier-payments', tag: 'المشتريات', summary: 'مدفوعات الموردين' },
  { method: 'post', path: '/procurement/supplier-payments', tag: 'المشتريات', summary: 'سداد دفعة لمورد', body: true },
  // الخزينة والورديات
  { method: 'get', path: '/shifts', tag: 'الورديات', summary: 'الورديات' },
  { method: 'post', path: '/shifts', tag: 'الورديات', summary: 'فتح وردية', body: true },
  { method: 'get', path: '/shifts/{id}', tag: 'الورديات', summary: 'تفاصيل وردية وحركاتها' },
  { method: 'post', path: '/shifts/{id}/movements', tag: 'الورديات', summary: 'حركة نقدية (إيداع/سحب)', body: true },
  { method: 'post', path: '/shifts/{id}/close', tag: 'الورديات', summary: 'إغلاق الوردية وترحيل الفرق', body: true },
  { method: 'post', path: '/shifts/{id}/approve', tag: 'الورديات', summary: 'اعتماد الوردية', body: true },
  // المحاسبة
  { method: 'get', path: '/accounting/accounts', tag: 'المحاسبة', summary: 'دليل الحسابات' },
  { method: 'post', path: '/accounting/accounts', tag: 'المحاسبة', summary: 'إضافة حساب', body: true },
  { method: 'patch', path: '/accounting/accounts/{id}', tag: 'المحاسبة', summary: 'تعديل حساب', body: true },
  { method: 'get', path: '/accounting/journal', tag: 'المحاسبة', summary: 'قيود اليومية' },
  { method: 'post', path: '/accounting/journal', tag: 'المحاسبة', summary: 'إنشاء قيد يدوي متوازن', body: true },
  { method: 'post', path: '/accounting/journal/{id}/reverse', tag: 'المحاسبة', summary: 'عكس قيد مرحّل', body: true },
  { method: 'get', path: '/accounting/trial-balance', tag: 'المحاسبة', summary: 'ميزان المراجعة' },
  { method: 'get', path: '/accounting/income-statement', tag: 'المحاسبة', summary: 'قائمة الدخل' },
  { method: 'get', path: '/accounting/balance-sheet', tag: 'المحاسبة', summary: 'الميزانية العمومية' },
  { method: 'get', path: '/accounting/cash-flow', tag: 'المحاسبة', summary: 'التدفقات النقدية' },
  { method: 'get', path: '/accounting/ledger/{accountId}', tag: 'المحاسبة', summary: 'دفتر الأستاذ العام' },
  { method: 'get', path: '/accounting/periods', tag: 'المحاسبة', summary: 'الفترات المالية' },
  { method: 'post', path: '/accounting/periods/{id}/close', tag: 'المحاسبة', summary: 'إغلاق فترة', body: true },
  { method: 'post', path: '/accounting/periods/{id}/reopen', tag: 'المحاسبة', summary: 'إعادة فتح فترة', body: true },
  { method: 'get', path: '/accounting/vouchers', tag: 'المحاسبة', summary: 'سندات القبض والصرف' },
  { method: 'post', path: '/accounting/vouchers', tag: 'المحاسبة', summary: 'إنشاء سند', body: true },
  // الموارد البشرية
  { method: 'get', path: '/hr/departments', tag: 'الموارد البشرية', summary: 'الأقسام' },
  { method: 'post', path: '/hr/departments', tag: 'الموارد البشرية', summary: 'إنشاء قسم', body: true },
  { method: 'get', path: '/hr/employees', tag: 'الموارد البشرية', summary: 'الموظفون' },
  { method: 'post', path: '/hr/employees', tag: 'الموارد البشرية', summary: 'إنشاء موظف', body: true },
  { method: 'patch', path: '/hr/employees/{id}', tag: 'الموارد البشرية', summary: 'تعديل موظف', body: true },
  { method: 'get', path: '/hr/attendance', tag: 'الموارد البشرية', summary: 'الحضور والانصراف' },
  { method: 'post', path: '/hr/attendance', tag: 'الموارد البشرية', summary: 'تسجيل حضور', body: true },
  { method: 'get', path: '/hr/leaves', tag: 'الموارد البشرية', summary: 'الإجازات' },
  { method: 'post', path: '/hr/leaves', tag: 'الموارد البشرية', summary: 'طلب إجازة', body: true },
  { method: 'post', path: '/hr/leaves/{id}/decide', tag: 'الموارد البشرية', summary: 'اعتماد/رفض إجازة', body: true },
  { method: 'get', path: '/hr/payroll', tag: 'الموارد البشرية', summary: 'مسيرات الرواتب' },
  { method: 'post', path: '/hr/payroll', tag: 'الموارد البشرية', summary: 'تشغيل مسير رواتب وترحيله', body: true },
  // الملفات
  { method: 'post', path: '/files/uploads/init', tag: 'الملفات', summary: 'بدء رفع مجزأ قابل للاستئناف', body: true },
  { method: 'get', path: '/files/uploads/{uploadId}', tag: 'الملفات', summary: 'حالة جلسة الرفع' },
  { method: 'put', path: '/files/uploads/{uploadId}/chunks/{index}', tag: 'الملفات', summary: 'رفع جزء (body ثنائي خام)' },
  { method: 'post', path: '/files/uploads/{uploadId}/complete', tag: 'الملفات', summary: 'تجميع الأجزاء والتحقق من SHA-256 والبصمة' },
  { method: 'post', path: '/files/uploads/{uploadId}/abort', tag: 'الملفات', summary: 'إلغاء جلسة الرفع' },
  { method: 'get', path: '/files', tag: 'الملفات', summary: 'قائمة الملفات' },
  { method: 'get', path: '/files/{id}', tag: 'الملفات', summary: 'تفاصيل ملف وإصداراته وعلاقاته' },
  { method: 'get', path: '/files/{id}/download', tag: 'الملفات', summary: 'تنزيل الملف (يدعم Range و thumb)' },
  { method: 'get', path: '/files/{id}/thumbnail/{size}', tag: 'الملفات', summary: 'صورة مصغرة (small|medium|large)' },
  { method: 'patch', path: '/files/{id}', tag: 'الملفات', summary: 'تحديث بيانات الملف', body: true },
  { method: 'post', path: '/files/{id}/versions/init', tag: 'الملفات', summary: 'بدء رفع إصدار جديد', body: true },
  { method: 'post', path: '/files/{id}/relations', tag: 'الملفات', summary: 'ربط الملف بكيان', body: true },
  { method: 'delete', path: '/files/{id}/relations/{relationId}', tag: 'الملفات', summary: 'فك ارتباط' },
  { method: 'delete', path: '/files/{id}', tag: 'الملفات', summary: 'حذف ناعم مع مهمة تنظيف مؤجلة' },
  { method: 'post', path: '/files/{id}/restore', tag: 'الملفات', summary: 'استعادة ملف محذوف' },
  { method: 'post', path: '/files/{id}/purge-now', tag: 'الملفات', summary: 'حذف نهائي فوري' },
  { method: 'get', path: '/files/backups', tag: 'الملفات', summary: 'سجل النسخ الاحتياطي للملفات' },
  { method: 'post', path: '/files/backups', tag: 'الملفات', summary: 'تشغيل نسخة احتياطية', body: true },
  { method: 'get', path: '/files/stats', tag: 'الملفات', summary: 'إحصاءات المخزن' },
  // التقارير ولوحة المعلومات
  { method: 'get', path: '/dashboard/summary', tag: 'لوحة المعلومات', summary: 'ملخص لوحة المعلومات' },
  { method: 'get', path: '/reports/sales', tag: 'التقارير', summary: 'تقرير المبيعات (json|xlsx|pdf)' },
  { method: 'get', path: '/reports/top-products', tag: 'التقارير', summary: 'الأصناف الأكثر مبيعاً' },
  { method: 'get', path: '/reports/inventory', tag: 'التقارير', summary: 'تقييم المخزون' },
  { method: 'get', path: '/reports/customers', tag: 'التقارير', summary: 'مديونيات العملاء' },
  { method: 'get', path: '/reports/suppliers', tag: 'التقارير', summary: 'مستحقات الموردين' },
  { method: 'get', path: '/reports/vat', tag: 'التقارير', summary: 'الإقرار الضريبي' },
  { method: 'get', path: '/reports/shifts', tag: 'التقارير', summary: 'تقرير الورديات' },
  // النظام
  { method: 'get', path: '/audit', tag: 'النظام', summary: 'سجل التدقيق' },
  { method: 'get', path: '/jobs/stats', tag: 'النظام', summary: 'إحصاءات المهام الخلفية' },
  { method: 'get', path: '/jobs', tag: 'النظام', summary: 'قائمة المهام الخلفية' },
  { method: 'post', path: '/jobs/{id}/retry', tag: 'النظام', summary: 'إعادة محاولة مهمة فاشلة', body: true },
  { method: 'get', path: '/jobs/storage', tag: 'النظام', summary: 'إحصاءات قاعدة بيانات الملفات' },
];

export function buildOpenApiDocument(version = '1.0.0') {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const endpoint of endpoints) {
    const fullPath = `/api${endpoint.path}`;
    const operation: Record<string, unknown> = {
      tags: [endpoint.tag],
      summary: endpoint.summary,
      responses: {
        '200': {
          description: 'نجاح',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { data: {} },
              },
            },
          },
        },
        '400': { description: 'خطأ في المدخلات أو القاعدة' },
        '401': { description: 'غير موثّق' },
        '403': { description: 'غير مصرح' },
        '404': { description: 'غير موجود' },
        '409': { description: 'تعارض' },
      },
    };
    if (endpoint.security !== 'none') {
      operation.security = endpoint.security === 'device' ? [{ deviceToken: [] }] : [{ bearerAuth: [] }];
    } else {
      operation.security = [];
    }
    if (endpoint.path.includes('{')) {
      const params = [...endpoint.path.matchAll(/\{(\w+)\}/g)].map((match) => ({
        name: match[1],
        in: 'path',
        required: true,
        schema: { type: 'string' },
      }));
      operation.parameters = params;
    }
    if (endpoint.body) {
      operation.requestBody = {
        required: true,
        content: { 'application/json': { schema: { type: 'object' } } },
      };
    }
    paths[fullPath] = { ...(paths[fullPath] ?? {}), [endpoint.method]: operation };
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'واجهة نظام إدارة التجزئة (Retail ERP API)',
      version,
      description:
        'واجهة برمجة موحدة لنظام تخطيط موارد مؤسسات التجزئة متعدد الفروع. جميع الرسائل والأخطاء بالعربية. النجاح يُعاد ضمن { data } والخطأ ضمن { error: { code, message, details, correlationId } }.',
    },
    servers: [{ url: '/' }],
    tags: [...new Set(endpoints.map((endpoint) => endpoint.tag))].map((name) => ({ name })),
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        deviceToken: { type: 'http', scheme: 'bearer', description: 'رمز الجهاز Dev_<id>.<version>.<secret>' },
      },
    },
    paths,
  };
}

export const openApiEndpointsCount = endpoints.length;
