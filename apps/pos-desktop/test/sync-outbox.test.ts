import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import type { SyncBatchRequest, SyncBatchResponse } from '@erp/synchronization';
import { checkout, getSaleDetail } from '../src/main/core/checkout.js';
import { listConflicts } from '../src/main/core/conflicts.js';
import { createCustomerOffline, getCustomerRow } from '../src/main/core/customers.js';
import { getGrantAvailableForVariant, listGrants } from '../src/main/core/grants.js';
import {
  applySyncResponse,
  buildBatchRequest,
  buildOutboxBatch,
  listOutboxViews,
} from '../src/main/core/outbox.js';
import { createReturn } from '../src/main/core/returns.js';
import { closeShift, getOpenShift } from '../src/main/core/shifts.js';
import { getMeta, getMetaInt, setMeta } from '../src/main/db/migrations.js';
import { SyncEngine, readSyncStatus } from '../src/main/services/sync-engine.js';
import { CUSTOMER_ID, VARIANT_SHIRT, makeSignedGrant } from './helpers.js';
import { getGrantRow, getOutboxRows, parseOutboxPayload, setupPos } from './utils.js';

function responseFrom(
  acks: SyncBatchResponse['acks'],
  expectedSeq: number,
  extras: Partial<SyncBatchResponse> = {},
): SyncBatchResponse {
  return {
    serverTime: new Date().toISOString(),
    expectedSeq,
    catalogVersion: 1,
    acks,
    ...extras,
  };
}

