import { z } from 'zod';

/** مخططات التحقق المشتركة بين الواجهة والخادم. رسائل الأخطاء عربية. */

export const objectIdSchema = z
  .string()
  .regex(/^[a-f\d]{24}$/i, 'المعرّف غير صالح');

export const optionalObjectId = z
  .union([objectIdSchema, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : undefined));

export const moneyMinorSchema = z
  .number({ invalid_type_error: 'المبلغ يجب أن يكون رقماً' })
  .int('المبلغ يجب أن يكون عدداً صحيحاً بالوحدة الصغرى')
  .min(0, 'المبلغ لا يمكن أن يكون سالباً')
  .max(Number.MAX_SAFE_INTEGER, 'المبلغ كبير جداً');

export const positiveQtySchema = z
  .number({ invalid_type_error: 'الكمية يجب أن تكون رقماً' })
  .int('الكمية يجب أن تكون عدداً صحيحاً')
  .positive('الكمية يجب أن تكون أكبر من صفر');

export const nonNegativeQtySchema = z.number().int().min(0);

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().trim().max(200).optional(),
  sort: z.string().max(100).optional(),
  branchId: optionalObjectId,
});

export type PaginationInput = z.infer<typeof paginationSchema>;

export const dateRangeSchema = z.object({
  from: z.string().min(1, 'تاريخ البداية مطلوب').optional(),
  to: z.string().min(1, 'تاريخ النهاية مطلوب').optional(),
});

export const passwordSchema = z
  .string()
  .min(10, 'كلمة المرور يجب أن تكون 10 أحرف على الأقل')
  .max(128, 'كلمة المرور طويلة جداً')
  .regex(/[A-Za-z]/, 'كلمة المرور يجب أن تحتوي على حرف')
  .regex(/\d/, 'كلمة المرور يجب أن تحتوي على رقم');

export const pinSchema = z
  .string()
  .regex(/^\d{4,6}$/, 'رمز نقطة البيع يجب أن يكون من 4 إلى 6 أرقام');

// ---------------------------------------------------------------------------
// المصادقة والمستخدمون
// ---------------------------------------------------------------------------

export const loginSchema = z.object({
  username: z.string().trim().min(3, 'اسم المستخدم مطلوب').max(80),
  password: z.string().min(1, 'كلمة المرور مطلوبة').max(200),
  mfaCode: z.string().trim().regex(/^\d{6}$/, 'رمز التحقق يجب أن يكون 6 أرقام').optional(),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'كلمة المرور الحالية مطلوبة'),
  newPassword: passwordSchema,
});

export const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'اسم المستخدم قصير جداً')
    .max(60)
    .regex(/^[a-zA-Z0-9._-]+$/, 'اسم المستخدم يقبل الحروف الإنجليزية والأرقام فقط'),
  fullName: z.string().trim().min(2, 'الاسم مطلوب').max(120),
  email: z.string().trim().email('البريد الإلكتروني غير صالح').optional().or(z.literal('')),
  password: passwordSchema,
  roleCodes: z.array(z.string().min(1)).min(1, 'اختر دوراً واحداً على الأقل'),
  branchIds: z.array(objectIdSchema).default([]),
  isActive: z.boolean().default(true),
  posPin: z.union([pinSchema, z.literal('')]).optional(),
  phone: z.string().trim().max(30).optional(),
});

export const updateUserSchema = createUserSchema.partial().extend({
  password: passwordSchema.optional(),
});

export const createRoleSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9_]+$/, 'رمز الدور يقبل حروفاً إنجليزية صغيرة وأرقاماً فقط'),
  name: z.string().trim().min(2, 'اسم الدور مطلوب').max(80),
  permissions: z.array(z.string()).default([]),
  description: z.string().trim().max(300).optional(),
});

export const setupMfaSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'رمز التحقق يجب أن يكون 6 أرقام'),
});

// ---------------------------------------------------------------------------
// التنظيم والفروع
// ---------------------------------------------------------------------------

