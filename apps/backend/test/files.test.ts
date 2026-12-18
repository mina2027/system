import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import {
  bearer,
  expectError,
  expectOk,
  getDefaultBranch,
  login,
  runPendingJobs,
  startTestApp,
  stopTestApp,
  uniqueSuffix,
  type AuthSession,
} from './helpers.js';

let app: Express;
let admin: AuthSession;
let branchId: string;

/** GET ثنائي يحافظ على البايتات الخام دون تفسير نصي */
function rawGet(url: string, token: string, headers: Record<string, string> = {}) {
  let req = request(app).get(url).set(bearer(token));
  for (const [key, value] of Object.entries(headers)) req = req.set(key, value);
  return req.buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    res.on('end', () => {
      const data = Buffer.concat(chunks);
      const contentType = String(res.headers['content-type'] ?? '');
      if ((res.statusCode ?? 0) >= 400 && contentType.includes('application/json')) {
        try {
          cb(null, JSON.parse(data.toString('utf8')));
          return;
        } catch {
          // يُعاد كمخزن بايتات
        }
      }
      cb(null, data);
    });
  });
}

function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

async function uploadBuffer(options: {
  filename: string;
  mimeType: string;
  buffer: Buffer;
  category?: string;
  branchId?: string;
  sha256?: string;
  token?: string;
}): Promise<{ uploadId: string; init: any; file: any }> {
  const token = options.token ?? admin.token;
  const init = expectOk(
    await request(app)
      .post('/api/files/uploads/init')
      .set(bearer(token))
      .send({
        filename: options.filename,
        mimeType: options.mimeType,
        sizeBytes: options.buffer.length,
        category: options.category ?? 'general',
        ...(options.branchId ? { branchId: options.branchId } : {}),
        ...(options.sha256 ? { sha256: options.sha256 } : {}),
      }),
    201,
  );
  for (let index = 0; index < init.totalChunks; index += 1) {
    const start = index * init.chunkSize;
    const part = options.buffer.subarray(start, Math.min(options.buffer.length, start + init.chunkSize));
    expectOk(
      await request(app)
        .put(`/api/files/uploads/${init.uploadId}/chunks/${index}`)
        .set(bearer(token))
        .set('Content-Type', 'application/octet-stream')
        .send(part),
    );
  }
  const file = expectOk(
    await request(app)
      .post(`/api/files/uploads/${init.uploadId}/complete`)
      .set(bearer(token))
      .send({}),
    201,
  );
  return { uploadId: init.uploadId, init, file };
}

