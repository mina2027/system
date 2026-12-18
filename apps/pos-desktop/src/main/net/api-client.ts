import type { SyncBatchRequest, SyncBatchResponse } from '@erp/synchronization';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function normalizeBaseUrl(input: string): string {
  const trimmed = String(input ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new ApiError(0, 'INVALID_BASE_URL', 'عنوان الخادم يجب أن يبدأ بـ http:// أو https://');
  }
  return trimmed;
}

export interface DeviceEnrollment {
  device: {
    id: string;
    code: string;
    name: string;
    branchId: string;
    branchName: string;
    registrationSeq: number;
    enrolledAt?: string;
  };
  token: string;
  publicKey: string;
  contractVersion: number;
  schemaVersion: number;
  serverTime: string;
}

export interface AllocationAckResult {
  acknowledged: number;
  alreadyAcknowledged: number;
  notFound: string[];
}

export interface SyncStateResult {
  serverTime: string;
  device: {
    id: string;
    code: string;
    name: string;
    branchId: string;
    lastSyncSeq: number;
    status: string;
  };
  expectedSeq: number;
  pendingGrants: number;
  openConflicts: number;
  catalogVersion: number;
  lastEventAt?: string | null;
}

export interface GrantsSnapshotResult {
  serverTime: string;
  pendingGrants: Array<Record<string, unknown>>;
  activeGrants: Array<Record<string, unknown>>;
  openConflicts: Array<Record<string, unknown>>;
  expectedSeq: number;
}

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function extractError(status: number, body: unknown): ApiError {
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  const error = record && typeof record.error === 'object' ? (record.error as Record<string, unknown>) : null;
  if (error) {
    return new ApiError(
      status,
      String(error.code ?? 'API_ERROR'),
      String(error.message ?? 'خطأ من الخادم'),
      error.details,
    );
  }
  if (status === 0) {
    return new ApiError(0, 'NETWORK_ERROR', 'تعذر الاتصال بالخادم؛ تحقق من الشبكة وعنوان الخادم');
  }
  return new ApiError(status, 'API_ERROR', `خطأ من الخادم (${status})`);
}

export interface ApiClientOptions {
  baseUrl: string;
  token?: string | null;
  timeoutMs?: number;
}

export class SyncApiClient {
  readonly baseUrl: string;
  private readonly token: string | null;
  private readonly timeoutMs: number;

  constructor(options: ApiClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.token = options.token ?? null;
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  private async request<T>(method: string, path: string, body?: unknown, useAuth = true): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(useAuth && this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timer);
      const message =
        error instanceof Error && error.name === 'AbortError'
          ? 'انتهت مهلة الاتصال بالخادم'
          : 'تعذر الاتصال بالخادم؛ تحقق من الشبكة وعنوان الخادم';
      throw new ApiError(0, 'NETWORK_ERROR', message);
    }
    clearTimeout(timer);
    const parsed = await parseBody(response);
    if (!response.ok) {
      throw extractError(response.status, parsed);
    }
    if (parsed && typeof parsed === 'object' && 'data' in (parsed as Record<string, unknown>)) {
      return (parsed as { data: T }).data;
    }
    return parsed as T;
  }

  static async enroll(
    baseUrl: string,
    input: { enrollmentCode: string; deviceInfo?: Record<string, unknown>; appVersion?: string },
  ): Promise<DeviceEnrollment> {
    const client = new SyncApiClient({ baseUrl });
    return client.request<DeviceEnrollment>('POST', '/api/sync/enroll', input, false);
  }

  async bootstrap(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('GET', '/api/sync/bootstrap');
  }

  async events(batch: SyncBatchRequest): Promise<SyncBatchResponse> {
    return this.request<SyncBatchResponse>('POST', '/api/sync/events', batch);
  }

  async state(): Promise<SyncStateResult> {
    return this.request<SyncStateResult>('GET', '/api/sync/state');
  }

  async grants(): Promise<GrantsSnapshotResult> {
    return this.request<GrantsSnapshotResult>('GET', '/api/sync/grants');
  }

  async allocationAck(grantIds: string[]): Promise<AllocationAckResult> {
    return this.request<AllocationAckResult>('POST', '/api/sync/allocation-ack', { grantIds });
  }
}

/** فحص سريع لتوفر الخادم (GET /health) */
export async function pingServer(baseUrl: string, timeoutMs = 4000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${normalizeBaseUrl(baseUrl)}/health`, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
