import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import {
  bearer,
  expectError,
  expectOk,
  login,
  startTestApp,
  stopTestApp,
  uniqueSuffix,
  type AuthSession,
} from './helpers.js';

let app: Express;
let admin: AuthSession;

function parseSetCookies(setCookies: string[] | undefined): Record<string, { value: string; raw: string }> {
  const result: Record<string, { value: string; raw: string }> = {};
  for (const raw of setCookies ?? []) {
    const [pair] = raw.split(';');
    if (!pair) continue;
    const index = pair.indexOf('=');
    if (index < 0) continue;
    const name = pair.slice(0, index).trim();
    result[name] = { value: decodeURIComponent(pair.slice(index + 1).trim()), raw };
  }
  return result;
}

function cookieHeader(cookies: { rt?: string; csrf?: string }): string {
  const parts: string[] = [];
  if (cookies.rt) parts.push(`erp_rt=${cookies.rt}`);
  if (cookies.csrf) parts.push(`erp_csrf=${cookies.csrf}`);
  return parts.join('; ');
}

async function createUser(options: {
  roleCodes: string[];
  password?: string;
  isActive?: boolean;
  branchIds?: string[];
}): Promise<{ id: string; username: string; password: string }> {
  const username = `u_${uniqueSuffix('x').toLowerCase()}`;
  const password = options.password ?? 'User@Pass12345';
  const created = expectOk(
    await request(app)
      .post('/api/users')
      .set(bearer(admin.token))
      .send({
        username,
        fullName: `مستخدم اختبار ${username}`,
        password,
        roleCodes: options.roleCodes,
        branchIds: options.branchIds ?? [],
        isActive: options.isActive ?? true,
      }),
    201,
  );
  return { id: created.id, username, password };
}