export const companySettingsSchema = z.object({
  name: z.string().trim().min(2, 'اسم الشركة مطلوب').max(200),
  legalName: z.string().trim().max(200).optional(),
  taxNumber: z.string().trim().max(60).optional(),
  commercialRegister: z.string().trim().max(60).optional(),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().email('البريد الإلكتروني غير صالح').optional().or(z.literal('')),
  address: z.string().trim().max(300).optional(),
  currency: z.string().trim().length(3, 'رمز العملة يجب أن يكون 3 أحرف').default('EGP'),
  vatRateBp: z.number().int().min(0).max(10000).default(1400),
  pricesIncludeTax: z.boolean().default(true),
  numberingSystem: z.enum(['latn', 'arab']).default('latn'),
  timezone: z.string().trim().default('Africa/Cairo'),
  invoiceFooter: z.string().trim().max(300).optional(),
  receiptFooter: z.string().trim().max(300).optional(),
  maxCashierDiscountBp: z.number().int().min(0).max(10000).default(500),
  loyaltyPointsPerCurrencyUnit: z.number().int().min(0).max(1000).default(1),
});

export const branchSchema = z.object({
  code: z.string().trim().min(1, 'رمز الفرع مطلوب').max(20),
  name: z.string().trim().min(2, 'اسم الفرع مطلوب').max(120),
  address: z.string().trim().max(300).optional(),
  phone: z.string().trim().max(40).optional(),
  managerName: z.string().trim().max(120).optional(),
  isActive: z.boolean().default(true),
  warehouseName: z.string().trim().max(120).optional(),
});

export const updateBranchSchema = branchSchema.partial();

export const fiscalYearSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  startDate: z.string().min(1),
  endDate: z.string().min(1),
});

export const deviceSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, 'رمز الجهاز مطلوب')
    .max(40)
    .regex(/^[A-Za-z0-9_-]+$/, 'رمز الجهاز يقبل حروفاً إنجليزية وأرقاماً فقط'),
  name: z.string().trim().min(2, 'اسم الجهاز مطلوب').max(120),
  branchId: objectIdSchema,
  notes: z.string().trim().max(300).optional(),
});

export const deviceEnrollSchema = z.object({
  enrollmentCode: z.string().trim().min(6, 'رمز التسجيل مطلوب').max(120),
  deviceInfo: z
    .object({
      hostname: z.string().max(120).optional(),
      platform: z.string().max(120).optional(),
      appVersion: z.string().max(40).optional(),
      machineId: z.string().max(200).optional(),
    })
    .optional(),
});

// ---------------------------------------------------------------------------
// الكتالوج والتسعير
// ---------------------------------------------------------------------------

export const categorySchema = z.object({
  code: z.string().trim().max(30).optional(),
  name: z.string().trim().min(2, 'اسم التصنيف مطلوب').max(120),
  parentId: optionalObjectId,
  sortOrder: z.number().int().min(0).default(0),
});

export const brandSchema = z.object({
  code: z.string().trim().max(30).optional(),
  name: z.string().trim().min(1, 'اسم العلامة مطلوب').max(120),
  description: z.string().trim().max(300).optional(),
});

export const lookupSchema = z.object({
  code: z.string().trim().max(30).optional(),
  name: z.string().trim().min(1, 'الاسم مطلوب').max(120),
});

export const variantInputSchema = z.object({
  id: optionalObjectId,
  sku: z.string().trim().max(60).optional(),
  barcode: z.string().trim().max(80).optional().or(z.literal('')),
  colorName: z.string().trim().max(60).optional(),
  sizeName: z.string().trim().max(60).optional(),
  retailPriceMinor: moneyMinorSchema.refine((v) => v > 0, 'سعر البيع مطلوب'),
  costPriceMinor: moneyMinorSchema.default(0),
  isActive: z.boolean().default(true),
  attributes: z.record(z.string()).optional(),
});

export const productSchema = z.object({
  code: z.string().trim().max(60).optional(),
  name: z.string().trim().min(2, 'اسم المنتج مطلوب').max(200),
  description: z.string().trim().max(1000).optional(),
  categoryId: optionalObjectId,
  brandId: optionalObjectId,
  seasonId: optionalObjectId,
  collectionId: optionalObjectId,
  style: z.string().trim().max(80).optional(),
  model: z.string().trim().max(80).optional(),
  status: z.enum(['active', 'inactive', 'discontinued']).default('active'),
  taxRateBp: z.number().int().min(0).max(10000).optional(),
  imageFileId: optionalObjectId,
  supplierId: optionalObjectId,
  variants: z.array(variantInputSchema).min(1, 'أضف متغيراً واحداً على الأقل'),
});

export const productUpdateSchema = productSchema.partial().extend({
  variants: z.array(variantInputSchema).optional(),
});

export const priceChangeSchema = z.object({
  variantId: objectIdSchema,
  newPriceMinor: moneyMinorSchema.refine((v) => v > 0, 'السعر الجديد مطلوب'),
  reason: z.string().trim().min(3, 'سبب التعديل مطلوب').max(300),
  effectiveFrom: z.string().optional(),
});

