import { sql } from '../db/pool.js';

/** Generates a sequential, collision-safe code inside an active SQL transaction. */
export async function generateNextCode(
  tx: sql.Transaction,
  tableName: 'Patients' | 'Examinations' | 'Reports',
  prefix: 'VR' | 'EX' | 'RPT',
): Promise<string> {
  const year = new Date().getUTCFullYear();
  const req = new sql.Request(tx);
  const result = await req.query<{ NextNum: number }>(
    `SELECT ISNULL(MAX(Id), 0) + 1 AS NextNum FROM dbo.${tableName} WITH (UPDLOCK, HOLDLOCK)`,
  );
  const num = result.recordset[0]?.NextNum ?? 1;
  return `${prefix}-${year}-${String(num).padStart(4, '0')}`;
}