describe('الأمان: المصادقة، الجلسات المتجددة، CSRF، قفل الحساب، الصلاحيات، رؤوس الحماية', () => {
  beforeAll(async () => {
    app = await startTestApp();
    admin = await login(app);
  });

  afterAll(async () => {
    await stopTestApp();
  });

  it('فحوصات الصحة، التوثيق، رؤوس الحماية، CORS، وأخطاء عربية موحدة', async () => {
    const live = await request(app).get('/health/live');
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('ok');
    const ready = await request(app).get('/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('ready');
    expect(ready.body.checks.mongo).toBe(true);
    expect(ready.body.checks.fileStorage).toBe(true);

    const docs = await request(app).get('/api/docs.json');
    expect(docs.status).toBe(200);
    expect(docs.body.openapi).toMatch(/^3\./);
    expect(Object.keys(docs.body.paths).length).toBeGreaterThan(20);

    // رؤوس الحماية ومعرّف الارتباط
    const me = await request(app).get('/api/auth/me').set(bearer(admin.token));
    expect(me.status).toBe(200);
    expect(me.headers['x-powered-by']).toBeUndefined();
    expect(me.headers['x-content-type-options']).toBe('nosniff');
    expect(me.headers['x-frame-options']).toBeTruthy();
    expect(me.headers['x-correlation-id']).toBeTruthy();
    // معرّف ارتباط مخصص يُعاد كما هو إن كان صالحاً
    const custom = await request(app).get('/health/live').set('x-correlation-id', 'corr-12345678');
    expect(custom.headers['x-correlation-id']).toBe('corr-12345678');

    // CORS: أصل مسموح يُردّ، وأصل غريب لا يُمنح وصولاً
    const allowedOrigin = await request(app).get('/health/live').set('Origin', 'http://localhost:5173');
    expect(allowedOrigin.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const blockedOrigin = await request(app).get('/health/live').set('Origin', 'https://evil.example');
    expect(blockedOrigin.headers['access-control-allow-origin']).toBeUndefined();

    // مسار غير موجود → 404 عربي
    const missing = await request(app).get('/api/does-not-exist');
    const missingError = expectError(missing, 404, 'NOT_FOUND');
    expect(missingError.message).toBe('المسار المطلوب غير موجود');
    expect(missingError.correlationId).toBeTruthy();

    // تحقق المدخلات → 400 مع تفاصيل عربية
    const invalidLogin = await request(app).post('/api/auth/login').send({ username: '' });
    const validation = expectError(invalidLogin, 400, 'VALIDATION_ERROR');
    expect(Array.isArray(validation.details)).toBe(true);
    expect(validation.details.some((d: any) => d.path === 'password')).toBe(true);
    expect(validation.message).toBe('بيانات المدخلات غير صالحة');
    // JSON غير صالح
    const badJson = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"username": "admin", ');
    expectError(badJson, 400, 'INVALID_JSON');
  });

  it('يتطلب مصادقة صالحة على المسارات المحمية ويرفض الرموز المفقودة أو المعبث بها أو المنتهية', async () => {
    const protectedPaths = [
      '/api/auth/me',
      '/api/users',
      '/api/roles',
      '/api/settings',
      '/api/branches',
      '/api/devices',
      '/api/catalog/products',
      '/api/inventory/balances',
      '/api/allocations/grants',
      '/api/sales/invoices',
      '/api/customers',
      '/api/suppliers',
      '/api/procurement/suppliers',
      '/api/shifts',
      '/api/accounting/accounts',
      '/api/hr/employees',
      '/api/files',
      '/api/sync/overview',
      '/api/reports/sales-summary',
      '/api/dashboard/summary',
      '/api/audit',
      '/api/jobs',
    ];
    for (const path of protectedPaths) {
      const res = await request(app).get(path);
      expect(res.status, `GET ${path} must require auth`).toBe(401);
      expect(res.body.error.code, `GET ${path} error code`).toBe('UNAUTHORIZED');
      expect(typeof res.body.error.message).toBe('string');
    }
    // رموز غير صالحة
    expectError(await request(app).get('/api/auth/me').set(bearer('garbage')), 401);
    const tampered = `${admin.token.slice(0, -3)}abc`;
    const tamperedRes = await request(app).get('/api/auth/me').set(bearer(tampered));
    expect(tamperedRes.status).toBe(401);
    // ترويسة بلا Bearer
    expectError(await request(app).get('/api/auth/me').set('Authorization', admin.token), 401);
    // رمز مستخدم لا يصلح لمسارات الجهاز والعكس
    expectError(await request(app).get('/api/sync/bootstrap').set(bearer(admin.token)), 401);
    // /api/auth/me يعيد المستخدم مع صلاحياته وأدواره
    const me = expectOk(await request(app).get('/api/auth/me').set(bearer(admin.token)));
    expect(me.user.username).toBe('admin');
    expect(me.user.roleCodes).toContain('admin');
    expect(me.user.permissions).toContain('users.write');
    expect(me.user.passwordHash).toBeUndefined();
  });

  it('كوكيز آمنة، حارس CSRF على الطلبات غير الآمنة، ودوران رمز التحديث مع كشف إعادة الاستخدام', async () => {
    const session = await login(app);
    const cookies = parseSetCookies(session.setCookies);
    // خصائص كوكيز الجلسة
    expect(cookies.erp_rt).toBeTruthy();
    expect(cookies.erp_csrf).toBeTruthy();
    expect(cookies.erp_rt!.raw).toMatch(/HttpOnly/i);
    expect(cookies.erp_rt!.raw).toMatch(/Path=\/api\/auth/);
    expect(cookies.erp_rt!.raw).toMatch(/SameSite=(Strict|Lax)/i);
    expect(cookies.erp_csrf!.raw).not.toMatch(/HttpOnly/i);
    expect(cookies.erp_csrf!.raw).toMatch(/Path=\//);
    expect(session.csrf).toBe(cookies.erp_csrf!.value);
    const rt = cookies.erp_rt!.value;
    const csrf = cookies.erp_csrf!.value;
    const allCookies = cookieHeader({ rt, csrf });

    // POST بكوكيز دون ترويسة CSRF → 403
    const customerBody = { name: 'عميل اختبار الحماية', phone: `010${Date.now().toString().slice(-8)}` };
    const noHeader = await request(app)
      .post('/api/customers')
      .set('Cookie', allCookies)
      .send(customerBody);
    expectError(noHeader, 403, 'CSRF_FAILED');
    // ترويسة خاطئة → 403
    const wrongHeader = await request(app)
      .post('/api/customers')
      .set('Cookie', allCookies)
      .set('x-csrf-token', 'wrong-token')
      .send(customerBody);
    expectError(wrongHeader, 403, 'CSRF_FAILED');
    // ترويسة مطابقة مع Bearer → ينجح
    const accepted = await request(app)
      .post('/api/customers')
      .set('Cookie', allCookies)
      .set('x-csrf-token', csrf)
      .set(bearer(session.token))
      .send(customerBody);
    expectOk(accepted, 201);
    // الكوكيز وحدها (دون Bearer) لا تُصادِق على المسارات المحمية رغم تطابق CSRF
    const cookieOnly = await request(app)
      .post('/api/customers')
      .set('Cookie', allCookies)
      .set('x-csrf-token', csrf)
      .send(customerBody);
    expectError(cookieOnly, 401, 'UNAUTHORIZED');
    // قراءة GET بالكوكيز + Bearer دون ترويسة CSRF مسموحة
    expectOk(
      await request(app).get('/api/customers').set('Cookie', allCookies).set(bearer(session.token)),
    );
    // طلب Bearer فقط بلا كوكيز لا يتأثر بحارس CSRF
    expectOk(
      await request(app)
        .post('/api/customers')
        .set(bearer(session.token))
        .send({ name: 'عميل Bearer', phone: `011${Date.now().toString().slice(-8)}` }),
      201,
    );
    // كوكي CSRF وحده دون جلسة يكفي لتفعيل الحارس
    const csrfOnly = await request(app)
      .post('/api/customers')
      .set('Cookie', `erp_csrf=${csrf}`)
      .send(customerBody);
    expectError(csrfOnly, 403, 'CSRF_FAILED');

    // ---- تدوير رمز التحديث ----
    // تحديث دون ترويسة CSRF → 403
    expectError(
      await request(app).post('/api/auth/refresh').set('Cookie', allCookies).send({}),
      403,
      'CSRF_FAILED',
    );
    // تحديث بترويسة خاطئة → 403
    expectError(
      await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', allCookies)
        .set('x-csrf-token', 'nope')
        .send({}),
      403,
      'CSRF_FAILED',
    );
    // تحديث صحيح → رمز وصول جديد وكوكيز جديدة
    const refreshed = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', allCookies)
      .set('x-csrf-token', csrf)
      .send({});
    const refreshedData = expectOk(refreshed);
    expect(refreshedData.accessToken).toBeTruthy();
    expect(refreshedData.csrfToken).not.toBe(csrf);
    // الرمز المُجدَّد يعمل
    expectOk(await request(app).get('/api/auth/me').set(bearer(refreshedData.accessToken)));
    const newCookies = parseSetCookies(refreshed.headers['set-cookie'] as unknown as string[]);
    const rt2 = newCookies.erp_rt!.value;
    const csrf2 = newCookies.erp_csrf!.value;
    expect(rt2).not.toBe(rt);
    expect(csrf2).not.toBe(csrf);
    // رمز الوصول الجديد يعمل
    expectOk(await request(app).get('/api/auth/me').set(bearer(refreshedData.accessToken)));

    // إعادة استخدام رمز التحديث القديم → 401 وكشف إعادة الاستخدام يلغي كل الجلسات
    const reuse = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookieHeader({ rt, csrf }))
      .set('x-csrf-token', csrf)
      .send({});
    expectError(reuse, 401, 'SESSION_REVOKED');
    // الجلسة الجديدة أُلغيت أيضاً نتيجة كشف إعادة الاستخدام
    const afterReuse = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookieHeader({ rt: rt2, csrf: csrf2 }))
      .set('x-csrf-token', csrf2)
      .send({});
    expectError(afterReuse, 401, 'SESSION_REVOKED');

    // تسجيل خروج يلغي الجلسة
    const s3 = await login(app);
    const c3 = parseSetCookies(s3.setCookies);
    const logout = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', cookieHeader({ rt: c3.erp_rt!.value, csrf: c3.erp_csrf!.value }))
      .set('x-csrf-token', c3.erp_csrf!.value)
      .send({});
    expectOk(logout);
    const afterLogout = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookieHeader({ rt: c3.erp_rt!.value, csrf: c3.erp_csrf!.value }))
      .set('x-csrf-token', c3.erp_csrf!.value)
      .send({});
    expectError(afterLogout, 401, 'SESSION_REVOKED');
    // التحديث دون كوكي جلسة → 401
    expectError(
      await request(app).post('/api/auth/refresh').set('x-csrf-token', 'x').send({}),
      401,
      'UNAUTHORIZED',
    );
  });

  it('قفل الحساب بعد 5 محاولات فاشلة لمدة 15 دقيقة، وتعطيل الحساب يمنع الدخول', async () => {
    const { UserModel } = await import('../src/modules/identity/models.js');
    const { AuditLogModel } = await import('../src/modules/identity/models.js');
    const user = await createUser({ roleCodes: ['cashier'] });

    // كلمة مرور خاطئة 4 مرات → 401 بدون قفل
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ username: user.username, password: 'Wrong@Pass12345' });
      expectError(res, 401, 'INVALID_CREDENTIALS');
      const state = await UserModel.findById(user.id).lean();
      expect(state!.failedLoginAttempts).toBe(attempt);
      expect(state!.lockedUntil ?? null).toBeNull();
    }
    // المحاولة الخامسة → 401 ثم قفل
    expectError(
      await request(app).post('/api/auth/login').send({ username: user.username, password: 'Wrong@Pass12345' }),
      401,
      'INVALID_CREDENTIALS',
    );
    const locked = await UserModel.findById(user.id).lean();
    expect(locked!.lockedUntil).toBeTruthy();
    expect(locked!.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 14 * 60 * 1000);
    expect(locked!.failedLoginAttempts).toBe(0);

    // حتى كلمة المرور الصحيحة مرفوضة أثناء القفل
    const duringLock = await request(app)
      .post('/api/auth/login')
      .send({ username: user.username, password: user.password });
    const lockError = expectError(duringLock, 423, 'ACCOUNT_LOCKED');
    expect(lockError.message).toContain('دقيقة');

    // سجل التدقيق يحتوي محاولات الفشل
    const failedAudits = await AuditLogModel.countDocuments({
      action: 'login_failed',
      entityId: user.id,
      'after.reason': 'bad_password',
    });
    expect(failedAudits).toBe(5);

    // بعد انتهاء مدة القفل يمكن الدخول
    await UserModel.updateOne({ _id: user.id }, { $set: { lockedUntil: new Date(Date.now() - 1000) } });
    const success = await login(app, user.username, user.password);
    expect(success.user.username).toBe(user.username);
    expect(success.user.mustChangePassword).toBe(true);

    // مستخدم غير موجود → نفس رسالة 401 دون كشف الوجود
    const unknown = await request(app)
      .post('/api/auth/login')
      .send({ username: `ghost_${uniqueSuffix('g').toLowerCase()}`, password: 'Wrong@Pass12345' });
    const unknownError = expectError(unknown, 401, 'INVALID_CREDENTIALS');
    expect(unknownError.message).toBe('اسم المستخدم أو كلمة المرور غير صحيحة');

    // حساب موقوف → 403 ACCOUNT_DISABLED
    const inactive = await createUser({ roleCodes: ['cashier'], isActive: false });
    const inactiveLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: inactive.username, password: inactive.password });
    expectError(inactiveLogin, 403, 'ACCOUNT_DISABLED');
  });

  it('تغيير كلمة المرور يُبطل الرموز والجلسات القديمة ويُلزم بكلمة مرور مختلفة', async () => {
    const user = await createUser({ roleCodes: ['cashier'] });
    const session = await login(app, user.username, user.password);
    const newPassword = 'BrandNew@Pass98765';

    // كلمة حالية خاطئة
    expectError(
      await request(app)
        .post('/api/auth/change-password')
        .set(bearer(session.token))
        .send({ currentPassword: 'Wrong@Pass12345', newPassword }),
      400,
      'INVALID_CURRENT_PASSWORD',
    );
    // كلمة جديدة مطابقة للحالية → رفض
    const same = await request(app)
      .post('/api/auth/change-password')
      .set(bearer(session.token))
      .send({ currentPassword: user.password, newPassword: user.password });
    expect(same.status).toBe(400);
    expect(same.body.error.code).toBeTruthy();
    // تغيير ناجح
    const changed = await request(app)
      .post('/api/auth/change-password')
      .set(bearer(session.token))
      .send({ currentPassword: user.password, newPassword });
    expectOk(changed);
    // الرمز القديم لم يعد صالحاً
    const oldToken = await request(app).get('/api/auth/me').set(bearer(session.token));
    expectError(oldToken, 401, 'TOKEN_REVOKED');
    // جلسة التحديث القديمة أُلغيت
    const cookies = parseSetCookies(session.setCookies);
    const refreshOld = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookieHeader({ rt: cookies.erp_rt!.value, csrf: cookies.erp_csrf!.value }))
      .set('x-csrf-token', cookies.erp_csrf!.value)
      .send({});
    expectError(refreshOld, 401, 'SESSION_REVOKED');
    // كلمة المرور القديمة لم تعد تعمل والجديدة تعمل
    expectError(
      await request(app).post('/api/auth/login').send({ username: user.username, password: user.password }),
      401,
      'INVALID_CREDENTIALS',
    );
    const relogin = await login(app, user.username, newPassword);
    expect(relogin.user.mustChangePassword).toBe(false);
  });

  it('RBAC: الدور المحدود يُمنع من صلاحيات الإدارة ويُسمح له بصلاحياته فقط، وتعطيل المستخدم يلغي وصوله', async () => {
    const cashier = await createUser({ roleCodes: ['cashier'] });
    const cashierSession = await login(app, cashier.username, cashier.password);

    // مسموح للكاشير: قراءة العملاء وإنشاء عميل
    expectOk(await request(app).get('/api/customers').set(bearer(cashierSession.token)));
    const createdCustomer = await request(app)
      .post('/api/customers')
      .set(bearer(cashierSession.token))
      .send({ name: 'عميل أنشأه الكاشير', phone: `012${Date.now().toString().slice(-8)}` });
    expectOk(createdCustomer, 201);

    // ممنوع: إدارة المستخدمين والأدوار والإعدادات والفروع والمحاسبة والتدقيق والوظائف
    const forbiddenRequests: Array<{ method: 'get' | 'post' | 'put' | 'delete' | 'patch'; path: string; body?: Record<string, unknown> }> = [
      { method: 'get', path: '/api/users' },
      { method: 'post', path: '/api/users', body: { username: 'hacker', fullName: 'مخترق', password: 'Hacker@Pass12345', roleCodes: ['admin'] } },
      { method: 'get', path: '/api/roles' },
      { method: 'post', path: '/api/roles', body: { code: 'super', name: 'دور خارق', permissions: ['users.write'] } },
      { method: 'get', path: '/api/settings/company' },
      { method: 'put', path: '/api/settings/company', body: { companyName: 'تلاعب' } },
      { method: 'post', path: '/api/branches', body: { code: 'HACK', name: 'فرع مخترق' } },
      { method: 'get', path: '/api/accounting/accounts' },
      { method: 'post', path: '/api/accounting/journal', body: {} },
      { method: 'get', path: '/api/audit' },
      { method: 'get', path: '/api/jobs' },
      { method: 'post', path: '/api/accounting/periods/64b000000000000000000000/close', body: {} },
      { method: 'get', path: '/api/allocations/grants' },
    ];
    for (const item of forbiddenRequests) {
      const res = await (request(app) as any)[item.method](item.path)
        .set(bearer(cashierSession.token))
        .send(item.body ?? {});
      expect(res.status, `${item.method.toUpperCase()} ${item.path}`).toBe(403);
      expect(res.body.error.code, `${item.method.toUpperCase()} ${item.path}`).toBe('FORBIDDEN');
      expect(typeof res.body.error.message, `${item.method.toUpperCase()} ${item.path}`).toBe('string');
      expect(res.body.error.message.length, `${item.method.toUpperCase()} ${item.path}`).toBeGreaterThan(3);
      // الرسالة عربية (تحتوي حروفاً عربية)
      expect(/[\u0600-\u06FF]/.test(res.body.error.message)).toBe(true);
    }

    // مدير (manager) يقرأ المستخدمين لكنه لا يستطيع إنشاءهم أو تعديل الإعدادات أو الأدوار أو إغلاق الفترة
    const manager = await createUser({ roleCodes: ['manager'] });
    const managerSession = await login(app, manager.username, manager.password);
    expectOk(await request(app).get('/api/users').set(bearer(managerSession.token)));
    expectError(
      await request(app)
        .post('/api/users')
        .set(bearer(managerSession.token))
        .send({ username: 'created_by_manager', fullName: 'مستخدم', password: 'User@Pass12345', roleCodes: ['cashier'] }),
      403,
      'FORBIDDEN',
    );
    expectError(
      await request(app)
        .post('/api/roles')
        .set(bearer(managerSession.token))
        .send({ code: 'manager_made', name: 'دور', permissions: [] }),
      403,
      'FORBIDDEN',
    );
    expectError(
      await request(app)
        .put('/api/settings/company')
        .set(bearer(managerSession.token))
        .send({ companyName: 'غير مسموح' }),
      403,
      'FORBIDDEN',
    );
    expectOk(await request(app).get('/api/sales/invoices').set(bearer(managerSession.token)));

    // تعطيل المستخدم يقطع وصوله فوراً حتى برمز صالح
    expectOk(
      await request(app)
        .patch(`/api/users/${cashier.id}`)
        .set(bearer(admin.token))
        .send({ isActive: false }),
    );
    const afterDisable = await request(app).get('/api/auth/me').set(bearer(cashierSession.token));
    expectError(afterDisable, 401, 'ACCOUNT_DISABLED');
    expectError(
      await request(app).post('/api/auth/login').send({ username: cashier.username, password: cashier.password }),
      403,
      'ACCOUNT_DISABLED',
    );

    // تصعيد الصلاحيات عبر إنشاء دور بصلاحيات غير موجودة → رفض
    const badRole = await request(app)
      .post('/api/roles')
      .set(bearer(admin.token))
      .send({ code: `r_${uniqueSuffix('r').toLowerCase()}`, name: 'دور صلاحيات وهمية', permissions: ['god.mode'] });
    expect(badRole.status).toBe(400);
  });

  it('إعداد قاعدة البيانات الأولية متكرر دون تكرار (idempotent) والصلاحيات الأساسية مثبتة', async () => {
    const { seedDatabase } = await import('../src/bootstrap/seed.js');
    const { RoleModel, UserModel } = await import('../src/modules/identity/models.js');
    const { AccountModel } = await import('../src/modules/accounting/models.js');
    const { BranchModel } = await import('../src/modules/organization/models.js');
    const countsBefore = {
      roles: await RoleModel.countDocuments(),
      users: await UserModel.countDocuments(),
      accounts: await AccountModel.countDocuments(),
      branches: await BranchModel.countDocuments(),
    };
    await seedDatabase();
    await seedDatabase();
    expect(await RoleModel.countDocuments()).toBe(countsBefore.roles);
    expect(await UserModel.countDocuments()).toBe(countsBefore.users);
    expect(await AccountModel.countDocuments()).toBe(countsBefore.accounts);
    expect(await BranchModel.countDocuments()).toBe(countsBefore.branches);
    const adminUser = await UserModel.findOne({ username: 'admin' }).lean();
    expect(adminUser).toBeTruthy();
    expect(adminUser!.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(adminUser!.passwordHash).not.toContain('ChangeMe123!');
  });
});