export const priceDecisionSchema = z.object({
  approve: z.boolean(),
  note: z.string().trim().max(300).optional(),
});

// ---------------------------------------------------------------------------
// المخزون
// ---------------------------------------------------------------------------

export const stockAdjustmentSchema = z.object({
  branchId: objectIdSchema,
  variantId: objectIdSchema,
  qty: z
    .number()
    .int('الكمية يجب أن تكون عدداً صحيحاً')
    .refine((v) => v !== 0, 'الكمية يجب ألا تكون صفراً'),
  reason: z.string().trim().min(3, 'سبب التسوية مطلوب').max(300),
});

export const stockTransferSchema = z.object({
  fromBranchId: objectIdSchema,
  toBranchId: objectIdSchema,
  lines: z
    .array(z.object({ variantId: objectIdSchema, qty: positiveQtySchema }))
    .min(1, 'أضف بنداً واحداً على الأقل'),
  notes: z.string().trim().max(300).optional(),
});

export const stockCountSchema = z.object({
  branchId: objectIdSchema,
  lines: z
    .array(z.object({ variantId: objectIdSchema, countedQty: nonNegativeQtySchema }))
    .min(1, 'أضف بنداً واحداً على الأقل'),
  notes: z.string().trim().max(300).optional(),
});

export const qualityHoldSchema = z.object({
  branchId: objectIdSchema,
  variantId: objectIdSchema,
  qty: positiveQtySchema,
  reason: z.string().trim().min(3, 'سبب الحجز مطلوب').max(300),
});

export const allocationIssueSchema = z.object({
  deviceId: objectIdSchema,
  variantId: objectIdSchema,
  qty: positiveQtySchema,
  note: z.string().trim().max(300).optional(),
});

export const allocationRevokeSchema = z.object({
  reason: z.string().trim().min(5, 'سبب الإلغاء مطلوب').max(300),
  confirmLoss: z.literal(true, {
    errorMap: () => ({ message: 'يجب تأكيد إجراء فقدان الجهاز صراحةً' }),
  }),
});

// ---------------------------------------------------------------------------
// البيع والمرتجعات
// ---------------------------------------------------------------------------

export const paymentInputSchema = z.object({
  method: z.enum(['cash', 'card', 'bank_transfer', 'credit', 'wallet']),
  amountMinor: moneyMinorSchema,
  reference: z.string().trim().max(120).optional(),
});

export const salesInvoiceSchema = z.object({
  branchId: objectIdSchema,
  customerId: optionalObjectId,
  lines: z
    .array(
      z.object({
        variantId: objectIdSchema,
        qty: positiveQtySchema,
        unitPriceMinor: moneyMinorSchema.optional(),
        discountMinor: moneyMinorSchema.default(0),
      }),
    )
    .min(1, 'أضف منتجاً واحداً على الأقل'),
  payments: z.array(paymentInputSchema).default([]),
  note: z.string().trim().max(300).optional(),
  idempotencyKey: z.string().trim().max(120).optional(),
});

export const salesReturnSchema = z.object({
  invoiceId: objectIdSchema,
  lines: z
    .array(z.object({ lineId: objectIdSchema, qty: positiveQtySchema }))
    .min(1, 'حدد بنداً واحداً على الأقل'),
  reason: z.string().trim().min(3, 'سبب الإرجاع مطلوب').max(300),
  refundMethod: z.enum(['cash', 'card', 'bank_transfer', 'credit']).default('cash'),
  note: z.string().trim().max(300).optional(),
});

export const returnDecisionSchema = z.object({
  approve: z.boolean(),
  restock: z.boolean().default(false),
  note: z.string().trim().max(300).optional(),
});

export const voidInvoiceSchema = z.object({
  reason: z.string().trim().min(3, 'سبب الإلغاء مطلوب').max(300),
});

// ---------------------------------------------------------------------------
// الموردون والمشتريات
// ---------------------------------------------------------------------------

export const supplierSchema = z.object({
  code: z.string().trim().max(30).optional(),
  name: z.string().trim().min(2, 'اسم المورد مطلوب').max(160),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().email('البريد الإلكتروني غير صالح').optional().or(z.literal('')),
  taxNumber: z.string().trim().max(60).optional(),
  address: z.string().trim().max(300).optional(),
  paymentTermsDays: z.number().int().min(0).max(365).default(30),
  notes: z.string().trim().max(300).optional(),
  isActive: z.boolean().default(true),
});

