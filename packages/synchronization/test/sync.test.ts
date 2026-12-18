import { describe, expect, it } from 'vitest';
import {
  allocationSignaturePayload,
  canonicalJson,
  retryDelayMs,
  validateSequenceContinuity,
} from '../src/index.js';

describe('التوقيع القانوني', () => {
  it('يرتب المفاتيح ويطابق نفس المخرجات', () => {
    const a = canonicalJson({ b: 2, a: 1, nested: { z: 'ق', y: [3, 2, 1] } });
    const b = canonicalJson({ nested: { y: [3, 2, 1], z: 'ق' }, a: 1, b: 2 });
    expect(a).toBe(b);
  });

  it('يبني حمولة توقيع المخصص بشكل ثابت', () => {
    const payload = allocationSignaturePayload({
      grantId: 'g1',
      deviceId: 'd1',
      branchId: 'b1',
      variantId: 'v1',
      qty: 5,
      contractVersion: 1,
      issuedAt: '2026-01-01T00:00:00.000Z',
      sequence: 10,
    });
    expect(payload).toContain('"grantId":"g1"');
    expect(payload).toContain('"qty":5');
  });
});

describe('التسلسل وإعادة المحاولة', () => {
  it('يكشف فجوة التسلسل', () => {
    expect(
      validateSequenceContinuity(5, [
        { opId: 'a', seq: 6, type: 'heartbeat', occurredAt: '', schemaVersion: 1, payload: {} },
        { opId: 'b', seq: 8, type: 'heartbeat', occurredAt: '', schemaVersion: 1, payload: {} },
      ]),
    ).toBe(7);
  });

  it('يقبل تسلسلاً متصلاً', () => {
    expect(
      validateSequenceContinuity(0, [
        { opId: 'a', seq: 1, type: 'heartbeat', occurredAt: '', schemaVersion: 1, payload: {} },
        { opId: 'b', seq: 2, type: 'heartbeat', occurredAt: '', schemaVersion: 1, payload: {} },
      ]),
    ).toBeNull();
  });

  it('يزيد التأخير أُسّياً بحد أقصى', () => {
    expect(retryDelayMs(1)).toBe(2000);
    expect(retryDelayMs(2)).toBe(4000);
    expect(retryDelayMs(30)).toBe(300000);
  });
});
