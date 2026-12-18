import { Router } from 'express';
import { brandSchema, categorySchema, lookupSchema, productSchema, productUpdateSchema } from '@erp/validation';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, ok, paginated, parsePage, toSearchRegex } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import { withTransaction } from '../../infrastructure/db/mongo.js';
import {
  BrandModel,
  CategoryModel,
  CollectionModel,
  ProductModel,
  SeasonModel,
  VariantModel,
} from './models.js';
import {
  createProduct,
  getProductWithVariants,
  namesFor,
  productNameMaps,
  serializeProduct,
  updateProduct,
} from './service.js';
import { bumpCatalogVersion, getSettings } from '../organization/service.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const catalogRouter = Router();
catalogRouter.use(authenticate);

function canSeeCost(permissions: string[]): boolean {
  return permissions.includes('catalog.write') || permissions.includes('accounting.read') || permissions.includes('pricing.approve');
}

function serializeLookup(doc: Record<string, any>) {
  return {
    id: String(doc._id),
    code: doc.code ?? '',
    name: doc.name,
    parentId: doc.parentId ? String(doc.parentId) : '',
    sortOrder: doc.sortOrder ?? 0,
    isActive: doc.isActive !== false,
  };
}

// ---------------------------------------------------------------------------
// التصنيفات
// ---------------------------------------------------------------------------

catalogRouter.get(
  '/categories',
  requirePermission('catalog.read'),
  asyncHandler(async (_req, res) => {
    const items = await CategoryModel.find().sort({ sortOrder: 1, name: 1 }).lean();
    ok(res, items.map(serializeLookup));
  }),
);

catalogRouter.post(
  '/categories',
  requirePermission('catalog.write'),
  asyncHandler(async (req, res) => {
    const body = categorySchema.parse(req.body);
    if (body.parentId) {
      const parent = await CategoryModel.exists({ _id: body.parentId });
      if (!parent) throw badRequest('التصنيف الأب غير موجود', 'CATEGORY_NOT_FOUND');
    }
    const doc = await CategoryModel.create({
      code: body.code?.toUpperCase() || undefined,
      name: body.name,
      parentId: body.parentId ?? null,
      sortOrder: body.sortOrder,
    });
    await bumpCatalogVersion();
    await auditFromRequest(req, 'category.create', 'Category', String(doc._id), { after: body });
    ok(res, serializeLookup(doc.toObject()), 201);
  }),
);

catalogRouter.patch(
  '/categories/:id',
  requirePermission('catalog.write'),
  asyncHandler(async (req, res) => {
    const body = categorySchema.partial().parse(req.body);
    const doc = await CategoryModel.findById(req.params.id);
    if (!doc) throw notFound('التصنيف غير موجود');
    if (body.parentId !== undefined) {
      if (body.parentId === String(doc._id)) throw badRequest('لا يمكن جعل التصنيف أباً لنفسه', 'INVALID_PARENT');
      if (body.parentId) {
        const parent = await CategoryModel.exists({ _id: body.parentId });
        if (!parent) throw badRequest('التصنيف الأب غير موجود', 'CATEGORY_NOT_FOUND');
      }
      doc.parentId = (body.parentId ?? null) as never;
    }
    if (body.name !== undefined) doc.name = body.name;
    if (body.code !== undefined) doc.code = body.code?.toUpperCase();
    if (body.sortOrder !== undefined) doc.sortOrder = body.sortOrder;
    await doc.save();
    await bumpCatalogVersion();
    await auditFromRequest(req, 'category.update', 'Category', String(doc._id), { after: body });
    ok(res, serializeLookup(doc.toObject()));
  }),
);