describe('نقطة البيع — صندوق الصادر وتطبيق استجابات المزامنة', () => {
  it('يطبق الإقرارات الناجحة: يحدّث الفاتورة والوردية ويستهلك المخصصات ولا يكرر الأثر', () => {
    const { db } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }],
      openingFloatMinor: 10000,
    });
    const sale = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 50000 }],
    });
    const rowsBefore = getOutboxRows(db);
    expect(rowsBefore.map((r) => [r.seq, r.type, r.status])).toEqual([
      [1, 'shift.opened', 'pending'],
      [2, 'sale.created', 'pending'],
    ]);
    const [shiftRow, saleRow] = rowsBefore;

    const batch = buildOutboxBatch(db, 50);
    expect(batch.envelopes.map((e) => e.seq)).toEqual([1, 2]);
    expect(batch.envelopes[1]!.payload.localInvoiceNo).toBe(sale.localInvoiceNo);
    expect(batch.envelopes[1]!.schemaVersion).toBe(1);
    const request = buildBatchRequest(batch.envelopes, { catalogVersion: 1, appVersion: '1.0.0', pendingOutbox: 2 });

    const response = responseFrom(
      [
        { opId: shiftRow!.op_id, seq: 1, status: 'processed', serverId: 'srv-shift-1', serverReference: 'SH-1001' },
        {
          opId: saleRow!.op_id,
          seq: 2,
          status: 'processed',
          serverId: 'srv-inv-1',
          serverReference: 'INV-100001',
          result: { invoiceId: 'srv-inv-1', invoiceNo: 'INV-100001', totalMinor: 46000 },
        },
      ],
      3,
    );
    const outcome = applySyncResponse(db, request, response);
    expect(outcome).toMatchObject({
      ok: true,
      processed: 2,
      duplicates: 0,
      conflicts: 0,
      failed: 0,
      needsGrantRefresh: true,
      sequenceGapBlocked: false,
      catalogChanged: false,
    });

    // الصادر أصبح منجزاً
    const outboxRows = getOutboxRows(db);
    expect(outboxRows.map((r) => r.status)).toEqual(['done', 'done']);
    expect(outboxRows[0]).toMatchObject({ server_id: 'srv-shift-1', server_reference: 'SH-1001' });
    expect(outboxRows[1]).toMatchObject({ server_id: 'srv-inv-1', server_reference: 'INV-100001' });

    // الكيانات المرتبطة
    const saleDetail = getSaleDetail(db, sale.saleId);
    expect(saleDetail).toMatchObject({
      syncStatus: 'synced',
      serverInvoiceId: 'srv-inv-1',
      invoiceNo: 'INV-100001',
      syncConflictCode: null,
    });
    const shift = db.prepare('SELECT server_id, sync_status FROM shifts WHERE id = ?').get(getOpenShift(db)!.id) as {
      server_id: string | null;
      sync_status: string;
    };
    expect(shift.server_id).toBe('srv-shift-1');

    // استهلاك المخصص: 5 - 2 = 3
    const grant = getGrantRow(db, 'g1');
    expect(grant.server_remaining_qty).toBe(3);
    expect(getGrantAvailableForVariant(db, VARIANT_SHIRT)).toBe(3);

    // تقدم التسلسل
    expect(getMetaInt(db, 'last_server_seq')).toBe(2);
    expect(getMetaInt(db, 'next_outbox_seq')).toBe(3);
    expect(buildOutboxBatch(db, 50).envelopes).toEqual([]);
    expect(listOutboxViews(db).map((r) => r.status)).toEqual(['done', 'done']);

    // إعادة تطبيق نفس الاستجابة لا تكرر الخصم ولا تعدّل شيئاً
    const replay = applySyncResponse(db, request, response);
    expect(replay.processed).toBe(0);
    expect(replay.conflicts).toBe(0);
    expect(getGrantRow(db, 'g1').server_remaining_qty).toBe(3);
  });

  it('يسجل التعارض التجاري ويقدم التسلسل دون استهلاك المخصص', () => {
    const { db } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }],
      openingFloatMinor: 10000,
    });
    const sale = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 46000 }],
    });
    const [shiftRow, saleRow] = getOutboxRows(db);
    const batch = buildOutboxBatch(db, 50);
    const request = buildBatchRequest(batch.envelopes, { catalogVersion: 1, appVersion: '1.0.0', pendingOutbox: 2 });

    const response = responseFrom(
      [
        { opId: shiftRow!.op_id, seq: 1, status: 'processed', serverId: 'srv-shift-1' },
        {
          opId: saleRow!.op_id,
          seq: 2,
          status: 'conflict',
          conflictCode: 'INSUFFICIENT_STOCK',
          message: 'المخزون المركزي غير كافٍ لهذه العملية',
        },
      ],
      3,
    );
    const outcome = applySyncResponse(db, request, response);
    expect(outcome).toMatchObject({ ok: true, processed: 1, conflicts: 1, failed: 0 });
    expect(outcome.needsGrantRefresh).toBe(false);

    const saleOutbox = getOutboxRows(db).find((r) => r.op_id === saleRow!.op_id)!;
    expect(saleOutbox).toMatchObject({
      status: 'conflict',
      conflict_code: 'INSUFFICIENT_STOCK',
      conflict_message: 'المخزون المركزي غير كافٍ لهذه العملية',
    });
    const saleDetail = getSaleDetail(db, sale.saleId);
    expect(saleDetail.syncStatus).toBe('conflict');
    expect(saleDetail.syncConflictCode).toBe('INSUFFICIENT_STOCK');

    // المخصص لم يُستهلك على الجهاز لأن الخادم رفض العملية
    expect(getGrantRow(db, 'g1').server_remaining_qty).toBe(5);
    expect(getGrantAvailableForVariant(db, VARIANT_SHIRT)).toBe(3);

    // التعارض مسجل ومفتوح
    const conflicts = listConflicts(db);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      opId: saleRow!.op_id,
      type: 'sale.created',
      code: 'INSUFFICIENT_STOCK',
      message: 'المخزون المركزي غير كافٍ لهذه العملية',
      status: 'open',
      seq: 2,
    });
    expect(conflicts[0]!.payload).toMatchObject({ localInvoiceNo: sale.localInvoiceNo });

    // التعارض التجاري يتقدم بالتسلسل (الخادم تجاوز العملية) ولا يعاد إرسالها تلقائياً
    expect(getMetaInt(db, 'last_server_seq')).toBe(2);
    expect(getMetaInt(db, 'next_outbox_seq')).toBe(3);
    expect(getMeta(db, 'sync_blocked_reason')).toBeNull();
    expect(buildOutboxBatch(db, 50).envelopes).toEqual([]);

    // حالة المزامنة تعرض التعارض
    const status = readSyncStatus(db, { online: true, running: false, lastError: null });
    expect(status.pendingCount).toBe(0);
    expect(status.conflictCount).toBe(1);
    expect(status.usableGrantCount).toBe(1);
  });

  it('يعالج فجوة التسلسل كحالة موقوفة تتطلب تدخلاً إدارياً', () => {
    const { db } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }],
    });
    checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
      payments: [{ method: 'cash', amountMinor: 23000 }],
    });
    const [, saleRow] = getOutboxRows(db);
    const batch = buildOutboxBatch(db, 50);
    const request = buildBatchRequest(batch.envelopes, { catalogVersion: 1, appVersion: '1.0.0', pendingOutbox: 2 });
    const response = responseFrom(
      [
        { opId: batch.envelopes[0]!.opId, seq: 1, status: 'processed' },
        {
          opId: saleRow!.op_id,
          seq: 2,
          status: 'conflict',
          conflictCode: 'SYNC_SEQUENCE_GAP',
          message: 'فجوة في التسلسل',
        },
      ],
      1,
    );
    const outcome = applySyncResponse(db, request, response);
    expect(outcome).toMatchObject({ ok: false, sequenceGapBlocked: true, conflicts: 1 });
    expect(getMeta(db, 'sync_blocked_reason')).toBe('SYNC_SEQUENCE_GAP');
    // لا يتقدم التسلسل عند الفجوة
    expect(getMetaInt(db, 'last_server_seq')).toBe(1);
    expect(getMetaInt(db, 'next_outbox_seq')).toBe(3);
    const conflict = listConflicts(db)[0]!;
    expect(conflict.code).toBe('SYNC_SEQUENCE_GAP');
    expect(conflict.status).toBe('open');
  });

  it('يعيد المحاولة عند الفشل المؤقت مع تأخير أسّي ثم ينجح دون تكرار الاستهلاك', () => {
    const { db } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }],
    });
    const sale = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 46000 }],
    });
    const [shiftRow, saleRow] = getOutboxRows(db);

    // الدفعة الأولى: shift.opened ينجح والبيع يفشل مؤقتاً
    const batch1 = buildOutboxBatch(db, 50);
    const req1 = buildBatchRequest(batch1.envelopes, { catalogVersion: 1, appVersion: '1.0.0', pendingOutbox: 2 });
    const out1 = applySyncResponse(
      db,
      req1,
      responseFrom(
        [
          { opId: shiftRow!.op_id, seq: 1, status: 'processed', serverId: 'srv-shift-1' },
          { opId: saleRow!.op_id, seq: 2, status: 'failed', message: 'تعذر الاتصال بقاعدة البيانات المركزية' },
        ],
        1,
      ),
    );
    expect(out1).toMatchObject({ ok: false, processed: 1, failed: 1, conflicts: 0 });

    let saleOutbox = getOutboxRows(db).find((r) => r.op_id === saleRow!.op_id)!;
    expect(saleOutbox.status).toBe('failed');
    expect(saleOutbox.attempts).toBe(1);
    expect(saleOutbox.last_error).toBe('تعذر الاتصال بقاعدة البيانات المركزية');
    const nextAttempt = Date.parse(saleOutbox.next_attempt_at!);
    expect(nextAttempt).toBeGreaterThan(Date.now() + 1000);
    expect(getSaleDetail(db, sale.saleId).syncStatus).toBe('pending');
    expect(getGrantRow(db, 'g1').server_remaining_qty).toBe(5);

    // لا يُرسل شيء قبل انتهاء التأخير
    const blockedBatch = buildOutboxBatch(db, 50);
    expect(blockedBatch.envelopes).toEqual([]);
    expect(blockedBatch.blockedByRetry).toBe(true);

    // بعد انتهاء التأخير تُرسل نفس العملية بنفس المعرف والتسلسل
    db.prepare('UPDATE outbox SET next_attempt_at = ? WHERE op_id = ?').run(
      new Date(Date.now() - 1000).toISOString(),
      saleRow!.op_id,
    );
    const batch2 = buildOutboxBatch(db, 50);
    expect(batch2.envelopes).toHaveLength(1);
    expect(batch2.envelopes[0]).toMatchObject({ opId: saleRow!.op_id, seq: 2 });
    const req2 = buildBatchRequest(batch2.envelopes, { catalogVersion: 1, appVersion: '1.0.0', pendingOutbox: 1 });

    // فشل ثانٍ: تزداد المحاولات ويطول التأخير
    const out2 = applySyncResponse(
      db,
      req2,
      responseFrom([{ opId: saleRow!.op_id, seq: 2, status: 'failed', message: 'لا يزال الخادم مشغولاً' }], 1),
    );
    expect(out2.failed).toBe(1);
    saleOutbox = getOutboxRows(db).find((r) => r.op_id === saleRow!.op_id)!;
    expect(saleOutbox.attempts).toBe(2);
    expect(Date.parse(saleOutbox.next_attempt_at!)).toBeGreaterThan(Date.now() + 3000);

    // نجاح لاحق
    db.prepare('UPDATE outbox SET next_attempt_at = ? WHERE op_id = ?').run(
      new Date(Date.now() - 1000).toISOString(),
      saleRow!.op_id,
    );
    const batch3 = buildOutboxBatch(db, 50);
    expect(batch3.envelopes).toHaveLength(1);
    const req3 = buildBatchRequest(batch3.envelopes, { catalogVersion: 1, appVersion: '1.0.0', pendingOutbox: 1 });
    const out3 = applySyncResponse(
      db,
      req3,
      responseFrom(
        [
          {
            opId: saleRow!.op_id,
            seq: 2,
            status: 'processed',
            serverId: 'srv-inv-9',
            serverReference: 'INV-9',
          },
        ],
        3,
      ),
    );
    expect(out3).toMatchObject({ ok: true, processed: 1, failed: 0 });
    expect(getSaleDetail(db, sale.saleId)).toMatchObject({
      syncStatus: 'synced',
      invoiceNo: 'INV-9',
      serverInvoiceId: 'srv-inv-9',
    });
    expect(getGrantRow(db, 'g1').server_remaining_qty).toBe(3);
    expect(getOutboxRows(db).every((r) => r.status === 'done')).toBe(true);
  });

  it('يدير العميل المحلي غير المزامن ثم يربطه بالمعرّف المركزي ويستخدمه في الفواتير التالية', () => {
    const { db } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 10 }],
    });
    const local = createCustomerOffline(db, {
      name: 'ليلى حسن',
      phone: '01012345678',
      creditLimitMinor: 300000,
    });
    expect(local).toMatchObject({
      name: 'ليلى حسن',
      phone: '01012345678',
      creditLimitMinor: 300000,
      serverId: null,
      pendingSync: true,
    });
    const customerOutbox = getOutboxRows(db).find((r) => r.type === 'customer.created')!;
    expect(customerOutbox.seq).toBe(2);
    expect(parseOutboxPayload(customerOutbox)).toMatchObject({
      localId: local.id,
      name: 'ليلى حسن',
      phone: '01012345678',
      creditLimitMinor: 300000,
    });
    // منع تكرار الهاتف محلياً
    expect(() => createCustomerOffline(db, { name: 'أخرى', phone: '01012345678' })).toThrowError(
      expect.objectContaining({ code: 'CUSTOMER_PHONE_EXISTS' }),
    );
    expect(() => createCustomerOffline(db, { name: 'أ' })).toThrowError(
      expect.objectContaining({ code: 'CUSTOMER_NAME_REQUIRED' }),
    );

    // فاتورة آجلة على العميل المحلي قبل مزامنة العميل
    const firstSale = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 10000 }],
      customerId: local.id,
    });
    expect(firstSale.receivableMinor).toBe(36000);
    const saleEvent1 = parseOutboxPayload(getOutboxRows(db).filter((r) => r.type === 'sale.created').at(-1)!);
    expect(saleEvent1.customerId).toBeUndefined();
    expect(saleEvent1.customerOpId).toBe(customerOutbox.op_id);
    expect(saleEvent1.customer).toEqual({ name: 'ليلى حسن', phone: '01012345678' });

    // الدفعة: shift.opened + customer.created + sale.created
    const batch = buildOutboxBatch(db, 50);
    expect(batch.envelopes.map((e) => e.type)).toEqual(['shift.opened', 'customer.created', 'sale.created']);
    const request = buildBatchRequest(batch.envelopes, { catalogVersion: 1, appVersion: '1.0.0', pendingOutbox: 3 });
    const response = responseFrom(
      [
        { opId: batch.envelopes[0]!.opId, seq: 1, status: 'processed', serverId: 'srv-shift-1' },
        {
          opId: customerOutbox.op_id,
          seq: 2,
          status: 'processed',
          serverId: 'srv-cust-9',
          serverReference: 'C-0009',
          result: { customerId: 'srv-cust-9', code: 'C-0009', localId: local.id },
        },
        {
          opId: batch.envelopes[2]!.opId,
          seq: 3,
          status: 'processed',
          serverId: 'srv-inv-1',
          serverReference: 'INV-1',
        },
      ],
      4,
    );
    const outcome = applySyncResponse(db, request, response);
    expect(outcome).toMatchObject({ ok: true, processed: 3 });

    // العميل ارتبط بالخادم وبقيت النسخة المحلية هي نفسها
    const linked = getCustomerRow(db, local.id)!;
    expect(linked).toMatchObject({
      id: local.id,
      server_id: 'srv-cust-9',
      code: 'C-0009',
      pending_sync: 0,
      balance_minor: 36000,
    });
    expect(getCustomerRow(db, 'srv-cust-9')).toBeUndefined();

    // إعادة تطبيق الاستجابة لا تكرر إضافة الرصيد
    applySyncResponse(db, request, response);
    expect(getCustomerRow(db, local.id)!.balance_minor).toBe(36000);

    // فاتورة ثانية لنفس العميل ترسل الآن customerId المركزي فقط
    const secondSale = checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
      payments: [{ method: 'cash', amountMinor: 10000 }],
      customerId: local.id,
    });
    expect(secondSale.receivableMinor).toBe(13000);
    const saleEvent2 = parseOutboxPayload(getOutboxRows(db).filter((r) => r.type === 'sale.created').at(-1)!);
    expect(saleEvent2.customerId).toBe('srv-cust-9');
    expect(saleEvent2.customerOpId).toBeUndefined();
    expect(saleEvent2.customer).toBeUndefined();

    // إقرار مزامنة الفاتورة الثانية قبل إنشاء المرتجع
    const sale2Batch = buildOutboxBatch(db, 50);
    expect(sale2Batch.envelopes.map((e) => e.type)).toEqual(['sale.created']);
    const sale2Event = sale2Batch.envelopes[0]!;
    applySyncResponse(
      db,
      buildBatchRequest(sale2Batch.envelopes, { catalogVersion: 1, appVersion: '1.0.0', pendingOutbox: 1 }),
      responseFrom(
        [
          {
            opId: sale2Event.opId,
            seq: sale2Event.seq,
            status: 'processed',
            serverId: 'srv-inv-2',
            serverReference: 'INV-2',
          },
        ],
        sale2Event.seq + 1,
      ),
    );
    expect(getCustomerRow(db, local.id)!.balance_minor).toBe(36000 + 13000);

    // مرتجع كرصيد على الفاتورة الأولى ثم إقراره من الخادم
    const firstLine = getSaleDetail(db, firstSale.saleId).lines[0]!;
    const creditReturn = createReturn(db, {
      saleId: firstSale.saleId,
      lines: [{ saleLineId: firstLine.id, qty: 1 }],
      reason: 'إرجاع قطعة كرصيد',
      refundMethod: 'credit',
    });
    expect(creditReturn.totalMinor).toBe(23000);
    const returnBatch = buildOutboxBatch(db, 50);
    expect(returnBatch.envelopes.map((e) => e.type)).toEqual(['return.created']);
    const returnReq = buildBatchRequest(returnBatch.envelopes, { catalogVersion: 1, appVersion: '1.0.0', pendingOutbox: 1 });
    const returnAck = responseFrom(
      [
        {
          opId: returnBatch.envelopes[0]!.opId,
          seq: returnBatch.envelopes[0]!.seq,
          status: 'processed',
          serverId: 'srv-ret-1',
          serverReference: 'RET-1',
          result: { returnId: 'srv-ret-1', returnNo: 'RET-1' },
        },
      ],
      returnBatch.envelopes[0]!.seq + 1,
    );
    const returnOutcome = applySyncResponse(db, returnReq, returnAck);
    // عند إقرار الاسترداد كرصيد ينخفض رصيد العميل المستحق (49000 - 23000 = 26000)
    expect(returnOutcome.processed).toBe(1);
    expect(getCustomerRow(db, local.id)!.balance_minor).toBe(49000 - 23000);
    const returnRow = db.prepare('SELECT server_return_id, return_no, sync_status FROM returns WHERE id = ?').get(creditReturn.id) as {
      server_return_id: string | null;
      return_no: string | null;
      sync_status: string;
    };
    expect(returnRow).toEqual({ server_return_id: 'srv-ret-1', return_no: 'RET-1', sync_status: 'synced' });
    // إعادة التطبيق لا تخصم الرصيد مرة ثانية
    applySyncResponse(db, returnReq, returnAck);
    expect(getCustomerRow(db, local.id)!.balance_minor).toBe(26000);

    // فاتورة على عميل مستورد من الخادم (bootstrap) ترسل معرّفه مباشرة
    checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
      payments: [{ method: 'cash', amountMinor: 23000 }],
      customerId: CUSTOMER_ID,
    });
    const importedSaleEvent = parseOutboxPayload(getOutboxRows(db).filter((r) => r.type === 'sale.created').at(-1)!);
    expect(importedSaleEvent.customerId).toBe(CUSTOMER_ID);
    expect(importedSaleEvent.customerOpId).toBeUndefined();
  });

  it('يطبق إغلاق الوردية من الخادم على السجل المحلي', () => {
    const { db } = setupPos({ openingFloatMinor: 10000 });
    const expectedBeforeClose = getOpenShift(db)!.expectedCashNowMinor!;
    const closed = closeShift(db, { countedCashMinor: expectedBeforeClose + 500 });
    const openRow = getOutboxRows(db).find((r) => r.type === 'shift.closed')!;
    const batch = buildOutboxBatch(db, 50);
    const request = buildBatchRequest(batch.envelopes, { catalogVersion: 1, appVersion: '1.0.0', pendingOutbox: 2 });
    const response = responseFrom(
      [
        { opId: batch.envelopes[0]!.opId, seq: 1, status: 'processed', serverId: 'srv-shift-1' },
        {
          opId: openRow.op_id,
          seq: 2,
          status: 'processed',
          serverId: 'srv-shift-1',
          result: {
            shiftId: 'srv-shift-1',
            expectedCashMinor: expectedBeforeClose + 100,
            countedCashMinor: expectedBeforeClose + 500,
            differenceMinor: 400,
          },
        },
      ],
      3,
    );
    expect(applySyncResponse(db, request, response).ok).toBe(true);
    const row = db.prepare('SELECT sync_status, expected_cash_minor, counted_cash_minor, difference_minor FROM shifts WHERE id = ?').get(closed.id) as {
      sync_status: string;
      expected_cash_minor: number;
      counted_cash_minor: number;
      difference_minor: number;
    };
    expect(row).toEqual({
      sync_status: 'synced',
      expected_cash_minor: expectedBeforeClose + 100,
      counted_cash_minor: expectedBeforeClose + 500,
      difference_minor: 400,
    });
  });
});

