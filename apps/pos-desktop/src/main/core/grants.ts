import { createPublicKey, verify } from 'node:crypto';
import { allocationSignaturePayload } from '@erp/synchronization';
import type { DB } from '../db/database.js';
import type { GrantView } from '../../shared/types.js';
import { badRequest, conflict } from './errors.js';
import { nowIso, toInt } from './util.js';

export interface ServerGrant {
  grantId: string;
  deviceId: string;
  branchId: string;
  variantId: string;
  grantedQty: number;
  consumedQty?: number;
  revokedQty?: number;
  remainingQty: number;
  status: string;
  sequence: number;
  contractVersion: number;
  issuedAt: string;
  acknowledgedAt?: string | null;
  sourceType?: string | null;
  signature: string;
  qty: number;
}

interface GrantRow {
  grant_id: string;
  device_id: string;
  branch_id: string;
  variant_id: string;
  granted_qty: number;
  consumed_qty: number;
  revoked_qty: number;
  server_remaining_qty: number;
  server_status: string;
  local_status: string;
  sequence: number;
  contract_version: number;
  issued_at: string;
  acknowledged_at: string | null;
  source_type: string | null;
  signature: string;
  verified: number;
  qty: number;
  synced_at: string;
}

/** التحقق من توقيع المخصص بمفتاح الخادم العام Ed25519 */
export function verifyGrantSignature(publicKeyPem: string, grant: ServerGrant): boolean {
  try {
    const payload = allocationSignaturePayload({
      grantId: String(grant.grantId),
      deviceId: String(grant.deviceId),
      branchId: String(grant.branchId),
      variantId: String(grant.variantId),
      qty: toInt(grant.qty ?? grant.grantedQty),
      contractVersion: toInt(grant.contractVersion, 1),
      issuedAt: String(grant.issuedAt),
      sequence: toInt(grant.sequence),
    });
    const key = createPublicKey(publicKeyPem);
    const signature = Buffer.from(String(grant.signature ?? ''), 'base64');
    if (signature.length === 0) return false;
    return verify(null, Buffer.from(payload, 'utf8'), key, signature);
  } catch {
    return false;
  }
}

function mapLocalStatus(serverStatus: string, existingLocal: string | undefined): string {
  switch (serverStatus) {
    case 'revoked':
      return 'revoked';
    case 'settled':
      return 'settled';
    case 'pending':
      // إن أقرّ الجهاز المخصص محلياً لا تتراجع الحالة بسبب لقطة قديمة
      return existingLocal === 'acknowledged' || existingLocal === 'active' ? existingLocal : 'pending';
    case 'acknowledged':
      return existingLocal === 'active' ? 'active' : 'acknowledged';
    case 'active':
      return 'active';
    default:
      return existingLocal === 'acknowledged' || existingLocal === 'active' ? existingLocal : 'pending';
  }
}

/**
 * يستورد لقطة مخصصات من الخادم. يجب استدعاؤها داخل معاملة.
 * إن كانت اللقطة كاملة (قائمة pending + active) تُعطَّل المخصصات غير المذكورة فيها.
 */
