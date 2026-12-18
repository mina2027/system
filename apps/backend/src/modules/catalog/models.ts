import { Schema, model, type InferSchemaType } from 'mongoose';

const categorySchema = new Schema(
  {
    code: { type: String, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    parentId: { type: Schema.Types.ObjectId, ref: 'Category', default: null },
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
categorySchema.index({ name: 1 });

export type Category = InferSchemaType<typeof categorySchema>;
export const CategoryModel = model('Category', categorySchema);

const brandSchema = new Schema(
  {
    code: { type: String, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true, unique: true },
    description: { type: String },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
export const BrandModel = model('Brand', brandSchema);

function simpleLookupSchema() {
  return new Schema(
    {
      code: { type: String, trim: true, uppercase: true },
      name: { type: String, required: true, trim: true, unique: true },
      isActive: { type: Boolean, default: true },
    },
    { timestamps: true },
  );
}
export const SeasonModel = model('Season', simpleLookupSchema());
export const CollectionModel = model('Collection', simpleLookupSchema());

const productSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    description: { type: String },
    categoryId: { type: Schema.Types.ObjectId, ref: 'Category', index: true },
    brandId: { type: Schema.Types.ObjectId, ref: 'Brand', index: true },
    seasonId: { type: Schema.Types.ObjectId, ref: 'Season' },
    collectionId: { type: Schema.Types.ObjectId, ref: 'Collection' },
    style: { type: String },
    model: { type: String },
    status: { type: String, enum: ['active', 'inactive', 'discontinued'], default: 'active', index: true },
    taxRateBp: { type: Number, default: null },
    imageFileId: { type: Schema.Types.ObjectId },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);
productSchema.index({ name: 'text', code: 'text' });
productSchema.index({ name: 1 });

export type Product = InferSchemaType<typeof productSchema>;
export const ProductModel = model('Product', productSchema);

const variantSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    sku: { type: String, required: true, unique: true, uppercase: true, trim: true },
    barcode: { type: String, trim: true },
    colorName: { type: String, trim: true },
    sizeName: { type: String, trim: true },
    retailPriceMinor: { type: Number, required: true, min: 1 },
    costPriceMinor: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true, index: true },
    attributes: { type: Schema.Types.Mixed },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);
variantSchema.index({ barcode: 1 }, { unique: true, sparse: true });
variantSchema.index({ productId: 1, isActive: 1 });

export type Variant = InferSchemaType<typeof variantSchema>;
export const VariantModel = model('Variant', variantSchema);

const priceHistorySchema = new Schema(
  {
    variantId: { type: Schema.Types.ObjectId, ref: 'Variant', required: true, index: true },
    oldPriceMinor: { type: Number, required: true },
    newPriceMinor: { type: Number, required: true },
    effectiveFrom: { type: Date, required: true },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    approvedByName: { type: String },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reason: { type: String, required: true },
    requestId: { type: Schema.Types.ObjectId, ref: 'PriceChangeRequest' },
  },
  { timestamps: true, versionKey: false },
);
priceHistorySchema.index({ variantId: 1, createdAt: -1 });

export const PriceHistoryModel = model('PriceHistory', priceHistorySchema);

const priceChangeRequestSchema = new Schema(
  {
    variantId: { type: Schema.Types.ObjectId, ref: 'Variant', required: true, index: true },
    oldPriceMinor: { type: Number, required: true },
    newPriceMinor: { type: Number, required: true },
    reason: { type: String, required: true },
    effectiveFrom: { type: Date, required: true },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    requestedByName: { type: String },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    decidedByName: { type: String },
    decidedAt: { type: Date },
    decisionNote: { type: String },
  },
  { timestamps: true },
);
priceChangeRequestSchema.index({ variantId: 1, status: 1 });

export type PriceChangeRequest = InferSchemaType<typeof priceChangeRequestSchema>;
export const PriceChangeRequestModel = model('PriceChangeRequest', priceChangeRequestSchema);
