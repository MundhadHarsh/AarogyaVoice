import { createRequest, sql } from './pool.js';

export interface AuditEntry {
  userId?: number | null;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  details?: Record<string, unknown> | null;
  ipAddress?: string | null;
  tx?: sql.Transaction;
}

/** Inserts an immutable audit trail entry into dbo.AuditLogs. */
export async function recordAuditLog(entry: AuditEntry): Promise<void> {
  const req = await createRequest(entry.tx);
  req.input('UserId', sql.Int, entry.userId ?? null);
  req.input('Action', sql.NVarChar(100), entry.action);
  req.input('EntityType', sql.NVarChar(60), entry.entityType);
  req.input('EntityId', sql.NVarChar(100), entry.entityId != null ? String(entry.entityId) : null);
  req.input('DetailsJson', sql.NVarChar(sql.MAX), entry.details ? JSON.stringify(entry.details) : null);
  req.input('IpAddress', sql.NVarChar(64), entry.ipAddress ?? null);

  await req.query(`
    INSERT INTO dbo.AuditLogs (UserId, Action, EntityType, EntityId, DetailsJson, IpAddress)
    VALUES (@UserId, @Action, @EntityType, @EntityId, @DetailsJson, @IpAddress)
  `);
}
