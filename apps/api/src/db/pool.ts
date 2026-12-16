import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { env } from "../config/env";

let pool: Pool | null = null;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({
      connectionString: env.databaseUrl,
      max: 10,
      // Floor 0: a stuck database becomes a quick 503/504, never a hung request.
      connectionTimeoutMillis: 2000,
      statement_timeout: 5000,
      lock_timeout: 3000,
      // shortcut: no client-side query_timeout, so a frozen (not stopped) server holds up to 10 in-flight requests until it recovers while new ones get 503 after 2 s; add one with a migrator opt-out if the Floor 3 soak test shows it.
    });
    // A database restart drops idle connections. Without a listener that 'error' event would crash the API.
    pool.on("error", (err) => console.error("[db] idle connection lost:", err.message));
  }
  return pool;
}

/**
 * Serialises one learner's writes until the surrounding transaction ends (COMMIT or ROLLBACK).
 * Call it right after BEGIN. Waits at most lock_timeout (3 s), then fails as a retryable 503.
 */
export async function lockLearner(client: PoolClient, learnerId: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [learnerId]);
}

export async function query<T extends QueryResultRow>(
  text: string,
  params: unknown[] = [],
  client?: PoolClient,
): Promise<T[]> {
  const executor = client ?? getPool();
  const result = await executor.query<T>(text, params);
  return result.rows;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function closePool(): Promise<void> {
  await pool?.end();
  pool = null;
}
