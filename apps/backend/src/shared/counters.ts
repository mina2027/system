import mongoose, { Schema, model, type ClientSession } from 'mongoose';

const counterSchema = new Schema(
  {
    _id: { type: String, required: true },
    value: { type: Number, required: true, default: 0 },
  },
  { versionKey: false, timestamps: true },
);

export const CounterModel =
  (mongoose.models.Counter as mongoose.Model<{ _id: string; value: number }>) ||
  model('Counter', counterSchema, 'counters');

export async function nextCounter(key: string, session?: ClientSession): Promise<number> {
  const doc = await CounterModel.findOneAndUpdate(
    { _id: key },
    { $inc: { value: 1 } },
    { upsert: true, new: true, session },
  ).lean();
  return doc?.value ?? 1;
}

export function currentYear(): number {
  return new Date().getUTCFullYear();
}

export async function nextDocumentNumber(
  kind: string,
  prefix: string,
  options: { width?: number; session?: ClientSession; date?: Date } = {},
): Promise<string> {
  const year = (options.date ?? new Date()).getUTCFullYear();
  const value = await nextCounter(`${kind}:${year}`, options.session);
  const width = options.width ?? 6;
  return `${prefix}-${year}-${String(value).padStart(width, '0')}`;
}