export function importGrantSnapshot(
  db: DB,
  grants: ServerGrant[],
  publicKeyPem: string | null,
  options: { fullSnapshot?: boolean; now?: string } = {},
): { imported: number; valid: number; invalid: number } {
  const now = options.now ?? nowIso();
  const selectExisting = db.prepare('SELECT local_status FROM grants WHERE grant_id = ?');
  const upsert = db.prepare(`
    INSERT INTO grants (
      grant_id, device_id, branch_id, variant_id, granted_qty, consumed_qty, revoked_qty,
      server_remaining_qty, server_status, local_status, sequence, contract_version, issued_at,
      acknowledged_at, source_type, signature, verified, qty, synced_at
    ) VALUES (
      @grant_id, @device_id, @branch_id, @variant_id, @granted_qty, @consumed_qty, @revoked_qty,
      @server_remaining_qty, @server_status, @local_status, @sequence, @contract_version, @issued_at,
      @acknowledged_at, @source_type, @signature, @verified, @qty, @synced_at
    )
    ON CONFLICT(grant_id) DO UPDATE SET
      device_id = excluded.device_id,
      branch_id = excluded.branch_id,
      variant_id = excluded.variant_id,
      granted_qty = excluded.granted_qty,
      consumed_qty = excluded.consumed_qty,
      revoked_qty = excluded.revoked_qty,
      server_remaining_qty = excluded.server_remaining_qty,
      server_status = excluded.server_status,
      local_status = excluded.local_status,
      sequence = excluded.sequence,
      contract_version = excluded.contract_version,
      issued_at = excluded.issued_at,
      acknowledged_at = excluded.acknowledged_at,
      source_type = excluded.source_type,
      signature = excluded.signature,
      verified = excluded.verified,
      qty = excluded.qty,
      synced_at = excluded.synced_at
  `);

  let valid = 0;
  let invalid = 0;
  const seenIds: string[] = [];

  for (const grant of grants) {
    const grantId = String(grant.grantId ?? '');
    if (!grantId) continue;
    seenIds.push(grantId);
    const row = selectExisting.get(grantId) as { local_status: string } | undefined;
    const verified = publicKeyPem ? verifyGrantSignature(publicKeyPem, grant) : false;
    if (verified) valid += 1;
    else invalid += 1;
    const serverStatus = String(grant.status ?? 'pending');
    const localStatus = mapLocalStatus(serverStatus, row?.local_status);
    upsert.run({
      grant_id: grantId,
      device_id: String(grant.deviceId ?? ''),
      branch_id: String(grant.branchId ?? ''),
      variant_id: String(grant.variantId ?? ''),
      granted_qty: toInt(grant.grantedQty),
      consumed_qty: toInt(grant.consumedQty),
      revoked_qty: toInt(grant.revokedQty),
      server_remaining_qty: Math.max(0, toInt(grant.remainingQty)),
      server_status: serverStatus,
      local_status: localStatus,
      sequence: toInt(grant.sequence),
      contract_version: toInt(grant.contractVersion, 1),
      issued_at: String(grant.issuedAt ?? now),
      acknowledged_at: grant.acknowledgedAt ? String(grant.acknowledgedAt) : null,
      source_type: grant.sourceType ? String(grant.sourceType) : null,
      signature: String(grant.signature ?? ''),
      verified: verified ? 1 : 0,
      qty: toInt(grant.qty ?? grant.grantedQty),
      synced_at: now,
    });
  }

  if (options.fullSnapshot) {
    // أي مخصص لم يعد ضمن اللقطة (مستهلك بالكامل أو ملغى على الخادم) يصبح غير قابل للاستخدام
    const activeRows = db
      .prepare(
        `SELECT grant_id FROM grants WHERE server_status IN ('pending','acknowledged','active')`,
      )
      .all() as Array<{ grant_id: string }>;
    const seen = new Set(seenIds);
    const deactivate = db.prepare(
      `UPDATE grants SET server_status = 'inactive', synced_at = ? WHERE grant_id = ?`,
    );
    for (const row of activeRows) {
      if (!seen.has(row.grant_id)) deactivate.run(now, row.grant_id);
    }
  }

  return { imported: seenIds.length, valid, invalid };
}

/** إجمالي الاستهلاك المحلي غير المؤكد على الخادم لكل مخصص */
export function getPendingLocalConsumption(db: DB): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT sl.grant_id AS grant_id, COALESCE(SUM(sl.qty), 0) AS qty
       FROM sale_lines sl
       JOIN sales s ON s.id = sl.sale_id
       LEFT JOIN outbox o ON o.op_id = s.op_id
       WHERE sl.grant_id IS NOT NULL
         AND s.status != 'void'
         AND (o.op_id IS NULL OR o.status NOT IN ('done', 'cancelled'))
       GROUP BY sl.grant_id`,
    )
    .all() as Array<{ grant_id: string; qty: number }>;
  const map = new Map<string, number>();
  for (const row of rows) map.set(row.grant_id, Number(row.qty) || 0);
  return map;
}

function pendingForGrant(db: DB, grantId: string): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(sl.qty), 0) AS qty
       FROM sale_lines sl
       JOIN sales s ON s.id = sl.sale_id
       LEFT JOIN outbox o ON o.op_id = s.op_id
       WHERE sl.grant_id = ?
         AND s.status != 'void'
         AND (o.op_id IS NULL OR o.status NOT IN ('done', 'cancelled'))`,
    )
    .get(grantId) as { qty: number };
  return Number(row.qty) || 0;
}

export function isGrantUsable(row: Pick<GrantRow, 'verified' | 'local_status'>): boolean {
  return row.verified === 1 && (row.local_status === 'acknowledged' || row.local_status === 'active');
}