catalogRouter.delete(
  '/categories/:id',
  requirePermission('catalog.write'),
  asyncHandler(async (req, res) => {
    const doc = await CategoryModel.findById(req.params.id);
    if (!doc) throw notFound('التصنيف غير موجود');
    const [children, products] = await Promise.all([
      CategoryModel.exists({ parentId: doc._id }),
      ProductModel.exists({ categoryId: doc._id }),
    ]);
    if (children) throw conflict('لا يمكن حذف تصنيف يحتوي على تصنيفات فرعية', 'CATEGORY_IN_USE');
    if (products) throw conflict('لا يمكن حذف تصنيف مرتبط بمنتجات', 'CATEGORY_IN_USE');
    await doc.deleteOne();
    await bumpCatalogVersion();
    await auditFromRequest(req, 'category.delete', 'Category', String(doc._id), { before: serializeLookup(doc.toObject()) });
    ok(res, { success: true });
  }),
);

// ---------------------------------------------------------------------------
// العلامات والمواسم والمجموعات (قوائم بسيطة)
// ---------------------------------------------------------------------------

function registerSimpleLookup(path: string, model: typeof BrandModel, refField: string, entityName: string) {
  catalogRouter.get(
    `/${path}`,
    requirePermission('catalog.read'),
    asyncHandler(async (_req, res) => {
      const items = await model.find().sort({ name: 1 }).lean();
      ok(res, items.map(serializeLookup));
    }),
  );

  catalogRouter.post(
    `/${path}`,
    requirePermission('catalog.write'),
    asyncHandler(async (req, res) => {
      const body = lookupSchema.parse(req.body);
      const doc = await model.create({
        code: body.code?.toUpperCase() || undefined,
        name: body.name,
      });
      await bumpCatalogVersion();
      await auditFromRequest(req, `${path}.create`, entityName, String(doc._id), { after: body });
      ok(res, serializeLookup(doc.toObject()), 201);
    }),
  );

  catalogRouter.patch(
    `/${path}/:id`,
    requirePermission('catalog.write'),
    asyncHandler(async (req, res) => {
      const body = lookupSchema.partial().parse(req.body);
      const doc = await model.findById(req.params.id);
      if (!doc) throw notFound('العنصر غير موجود');
      if (body.name !== undefined) doc.name = body.name;
      if (body.code !== undefined) doc.code = body.code?.toUpperCase();
      await doc.save();
      await bumpCatalogVersion();
      await auditFromRequest(req, `${path}.update`, entityName, String(doc._id), { after: body });
      ok(res, serializeLookup(doc.toObject()));
    }),
  );

  catalogRouter.delete(
    `/${path}/:id`,
    requirePermission('catalog.write'),
    asyncHandler(async (req, res) => {
      const doc = await model.findById(req.params.id);
      if (!doc) throw notFound('العنصر غير موجود');
      const used = await ProductModel.exists({ [refField]: doc._id });
      if (used) throw conflict('لا يمكن حذف عنصر مرتبط بمنتجات', 'LOOKUP_IN_USE');
      await doc.deleteOne();
      await bumpCatalogVersion();
      await auditFromRequest(req, `${path}.delete`, entityName, String(doc._id), { before: serializeLookup(doc.toObject()) });
      ok(res, { success: true });
    }),
  );
}

registerSimpleLookup('brands', BrandModel, 'brandId', 'Brand');
registerSimpleLookup('seasons', SeasonModel, 'seasonId', 'Season');
registerSimpleLookup('collections', CollectionModel, 'collectionId', 'Collection');

// ---------------------------------------------------------------------------
// المنتجات
// ---------------------------------------------------------------------------

