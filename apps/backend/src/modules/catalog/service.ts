import type { ClientSession } from 'mongoose';
import type { z } from 'zod';
import type { productSchema, productUpdateSchema } from '@erp/validation';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { nextCounter } from '../../shared/counters.js';
import {
  BrandModel,
  CategoryModel,
  CollectionModel,
  ProductModel,
  SeasonModel,
  VariantModel,
} from './models.js';
import { bumpCatalogVersion } from '../organization/service.js';

export type ProductInput = z.infer<typeof productSchema>;
export type ProductUpdateInput = z.infer<typeof productUpdateSchema>;
type VariantInput = ProductInput['variants'][number];

export function serializeVariant(variant: Record<string, any>, includeCost = true) {
  return {
    id: String(variant._id),
    productId: String(variant.productId),
    sku: variant.sku,
    barcode: variant.barcode ?? '',
    colorName: variant.colorName ?? '',
    sizeName: variant.sizeName ?? '',
    retailPriceMinor: variant.retailPriceMinor,
    ...(includeCost ? { costPriceMinor: variant.costPriceMinor ?? 0 } : {}),
    isActive: variant.isActive !== false,
  };
}

export function serializeProduct(
  product: Record<string, any>,
  variants: Record<string, any>[],
  names: { categoryName?: string; brandName?: string; seasonName?: string; collectionName?: string } = {},
  includeCost = true,
) {
  return {
    id: String(product._id),
    code: product.code,
    name: product.name,
    description: product.description ?? '',
    categoryId: product.categoryId ? String(product.categoryId) : '',
    categoryName: names.categoryName ?? '',
    brandId: product.brandId ? String(product.brandId) : '',
    brandName: names.brandName ?? '',
    seasonId: product.seasonId ? String(product.seasonId) : '',
    seasonName: names.seasonName ?? '',
    collectionId: product.collectionId ? String(product.collectionId) : '',
    collectionName: names.collectionName ?? '',
    style: product.style ?? '',
    model: product.model ?? '',
    status: product.status,
    taxRateBp: product.taxRateBp ?? null,
    imageFileId: product.imageFileId ? String(product.imageFileId) : '',
    variants: variants.map((variant) => serializeVariant(variant, includeCost)),
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  };
}

export async function productNameMaps(products: Record<string, any>[]) {
  const ids = (field: string) =>
    products.map((p) => p[field]).filter((value) => value !== null && value !== undefined);
  const [categories, brands, seasons, collections] = await Promise.all([
    CategoryModel.find({ _id: { $in: ids('categoryId') } }).lean(),
    BrandModel.find({ _id: { $in: ids('brandId') } }).lean(),
    SeasonModel.find({ _id: { $in: ids('seasonId') } }).lean(),
    CollectionModel.find({ _id: { $in: ids('collectionId') } }).lean(),
  ]);
  return {
    category: new Map(categories.map((c) => [String(c._id), c.name])),
    brand: new Map(brands.map((b) => [String(b._id), b.name])),
    season: new Map(seasons.map((s) => [String(s._id), s.name])),
    collection: new Map(collections.map((c) => [String(c._id), c.name])),
  };
}

export function namesFor(
  product: Record<string, any>,
  maps: Awaited<ReturnType<typeof productNameMaps>>,
) {
  return {
    categoryName: product.categoryId ? maps.category.get(String(product.categoryId)) : undefined,
    brandName: product.brandId ? maps.brand.get(String(product.brandId)) : undefined,
    seasonName: product.seasonId ? maps.season.get(String(product.seasonId)) : undefined,
    collectionName: product.collectionId ? maps.collection.get(String(product.collectionId)) : undefined,
  };
}

async function assertReferences(input: {
  categoryId?: string | null;
  brandId?: string | null;
  seasonId?: string | null;
  collectionId?: string | null;
  session?: ClientSession;
}) {
  const checks: Array<Promise<unknown>> = [];
  const session = input.session ?? null;
  if (input.categoryId) {
    checks.push(
      CategoryModel.exists({ _id: input.categoryId })
        .session(session)
        .then((found) => {
          if (!found) throw badRequest('التصنيف المحدد غير موجود', 'CATEGORY_NOT_FOUND');
        }),
    );
  }
  if (input.brandId) {
    checks.push(
      BrandModel.exists({ _id: input.brandId })
        .session(session)
        .then((found) => {
          if (!found) throw badRequest('العلامة التجارية المحددة غير موجودة', 'BRAND_NOT_FOUND');
        }),
    );
  }
  if (input.seasonId) {
    checks.push(
      SeasonModel.exists({ _id: input.seasonId })
        .session(session)
        .then((found) => {
          if (!found) throw badRequest('الموسم المحدد غير موجود', 'SEASON_NOT_FOUND');
        }),
    );
  }
  if (input.collectionId) {
    checks.push(
      CollectionModel.exists({ _id: input.collectionId })
        .session(session)
        .then((found) => {
          if (!found) throw badRequest('المجموعة المحددة غير موجودة', 'COLLECTION_NOT_FOUND');
        }),
    );
  }
  await Promise.all(checks);
}

