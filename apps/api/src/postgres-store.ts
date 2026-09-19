import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';
import {
  BaseAsyncStore,
  type AsyncStore,
  type DbRow,
  type DbValue,
} from './async-store.js';
const now = () => new Date().toISOString();

const { Pool } = pg;

type PgClient = {
  query: (
    text: string,
    values?: unknown[],
  ) => Promise<{ rows: DbRow[]; rowCount?: number | null }>;
  release?: () => void;
};

function postgresSql(sql: string): string {
  let index = 0;
  let inSingleQuote = false;
  let result = '';

  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i];

    if (char === "'") {
      result += char;

      if (inSingleQuote && sql[i + 1] === "'") {
        result += sql[i + 1];
        i += 1;
        continue;
      }

      inSingleQuote = !inSingleQuote;
      continue;
    }

    if (char === '?' && !inSingleQuote) {
      index += 1;
      result += `$${index}`;
      continue;
    }

    result += char;
  }

  return result;
}

class PostgresStore extends BaseAsyncStore {
  private readonly pool: InstanceType<typeof Pool>;
  private readonly txContext = new AsyncLocalStorage<PgClient>();

  constructor(connectionString: string) {
    super();

    if (!connectionString) {
      throw new Error('Postgres connection string is missing');
    }

    this.pool = new Pool({
      connectionString,
      max: 4,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }

  private current(): PgClient {
    return this.txContext.getStore() ?? this.pool;
  }

  private async raw(
    sql: string,
    params: DbValue[] = [],
  ): Promise<{ rows: DbRow[]; rowCount?: number | null }> {
    return this.current().query(sql, params);
  }

  async all(sql: string, ...params: DbValue[]): Promise<DbRow[]> {
    const result = await this.raw(postgresSql(sql), params);
    return result.rows;
  }

  async one(sql: string, ...params: DbValue[]): Promise<DbRow | undefined> {
    const rows = await this.all(sql, ...params);
    return rows[0];
  }

  async run(sql: string, ...params: DbValue[]): Promise<unknown> {
    const result = await this.raw(postgresSql(sql), params);
    return { rowCount: result.rowCount ?? 0 };
  }

  async transaction<T>(fn: () => Promise<T> | T): Promise<T> {
    const existing = this.txContext.getStore();
    if (existing) return await fn();

    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');

      const result = await this.txContext.run(
        client,
        async () => await fn(),
      );

      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async lockUser(user: string): Promise<void> {
    const client = this.txContext.getStore();

    if (!client) {
      throw new Error('lockUser() must be called inside store.transaction()');
    }

    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [user],
    );
  }

  async takeRateLimit(
    key: string,
    limit: number,
    windowMs: number,
  ): Promise<boolean> {
    const current = Date.now();
    const expiredBefore = current - windowMs;

    const result = await this.raw(
      `
        INSERT INTO rate_limits(bucket_key,window_start,count)
        VALUES ($1,$2,1)
        ON CONFLICT(bucket_key) DO UPDATE SET
          window_start = CASE
            WHEN rate_limits.window_start <= $3
              THEN EXCLUDED.window_start
            ELSE rate_limits.window_start
          END,
          count = CASE
            WHEN rate_limits.window_start <= $3
              THEN 1
            ELSE rate_limits.count + 1
          END
        RETURNING count
      `,
      [key, current, expiredBefore],
    );

    return Number(result.rows[0]?.count ?? 1) <= limit;
  }

  async acquireChatLease(
    user: string,
    lease: string,
    ttlMs: number,
  ): Promise<boolean> {
    const current = now();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    const result = await this.raw(
      `
        INSERT INTO chat_leases(user_id,lease_id,expires_at)
        VALUES ($1,$2,$3)
        ON CONFLICT(user_id) DO UPDATE SET
          lease_id = EXCLUDED.lease_id,
          expires_at = EXCLUDED.expires_at
        WHERE chat_leases.expires_at <= $4
           OR chat_leases.lease_id = EXCLUDED.lease_id
        RETURNING lease_id
      `,
      [user, lease, expiresAt, current],
    );

    return result.rows.length > 0;
  }

  async releaseChatLease(user: string, lease: string): Promise<void> {
    await this.raw(
      'DELETE FROM chat_leases WHERE user_id=$1 AND lease_id=$2',
      [user, lease],
    );
  }
}

export async function createPostgresStore(
  connectionString: string,
  _options: { migrate?: boolean } = {},
): Promise<AsyncStore> {
  return new PostgresStore(connectionString);
}