export const purchaseOrderSchema = z.object({
  supplierId: objectIdSchema,
  branchId: objectIdSchema,
  lines: z
    .array(
      z.object({
        variantId: objectIdSchema,
        qty: positiveQtySchema,
        unitCostMinor: moneyMinorSchema.refine((v) => v > 0, 'تكلفة الوحدة مطلوبة'),
      }),
    )
    .min(1, 'أضف بنداً واحداً على الأقل'),
  expectedDate: z.string().optional(),
  notes: z.string().trim().max(300).optional(),
});

export const goodsReceiptSchema = z.object({
  poId: objectIdSchema,
  lines: z
    .array(
      z.object({
        variantId: objectIdSchema,
        qty: positiveQtySchema,
        unitCostMinor: moneyMinorSchema.optional(),
      }),
    )
    .min(1, 'أضف بنداً واحداً على الأقل'),
  note: z.string().trim().max(300).optional(),
});

export const supplierInvoiceSchema = z.object({
  supplierId: objectIdSchema,
  poId: optionalObjectId,
  invoiceNo: z.string().trim().min(1, 'رقم فاتورة المورد مطلوب').max(80),
  amountMinor: moneyMinorSchema,
  taxMinor: moneyMinorSchema.default(0),
  dueDate: z.string().optional(),
  notes: z.string().trim().max(300).optional(),
});

export const supplierPaymentSchema = z.object({
  supplierId: objectIdSchema,
  amountMinor: moneyMinorSchema.refine((v) => v > 0, 'المبلغ مطلوب'),
  method: z.enum(['cash', 'bank_transfer', 'card']).default('bank_transfer'),
  reference: z.string().trim().max(120).optional(),
  date: z.string().optional(),
  notes: z.string().trim().max(300).optional(),
});

// ---------------------------------------------------------------------------
// المحاسبة
// ---------------------------------------------------------------------------

export const accountSchema = z.object({
  code: z.string().trim().min(1, 'رمز الحساب مطلوب').max(20),
  name: z.string().trim().min(2, 'اسم الحساب مطلوب').max(160),
  type: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']),
  parentId: optionalObjectId,
  isPostable: z.boolean().default(true),
  isActive: z.boolean().default(true),
});

export const journalEntrySchema = z.object({
  date: z.string().min(1, 'التاريخ مطلوب'),
  description: z.string().trim().min(3, 'وصف القيد مطلوب').max(300),
  branchId: optionalObjectId,
  lines: z
    .array(
      z.object({
        accountId: objectIdSchema,
        debitMinor: moneyMinorSchema.default(0),
        creditMinor: moneyMinorSchema.default(0),
        description: z.string().trim().max(200).optional(),
      }),
    )
    .min(2, 'القيد يحتاج سطرين على الأقل'),
  sourceType: z.string().trim().max(60).optional(),
  idempotencyKey: z.string().trim().max(120).optional(),
});

export const voucherSchema = z.object({
  date: z.string().min(1, 'التاريخ مطلوب'),
  type: z.enum(['receipt', 'payment', 'expense']),
  branchId: optionalObjectId,
  amountMinor: moneyMinorSchema.refine((v) => v > 0, 'المبلغ مطلوب'),
  cashAccountId: objectIdSchema,
  counterAccountId: objectIdSchema,
  description: z.string().trim().min(3, 'البيان مطلوب').max(300),
  reference: z.string().trim().max(120).optional(),
});

export const periodCloseSchema = z.object({
  periodId: objectIdSchema,
  note: z.string().trim().max(300).optional(),
});

// ---------------------------------------------------------------------------
// العملاء
// ---------------------------------------------------------------------------

export const customerSchema = z.object({
  code: z.string().trim().max(30).optional(),
  name: z.string().trim().min(2, 'اسم العميل مطلوب').max(160),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().email('البريد الإلكتروني غير صالح').optional().or(z.literal('')),
  groupId: optionalObjectId,
  creditLimitMinor: moneyMinorSchema.default(0),
  address: z.string().trim().max(300).optional(),
  notes: z.string().trim().max(300).optional(),
  isActive: z.boolean().default(true),
});

export const customerGroupSchema = z.object({
  name: z.string().trim().min(2, 'اسم المجموعة مطلوب').max(80),
  discountBp: z.number().int().min(0).max(10000).default(0),
});

export const loyaltyAdjustSchema = z.object({
  customerId: objectIdSchema,
  points: z.number().int().refine((v) => v !== 0, 'النقاط يجب ألا تكون صفراً'),
  reason: z.string().trim().min(3, 'السبب مطلوب').max(300),
});

