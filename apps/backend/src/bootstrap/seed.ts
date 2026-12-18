import { ROLE_CODES, ROLE_PERMISSIONS } from '@erp/shared-types';
import { env } from '../config/env.js';
import { logger } from '../shared/logger.js';
import { withTransaction } from '../infrastructure/db/mongo.js';
import { hashSecret } from '../modules/identity/service.js';
import { RoleModel, UserModel } from '../modules/identity/models.js';
import { seedChartOfAccounts } from '../modules/accounting/service.js';
import { createBranch, ensureCurrentFiscalYear as ensureFiscalYear, getSettings } from '../modules/organization/service.js';
import { BranchModel } from '../modules/organization/models.js';
import { BrandModel, CategoryModel, ProductModel, VariantModel } from '../modules/catalog/models.js';
import { CustomerModel } from '../modules/customers/models.js';
import { SupplierModel } from '../modules/procurement/models.js';
import { adjustStock } from '../modules/inventory/service.js';

const ROLE_NAMES: Record<string, { name: string; description: string }> = {
  [ROLE_CODES.ADMIN]: { name: 'مدير النظام', description: 'صلاحيات كاملة على النظام' },
  [ROLE_CODES.MANAGER]: { name: 'مدير فرع', description: 'إدارة العمليات اليومية للفروع' },
  [ROLE_CODES.ACCOUNTANT]: { name: 'محاسب', description: 'الحسابات والتقارير المالية' },
  [ROLE_CODES.CASHIER]: { name: 'كاشير', description: 'نقطة البيع والفواتير والمرتجعات' },
  [ROLE_CODES.WAREHOUSE]: { name: 'أمين مخزن', description: 'المخزون والاستلام والتوزيع' },
  [ROLE_CODES.AUDITOR]: { name: 'مراجع', description: 'اطلاع ومراجعة دون تعديل' },
};

export async function seedRoles(): Promise<void> {
  for (const code of Object.values(ROLE_CODES)) {
    const meta = ROLE_NAMES[code] ?? { name: code, description: '' };
    await RoleModel.updateOne(
      { code },
      {
        $set: {
          name: meta.name,
          description: meta.description,
          permissions: ROLE_PERMISSIONS[code] ?? [],
          isSystem: true,
        },
        $setOnInsert: { code },
      },
      { upsert: true },
    );
  }
}

async function seedAdminUser(defaultBranchId?: string): Promise<void> {
  const username = env.ADMIN_USERNAME.trim().toLowerCase();
  const existing = await UserModel.findOne({ username }).lean();
  if (existing) return;
  const passwordHash = await hashSecret(env.ADMIN_PASSWORD);
  await UserModel.create({
    username,
    fullName: env.ADMIN_FULL_NAME,
    passwordHash,
    roleCodes: [ROLE_CODES.ADMIN],
    branchIds: [],
    isActive: true,
    mustChangePassword: false,
  });
  logger.info({ username }, 'تم إنشاء حساب مدير النظام الأولي');
  void defaultBranchId;
}

async function ensureDefaultBranch(): Promise<string> {
  const existing = await BranchModel.findOne().sort({ createdAt: 1 }).lean();
  if (existing) return String(existing._id);
  const { branch } = await withTransaction((session) =>
    createBranch(
      {
        code: 'MAIN',
        name: 'الفرع الرئيسي',
        warehouseName: 'المخزن الرئيسي',
      },
      session,
    ),
  );
  logger.info({ branchId: String(branch._id), code: branch.code }, 'تم إنشاء الفرع الرئيسي الافتراضي');
  return String(branch._id);
}

