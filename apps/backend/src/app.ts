import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import pinoHttpModule from 'pino-http';
import rateLimit from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { env } from './config/env.js';
import { logger } from './shared/logger.js';
import { AppError, formatZodError } from './shared/errors.js';
import { isMongoConnected } from './infrastructure/db/mongo.js';
import { getFileConnection } from './infrastructure/db/file-db.js';
import { buildOpenApiDocument } from './docs/openapi.js';

import { authRouter, rolesRouter, usersRouter } from './modules/identity/routes.js';
import { CSRF_COOKIE, CSRF_HEADER } from './modules/identity/service.js';
import { branchesRouter, settingsRouter } from './modules/organization/routes.js';
import { devicesRouter } from './modules/organization/devices.routes.js';
import { catalogRouter } from './modules/catalog/routes.js';
import { pricingRouter } from './modules/catalog/pricing.routes.js';
import { inventoryRouter } from './modules/inventory/routes.js';
import { allocationsRouter } from './modules/allocation/routes.js';
import { salesRouter } from './modules/sales/routes.js';
import { customerGroupsRouter, customersRouter } from './modules/customers/routes.js';
import { procurementRouter, suppliersRouter } from './modules/procurement/routes.js';
import { shiftsRouter } from './modules/cash/routes.js';
import { accountingRouter } from './modules/accounting/routes.js';
import { hrRouter } from './modules/hr/routes.js';
import { filesRouter } from './modules/files/routes.js';
import { syncAdminRouter, syncDeviceRouter, syncPublicRouter } from './modules/sync/routes.js';
import { reportsRouter } from './modules/reports/routes.js';
import { dashboardRouter } from './modules/dashboard/routes.js';
import { auditRouter, jobsRouter } from './modules/system/routes.js';