export interface UsableGrant {
  grantId: string;
  grantedQty: number;
  serverRemainingQty: number;
  pendingQty: number;
  availableQty: number;
  issuedAt: string;
  sequence: number;
}

/** المخصصات القابلة للاستخدام لصنف معين مرتبة بالأقدم أولاً */
export function listUsableGrantsForVariant(db: DB, variantId: string): UsableGrant[] {
  const rows = db
    .prepare(
      `SELECT g.*,
        COALESCE((
          SELECT SUM(sl.qty) FROM sale_lines sl
          JOIN sales s ON s.id = sl.sale_id
          LEFT JOIN outbox o ON o.op_id = s.op_id
          WHERE sl.grant_id = g.grant_id AND s.status != 'void' AND (o.op_id IS NULL OR o.status NOT IN ('done', 'cancelled'))
        ), 0) AS pending_qty
       FROM grants g
       WHERE g.variant_id = ?
         AND g.verified = 1
         AND g.local_status IN ('acknowledged', 'active')
       ORDER BY g.issued_at ASC, g.sequence ASC`,
    )
    .all(variantId) as Array<GrantRow & { pending_qty: number }>;
  const result: UsableGrant[] = [];
  for (const row of rows) {
    const pendingQty = Number(row.pending_qty) || 0;
    const availableQty = Math.max(0, Number(row.server_remaining_qty) - pendingQty);
    if (availableQty <= 0) continue;
    result.push({
      grantId: row.grant_id,
      grantedQty: row.granted_qty,
      serverRemainingQty: row.server_remaining_qty,
      pendingQty,
      availableQty,
      issuedAt: row.issued_at,
      sequence: row.sequence,
    });
  }
  return result;
}

/**
 * تخصيص كمية صنف من المخصصات المتاحة (قد تُقسَّم على أكثر من مخصص).
 * يجب استدعاؤها داخل معاملة كتابة. لا تعدّل الصفوف هنا: الاستهلاك يُسجَّل كبنود بيع معلّقة.
 */
export function allocateGrantsForSale(
  db: DB,
  variantId: string,
  qty: number,
): Array<{ grantId: string; qty: number }> {
  if (!Number.isInteger(qty) || qty <= 0) throw badRequest('الكمية غير صالحة', 'INVALID_QTY');
  const usable = listUsableGrantsForVariant(db, variantId);
  const totalAvailable = usable.reduce((sum, g) => sum + g.availableQty, 0);
  if (totalAvailable < qty) {
    throw conflict(
      `الكمية المتاحة على الجهاز غير كافية للصنف (المطلوب ${qty}، المتاح ${totalAvailable})`,
      'INSUFFICIENT_ALLOCATION',
      { variantId, requested: qty, available: totalAvailable },
    );
  }
  const parts: Array<{ grantId: string; qty: number }> = [];
  let remaining = qty;
  for (const grant of usable) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, grant.availableQty);
    if (take > 0) {
      parts.push({ grantId: grant.grantId, qty: take });
      remaining -= take;
    }
  }
  return parts;
}

export function markGrantsAcknowledged(
  db: DB,
  grantIds: string[],
  acknowledgedAt: string = nowIso(),
): number {
  const stmt = db.prepare(`
    UPDATE grants
    SET local_status = CASE
          WHEN server_status = 'active' THEN 'active'
          ELSE 'acknowledged'
        END,
        acknowledged_at = COALESCE(acknowledged_at, ?)
    WHERE grant_id = ?
      AND verified = 1
      AND local_status = 'pending'
      AND server_status NOT IN ('revoked', 'settled', 'inactive')
  `);
  let changed = 0;
  for (const id of grantIds) {
    changed += stmt.run(acknowledgedAt, id).changes;
  }
  return changed;
}

export function listVerifiedPendingGrantIds(db: DB): string[] {
  const rows = db
    .prepare(
      `SELECT grant_id FROM grants
       WHERE verified = 1 AND local_status = 'pending'
         AND server_status NOT IN ('revoked', 'settled', 'inactive')`,
    )
    .all() as Array<{ grant_id: string }>;
  return rows.map((row) => row.grant_id);
}

/**
 * عند تأكيد الخادم لعملية بيع (processed/duplicate): نخصم الكمية المستهلكة من
 * الرصيد المخزن للمخصصات ثم تُحدَّث اللقطة من الخادم فوراً بعد الدفعة.
 * يجب استدعاؤها داخل معاملة.
 */