interface TestServer {
  url: string;
  requests: Array<{ method: string; path: string; auth: string | undefined; body: unknown }>;
  close: () => Promise<void>;
}

async function startServer(
  handler: (req: IncomingMessage, body: unknown) => { status?: number; data?: unknown },
): Promise<TestServer> {
  const requests: TestServer['requests'] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown = undefined;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      const path = (req.url ?? '').split('?')[0]!;
      requests.push({ method: req.method ?? 'GET', path, auth: req.headers.authorization, body });
      const result = handler(req, body);
      res.statusCode = result.status ?? 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(result.data ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

describe('نقطة البيع — محرك المزامنة مع خادم HTTP', () => {
  it('ينفذ دورة مزامنة كاملة: دفع الصادر وسحب المخصصات وإقرارها', async () => {
    const fixture = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }],
      openingFloatMinor: 10000,
    });
    const { db } = fixture;
    checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 2 }],
      payments: [{ method: 'cash', amountMinor: 46000 }],
    });

    const newPendingGrant = makeSignedGrant({
      grantId: 'g-pending-new',
      variantId: VARIANT_SHIRT,
      qty: 6,
      sequence: 2,
      status: 'pending',
      privateKey: fixture.privateKey,
      issuedAt: '2026-02-01T09:00:00.000Z',
    });

    let serverExpectedSeq = 1;
    const server = await startServer((req, body) => {
      const path = (req.url ?? '').split('?')[0]!;
      if (path === '/api/sync/state') {
        return {
          data: {
            serverTime: new Date().toISOString(),
            device: {
              id: 'dev-1',
              code: 'DEV-001',
              name: 'كاشير 1',
              branchId: 'branch-1',
              lastSyncSeq: 0,
              status: 'active',
            },
            expectedSeq: serverExpectedSeq,
            pendingGrants: 1,
            openConflicts: 0,
            catalogVersion: 1,
          },
        };
      }
      if (path === '/api/sync/events') {
        const batch = body as SyncBatchRequest;
        const acks = batch.events.map((event) => {
          serverExpectedSeq = event.seq + 1;
          if (event.type === 'shift.opened') {
            return { opId: event.opId, seq: event.seq, status: 'processed', serverId: 'srv-shift-1', serverReference: 'SH-1' };
          }
          return {
            opId: event.opId,
            seq: event.seq,
            status: 'processed',
            serverId: 'srv-inv-1',
            serverReference: 'INV-1001',
            result: { invoiceId: 'srv-inv-1', invoiceNo: 'INV-1001' },
          };
        });
        return {
          data: {
            serverTime: new Date().toISOString(),
            expectedSeq: serverExpectedSeq,
            acks,
            catalogVersion: 1,
          },
        };
      }
      if (path === '/api/sync/grants') {
        return {
          data: {
            serverTime: new Date().toISOString(),
            pendingGrants: [newPendingGrant],
            activeGrants: [],
            openConflicts: [],
            expectedSeq: serverExpectedSeq,
          },
        };
      }
      if (path === '/api/sync/allocation-ack') {
        const ids = ((body as { grantIds?: string[] }).grantIds ?? []);
        return {
          data: {
            acknowledged: ids.filter((id) => id === 'g-pending-new').length,
            alreadyAcknowledged: 0,
            notFound: ids.filter((id) => id !== 'g-pending-new'),
          },
        };
      }
      return { status: 404, data: { error: { code: 'NOT_FOUND', message: 'غير موجود' } } };
    });

    try {
      setMeta(db, 'base_url', server.url);
      const events: Array<{ type: string; data?: unknown }> = [];
      const engine = new SyncEngine({
        db,
        appVersion: '1.0.0',
        baseUrl: () => getMeta(db, 'base_url'),
        token: () => getMeta(db, 'device_token'),
        onChange: (event) => events.push(event),
      });

      const result = await engine.runOnce();
      expect(result).toMatchObject({
        ok: true,
        pushed: 2,
        processed: 2,
        conflicts: 0,
        failed: 0,
        pulledGrants: 1,
        acknowledgedGrants: 1,
      });

      // الطلبات والترويسات (سحب المخصصات يتم بعد دفعة البيع ثم مجدداً في نهاية الدورة)
      expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
        'GET /api/sync/state',
        'POST /api/sync/events',
        'GET /api/sync/grants',
        'POST /api/sync/allocation-ack',
        'GET /api/sync/grants',
      ]);
      expect(server.requests.every((r) => r.auth === 'Bearer dev_test.token.secret')).toBe(true);
      const ackBody = server.requests[3]!.body as { grantIds: string[] };
      expect(ackBody.grantIds).toEqual(['g-pending-new']);
      expect(server.requests[1]!.body).toMatchObject({
        events: [
          { seq: 1, type: 'shift.opened' },
          { seq: 2, type: 'sale.created' },
        ],
      });

      // الحالة المحلية بعد الدورة
      expect(getSaleDetail(db, (db.prepare('SELECT id FROM sales LIMIT 1').get() as { id: string }).id)).toMatchObject({
        syncStatus: 'synced',
        invoiceNo: 'INV-1001',
      });
      expect(getGrantRow(db, 'g1').server_remaining_qty).toBe(3);
      const pendingRow = getGrantRow(db, 'g-pending-new');
      expect(pendingRow).toMatchObject({
        verified: 1,
        local_status: 'acknowledged',
        server_status: 'pending',
        server_remaining_qty: 6,
      });
      expect(getGrantAvailableForVariant(db, VARIANT_SHIRT)).toBe(3 + 6);
      expect(listGrants(db).find((g) => g.grantId === 'g-pending-new')).toMatchObject({
        usable: true,
        verified: true,
        localStatus: 'acknowledged',
      });

      // runtime والحالة والأحداث
      expect(engine.runtime).toMatchObject({ online: true, running: false, lastError: null });
      const status = readSyncStatus(db, engine.runtime);
      expect(status).toMatchObject({
        online: true,
        pendingCount: 0,
        failedCount: 0,
        conflictCount: 0,
        pendingAckGrantCount: 0,
        usableGrantCount: 2,
        nextOutboxSeq: 3,
        lastServerSeq: 2,
      });
      expect(status.lastSyncAt).toBeTruthy();
      expect(events.some((e) => e.type === 'sync-status')).toBe(true);
      expect(events.some((e) => e.type === 'grants-updated')).toBe(true);
      expect((events.filter((e) => e.type === 'sync-status').at(-1)?.data as { pendingCount?: number }).pendingCount).toBe(0);

      // لا شيء لإرساله في دورة ثانية؛ تُسحب اللقطة فقط
      server.requests.length = 0;
      const second = await engine.runOnce();
      expect(second).toMatchObject({ ok: true, pushed: 0, processed: 0, pulledGrants: 1, acknowledgedGrants: 0 });
      expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /api/sync/state', 'GET /api/sync/grants']);

      // توقف الخادم: يعمل التطبيق دون اتصال ويسجل الخطأ
      await server.close();
      const offline = await engine.runOnce();
      expect(offline.ok).toBe(false);
      expect(engine.runtime.online).toBe(false);
      expect(engine.runtime.lastError).toBeTruthy();
      expect(readSyncStatus(db, engine.runtime).lastSyncError).toBeTruthy();
    } finally {
      await server.close().catch(() => undefined);
    }
  });

  it('يتوقف عند فجوة تسلسل بين صندوق الصادر وتوقع الخادم دون إرسال أي حدث', async () => {
    const { db } = setupPos({
      grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }],
    });
    checkout(db, {
      lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
      payments: [{ method: 'cash', amountMinor: 23000 }],
    });

    const server = await startServer((req) => {
      const path = (req.url ?? '').split('?')[0]!;
      if (path === '/api/sync/state') {
        return {
          data: {
            serverTime: new Date().toISOString(),
            device: {
              id: 'dev-1',
              code: 'DEV-001',
              name: 'كاشير 1',
              branchId: 'branch-1',
              lastSyncSeq: 4,
              status: 'active',
            },
            expectedSeq: 5,
            pendingGrants: 0,
            openConflicts: 0,
            catalogVersion: 1,
          },
        };
      }
      return { status: 500, data: { error: { code: 'UNEXPECTED', message: 'يجب ألا يُستدعى' } } };
    });

    try {
      setMeta(db, 'base_url', server.url);
      const engine = new SyncEngine({
        db,
        appVersion: '1.0.0',
        baseUrl: () => getMeta(db, 'base_url'),
        token: () => getMeta(db, 'device_token'),
      });
      const result = await engine.runOnce();
      expect(result.ok).toBe(false);
      expect(result.message).toContain('فجوة');
      expect(getMeta(db, 'sync_blocked_reason')).toBe('SYNC_SEQUENCE_GAP');
      expect(server.requests.map((r) => r.path)).toEqual(['/api/sync/state']);
      const conflict = listConflicts(db)[0]!;
      expect(conflict).toMatchObject({ code: 'SYNC_SEQUENCE_GAP', status: 'open' });
      // العملية الأولى عُلّمت محلياً كتعارض فجوة ولا يُرسل أي حدث
      const firstOutbox = getOutboxRows(db)[0]!;
      expect(firstOutbox).toMatchObject({ status: 'conflict', conflict_code: 'SYNC_SEQUENCE_GAP' });
      expect(getOutboxRows(db).filter((r) => r.seq > 1).every((r) => r.status === 'pending')).toBe(true);
      expect(getMetaInt(db, 'last_server_seq')).toBe(0);
    } finally {
      await server.close();
    }
  });

  it('يعرض أخطاء الخادم (401) برسالة واضحة دون تعطيل العمل المحلي', async () => {
    const { db } = setupPos({ grants: [{ grantId: 'g1', variantId: VARIANT_SHIRT, qty: 5 }] });
    const server = await startServer(() => ({
      status: 401,
      data: { error: { code: 'DEVICE_REVOKED', message: 'Device revoked' } },
    }));
    try {
      setMeta(db, 'base_url', server.url);
      const engine = new SyncEngine({
        db,
        appVersion: '1.0.0',
        baseUrl: () => getMeta(db, 'base_url'),
        token: () => getMeta(db, 'device_token'),
      });
      const result = await engine.runOnce();
      expect(result.ok).toBe(false);
      expect(result.message).toContain('إلغاء تفويض');
      expect(engine.runtime.lastError).toContain('إلغاء تفويض');
      // يمكن متابعة البيع محلياً رغم رفض المزامنة
      const sale = checkout(db, {
        lines: [{ variantId: VARIANT_SHIRT, qty: 1 }],
        payments: [{ method: 'cash', amountMinor: 23000 }],
      });
      expect(sale.totalMinor).toBe(23000);
    } finally {
      await server.close();
    }
  });
});