const pinoHttp = pinoHttpModule as unknown as (options: Record<string, unknown>) => express.RequestHandler;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (env.TRUST_PROXY) app.set('trust proxy', 1);

  // معرف الارتباط لكل طلب (correlation id)
  app.use((req, res, next) => {
    const incoming = req.headers['x-correlation-id'];
    const id =
      typeof incoming === 'string' && /^[A-Za-z0-9._-]{8,80}$/.test(incoming) ? incoming : randomUUID();
    req.correlationId = id;
    res.setHeader('x-correlation-id', id);
    next();
  });

  app.use(
    pinoHttp({
      logger,
      quietReqLogger: true,
      genReqId: (req: any) => (req as Request).correlationId ?? randomUUID(),
      customLogLevel: (_req: any, res: any, err: any) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
      autoLogging: {
        ignore: (req: any) => {
          const url = (req.url as string) ?? '';
          return url === '/health/live' || url === '/health/ready' || env.IS_TEST;
        },
      },
      customProps: (req: any) => ({ correlationId: (req as Request).correlationId }),
      serializers: {
        req: (req: any) => ({ method: req.method, url: req.url }),
        res: (res: any) => ({ statusCode: res.statusCode }),
      },
    }),
  );

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (env.CORS_ORIGIN_LIST.includes(origin)) return callback(null, true);
        if (!env.IS_PROD && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return callback(null, true);
        if (!env.IS_PROD && (origin === 'file://' || origin === 'null')) return callback(null, true);
        return callback(null, false);
      },
      credentials: true,
      exposedHeaders: ['x-correlation-id', 'Content-Disposition', 'Content-Range'],
      allowedHeaders: ['Authorization', 'Content-Type', 'x-csrf-token', 'x-correlation-id', 'Range'],
    }),
  );

  app.use(compression());
  app.use(cookieParser());

  // فحوصات الصحة
  app.get('/health/live', (_req, res) => {
    res.json({ status: 'ok', time: new Date().toISOString() });
  });
  app.get('/health/ready', async (_req, res) => {
    let mongoOk = isMongoConnected();
    let fileOk = false;
    try {
      fileOk = getFileConnection().readyState === 1;
    } catch {
      fileOk = false;
    }
    const ready = mongoOk && fileOk;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      checks: { mongo: mongoOk, fileStorage: fileOk },
      time: new Date().toISOString(),
    });
  });

  // توثيق الواجهة
  const openApiDoc = buildOpenApiDocument();
  app.get('/api/docs.json', (_req, res) => res.json(openApiDoc));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiDoc, { customSiteTitle: 'توثيق واجهة نظام التجزئة' }));

  // محددات المعدل
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: env.IS_TEST ? 100000 : 20,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: { error: { code: 'RATE_LIMITED', message: 'محاولات كثيرة غير ناجحة. حاول مرة أخرى بعد قليل' } },
  });
  const generalLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: env.IS_TEST ? 1000000 : 1200,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'تم تجاوز الحد المسموح من الطلبات. حاول بعد قليل' } },
  });

  app.use('/api/auth/login', loginLimiter);
  app.use('/api/sync/enroll', loginLimiter);
  app.use('/api', generalLimiter);

  // حارس CSRF للطلبات المحمولة بملفات تعريف الارتباط (الكوكيز)
  app.use('/api', (req: Request, _res: Response, next: NextFunction) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const cookies = req.cookies ?? {};
    const hasSessionCookie = Boolean(cookies.erp_rt || cookies[CSRF_COOKIE]);
    if (!hasSessionCookie) return next();
    const path = req.originalUrl.split('?')[0] ?? '';
    if (path === '/api/auth/login' || path === '/api/auth/refresh') return next();
    const header = req.header(CSRF_HEADER);
    const cookie = cookies[CSRF_COOKIE];
    if (!header || !cookie || header !== cookie) {
      return next(new AppError('CSRF_FAILED', 'طلب غير موثوق (رمز الحماية غير مطابق)', 403));
    }
    next();
  });

  // محلل الجسم: ملفات الرفع المجزأ تستخدم express.raw داخل الموجّه الخاص بها
  app.use(express.json({ limit: '3mb' }));

  // المسارات
  app.use('/api/auth', authRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/roles', rolesRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/branches', branchesRouter);
  app.use('/api/devices', devicesRouter);
  app.use('/api/catalog', catalogRouter);
  app.use('/api/pricing', pricingRouter);
  app.use('/api/inventory', inventoryRouter);
  app.use('/api/allocations', allocationsRouter);
  app.use('/api/sales', salesRouter);
  app.use('/api/customers', customersRouter);
  app.use('/api/customer-groups', customerGroupsRouter);
  app.use('/api/suppliers', suppliersRouter);
  app.use('/api/procurement', procurementRouter);
  app.use('/api/shifts', shiftsRouter);
  app.use('/api/accounting', accountingRouter);
  app.use('/api/hr', hrRouter);
  app.use('/api/files', filesRouter);
  // المزامنة: المسارات العامة أولاً ثم مسارات الجهاز (توثيق لكل مسار) ثم مسارات الإدارة
  app.use('/api/sync', syncPublicRouter);
  app.use('/api/sync', syncDeviceRouter);
  app.use('/api/sync', syncAdminRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/audit', auditRouter);
  app.use('/api/jobs', jobsRouter);

  // 404
  app.use((req: Request, res: Response) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'المسار المطلوب غير موجود',
        correlationId: req.correlationId,
        path: req.originalUrl,
      },
    });
  });

  // معالج الأخطاء الموحد
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const correlationId = req.correlationId;

    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          details: err.details,
          correlationId,
        },
      });
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'بيانات المدخلات غير صالحة',
          details: formatZodError(err),
          correlationId,
        },
      });
      return;
    }

    const anyErr = err as Record<string, any>;
    if (anyErr?.code === 11000) {
      const fields = Object.keys(anyErr.keyPattern ?? anyErr.keyValue ?? {});
      res.status(409).json({
        error: {
          code: 'DUPLICATE_KEY',
          message: 'يوجد سجل مطابق بالفعل (قيمة مكررة)',
          details: { fields },
          correlationId,
        },
      });
      return;
    }
    if (anyErr?.name === 'CastError') {
      res.status(400).json({
        error: { code: 'INVALID_IDENTIFIER', message: 'معرّف غير صالح', correlationId },
      });
      return;
    }
    if (anyErr?.name === 'ValidationError' && anyErr?.errors) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'بيانات غير صالحة',
          details: Object.values(anyErr.errors).map((e: any) => ({ path: e.path, message: 'قيمة غير صالحة' })),
          correlationId,
        },
      });
      return;
    }
    if (anyErr?.type === 'entity.too.large') {
      res.status(413).json({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'حجم البيانات المرسلة يتجاوز الحد المسموح', correlationId },
      });
      return;
    }
    if (anyErr?.type === 'entity.parse.failed' || (err instanceof SyntaxError && 'body' in (err as object))) {
      res.status(400).json({
        error: { code: 'INVALID_JSON', message: 'صيغة البيانات المرسلة غير صالحة', correlationId },
      });
      return;
    }
    if (anyErr?.code === 11000 || anyErr?.codeName === 'WriteConflict' || anyErr?.hasErrorLabel?.('TransientTransactionError')) {
      res.status(409).json({
        error: { code: 'CONCURRENT_MODIFICATION', message: 'تعارض في التعديل المتزامن؛ أعد المحاولة', correlationId },
      });
      return;
    }
    // أخطاء معروفة من مكتبات خارجية (مثل رفع الملفات)
    if (anyErr?.status === 413 || anyErr?.statusCode === 413) {
      res.status(413).json({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'حجم البيانات المرسلة يتجاوز الحد المسموح', correlationId },
      });
      return;
    }

    logger.error({ err, correlationId, url: req.originalUrl, method: req.method }, 'خطأ داخلي غير متوقع');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'حدث خطأ داخلي غير متوقع. تم تسجيل المشكلة وسيتم مراجعتها',
        correlationId,
      },
    });
  });

  return app;
}