catalogRouter.get(
  '/products',
  requirePermission('catalog.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    if (typeof req.query.categoryId === 'string' && req.query.categoryId) filter.categoryId = req.query.categoryId;
    if (typeof req.query.brandId === 'string' && req.query.brandId) filter.brandId = req.query.brandId;
    if (page.search) {
      const rx = toSearchRegex(page.search);
      const matchingVariantProductIds = await VariantModel.find({ $or: [{ sku: rx }, { barcode: rx }] })
        .distinct('productId');
      filter.$or = [{ name: rx }, { code: rx }, { _id: { $in: matchingVariantProductIds } }];
    }
    const [products, total] = await Promise.all([
      ProductModel.find(filter)
        .sort({ updatedAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      ProductModel.countDocuments(filter),
    ]);
    const variants = await VariantModel.find({ productId: { $in: products.map((p) => p._id) } })
      .sort({ createdAt: 1 })
      .lean();
    const variantsByProduct = new Map<string, typeof variants>();
    for (const variant of variants) {
      const key = String(variant.productId);
      const list = variantsByProduct.get(key) ?? [];
      list.push(variant);
      variantsByProduct.set(key, list);
    }
    const maps = await productNameMaps(products);
    const includeCost = canSeeCost(req.user!.permissions);
    const items = products.map((product) =>
      serializeProduct(
        product,
        variantsByProduct.get(String(product._id)) ?? [],
        namesFor(product, maps),
        includeCost,
      ),
    );
    ok(res, paginated(items, total, page.page, page.pageSize));
  }),
);

/** بحث سريع عن المتغيرات لشاشة البيع في الإدارة (بدون تكلفة) */
catalogRouter.get(
  '/products/variants/search',
  requirePermission('catalog.read', 'sales.create'),
  asyncHandler(async (req, res) => {
    const q = String(req.query.q ?? '').trim();
    if (q.length === 0) return ok(res, []);
    const rx = toSearchRegex(q);
    const productIds = await ProductModel.find({ $or: [{ name: rx }, { code: rx }] }).distinct('_id');
    const variants = await VariantModel.find({
      isActive: true,
      $or: [{ sku: rx }, { barcode: rx }, { barcode: q }, { productId: { $in: productIds } }],
    })
      .limit(40)
      .lean();
    const products = await ProductModel.find({
      _id: { $in: variants.map((v) => v.productId) },
      status: { $ne: 'discontinued' },
    }).lean();
    const productMap = new Map(products.map((p) => [String(p._id), p]));
    const settings = await getSettings();
    const items = variants
      .filter((variant) => productMap.has(String(variant.productId)))
      .map((variant) => {
        const product = productMap.get(String(variant.productId))!;
        return {
          id: String(variant._id),
          variantId: String(variant._id),
          productId: String(product._id),
          productName: product.name,
          sku: variant.sku,
          barcode: variant.barcode ?? '',
          colorName: variant.colorName ?? '',
          sizeName: variant.sizeName ?? '',
          retailPriceMinor: variant.retailPriceMinor,
          taxRateBp: product.taxRateBp ?? settings.vatRateBp,
          productStatus: product.status,
        };
      });
    ok(res, items);
  }),
);

catalogRouter.get(
  '/products/:id',
  requirePermission('catalog.read'),
  asyncHandler(async (req, res) => {
    ok(res, await getProductWithVariants(req.params.id, canSeeCost(req.user!.permissions)));
  }),
);

catalogRouter.post(
  '/products',
  requirePermission('catalog.write'),
  asyncHandler(async (req, res) => {
    const body = productSchema.parse(req.body);
    const result = await withTransaction((session) => createProduct(body, req.user!.id, session));
    await auditFromRequest(req, 'product.create', 'Product', String(result.product._id), {
      after: { code: result.product.code, name: result.product.name, variants: result.variants.length },
    });
    ok(res, await getProductWithVariants(String(result.product._id), true), 201);
  }),
);

catalogRouter.patch(
  '/products/:id',
  requirePermission('catalog.write'),
  asyncHandler(async (req, res) => {
    const body = productUpdateSchema.parse(req.body);
    await withTransaction((session) => updateProduct(req.params.id, body, req.user!.id, session));
    await auditFromRequest(req, 'product.update', 'Product', req.params.id, {
      after: { name: body.name, status: body.status, variants: body.variants?.length },
    });
    ok(res, await getProductWithVariants(req.params.id, true));
  }),
);

catalogRouter.delete(
  '/products/:id',
  requirePermission('catalog.write'),
  asyncHandler(async (req, res) => {
    const product = await ProductModel.findById(req.params.id);
    if (!product) throw notFound('المنتج غير موجود');
    product.status = 'inactive';
    await product.save();
    await VariantModel.updateMany({ productId: product._id }, { $set: { isActive: false } });
    await bumpCatalogVersion();
    await auditFromRequest(req, 'product.deactivate', 'Product', String(product._id));
    ok(res, { success: true });
  }),
);
