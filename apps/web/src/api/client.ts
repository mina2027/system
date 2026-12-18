/**
 * عميل الاتصال بواجهة البرمجة المركزية.
 * - رمز الوصول يُحفظ في الذاكرة فقط (لا يُخزَّن في localStorage).
 * - رمز التحديث في كوكي httpOnly، ويُرفق مع الطلبات عبر credentials: include.
 * - عند انتهاء صلاحية رمز الوصول (401) يُجرَّب التحديث مرة واحدة تلقائياً.
 * - الطلبات غير الآمنة ترسل ترويسة CSRF المأخوذة من كوكي erp_csrf.
 */

export type QueryValue = string | number | boolean | undefined | null | Array<string | number>;

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, QueryValue>;
  /** تخطي محاولة تحديث الجلسة عند 401 (لطلبات المصادقة) */
  skipAuthRefresh?: boolean;
  signal?: AbortSignal;
}

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;
  readonly correlationId?: string;

  constructor(status: number, code: string, message: string, details?: unknown, correlationId?: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.correlationId = correlationId;
  }
}

const FALLBACK_MESSAGES: Record<number, string> = {
  400: 'بيانات الطلب غير صالحة',
  401: 'يجب تسجيل الدخول للمتابعة',
  403: 'لا تملك صلاحية تنفيذ هذا الإجراء',
  404: 'العنصر المطلوب غير موجود',
  409: 'تعارض في البيانات',
  413: 'حجم البيانات المرسل يتجاوز الحد المسموح',
  422: 'تعذر تنفيذ العملية بسبب بيانات غير صالحة',
  423: 'الحساب مقفل مؤقتاً',
  429: 'طلبات كثيرة جداً. حاول بعد قليل',
  500: 'حدث خطأ داخلي غير متوقع. تم تسجيل المشكلة وسيتم مراجعتها',
};

let accessToken: string | null = null;
let refreshInFlight: Promise<string | null> | null = null;
let onSessionExpired: (() => void) | null = null;
let onTokenChanged: ((token: string | null) => void) | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
  onTokenChanged?.(token);
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function setSessionListeners(listeners: {
  onExpired?: () => void;
  onToken?: (token: string | null) => void;
}): void {
  onSessionExpired = listeners.onExpired ?? null;
  onTokenChanged = listeners.onToken ?? null;
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.split('; ').find((part) => part.startsWith(`${name}=`));
  if (!match) return null;
  try {
    return decodeURIComponent(match.slice(name.length + 1));
  } catch {
    return null;
  }
}

function buildUrl(path: string, query?: Record<string, QueryValue>): string {
  const base = path.startsWith('/api') ? path : `/api${path.startsWith('/') ? '' : '/'}${path}`;
  if (!query) return base;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, String(item));
    } else {
      params.append(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `${base}${base.includes('?') ? '&' : '?'}${qs}` : base;
}

/** محاولة تحديث رمز الوصول باستخدام كوكي الجلسة (طلب واحد متزامن فقط) */
export function refreshAccessToken(): Promise<string | null> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const csrf = readCookie('erp_csrf') ?? '';
        const response = await fetch('/api/auth/refresh', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'x-csrf-token': csrf,
          },
          body: '{}',
        });
        if (!response.ok) {
          accessToken = null;
          return null;
        }
        const payload = (await response.json()) as { data?: { accessToken?: string } };
        const token = payload?.data?.accessToken ?? null;
        if (token) {
          accessToken = token;
          onTokenChanged?.(token);
        }
        return token;
      } catch {
        return null;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

async function parseError(response: Response): Promise<ApiClientError> {
  let parsed: any = null;
  try {
    parsed = await response.json();
  } catch {
    // جسم غير JSON
  }
  const error = parsed?.error;
  const fallback = FALLBACK_MESSAGES[response.status] ?? 'تعذر تنفيذ الطلب. حاول مرة أخرى';
  return new ApiClientError(
    response.status,
    typeof error?.code === 'string' ? error.code : 'REQUEST_FAILED',
    typeof error?.message === 'string' && error.message.trim().length > 0 ? error.message : fallback,
    error?.details,
    typeof error?.correlationId === 'string' ? error.correlationId : undefined,
  );
}

async function rawRequest(path: string, options: RequestOptions = {}, allowRetry = true): Promise<Response> {
  const method = options.method ?? 'GET';
  const url = buildUrl(path, options.query);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const isSafe = method === 'GET';
  if (!isSafe) {
    const csrf = readCookie('erp_csrf');
    if (csrf) headers['x-csrf-token'] = csrf;
  }
  let body: BodyInit | undefined;
  if (options.body !== undefined) {
    if (typeof FormData !== 'undefined' && options.body instanceof FormData) {
      body = options.body;
    } else {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body,
      credentials: 'include',
      signal: options.signal,
    });
  } catch (error) {
    if ((error as { name?: string })?.name === 'AbortError') throw error;
    throw new ApiClientError(0, 'NETWORK_ERROR', 'تعذر الاتصال بالخادم. تحقق من اتصالك بالشبكة ثم أعد المحاولة');
  }

  if (response.status === 401 && allowRetry && !options.skipAuthRefresh) {
    const refreshed = await refreshAccessToken();
    if (refreshed) return rawRequest(path, options, false);
    onSessionExpired?.();
  }
  return response;
}