function ean13CheckDigit(base12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const digit = Number(base12[i]);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  return String((10 - (sum % 10)) % 10);
}

export async function generateInternalBarcode(session?: ClientSession): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const seq = await nextCounter('variant_barcode_internal', session);
    const body = `2${String(seq).padStart(11, '0').slice(-11)}`;
    const barcode = `${body}${ean13CheckDigit(body)}`;
    const exists = await VariantModel.exists({ barcode }).session(session ?? null);
    if (!exists) return barcode;
  }
  throw conflict('تعذر توليد باركود فريد', 'BARCODE_GENERATION_FAILED');
}

async function nextSku(session: ClientSession): Promise<string> {
  const seq = await nextCounter('variant_sku', session);
  return `SKU-${String(seq).padStart(6, '0')}`;
}

function cleanBarcode(value: string | undefined | null): string | undefined {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed.length > 0 ? trimmed : undefined;
}

async function assertSkuBarcodeFree(
  sku: string | undefined,
  barcode: string | undefined,
  excludeVariantId: string | undefined,
  session: ClientSession,
): Promise<void> {
  const exclude = excludeVariantId ? { _id: { $ne: excludeVariantId } } : {};
  if (sku) {
    const dupSku = await VariantModel.findOne({ sku: sku.toUpperCase(), ...exclude }).session(session);
    if (dupSku) throw conflict(`رمز التخزين ${sku} مستخدم بالفعل`, 'DUPLICATE_SKU');
  }
  if (barcode) {
    const dupBarcode = await VariantModel.findOne({ barcode, ...exclude }).session(session);
    if (dupBarcode) throw conflict(`الباركود ${barcode} مستخدم بالفعل`, 'DUPLICATE_BARCODE');
  }
}

async function createVariant(
  productId: unknown,
  input: VariantInput,
  userId: string,
  session: ClientSession,
  index: number,
) {
  const sku = input.sku?.trim() ? input.sku.trim().toUpperCase() : await nextSku(session);
  const barcode = cleanBarcode(input.barcode) ?? (await generateInternalBarcode(session));
  await assertSkuBarcodeFree(sku, barcode, undefined, session);
  const [variant] = await VariantModel.create(
    [
      {
        productId,
        sku,
        barcode,
        colorName: input.colorName?.trim() || undefined,
        sizeName: input.sizeName?.trim() || undefined,
        retailPriceMinor: input.retailPriceMinor,
        costPriceMinor: input.costPriceMinor ?? 0,
        isActive: input.isActive !== false,
        attributes: input.attributes,
        createdBy: userId,
      },
    ],
    { session },
  );
  void index;
  return variant!;
}

export async function createProduct(input: ProductInput, userId: string, session: ClientSession) {
  await assertReferences({
    categoryId: input.categoryId,
    brandId: input.brandId,
    seasonId: input.seasonId,
    collectionId: input.collectionId,
    session,
  });

  let code = input.code?.trim().toUpperCase();
  if (!code) {
    const seq = await nextCounter('product_code', session);
    code = `P-${String(seq).padStart(6, '0')}`;
  }
  const existing = await ProductModel.findOne({ code }).session(session);
  if (existing) throw conflict('رمز المنتج مستخدم بالفعل', 'DUPLICATE_KEY');

  const [product] = await ProductModel.create(
    [
      {
        code,
        name: input.name,
        description: input.description,
        categoryId: input.categoryId,
        brandId: input.brandId,
        seasonId: input.seasonId,
        collectionId: input.collectionId,
        style: input.style,
        model: input.model,
        status: input.status,
        taxRateBp: input.taxRateBp ?? null,
        imageFileId: input.imageFileId,
        supplierId: input.supplierId,
        createdBy: userId,
      },
    ],
    { session },
  );

  const variants = [];
  for (let i = 0; i < input.variants.length; i += 1) {
    variants.push(await createVariant(product!._id, input.variants[i]!, userId, session, i));
  }
  await bumpCatalogVersion(session);
  return { product: product!, variants };
}

