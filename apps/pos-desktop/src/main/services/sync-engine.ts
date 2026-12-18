import type { SyncBatchRequest } from '@erp/synchronization';
import type { DB } from '../db/database.js';
import { deleteMeta, getMeta, getMetaInt, getMetaJson, setMeta } from '../db/migrations.js';
import type { SyncRunResult, SyncStatusView } from '../../shared/types.js';
import {
  getConfig,
  getDeviceInfo,
  applyBootstrap,
  type BootstrapPayload,
} from '../core/bootstrap.js';
import { importServerConflicts } from '../core/conflicts.js';
import {
  countGrantStates,
  importGrantSnapshot,
  listVerifiedPendingGrantIds,
  markGrantsAcknowledged,
  type ServerGrant,
} from '../core/grants.js';
import {
  applySyncResponse,
  buildBatchRequest,
  buildOutboxBatch,
  countOpenConflicts,
  countOutboxByStatus,
  recordLocalConflict,
} from '../core/outbox.js';
import { newId, nowIso, toInt } from '../core/util.js';
import { ApiError, SyncApiClient } from '../net/api-client.js';

export interface SyncRuntime {
  online: boolean;
  running: boolean;
  lastError: string | null;
}

export function emptySyncResult(): SyncRunResult {
  return {
    ok: true,
    pushed: 0,
    processed: 0,
    duplicates: 0,
    conflicts: 0,
    failed: 0,
    pulledGrants: 0,
    acknowledgedGrants: 0,
    catalogUpdated: false,
  };
}

export interface SyncEngineOptions {
  db: DB;
  appVersion: string;
  baseUrl: () => string | null;
  token: () => string | null;
  onChange?: (event: { type: string; data?: unknown }) => void;
}

export function readSyncStatus(db: DB, runtime: SyncRuntime): SyncStatusView {
  const device = getDeviceInfo(db);
  const outbox = countOutboxByStatus(db);
  const grantStates = countGrantStates(db);
  const baseUrl = getMeta(db, 'base_url') ?? '';
  return {
    enrolled: Boolean(device && getMeta(db, 'device_token')),
    online: runtime.online,
    running: runtime.running,
    baseUrl,
    deviceCode: device?.code ?? null,
    deviceName: device?.name ?? null,
    branchName: device?.branchName ?? null,
    lastSyncAt: getMeta(db, 'last_sync_at'),
    lastSyncError: runtime.lastError ?? getMeta(db, 'last_sync_error'),
    lastServerSeq: getMetaInt(db, 'last_server_seq', 0),
    nextOutboxSeq: getMetaInt(db, 'next_outbox_seq', 1),
    catalogVersion: getMetaInt(db, 'catalog_version', 0),
    pendingCount: outbox.pending,
    failedCount: outbox.failed,
    conflictCount: Math.max(outbox.conflict, countOpenConflicts(db)),
    usableGrantCount: grantStates.usable,
    pendingAckGrantCount: grantStates.pendingAck,
    unverifiedGrantCount: grantStates.unverified,
    lastPullAt: getMeta(db, 'last_pull_at'),
  };
}

export class SyncEngine {
  private readonly db: DB;
  private readonly appVersion: string;
  private readonly getBaseUrl: () => string | null;
  private readonly getToken: () => string | null;
  private readonly onChange?: (event: { type: string; data?: unknown }) => void;
  readonly runtime: SyncRuntime = { online: false, running: false, lastError: null };
  private currentRun: Promise<SyncRunResult> | null = null;
  private rerunRequested = false;

  constructor(options: SyncEngineOptions) {
    this.db = options.db;
    this.appVersion = options.appVersion;
    this.getBaseUrl = options.baseUrl;
    this.getToken = options.token;
    this.onChange = options.onChange;
    const savedError = getMeta(this.db, 'last_sync_error');
    this.runtime.lastError = savedError;
  }

  private emit(type: string, data?: unknown): void {
    try {
      this.onChange?.({ type, data });
    } catch {
      // تجاهل أخطاء الإشعار
    }
  }

  private makeApi(): SyncApiClient | null {
    const baseUrl = this.getBaseUrl();
    const token = this.getToken();
    if (!baseUrl || !token) return null;
    return new SyncApiClient({ baseUrl, token });
  }

  runOnce(): Promise<SyncRunResult> {
    if (this.currentRun) {
      this.rerunRequested = true;
      return this.currentRun;
    }
    const run = this.execute().finally(() => {
      this.currentRun = null;
      if (this.rerunRequested) {
        this.rerunRequested = false;
        void this.runOnce().catch(() => undefined);
      }
      this.emit('sync-status', readSyncStatus(this.db, this.runtime));
    });
    this.currentRun = run;
    return run;
  }

  private fail(result: SyncRunResult, message: string, persist = true): SyncRunResult {
    result.ok = false;
    result.message = message;
    this.runtime.lastError = message;
    if (persist) setMeta(this.db, 'last_sync_error', message);
    return result;
  }