/** طلب JSON يعيد محتوى data من غلاف الاستجابة */
export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await rawRequest(path, options);
  if (!response.ok) throw await parseError(response);
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  if (!text) return undefined as T;
  const payload = JSON.parse(text) as { data: T };
  return payload.data;
}

export const api = {
  get: <T>(path: string, query?: Record<string, QueryValue>, options?: Omit<RequestOptions, 'query'>) =>
    apiRequest<T>(path, { ...options, method: 'GET', query }),
  post: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'POST', body: body ?? {} }),
  put: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'PUT', body: body ?? {} }),
  patch: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'PATCH', body: body ?? {} }),
  delete: <T>(path: string, options?: Omit<RequestOptions, 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'DELETE' }),
};

/** تنزيل ملف ثنائي (PDF / Excel / مستند) مع ترويسة المصادقة */
export async function apiDownload(
  path: string,
  fallbackFilename: string,
): Promise<{ blob: Blob; filename: string }> {
  const response = await rawRequest(path, { method: 'GET' });
  if (!response.ok) throw await parseError(response);
  const blob = await response.blob();
  const disposition = response.headers.get('Content-Disposition') ?? '';
  let filename = fallbackFilename;
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  const plainMatch = /filename="?([^";]+)"?/i.exec(disposition);
  if (utf8Match?.[1]) {
    try {
      filename = decodeURIComponent(utf8Match[1]);
    } catch {
      // يبقى الاسم الاحتياطي
    }
  } else if (plainMatch?.[1]) {
    filename = plainMatch[1];
  }
  return { blob, filename };
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** تنزيل محتوى ثنائي مع ترويسة المصادقة (مثل صور الملفات المصغرة) */
export async function apiBlob(path: string): Promise<Blob> {
  const response = await rawRequest(path, { method: 'GET' });
  if (!response.ok) throw await parseError(response);
  return response.blob();
}

/** رفع جزء خام (ثنائي) من ملف إلى جلسة الرفع */
export async function apiUploadChunk(uploadId: string, index: number, chunk: Blob): Promise<Record<string, unknown>> {
  const path = `/api/files/uploads/${encodeURIComponent(uploadId)}/chunks/${index}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/octet-stream',
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const csrf = readCookie('erp_csrf');
  if (csrf) headers['x-csrf-token'] = csrf;
  const response = await fetch(path, { method: 'PUT', headers, body: chunk, credentials: 'include' });
  if (response.status === 401) {
    const refreshed = await refreshAccessToken();
    if (refreshed) return apiUploadChunk(uploadId, index, chunk);
  }
  if (!response.ok) throw await parseError(response);
  const text = await response.text();
  return text ? (JSON.parse(text) as { data: Record<string, unknown> }).data : {};
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiClientError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return 'حدث خطأ غير متوقع. حاول مرة أخرى';
}