describe('الملفات: الرفع المجزأ، الفحص، الصور المصغرة، الإصدارات، الحذف والنسخ الاحتياطي', () => {
  beforeAll(async () => {
    app = await startTestApp();
    admin = await login(app);
    branchId = (await getDefaultBranch()).id;
  });

  afterAll(async () => {
    await stopTestApp();
  });

  it('رفع مجزأ قابل للاستئناف: نقص الأجزاء، إكمال، حجر صحي، ثم تنشيط وتنزيل مع Range', async () => {
    const { FileProcessingJob, FileAccessLog, FileVersion } = (await import('../src/modules/files/models.js')).fileModels();
    // 150,000 بايت = 3 أجزاء بحجم 65,536
    const payload = Buffer.alloc(150_000);
    for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31 + 7) % 251;
    const digest = sha256Hex(payload);

    const init = expectOk(
      await request(app)
        .post('/api/files/uploads/init')
        .set(bearer(admin.token))
        .send({
          filename: 'suspended-notes.txt',
          mimeType: 'text/plain',
          sizeBytes: payload.length,
          category: 'general',
          sha256: digest,
          branchId,
        }),
      201,
    );
    expect(init.totalChunks).toBe(3);
    expect(init.chunkSize).toBe(65536);
    expect(init.missingChunks).toEqual([0, 1, 2]);
    const uploadId = init.uploadId as string;

    // جزء بحجم خاطئ → رفض
    expectError(
      await request(app)
        .put(`/api/files/uploads/${uploadId}/chunks/0`)
        .set(bearer(admin.token))
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.alloc(100, 1)),
      400,
      'INVALID_CHUNK_SIZE',
    );
    // فهرس خارج النطاق → رفض
    expectError(
      await request(app)
        .put(`/api/files/uploads/${uploadId}/chunks/9`)
        .set(bearer(admin.token))
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.alloc(100, 1)),
      400,
      'INVALID_CHUNK_INDEX',
    );
    // جزء فارغ → رفض
    expectError(
      await request(app)
        .put(`/api/files/uploads/${uploadId}/chunks/0`)
        .set(bearer(admin.token))
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.alloc(0)),
      400,
      'EMPTY_CHUNK',
    );

    // رفع الجزء 0 والجزء 2 (استئناف غير مرتب)
    const chunk0 = payload.subarray(0, 65536);
    const chunk1 = payload.subarray(65536, 131072);
    const chunk2 = payload.subarray(131072);
    expect(chunk2.length).toBe(150_000 - 131_072);
    const after0 = expectOk(
      await request(app)
        .put(`/api/files/uploads/${uploadId}/chunks/0`)
        .set(bearer(admin.token))
        .set('Content-Type', 'application/octet-stream')
        .send(chunk0),
    );
    expect(after0.uploadedChunks).toEqual([0]);
    expect(after0.receivedBytes).toBe(65536);
    // إعادة رفع نفس الجزء لا تضاعف العدّاد
    const after0Again = expectOk(
      await request(app)
        .put(`/api/files/uploads/${uploadId}/chunks/0`)
        .set(bearer(admin.token))
        .set('Content-Type', 'application/octet-stream')
        .send(chunk0),
    );
    expect(after0Again.receivedBytes).toBe(65536);
    expectOk(
      await request(app)
        .put(`/api/files/uploads/${uploadId}/chunks/2`)
        .set(bearer(admin.token))
        .set('Content-Type', 'application/octet-stream')
        .send(chunk2),
    );
    const status = expectOk(
      await request(app).get(`/api/files/uploads/${uploadId}`).set(bearer(admin.token)),
    );
    expect(status.missingChunks).toEqual([1]);
    expect(status.receivedBytes).toBe(65536 + chunk2.length);

    // محاولة الإكمال قبل رفع الجزء الناقص
    const incomplete = await request(app)
      .post(`/api/files/uploads/${uploadId}/complete`)
      .set(bearer(admin.token))
      .send({});
    const incompleteError = expectError(incomplete, 409, 'UPLOAD_INCOMPLETE');
    expect(incompleteError.details.missingChunks).toEqual([1]);
    // يمكن استكمال الرفع بعد المحاولة الفاشلة
    expectOk(
      await request(app)
        .put(`/api/files/uploads/${uploadId}/chunks/1`)
        .set(bearer(admin.token))
        .set('Content-Type', 'application/octet-stream')
        .send(chunk1),
    );
    const complete = expectOk(
      await request(app)
        .post(`/api/files/uploads/${uploadId}/complete`)
        .set(bearer(admin.token))
        .send({}),
      201,
    );
    const fileId = complete.fileId as string;
    expect(complete.status).toBe('quarantined');
    expect(complete.sizeBytes).toBe(150_000);
    expect(complete.sha256).toBe(digest);
    expect(complete.mimeType).toBe('text/plain');
    expect(complete.version).toBe(1);

    // الملف في الحجر الصحي لا يُنزَّل
    const blockedDownload = await rawGet(`/api/files/${fileId}/download`, admin.token);
    expect(blockedDownload.status).toBe(403);
    expect(blockedDownload.body?.error?.code).toBe('FILE_NOT_AVAILABLE');
    // لا يمكن إكمال الجلسة مرتين
    expectError(
      await request(app).post(`/api/files/uploads/${uploadId}/complete`).set(bearer(admin.token)).send({}),
      409,
      'UPLOAD_SESSION_CLOSED',
    );

    // تشغيل مهمة file.finalize الخلفية
    const queuedJob = await FileProcessingJob.findOne({ fileId, version: 1, jobType: 'finalize' }).lean();
    expect(queuedJob).toBeTruthy();
    expect(queuedJob!.status).toBe('queued');
    await runPendingJobs();
    const finishedJob = await FileProcessingJob.findById(queuedJob!._id).lean();
    expect(finishedJob!.status).toBe('completed');
    expect(finishedJob!.result.scanStatus).toBe('skipped');

    const detail = expectOk(await request(app).get(`/api/files/${fileId}`).set(bearer(admin.token)));
    expect(detail.status).toBe('active');
    expect(detail.scanStatus).toBe('skipped');
    expect(detail.scanEngine).toBe('none');
    expect(detail.versions).toHaveLength(1);
    expect(detail.versions[0].isCurrent).toBe(true);
    expect(await FileVersion.countDocuments({ fileId })).toBe(1);

    // التنزيل الكامل
    const download = await rawGet(`/api/files/${fileId}/download`, admin.token);
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toContain('text/plain');
    expect(download.headers['x-content-type-options']).toBe('nosniff');
    expect(download.headers['content-disposition']).toContain('attachment');
    expect(Buffer.compare(download.body as Buffer, payload)).toBe(0);

    // تنزيل جزئي Range
    const partial = await rawGet(`/api/files/${fileId}/download`, admin.token, { Range: 'bytes=100-199' });
    expect(partial.status).toBe(206);
    expect(partial.headers['content-range']).toBe('bytes 100-199/150000');
    expect(partial.headers['content-length']).toBe('100');
    expect(Buffer.compare(partial.body as Buffer, payload.subarray(100, 200))).toBe(0);
    // نطاق غير صالح
    const badRange = await rawGet(`/api/files/${fileId}/download`, admin.token, { Range: 'bytes=999999-' });
    expect(badRange.status).toBe(416);
    expect(badRange.headers['content-range']).toBe('bytes */150000');

    // سجلّات الوصول والعدّاد (تنزيل كامل + Range)
    const after = expectOk(await request(app).get(`/api/files/${fileId}`).set(bearer(admin.token)));
    expect(after.downloadCount).toBe(2);
    const logs = await FileAccessLog.find({ fileId }).lean();
    expect(logs.some((l) => l.action === 'download' && l.allowed !== false)).toBe(true);
    expect(logs.some((l) => l.action === 'activated')).toBe(true);

    // القائمة والإحصاءات
    const list = expectOk(await request(app).get('/api/files?category=general').set(bearer(admin.token)));
    expect(list.items.some((f: any) => f.fileId === fileId)).toBe(true);
    const stats = expectOk(await request(app).get('/api/files/stats').set(bearer(admin.token)));
    expect(stats.byStatus.some((s: any) => s.status === 'active' && s.count >= 1)).toBe(true);
  });

  it('صور: التحقق من البصمة الثنائية، توليد الصور المصغرة بـ Sharp وعرضها', async () => {
    const sharp = (await import('sharp')).default;
    const png = await sharp({
      create: { width: 1200, height: 900, channels: 3, background: { r: 200, g: 30, b: 40 } },
    })
      .png()
      .toBuffer();
    const { file } = await uploadBuffer({
      filename: `product-${uniqueSuffix('IMG')}.png`,
      mimeType: 'image/png',
      buffer: png,
      category: 'product_image',
    });
    const fileId = file.fileId as string;
    expect(file.status).toBe('quarantined');
    expect(file.mimeType).toBe('image/png');
    await runPendingJobs();

    const detail = expectOk(await request(app).get(`/api/files/${fileId}`).set(bearer(admin.token)));
    expect(detail.status).toBe('active');
    expect(detail.thumbnails.map((t: any) => t.size).sort()).toEqual(['large', 'medium', 'small']);
    const medium = detail.thumbnails.find((t: any) => t.size === 'medium');
    expect(medium.width).toBe(480);
    expect(medium.height).toBe(360);
    expect(medium.mimeType).toBe('image/webp');
    const small = detail.thumbnails.find((t: any) => t.size === 'small');
    expect(small.width).toBe(160);

    const thumb = await rawGet(`/api/files/${fileId}/thumbnail/medium`, admin.token);
    expect(thumb.status).toBe(200);
    expect(thumb.headers['content-type']).toContain('image/webp');
    const thumbBuffer = thumb.body as Buffer;
    expect(thumbBuffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(thumbBuffer.subarray(8, 12).toString('ascii')).toBe('WEBP');
    expect(thumbBuffer.length).toBe(medium.bytes);
    // صورة مصغرة غير موجودة
    const missingThumb = await request(app)
      .get(`/api/files/${fileId}/thumbnail/huge`)
      .set(bearer(admin.token));
    expectError(missingThumb, 404, 'THUMBNAIL_NOT_FOUND');

    // محتوى PNG حقيقي لكن النوع المعلن صورة أخرى → رفض البصمة
    const wrongImage = expectOk(
      await request(app)
        .post('/api/files/uploads/init')
        .set(bearer(admin.token))
        .send({ filename: 'fake.jpg', mimeType: 'image/jpeg', sizeBytes: png.length }),
      201,
    );
    expectOk(
      await request(app)
        .put(`/api/files/uploads/${wrongImage.uploadId}/chunks/0`)
        .set(bearer(admin.token))
        .set('Content-Type', 'application/octet-stream')
        .send(png),
    );
    expectError(
      await request(app)
        .post(`/api/files/uploads/${wrongImage.uploadId}/complete`)
        .set(bearer(admin.token))
        .send({}),
      400,
      'INVALID_MIME_SIGNATURE',
    );
  });

  it('رفض الأنواع المحظورة، الحجم الزائد، البصمة الخاطئة، ومحتوى لا يطابق النوع المعلن', async () => {
    // امتداد تنفيذي محظور
    expectError(
      await request(app)
        .post('/api/files/uploads/init')
        .set(bearer(admin.token))
        .send({ filename: 'virus.exe', mimeType: 'application/octet-stream', sizeBytes: 10 }),
      400,
      'FILE_TYPE_NOT_ALLOWED',
    );
    // نوع MIME محظور
    expectError(
      await request(app)
        .post('/api/files/uploads/init')
        .set(bearer(admin.token))
        .send({ filename: 'tool.txt', mimeType: 'application/x-msdownload', sizeBytes: 10 }),
      400,
      'FILE_TYPE_NOT_ALLOWED',
    );
    // يتجاوز الحد الأقصى للبيئة (5 ميجابايت)
    expectError(
      await request(app)
        .post('/api/files/uploads/init')
        .set(bearer(admin.token))
        .send({ filename: 'big.pdf', mimeType: 'application/pdf', sizeBytes: 6 * 1024 * 1024 }),
      400,
      'FILE_TOO_LARGE',
    );

    // بصمة SHA-256 خاطئة
    const content = Buffer.from('محتوى نصي للتحقق من البصمة', 'utf8');
    const init = expectOk(
      await request(app)
        .post('/api/files/uploads/init')
        .set(bearer(admin.token))
        .send({
          filename: 'checksum.txt',
          mimeType: 'text/plain',
          sizeBytes: content.length,
          sha256: '0'.repeat(64),
        }),
      201,
    );
    expectOk(
      await request(app)
        .put(`/api/files/uploads/${init.uploadId}/chunks/0`)
        .set(bearer(admin.token))
        .set('Content-Type', 'application/octet-stream')
        .send(content),
    );
    const mismatch = await request(app)
      .post(`/api/files/uploads/${init.uploadId}/complete`)
      .set(bearer(admin.token))
      .send({});
    expectError(mismatch, 422, 'CHECKSUM_MISMATCH');

    // نوع معلن image/png لكن المحتوى نص → رفض البصمة
    const fakeImage = expectOk(
      await request(app)
        .post('/api/files/uploads/init')
        .set(bearer(admin.token))
        .send({ filename: 'not-image.png', mimeType: 'image/png', sizeBytes: content.length }),
      201,
    );
    expectOk(
      await request(app)
        .put(`/api/files/uploads/${fakeImage.uploadId}/chunks/0`)
        .set(bearer(admin.token))
        .set('Content-Type', 'application/octet-stream')
        .send(content),
    );
    expectError(
      await request(app)
        .post(`/api/files/uploads/${fakeImage.uploadId}/complete`)
        .set(bearer(admin.token))
        .send({}),
      400,
      'INVALID_MIME_SIGNATURE',
    );

    // إلغاء جلسة رفع ثم منع أي تعديل عليها
    const aborted = expectOk(
      await request(app)
        .post('/api/files/uploads/init')
        .set(bearer(admin.token))
        .send({ filename: 'cancel.txt', mimeType: 'text/plain', sizeBytes: 500, sha256: undefined }),
      201,
    );
    const abortResult = expectOk(
      await request(app)
        .post(`/api/files/uploads/${aborted.uploadId}/abort`)
        .set(bearer(admin.token))
        .send({}),
    );
    expect(abortResult.status).toBe('aborted');
    expectError(
      await request(app)
        .put(`/api/files/uploads/${aborted.uploadId}/chunks/0`)
        .set(bearer(admin.token))
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.alloc(500, 1)),
      409,
      'UPLOAD_SESSION_CLOSED',
    );
    // جلسة غير موجودة
    expectError(await request(app).get('/api/files/uploads/up_missing').set(bearer(admin.token)), 404, 'UPLOAD_SESSION_NOT_FOUND');
  });

  it('إصدارات جديدة، تعديل البيانات الوصفية، والعلاقات', async () => {
    const { Types } = await import('mongoose');
    const v1 = Buffer.from('الإصدار الأول من المستند', 'utf8');
    const v2 = Buffer.from('الإصدار الثاني من المستند مع تعديلات إضافية', 'utf8');
    const { file } = await uploadBuffer({ filename: 'policy.txt', mimeType: 'text/plain', buffer: v1, category: 'contract' });
    const fileId = file.fileId as string;
    await runPendingJobs();

    // بدء إصدار جديد
    const versionInit = expectOk(
      await request(app)
        .post(`/api/files/${fileId}/versions/init`)
        .set(bearer(admin.token))
        .send({ mimeType: 'text/plain', sizeBytes: v2.length, sha256: sha256Hex(v2), changeNote: 'تحديث البنود' }),
      201,
    );
    expect(versionInit.versionOf).toBe(fileId);
    expectOk(
      await request(app)
        .put(`/api/files/uploads/${versionInit.uploadId}/chunks/0`)
        .set(bearer(admin.token))
        .set('Content-Type', 'application/octet-stream')
        .send(v2),
    );
    const v2File = expectOk(
      await request(app)
        .post(`/api/files/uploads/${versionInit.uploadId}/complete`)
        .set(bearer(admin.token))
        .send({}),
      201,
    );
    expect(v2File.version).toBe(2);
    await runPendingJobs();

    const detail = expectOk(await request(app).get(`/api/files/${fileId}`).set(bearer(admin.token)));
    expect(detail.status).toBe('active');
    expect(detail.version).toBe(2);
    expect(detail.versions).toHaveLength(2);
    expect(detail.versions[0].version).toBe(2);
    expect(detail.versions[0].isCurrent).toBe(true);
    expect(detail.versions[0].changeNote).toBe('تحديث البنود');
    expect(detail.versions[1].version).toBe(1);
    expect(detail.versions[1].isCurrent).toBe(false);
    const download = await rawGet(`/api/files/${fileId}/download`, admin.token);
    expect(download.status).toBe(200);
    expect(Buffer.compare(download.body as Buffer, v2)).toBe(0);

    // تعديل البيانات الوصفية
    const patched = expectOk(
      await request(app)
        .patch(`/api/files/${fileId}`)
        .set(bearer(admin.token))
        .send({ description: 'سياسة الشركة المحدّثة', category: 'branch_document' }),
    );
    expect(patched.description).toBe('سياسة الشركة المحدّثة');
    expect(patched.category).toBe('branch_document');

    // العلاقات
    const entityId = new Types.ObjectId().toString();
    const related = expectOk(
      await request(app)
        .post(`/api/files/${fileId}/relations`)
        .set(bearer(admin.token))
        .send({ entityType: 'product', entityId, relationType: 'attachment' }),
      201,
    );
    expect(related.entityId).toBe(entityId);
    // التكرار يعيد نفس العلاقة دون إنشاء نسخة ثانية
    const duplicate = expectOk(
      await request(app)
        .post(`/api/files/${fileId}/relations`)
        .set(bearer(admin.token))
        .send({ entityType: 'product', entityId, relationType: 'attachment' }),
    );
    expect(duplicate.id).toBe(related.id);
    const withRelations = expectOk(await request(app).get(`/api/files/${fileId}`).set(bearer(admin.token)));
    expect(withRelations.relations).toHaveLength(1);
    expect(withRelations.relations[0].entityType).toBe('product');
    expectOk(
      await request(app)
        .delete(`/api/files/${fileId}/relations/${related.id}`)
        .set(bearer(admin.token)),
    );
    const afterRemove = expectOk(await request(app).get(`/api/files/${fileId}`).set(bearer(admin.token)));
    expect(afterRemove.relations).toHaveLength(0);
    // ملف محذوف لا يقبل إصداراً جديداً
    expectOk(await request(app).delete(`/api/files/${fileId}`).set(bearer(admin.token)).send({}));
    expectError(
      await request(app)
        .post(`/api/files/${fileId}/versions/init`)
        .set(bearer(admin.token))
        .send({ mimeType: 'text/plain', sizeBytes: 10 }),
      400,
      'FILE_DELETED',
    );
  });

  it('الحذف الناعم والاستعادة والحذف النهائي مع إزالة كائنات GridFS', async () => {
    const { FileDeletionJob, FileMetadata } = (await import('../src/modules/files/models.js')).fileModels();
    const { getFileBucket } = await import('../src/modules/files/service.js');
    const content = Buffer.from('ملف مؤقت للحذف والاستعادة', 'utf8');
    const { file: active } = await uploadBuffer({ filename: 'temp-active.txt', mimeType: 'text/plain', buffer: Buffer.from('نشط', 'utf8') });
    const activeId = active.fileId as string;
    await runPendingJobs();
    // حذف نهائي لملف غير محذوف ناعماً → رفض
    expectError(
      await request(app).post(`/api/files/${activeId}/purge-now`).set(bearer(admin.token)).send({}),
      400,
      'FILE_NOT_DELETED',
    );

    const { file } = await uploadBuffer({ filename: 'temp-file.txt', mimeType: 'text/plain', buffer: content });
    const fileId = file.fileId as string;
    await runPendingJobs();

    // حذف ناعم
    const softDeleted = expectOk(
      await request(app).delete(`/api/files/${fileId}?reason=${encodeURIComponent('لم يعد مطلوباً')}`).set(bearer(admin.token)),
    );
    expect(softDeleted.status).toBe('deleted');
    expect(softDeleted.scheduledPurgeAt).toBeTruthy();
    // التنزيل ممنوع
    const blocked = await rawGet(`/api/files/${fileId}/download`, admin.token);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('FILE_NOT_AVAILABLE');
    // حذف مكرر → رفض
    expectError(await request(app).delete(`/api/files/${fileId}`).set(bearer(admin.token)), 409, 'FILE_ALREADY_DELETED');
    // ملف محذوف مخفي من القائمة الافتراضية ويظهر مع includeDeleted
    const hidden = expectOk(await request(app).get('/api/files').set(bearer(admin.token)));
    expect(hidden.items.some((f: any) => f.fileId === fileId)).toBe(false);
    const shown = expectOk(await request(app).get('/api/files?includeDeleted=true').set(bearer(admin.token)));
    expect(shown.items.some((f: any) => f.fileId === fileId && f.status === 'deleted')).toBe(true);
    // مهمة حذف مجدولة
    const job = await FileDeletionJob.findOne({ fileId }).lean();
    expect(job).toBeTruthy();
    expect(job!.status).toBe('pending');
    expect(job!.scheduledAt.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);

    // استعادة
    const restored = expectOk(
      await request(app).post(`/api/files/${fileId}/restore`).set(bearer(admin.token)).send({}),
    );
    expect(restored.status).toBe('active');
    const download = await rawGet(`/api/files/${fileId}/download`, admin.token);
    expect(download.status).toBe(200);
    expect(Buffer.compare(download.body as Buffer, content)).toBe(0);
    const cancelledJob = await FileDeletionJob.findOne({ fileId }).lean();
    expect(cancelledJob!.status).toBe('cancelled');
    // استعادة ملف غير محذوف → رفض
    expectError(
      await request(app).post(`/api/files/${fileId}/restore`).set(bearer(admin.token)).send({}),
      409,
      'FILE_NOT_DELETED',
    );

    // حذف ناعم ثم حذف نهائي فوري
    const metaBefore = await FileMetadata.findById(fileId).lean();
    expect(metaBefore).toBeTruthy();
    expectOk(await request(app).delete(`/api/files/${fileId}`).set(bearer(admin.token)));
    const purged = expectOk(
      await request(app).post(`/api/files/${fileId}/purge-now`).set(bearer(admin.token)).send({}),
    );
    expect(purged.purged).toBe(true);
    const metaAfter = await FileMetadata.findById(fileId).lean();
    expect(metaAfter!.status).toBe('purged');
    expect(metaAfter!.purgedAt).toBeTruthy();
    const remaining = await getFileBucket().find({ 'metadata.fileId': fileId }).toArray();
    expect(remaining).toHaveLength(0);
    const completedJobs = await FileDeletionJob.find({ fileId }).lean();
    expect(completedJobs.every((j) => j.status === 'completed' || j.status === 'cancelled')).toBe(true);
    expect(completedJobs.some((j) => j.status === 'completed')).toBe(true);
    // التنزيل بعد الحذف النهائي ممنوع
    const gone = await rawGet(`/api/files/${fileId}/download`, admin.token);
    expect(gone.status).toBe(403);
    expect(gone.body.error.code).toBe('FILE_NOT_AVAILABLE');
  });

  it('النسخ الاحتياطي للملفات: نسخة مكتملة مع بيان وSHA-256 وملفات على القرص', async () => {
    const { readFile, stat } = await import('node:fs/promises');
    const content = Buffer.from('محتوى للنسخ الاحتياطي', 'utf8');
    const { file } = await uploadBuffer({ filename: 'backup-target.txt', mimeType: 'text/plain', buffer: content });
    await runPendingJobs();
    const backup = expectOk(
      await request(app).post('/api/files/backups').set(bearer(admin.token)).send({ note: 'نسخة اختبارية' }),
      201,
    );
    expect(backup.status).toBe('completed');
    expect(backup.fileCount).toBeGreaterThanOrEqual(1);
    expect(backup.totalBytes).toBeGreaterThanOrEqual(content.length);
    expect(backup.manifestSha256).toMatch(/^[a-f0-9]{64}$/);
    const manifestText = await readFile(backup.manifestPath, 'utf8');
    expect(sha256Hex(Buffer.from(manifestText, 'utf8'))).toBe(backup.manifestSha256);
    const manifest = JSON.parse(manifestText);
    const stored = manifest.files.find((f: any) => f.fileId === file.fileId);
    expect(stored).toBeTruthy();
    expect(stored.sha256).toBe(sha256Hex(content));
    const storedPath = backup.manifestPath.replace(/manifest\.json$/, stored.storedAs);
    const storedBytes = await readFile(storedPath);
    expect(Buffer.compare(storedBytes, content)).toBe(0);
    expect((await stat(storedPath)).size).toBe(content.length);

    const backups = expectOk(await request(app).get('/api/files/backups').set(bearer(admin.token)));
    expect(backups.some((b: any) => b.backupId === backup.backupId)).toBe(true);
  });

  it('الصلاحيات: مصادقة مطلوبة، دور بلا صلاحية كتابة يُرفض، ونطاق الفرع يمنع الوصول', async () => {
    const { BranchModel } = await import('../src/modules/organization/models.js');
    const otherBranch = await BranchModel.create({
      code: `BR-${uniqueSuffix('B')}`.slice(0, 20),
      name: 'فرع ثان للملفات',
      isActive: true,
    });
    // ملف تابع لفرع آخر
    const { file: otherFile } = await uploadBuffer({
      filename: 'other-branch.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('ملف الفرع الآخر', 'utf8'),
      branchId: String(otherBranch._id),
    });
    const otherFileId = otherFile.fileId as string;
    await runPendingJobs();

    // غير مصرح
    expectError(await request(app).get('/api/files'), 401);
    expectError(await request(app).get(`/api/files/${otherFileId}/download`), 401);

    // مستخدم كاشير مرتبط بالفرع الرئيسي فقط: يقرأ، لا يكتب ولا يحذف ولا يصل لملف فرع آخر
    const username = `cashier_${uniqueSuffix('u').toLowerCase()}`;
    const createdUser = expectOk(
      await request(app)
        .post('/api/users')
        .set(bearer(admin.token))
        .send({
          username,
          fullName: 'كاشير اختبار الملفات',
          password: 'Cashier@12345',
          roleCodes: ['cashier'],
          branchIds: [branchId],
        }),
      201,
    );
    expect(createdUser.id).toBeTruthy();
    const cashier = await login(app, username, 'Cashier@12345');
    // قراءة ملف بلا فرع مسموحة (نطاق عام)
    const { file: globalFile } = await uploadBuffer({
      filename: 'global.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('ملف عام', 'utf8'),
    });
    await runPendingJobs();
    expectOk(await request(app).get(`/api/files/${globalFile.fileId}`).set(bearer(cashier.token)));
    // الكتابة ممنوعة
    expectError(
      await request(app)
        .post('/api/files/uploads/init')
        .set(bearer(cashier.token))
        .send({ filename: 'x.txt', mimeType: 'text/plain', sizeBytes: 10 }),
      403,
    );
    // الحذف ممنوع
    expectError(
      await request(app).delete(`/api/files/${globalFile.fileId}`).set(bearer(cashier.token)),
      403,
    );
    // ملف فرع آخر ممنوع
    const crossBranch = await request(app).get(`/api/files/${otherFileId}`).set(bearer(cashier.token));
    expectError(crossBranch, 403);
    const crossDownload = await rawGet(`/api/files/${otherFileId}/download`, cashier.token);
    expect(crossDownload.status).toBe(403);
    // سجل محاولة الوصول المرفوضة
    const { FileAccessLog } = (await import('../src/modules/files/models.js')).fileModels();
    const denied = await FileAccessLog.findOne({ fileId: otherFileId, allowed: false, action: 'view' }).lean();
    expect(denied).toBeTruthy();
    // المدير يرى ملف الفرع الآخر
    expectOk(await request(app).get(`/api/files/${otherFileId}`).set(bearer(admin.token)));
  });
});
