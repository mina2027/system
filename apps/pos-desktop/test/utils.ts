import { expect } from 'vitest';
import type { DB } from '../src/main/db/database.js';
import { loginCashier } from '../src/main/core/auth.js';
import { PosError } from '../src/main/core/errors.js';
import { openShift } from '../src/main/core/shifts.js';
import {
  generateAllocationKeys,
  makeSignedGrant,
  seedBootstrap,
  type SeededContext,
} from './helpers.js';

export interface GrantSpec {
  grantId: string;
  variantId: string;
  qty: number;
  sequence?: number;
  /** acknowledged (افتراضي) | pending | active | revoked | settled */
  status?: string;
  remainingQty?: number;
  sourceType?: string;
  issuedAt?: string;
}

export interface PosFixture extends SeededContext {
  shiftId: string;
  actor: { id: string; username: string; fullName: string };
}

export function setupPos(
  options: {
    grants?: GrantSpec[];
    openingFloatMinor?: number;
    openShift?: boolean;
    login?: boolean;
    tamperSignature?: boolean;
    markBootstrapped?: boolean;
  } = {},
): PosFixture {
  const keys = generateAllocationKeys();
  const grants = (options.grants ?? []).map((spec, index) =>
    makeSignedGrant({
      grantId: spec.grantId,
      variantId: spec.variantId,
      qty: spec.qty,
      sequence: spec.sequence ?? index + 1,
      issuedAt: spec.issuedAt,
      status: spec.status ?? 'acknowledged',
      remainingQty: spec.remainingQty,
      sourceType: spec.sourceType,
      privateKey: keys.privateKey,
    }),
  );
  if (options.tamperSignature && grants[0]) {
    grants[0] = { ...grants[0], signature: 'AAAA' };
  }
  const seeded = seedBootstrap(grants, {
    publicKeyPem: keys.publicKeyPem,
    privateKey: keys.privateKey,
    markBootstrapped: options.markBootstrapped,
  });
  const actor = { id: 'cashier-1', username: 'ahmed', fullName: 'أحمد الكاشير' };
  let shiftId = '';
  if (options.login !== false) {
    loginCashier(seeded.db, 'ahmed', '1234');
  }
  if (options.login !== false && options.openShift !== false) {
    const shift = openShift(seeded.db, actor, {
      openingFloatMinor: options.openingFloatMinor ?? 10000,
      registerName: 'كاشير 1',
    });
    shiftId = shift.id;
  }
  return { ...seeded, shiftId, actor };
}

export function expectPosError(fn: () => unknown, code: string): PosError {
  let thrown: unknown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  if (thrown === undefined) {
    throw new Error(`توقع خطأ بالكود ${code} لكن الدالة لم تُخطئ`);
  }
  expect(thrown).toBeInstanceOf(PosError);
  expect((thrown as PosError).code).toBe(code);
  return thrown as PosError;
}

export interface OutboxRowShape {
  op_id: string;
  seq: number;
  type: string;
  payload: string;
  occurred_at: string;
  status: string;
  attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
  server_id: string | null;
  server_reference: string | null;
  conflict_code: string | null;
  conflict_message: string | null;
}

export function getOutboxRows(db: DB): OutboxRowShape[] {
  return db.prepare('SELECT * FROM outbox ORDER BY seq ASC').all() as OutboxRowShape[];
}

export function parseOutboxPayload(row: OutboxRowShape): Record<string, unknown> {
  return JSON.parse(row.payload) as Record<string, unknown>;
}

export interface GrantRowShape {
  grant_id: string;
  variant_id: string;
  granted_qty: number;
  server_remaining_qty: number;
  server_status: string;
  local_status: string;
  verified: number;
  sequence: number;
}

export function getGrantRow(db: DB, grantId: string): GrantRowShape {
  return db.prepare('SELECT * FROM grants WHERE grant_id = ?').get(grantId) as GrantRowShape;
}
