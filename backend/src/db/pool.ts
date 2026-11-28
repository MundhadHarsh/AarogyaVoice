import sql from 'mssql';
import { env } from '../config/env.js';

const config: sql.config = {
  server: env.db.server,
  port: env.db.port,
  database: env.db.database,
  user: env.db.user,
  password: env.db.password,
  options: {
    encrypt: env.db.encrypt,
    trustServerCertificate: env.db.trustServerCertificate,
  },
  pool: {
    max: 15,
    min: 1,
    idleTimeoutMillis: 30000,
  },
};

let poolPromise: Promise<sql.ConnectionPool> | null = null;

/** Returns the singleton SQL Server connection pool. */
export async function getPool(): Promise<sql.ConnectionPool> {
  if (!poolPromise) {
    poolPromise = new sql.ConnectionPool(config)
      .connect()
      .catch((err) => {
        poolPromise = null;
        throw err;
      });
  }
  return poolPromise;
}

/** Closes the SQL Server connection pool gracefully. */
export async function closePool(): Promise<void> {
  if (poolPromise) {
    const pool = await poolPromise;
    await pool.close();
    poolPromise = null;
  }
}

/**
 * Executes a callback inside an explicit SQL Server transaction.
 * Automatically commits on resolve or rolls back on error.
 */
export async function withTransaction<T>(
  fn: (tx: sql.Transaction) => Promise<T>,
): Promise<T> {
  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const result = await fn(tx);
    await tx.commit();
    return result;
  } catch (err) {
    try {
      await tx.rollback();
    } catch {
      // Ignore rollback error if transaction already aborted
    }
    throw err;
  }
}

/** Creates a parameterized SQL Request on either a transaction or the shared pool. */
export async function createRequest(tx?: sql.Transaction): Promise<sql.Request> {
  if (tx) {
    return new sql.Request(tx);
  }
  const pool = await getPool();
  return pool.request();
}

export { sql };
