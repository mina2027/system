import type { DB } from '../db/database.js';
import { getMeta, getMetaInt, setMeta } from '../db/migrations.js';
import type {
  DeviceInfo,
  EnrollmentInput,
  EnrollmentResult,
  EnrollmentStatus,
} from '../../shared/types.js';
import { applyBootstrap, getDeviceInfo, type BootstrapPayload } from '../core/bootstrap.js';
import { badRequest, toPosError } from '../core/errors.js';
import { toInt } from '../core/util.js';
import { ApiError, SyncApiClient, normalizeBaseUrl } from '../net/api-client.js';
import type { SyncEngine } from './sync-engine.js';

export function getEnrollmentStatus(db: DB): EnrollmentStatus {
  const device = getDeviceInfo(db);
  const token = getMeta(db, 'device_token');
  const baseUrl = getMeta(db, 'base_url') ?? '';
  return {
    enrolled: Boolean(device && token),
    device: device ?? undefined,
    baseUrl,
    configuredBaseUrl: baseUrl,
  };
}

export interface EnrollContext {
  appVersion: string;
  platform: string;
  engine: SyncEngine;
}

export async function enrollDevice(db: DB, input: EnrollmentInput, ctx: EnrollContext): Promise<EnrollmentResult> {
  let baseUrl: string;
  try {
    baseUrl = normalizeBaseUrl(input.baseUrl);
  } catch (error) {
    throw badRequest(toPosError(error).message, 'INVALID_BASE_URL');
  }
  const code = String(input.code ?? '').trim().toUpperCase();
  if (!code) throw badRequest('رمز التسجيل مطلوب', 'ENROLLMENT_CODE_REQUIRED');

  const existingDevice = getMeta(db, 'device');
  if (existingDevice && getMeta(db, 'device_token')) {
    throw badRequest('هذا الجهاز مسجل بالفعل', 'DEVICE_ALREADY_ENROLLED');
  }

  let enrollment;
  try {
    enrollment = await SyncApiClient.enroll(baseUrl, {
      enrollmentCode: code,
      deviceInfo: {
        name: input.deviceName?.trim() || `نقطة بيع ${ctx.platform}`,
        platform: ctx.platform,
        appVersion: ctx.appVersion,
      },
      appVersion: ctx.appVersion,
    });
  } catch (error) {
    if (error instanceof ApiError) {
      const messages: Record<string, string> = {
        ENROLLMENT_CODE_INVALID: 'رمز التسجيل غير صحيح',
        ENROLLMENT_CODE_EXPIRED: 'انتهت صلاحية رمز التسجيل؛ اطلب رمزاً جديداً من الإدارة',
        DEVICE_REVOKED: 'تم إلغاء هذا الجهاز ولا يمكن تسجيله',
        DEVICE_SUSPENDED: 'الجهاز موقوف؛ تواصل مع الإدارة',
        DEVICE_ALREADY_ENROLLED: 'تم تسجيل هذا الجهاز بالفعل',
        NETWORK_ERROR: error.message,
      };
      throw badRequest(messages[error.code] ?? error.message ?? 'تعذر تسجيل الجهاز', error.code);
    }
    throw error;
  }

  const deviceInfo: DeviceInfo = {
    id: String(enrollment.device.id),
    code: String(enrollment.device.code ?? ''),
    name: String(enrollment.device.name ?? input.deviceName?.trim() ?? ''),
    branchId: String(enrollment.device.branchId ?? ''),
    branchName: String(enrollment.device.branchName ?? ''),
    registrationSeq: toInt(enrollment.device.registrationSeq),
  };

  // حفظ بيانات التسجيل (يُخزن الرمز السري للجهاز محلياً في قاعدة البيانات المشفرة)
  const save = db.transaction(() => {
    setMeta(db, 'base_url', baseUrl);
    setMeta(db, 'device_token', enrollment.token);
    setMeta(db, 'device', JSON.stringify(deviceInfo));
    setMeta(db, 'public_key', enrollment.publicKey);
    setMeta(db, 'contract_version', String(enrollment.contractVersion ?? 1));
    setMeta(db, 'schema_version', String(enrollment.schemaVersion ?? 1));
    setMeta(db, 'enrolled_at', new Date().toISOString());
  });
  save();

  let cashierCount = 0;
  let bootstrapOk = true;
  try {
    const client = new SyncApiClient({ baseUrl, token: enrollment.token });
    const payload = (await client.bootstrap()) as BootstrapPayload;
    applyBootstrap(db, payload);
    cashierCount = Number((db.prepare('SELECT COUNT(*) AS c FROM cashiers').get() as { c: number }).c) || 0;
  } catch {
    bootstrapOk = false;
  }

  ctx.engine.runtime.online = true;
  if (bootstrapOk) {
    try {
      await ctx.engine.runOnce();
    } catch {
      // لا نُفشل التسجيل إذا فشلت أول مزامنة؛ ستعيد المحاولة تلقائياً
    }
  }

  return {
    device: deviceInfo,
    publicKey: enrollment.publicKey,
    contractVersion: toInt(enrollment.contractVersion, 1),
    schemaVersion: toInt(enrollment.schemaVersion, 1),
    serverTime: enrollment.serverTime,
    cashierCount,
  };
}

export function setBaseUrl(db: DB, baseUrlInput: string): string {
  let baseUrl: string;
  try {
    baseUrl = normalizeBaseUrl(baseUrlInput);
  } catch (error) {
    throw badRequest(toPosError(error).message, 'INVALID_BASE_URL');
  }
  setMeta(db, 'base_url', baseUrl);
  return baseUrl;
}

export function getLastEnrollmentInfo(db: DB): {
  catalogVersion: number;
  contractVersion: number;
  schemaVersion: number;
  enrolledAt: string | null;
} {
  return {
    catalogVersion: getMetaInt(db, 'catalog_version', 0),
    contractVersion: getMetaInt(db, 'contract_version', 1),
    schemaVersion: getMetaInt(db, 'schema_version', 1),
    enrolledAt: getMeta(db, 'enrolled_at'),
  };
}
