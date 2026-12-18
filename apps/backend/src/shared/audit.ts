import type { ClientSession } from 'mongoose';
import type { Request } from 'express';
import { AuditLogModel } from '../modules/identity/models.js';

export interface AuditEntry {
  actorId?: string;
  actorName?: string;
  action: string;
  entityType: string;
  entityId?: string;
  branchId?: string;
  before?: unknown;
  after?: unknown;
  ip?: string;
  userAgent?: string;
  correlationId?: string;
}

export async function writeAudit(entry: AuditEntry, session?: ClientSession): Promise<void> {
  const payload = { ...entry, at: new Date() };
  if (session) {
    await AuditLogModel.create([payload], { session });
  } else {
    await AuditLogModel.create(payload);
  }
}

export function auditFromRequest(
  req: Request,
  action: string,
  entityType: string,
  entityId?: string,
  extra: Partial<AuditEntry> = {},
): Promise<void> {
  return writeAudit({
    actorId: req.user?.id,
    actorName: req.user?.fullName,
    action,
    entityType,
    entityId,
    ip: req.ip,
    userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
    correlationId: req.correlationId,
    ...extra,
  });
}