/** بيانات تجريبية اختيارية تُنشأ فقط عند ضبط SEED_DEMO=true */
async function seedDemoData(branchId: string): Promise<void> {
  if (!env.SEED_DEMO) return;
  if ((await CategoryModel.estimatedDocumentCount()) > 0) return;

  const admin = await UserModel.findOne({ username: env.ADMIN_USERNAME.trim().toLowerCase() }).lean();
  const adminId = admin?._id;

  const categories = await CategoryModel.insertMany([
    { name: 'ملابس رجالية', code: 'MEN' },
    { name: 'ملابس نسائية', code: 'WOMEN' },
    { name: 'أحذية', code: 'SHOES' },
    { name: 'إكسسوارات', code: 'ACC' },
  ]);
  const brands = await BrandModel.insertMany([
    { name: 'كايرو ستايل', code: 'CAIRO' },
    { name: 'نايل فاشن', code: 'NILE' },
    { name: 'دلتا لاين', code: 'DELTA' },
  ]);
  const catMen = categories[0]!._id;
  const catWomen = categories[1]!._id;
  const catShoes = categories[2]!._id;
  const brandCairo = brands[0]!._id;
  const brandNile = brands[1]!._id;

  const productDefs = [
    {
      code: 'DEMO-POLO-01',
      name: 'تيشيرت بولو قطن',
      categoryId: catMen,
      brandId: brandCairo,
      variants: [
        { colorName: 'أبيض', sizeName: 'M', retailPriceMinor: 45000, costPriceMinor: 28000, stock: 40 },
        { colorName: 'أبيض', sizeName: 'L', retailPriceMinor: 45000, costPriceMinor: 28000, stock: 35 },
        { colorName: 'كحلي', sizeName: 'M', retailPriceMinor: 45000, costPriceMinor: 28000, stock: 30 },
        { colorName: 'كحلي', sizeName: 'L', retailPriceMinor: 45000, costPriceMinor: 28000, stock: 25 },
      ],
    },
    {
      code: 'DEMO-DRESS-01',
      name: 'فستان صيفي مطبوع',
      categoryId: catWomen,
      brandId: brandNile,
      variants: [
        { colorName: 'أزرق', sizeName: 'S', retailPriceMinor: 89500, costPriceMinor: 52000, stock: 18 },
        { colorName: 'أزرق', sizeName: 'M', retailPriceMinor: 89500, costPriceMinor: 52000, stock: 22 },
        { colorName: 'أحمر', sizeName: 'M', retailPriceMinor: 89500, costPriceMinor: 52000, stock: 15 },
      ],
    },
    {
      code: 'DEMO-SNEAKER-01',
      name: 'حذاء رياضي خفيف',
      categoryId: catShoes,
      brandId: brandCairo,
      variants: [
        { colorName: 'أسود', sizeName: '41', retailPriceMinor: 125000, costPriceMinor: 78000, stock: 12 },
        { colorName: 'أسود', sizeName: '42', retailPriceMinor: 125000, costPriceMinor: 78000, stock: 14 },
        { colorName: 'أبيض', sizeName: '42', retailPriceMinor: 125000, costPriceMinor: 78000, stock: 10 },
      ],
    },
  ];

  let variantIndex = 1;
  for (const def of productDefs) {
    const product = await ProductModel.create({
      code: def.code,
      name: def.name,
      categoryId: def.categoryId,
      brandId: def.brandId,
      status: 'active',
      taxRateBp: 1400,
      createdBy: adminId,
    });
    for (const variant of def.variants) {
      const sku = `DEMO-SKU-${String(variantIndex).padStart(4, '0')}`;
      variantIndex += 1;
      const created = await VariantModel.create({
        productId: product._id,
        sku,
        barcode: `20000000${String(variantIndex).padStart(5, '0')}`,
        colorName: variant.colorName,
        sizeName: variant.sizeName,
        retailPriceMinor: variant.retailPriceMinor,
        costPriceMinor: variant.costPriceMinor,
        isActive: true,
        createdBy: adminId,
      });
      if (admin) {
        await adjustStock(
          {
            branchId,
            variantId: String(created._id),
            qty: variant.stock,
            reason: 'رصيد افتتاحي (بيانات تجريبية)',
          },
          { id: String(admin._id), fullName: admin.fullName },
        );
      }
    }
  }

  await CustomerModel.insertMany([
    { code: 'CUST-00001', name: 'أحمد محمد علي', phone: '01000000001', creditLimitMinor: 500000, isActive: true },
    { code: 'CUST-00002', name: 'منى إبراهيم', phone: '01000000002', creditLimitMinor: 300000, isActive: true },
    { code: 'CUST-00003', name: 'شركة النور للتجارة', phone: '0225555555', creditLimitMinor: 2000000, isActive: true },
  ]);
  await SupplierModel.insertMany([
    { code: 'SUP-00001', name: 'مصنع القاهرة للملابس', phone: '0223333333', isActive: true },
    { code: 'SUP-00002', name: 'شركة الشرق للأحذية', phone: '0224444444', isActive: true },
  ]);

  const cashierExists = await UserModel.findOne({ username: 'cashier' }).lean();
  if (!cashierExists) {
    await UserModel.create({
      username: 'cashier',
      fullName: 'كاشير تجريبي',
      passwordHash: await hashSecret('Cashier123!'),
      posPinHash: await hashSecret('1234'),
      roleCodes: [ROLE_CODES.CASHIER],
      branchIds: [branchId],
      isActive: true,
    });
  }
  await getSettings();
  logger.info('تم إنشاء البيانات التجريبية (SEED_DEMO=true)');
}

/** التهيئة الأولية الكاملة والقابلة للتكرار بأمان (idempotent) */
export async function seedDatabase(): Promise<void> {
  await seedRoles();
  await seedChartOfAccounts();
  await ensureFiscalYear();
  await getSettings();
  const branchId = await ensureDefaultBranch();
  await seedAdminUser(branchId);
  await seedDemoData(branchId);
}