export function applyServerConsumption(
  db: DB,
  consumed: Array<{ grantId: string; qty: number }>,
): void {
  const stmt = db.prepare(
    `UPDATE grants
     SET server_remaining_qty = MAX(0, server_remaining_qty - ?),
         synced_at = ?
     WHERE grant_id = ?`,
  );
  const now = nowIso();
  for (const item of consumed) {
    if (!item.grantId || item.qty <= 0) continue;
    stmt.run(item.qty, now, item.grantId);
  }
}

export function getGrantAvailableForVariant(db: DB, variantId: string): number {
  return listUsableGrantsForVariant(db, variantId).reduce((sum, g) => sum + g.availableQty, 0);
}

export function ensureGrantUsableForQty(db: DB, grantId: string, variantId: string, qty: number): void {
  const row = db.prepare('SELECT * FROM grants WHERE grant_id = ?').get(grantId) as GrantRow | undefined;
  if (!row) throw conflict('المخصص المشار إليه غير موجود محلياً', 'ALLOCATION_NOT_FOUND');
  if (row.variant_id !== variantId) throw conflict('المخصص لا يخص الصنف المحدد', 'ALLOCATION_NOT_FOUND');
  if (!isGrantUsable(row)) {
    throw conflict('المخصص غير مُقرّ أو غير صالح للاستخدام', 'ALLOCATION_NOT_ACKNOWLEDGED');
  }
  const pending = pendingForGrant(db, grantId);
  const available = Math.max(0, row.server_remaining_qty - pending);
  if (available < qty) {
    throw conflict(
      `المتبقي من المخصص (${available}) لا يكفي لاستهلاك ${qty}`,
      'INSUFFICIENT_ALLOCATION',
      { grantId, available, requested: qty },
    );
  }
}

export function listGrants(db: DB): GrantView[] {
  const rows = db
    .prepare(
      `SELECT g.*, p.name AS product_name, v.sku AS sku,
        COALESCE((
          SELECT SUM(sl.qty) FROM sale_lines sl
          JOIN sales s ON s.id = sl.sale_id
          JOIN outbox o ON o.op_id = s.op_id
          WHERE sl.grant_id = g.grant_id AND s.status != 'void' AND (o.op_id IS NULL OR o.status NOT IN ('done', 'cancelled'))
        ), 0) AS pending_qty
       FROM grants g
       LEFT JOIN variants v ON v.id = g.variant_id
       LEFT JOIN products p ON p.id = v.product_id
       ORDER BY CASE WHEN g.local_status IN ('acknowledged','active') AND g.verified = 1 THEN 0 ELSE 1 END,
                g.issued_at DESC`,
    )
    .all() as Array<
    GrantRow & { product_name: string | null; sku: string | null; pending_qty: number }
  >;
  return rows.map((row) => {
    const reservedLocalQty = Number(row.pending_qty) || 0;
    const usable = isGrantUsable(row);
    return {
      grantId: row.grant_id,
      variantId: row.variant_id,
      productName: row.product_name,
      sku: row.sku,
      grantedQty: row.granted_qty,
      reservedLocalQty,
      remainingQty: Math.max(0, Number(row.server_remaining_qty) - reservedLocalQty),
      serverStatus: row.server_status,
      localStatus: row.local_status,
      usable,
      verified: row.verified === 1,
      sourceType: row.source_type,
      issuedAt: row.issued_at,
      sequence: row.sequence,
    };
  });
}

export function countGrantStates(db: DB): {
  usable: number;
  pendingAck: number;
  unverified: number;
  outstandingQty: number;
} {
  const pending = getPendingLocalConsumption(db);
  const rows = db
    .prepare(
      `SELECT * FROM grants WHERE local_status IN ('pending','acknowledged','active')`,
    )
    .all() as GrantRow[];
  let usable = 0;
  let pendingAck = 0;
  let unverified = 0;
  let outstandingQty = 0;
  for (const row of rows) {
    if (row.verified !== 1) {
      unverified += 1;
      continue;
    }
    if (row.local_status === 'pending') {
      pendingAck += 1;
      continue;
    }
    if (isGrantUsable(row)) {
      usable += 1;
      const remaining = Math.max(0, row.server_remaining_qty - (pending.get(row.grant_id) ?? 0));
      outstandingQty += remaining;
    }
  }
  return { usable, pendingAck, unverified, outstandingQty };
}