// ---------------------------------------------------------------------------
// الموارد البشرية
// ---------------------------------------------------------------------------

export const departmentSchema = z.object({
  code: z.string().trim().max(30).optional(),
  name: z.string().trim().min(2, 'اسم القسم مطلوب').max(120),
});

export const employeeSchema = z.object({
  code: z.string().trim().max(30).optional(),
  fullName: z.string().trim().min(2, 'اسم الموظف مطلوب').max(160),
  nationalId: z.string().trim().max(40).optional(),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().email('البريد الإلكتروني غير صالح').optional().or(z.literal('')),
  branchId: optionalObjectId,
  departmentId: optionalObjectId,
  position: z.string().trim().max(120).optional(),
  hireDate: z.string().optional(),
  salaryMinor: moneyMinorSchema.default(0),
  status: z.enum(['active', 'on_leave', 'terminated']).default('active'),
  address: z.string().trim().max(300).optional(),
});

export const attendanceSchema = z.object({
  employeeId: objectIdSchema,
  date: z.string().min(1),
  checkIn: z.string().optional(),
  checkOut: z.string().optional(),
  status: z.enum(['present', 'absent', 'late', 'leave']).default('present'),
  notes: z.string().trim().max(200).optional(),
});

export const leaveRequestSchema = z.object({
  employeeId: objectIdSchema,
  type: z.enum(['annual', 'sick', 'unpaid', 'other']),
  fromDate: z.string().min(1),
  toDate: z.string().min(1),
  reason: z.string().trim().max(300).optional(),
});

export const payrollRunSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, 'الشهر يجب أن يكون بصيغة YYYY-MM'),
  notes: z.string().trim().max(300).optional(),
});

// ---------------------------------------------------------------------------
// الملفات
// ---------------------------------------------------------------------------

export const fileCategorySchema = z.enum([
  'product_image',
  'product_document',
  'customer_attachment',
  'supplier_document',
  'purchase_invoice',
  'sales_attachment',
  'employee_document',
  'contract',
  'expense_receipt',
  'return_photo',
  'inventory_attachment',
  'branch_document',
  'general',
]);

export const fileUploadInitSchema = z.object({
  filename: z.string().trim().min(1, 'اسم الملف مطلوب').max(255),
  mimeType: z.string().trim().min(3).max(150),
  sizeBytes: z.number().int().positive('حجم الملف غير صالح').max(500 * 1024 * 1024),
  category: fileCategorySchema.default('general'),
  ownerType: z.string().trim().max(60).optional(),
  ownerId: optionalObjectId,
  branchId: optionalObjectId,
  sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  description: z.string().trim().max(300).optional(),
});

export const fileRelationSchema = z.object({
  entityType: z.string().trim().min(1).max(60),
  entityId: objectIdSchema,
  relationType: z.string().trim().min(1).max(60).default('attachment'),
});

// ---------------------------------------------------------------------------
// نقاط البيع والمزامنة
// ---------------------------------------------------------------------------

export const posLoginSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
});

export const syncEventSchema = z.object({
  opId: z.string().trim().min(8).max(100),
  seq: z.number().int().min(1),
  type: z.enum([
    'sale.created',
    'return.created',
    'shift.opened',
    'shift.closed',
    'cash.movement',
    'customer.created',
    'loyalty.accrual',
    'heartbeat',
  ]),
  occurredAt: z.string().min(1),
  schemaVersion: z.number().int().min(1).default(1),
  payload: z.record(z.unknown()),
});

export const syncBatchSchema = z.object({
  events: z.array(syncEventSchema).min(1).max(100),
  deviceState: z
    .object({
      catalogVersion: z.number().int().min(0).optional(),
      appVersion: z.string().max(40).optional(),
      pendingOutbox: z.number().int().min(0).optional(),
    })
    .optional(),
});

export const allocationAckSchema = z.object({
  grantIds: z.array(objectIdSchema).min(1).max(1000),
});

export const conflictResolutionSchema = z.object({
  resolution: z.enum(['retry', 'cancel']),
  note: z.string().trim().min(3, 'الملاحظة مطلوبة').max(300),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type ProductInput = z.infer<typeof productSchema>;
export type SalesInvoiceInput = z.infer<typeof salesInvoiceSchema>;
export type JournalEntryInput = z.infer<typeof journalEntrySchema>;
export type SyncBatchInput = z.infer<typeof syncBatchSchema>;
export type FileUploadInitInput = z.infer<typeof fileUploadInitSchema>;