  private async execute(): Promise<SyncRunResult> {
    const result = emptySyncResult();
    const api = this.makeApi();
    if (!api) {
      return this.fail(result, 'الجهاز غير مسجل بعد؛ أدخل رمز التسجيل أولاً', false);
    }
    this.runtime.running = true;
    this.emit('sync-status', readSyncStatus(this.db, this.runtime));
    try {
      // 1) حالة الجهاز من الخادم
      const state = await api.state();
      if (state.device.status !== 'active') {
        const message =
          state.device.status === 'revoked'
            ? 'تم إلغاء تفويض هذا الجهاز؛ تواصل مع الإدارة'
            : state.device.status === 'suspended'
              ? 'تم إيقاف هذا الجهاز مؤقتاً؛ تواصل مع الإدارة'
              : 'الجهاز غير مفعّل على الخادم';
        this.runtime.online = true;
        return this.fail(result, message);
      }

      // 2) السحب الأولي / تحديث الكتالوج عند تغيّره على الخادم
      const localCatalog = getMetaInt(this.db, 'catalog_version', 0);
      const hasConfig = getMeta(this.db, 'config') !== null;
      const hasBootstrap = getMeta(this.db, 'last_bootstrap_at') !== null;
      if (!hasConfig || !hasBootstrap || state.catalogVersion > localCatalog) {
        const bootstrapPayload = (await api.bootstrap()) as BootstrapPayload;
        applyBootstrap(this.db, bootstrapPayload);
        result.catalogUpdated = true;
        this.emit('catalog-updated');
      }

      // 3) دفع صندوق الصادر بالدفعات
      let expectedSeq = state.expectedSeq;
      const blockedReason = getMeta(this.db, 'sync_blocked_reason');
      if (blockedReason !== 'SYNC_SEQUENCE_GAP') {
        for (let round = 0; round < 10; round += 1) {
          const batch = buildOutboxBatch(this.db, 50);
          if (batch.envelopes.length === 0) break;
          const first = batch.envelopes[0]!;
          if (first.seq !== expectedSeq) {
            this.recordSequenceGap(first.opId, first.seq, expectedSeq);
            return this.fail(
              result,
              `فجوة في تسلسل المزامنة: الخادم يتوقع ${expectedSeq} بينما العملية التالية ${first.seq}. يلزم إعادة ضبط من الإدارة`,
            );
          }
          let contiguous = true;
          for (let i = 0; i < batch.envelopes.length; i += 1) {
            if (batch.envelopes[i]!.seq !== expectedSeq + i) {
              contiguous = false;
              break;
            }
          }
          if (!contiguous) {
            const gapEvent = batch.envelopes.find((event, i) => event.seq !== expectedSeq + i) ?? first;
            this.recordSequenceGap(gapEvent.opId, gapEvent.seq, expectedSeq);
            return this.fail(result, 'فجوة في تسلسل صندوق الصادر؛ يلزم إعادة ضبط من الإدارة');
          }

          const currentConfig = getConfig(this.db);
          const request: SyncBatchRequest = buildBatchRequest(batch.envelopes, {
            catalogVersion: currentConfig.catalogVersion,
            appVersion: this.appVersion,
            pendingOutbox: batch.envelopes.length,
          });
          const response = await api.events(request);
          const outcome = applySyncResponse(this.db, request, response);
          result.pushed += outcome.pushed;
          result.processed += outcome.processed;
          result.duplicates += outcome.duplicates;
          result.conflicts += outcome.conflicts;
          result.failed += outcome.failed;

          if (outcome.catalogChanged) {
            const bootstrapPayload = (await api.bootstrap()) as BootstrapPayload;
            applyBootstrap(this.db, bootstrapPayload);
            result.catalogUpdated = true;
            this.emit('catalog-updated');
          }
          if (outcome.needsGrantRefresh) {
            await this.pullGrantsAndAck(api, result);
          }
          if (typeof response.expectedSeq === 'number') {
            expectedSeq = response.expectedSeq;
          } else {
            expectedSeq += batch.envelopes.length;
          }
          if (outcome.failed > 0 || outcome.sequenceGapBlocked) break;
          if ((response.acks?.length ?? 0) === 0) break;
          if (outcome.processed + outcome.duplicates + outcome.conflicts < batch.envelopes.length) break;
        }
      } else {
        result.ok = false;
        result.message = 'المزامنة متوقفة بسبب فجوة تسلسل سابقة تحتاج إعادة ضبط إدارية';
      }

      // 4) سحب المخصصات وإقرار الجديد منها دائماً
      await this.pullGrantsAndAck(api, result);

      this.runtime.online = true;
      this.runtime.lastError = null;
      setMeta(this.db, 'last_sync_at', nowIso());
      deleteMeta(this.db, 'last_sync_error');
      if (result.ok) deleteMeta(this.db, 'sync_blocked_reason');
      this.db
        .prepare(`INSERT INTO sync_log (at, direction, status, detail) VALUES (?, 'sync', ?, ?)`)
        .run(
          nowIso(),
          result.ok ? 'ok' : 'partial',
          `pushed=${result.pushed} processed=${result.processed} conflicts=${result.conflicts} failed=${result.failed}`,
        );
      return result;
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 0) {
          this.runtime.online = false;
          this.runtime.lastError = error.message;
          return this.fail(result, error.message, true);
        }
        this.runtime.online = true;
        if (error.status === 401 || error.status === 403) {
          const mapped =
            error.code === 'DEVICE_REVOKED'
              ? 'تم إلغاء تفويض هذا الجهاز؛ تواصل مع الإدارة'
              : error.code === 'DEVICE_SUSPENDED'
                ? 'تم إيقاف هذا الجهاز مؤقتاً؛ تواصل مع الإدارة'
                : error.message || 'فشل توثيق الجهاز';
          return this.fail(result, mapped);
        }
        return this.fail(result, error.message || 'تعذرت المزامنة مع الخادم');
      }
      return this.fail(result, error instanceof Error ? error.message : 'خطأ غير متوقع أثناء المزامنة');
    } finally {
      this.runtime.running = false;
      if (result.ok) {
        this.runtime.lastError = null;
        // عند النجاح نمسح الخطأ المخزن (تم بالفعل أعلاه) ونعيد الحالة
        if (!getMeta(this.db, 'sync_blocked_reason')) deleteMeta(this.db, 'last_sync_error');
      }
    }
  }

  private recordSequenceGap(opId: string, seq: number, expectedSeq: number): void {
    const now = nowIso();
    const message = `فجوة في تسلسل المزامنة: الخادم يتوقع ${expectedSeq} بينما وصل ${seq}`;
    const tx = this.db.transaction(() => {
      this.db
        .prepare(`UPDATE outbox SET status = 'conflict', conflict_code = 'SYNC_SEQUENCE_GAP', conflict_message = ?, updated_at = ? WHERE op_id = ?`)
        .run(message, now, opId);
      recordLocalConflict(this.db, {
        opId,
        type: 'unknown',
        seq,
        code: 'SYNC_SEQUENCE_GAP',
        message,
      });
      setMeta(this.db, 'sync_blocked_reason', 'SYNC_SEQUENCE_GAP');
    });
    tx();
  }

  /** سحب لقطة المخصصات، إقرار المعلّق، واستيراد تعارضات الخادم */
  async pullGrantsAndAck(api: SyncApiClient, result?: SyncRunResult): Promise<void> {
    const snapshot = await api.grants();
    const publicKey = getMeta(this.db, 'public_key');
    const grants: ServerGrant[] = [
      ...((snapshot.pendingGrants ?? []) as unknown as ServerGrant[]),
      ...((snapshot.activeGrants ?? []) as unknown as ServerGrant[]),
    ];
    const pull = this.db.transaction(() => {
      const imported = importGrantSnapshot(this.db, grants, publicKey, { fullSnapshot: true });
      importServerConflicts(this.db, snapshot.openConflicts ?? []);
      setMeta(this.db, 'last_pull_at', nowIso());
      if (typeof snapshot.expectedSeq === 'number') {
        setMeta(
          this.db,
          'last_server_seq',
          String(Math.max(getMetaInt(this.db, 'last_server_seq', 0), snapshot.expectedSeq - 1)),
        );
      }
      return imported;
    });
    const imported = pull();
    if (result) {
      result.pulledGrants = imported.imported;
    }
    if (imported.invalid > 0) {
      this.db
        .prepare(`INSERT INTO sync_log (at, direction, status, detail) VALUES (?, 'pull', 'warning', ?)`)
        .run(nowIso(), `invalidGrantSignatures=${imported.invalid}`);
    }

    const pendingIds = listVerifiedPendingGrantIds(this.db);
    if (pendingIds.length > 0) {
      const ack = await api.allocationAck(pendingIds);
      const notFound = new Set(ack.notFound ?? []);
      const toMark = pendingIds.filter((id) => !notFound.has(id));
      const markTx = this.db.transaction(() => markGrantsAcknowledged(this.db, toMark, nowIso()));
      const changed = markTx();
      setMeta(this.db, 'last_ack_at', nowIso());
      if (result) result.acknowledgedGrants = changed;
      if (changed > 0) this.emit('grants-updated');
    }
    this.db
      .prepare(`INSERT INTO sync_log (at, direction, status, detail) VALUES (?, 'pull', 'ok', ?)`)
      .run(nowIso(), `grants=${imported.imported} invalid=${imported.invalid} pending=${pendingIds.length}`);
  }
}

export function resetStuckSendingOutbox(db: DB): void {
  // استرجاع أي أحداث عالقة بحالة sending بعد إغلاق غير طبيعي
  db.prepare(`UPDATE outbox SET status = 'pending' WHERE status = 'sending'`).run();
}

export function getStoredRuntimeInfo(db: DB): { lastOutboxPushAt: string | null; pendingGrants: number } {
  return {
    lastOutboxPushAt: getMeta(db, 'last_outbox_push_at'),
    pendingGrants: toInt(getMetaJson<number>(db, 'pending_grants_count', 0)),
  };
}

export function newLocalConflictId(): string {
  return newId();
}