export async function updateProduct(
  productId: string,
  input: ProductUpdateInput,
  userId: string,
  session: ClientSession,
) {
  const product = await ProductModel.findById(productId).session(session);
  if (!product) throw notFound('المنتج غير موجود');

  await assertReferences({
    categoryId: input.categoryId,
    brandId: input.brandId,
    seasonId: input.seasonId,
    collectionId: input.collectionId,
    session,
  });

  if (input.name !== undefined) product.name = input.name;
  if (input.description !== undefined) product.description = input.description;
  if (input.categoryId !== undefined) product.categoryId = input.categoryId as never;
  if (input.brandId !== undefined) product.brandId = input.brandId as never;
  if (input.seasonId !== undefined) product.seasonId = input.seasonId as never;
  if (input.collectionId !== undefined) product.collectionId = input.collectionId as never;
  if (input.style !== undefined) product.style = input.style;
  if (input.model !== undefined) product.set('model', input.model);
  if (input.status !== undefined) product.status = input.status;
  if (input.taxRateBp !== undefined) product.taxRateBp = input.taxRateBp;
  if (input.imageFileId !== undefined) product.imageFileId = input.imageFileId as never;
  if (input.supplierId !== undefined) product.supplierId = input.supplierId as never;
  await product.save({ session });

  if (input.variants) {
    if (input.variants.length === 0) throw badRequest('يجب أن يحتوي المنتج على متغير واحد على الأقل', 'NO_VARIANTS');
    const existingVariants = await VariantModel.find({ productId }).session(session);
    const byId = new Map(existingVariants.map((v) => [String(v._id), v]));
    const keptIds = new Set<string>();

    for (const variantInput of input.variants) {
      if (variantInput.id) {
        const variant = byId.get(variantInput.id);
        if (!variant) throw badRequest('المتغير لا يخص هذا المنتج', 'VARIANT_PRODUCT_MISMATCH');
        keptIds.add(variantInput.id);
        if (variantInput.retailPriceMinor !== variant.retailPriceMinor) {
          throw badRequest('تعديل سعر البيع يتم عبر طلب تسعير معتمد فقط', 'PRICE_CHANGE_REQUIRES_REQUEST');
        }
        const nextSku = variantInput.sku?.trim() ? variantInput.sku.trim().toUpperCase() : variant.sku;
        const nextBarcode = cleanBarcode(variantInput.barcode) ?? variant.barcode ?? undefined;
        if (nextSku !== variant.sku || nextBarcode !== variant.barcode) {
          await assertSkuBarcodeFree(nextSku, nextBarcode, String(variant._id), session);
        }
        variant.sku = nextSku;
        if (nextBarcode) variant.barcode = nextBarcode;
        variant.colorName = variantInput.colorName?.trim() || undefined;
        variant.sizeName = variantInput.sizeName?.trim() || undefined;
        variant.costPriceMinor = variantInput.costPriceMinor ?? variant.costPriceMinor;
        variant.isActive = variantInput.isActive !== false;
        if (variantInput.attributes) variant.attributes = variantInput.attributes;
        // لا يُعدَّل سعر البيع هنا: تغيير الأسعار يتم عبر طلبات التسعير المعتمدة فقط
        await variant.save({ session });
      } else {
        const created = await createVariant(product._id, variantInput, userId, session, 0);
        keptIds.add(String(created._id));
      }
    }
    for (const variant of existingVariants) {
      if (!keptIds.has(String(variant._id)) && variant.isActive) {
        variant.isActive = false;
        await variant.save({ session });
      }
    }
  }

  await bumpCatalogVersion(session);
  const variants = await VariantModel.find({ productId }).sort({ createdAt: 1 }).session(session);
  return { product: product.toObject(), variants: variants.map((v) => v.toObject()) };
}

export async function getProductWithVariants(productId: string, includeCost = true) {
  const product = await ProductModel.findById(productId).lean();
  if (!product) throw notFound('المنتج غير موجود');
  const variants = await VariantModel.find({ productId: product._id }).sort({ createdAt: 1 }).lean();
  const maps = await productNameMaps([product]);
  return serializeProduct(product, variants, namesFor(product, maps), includeCost);
}
