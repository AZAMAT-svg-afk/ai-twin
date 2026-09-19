import { AsyncLocalStorage } from 'node:async_hooks';
import type { SQLInputValue } from 'node:sqlite';
import {
  buildInsights,
  calculateScores,
  defaultPrivacy,
  selectQuestion,
  type Answer,
  type Category,
  type Goal,
  type Locale,
  type Memory,
  type Message,
  type Prediction,
  type Privacy,
  type Profile,
  type Relationship,
  type Snapshot,
} from '@twin/core';
import { Store, id, now } from './store.js';

export type DbValue = string | number | null;
export type DbRow = Record<string, string | number | null>;

class Mutex {
  private tail: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.tail;
    this.tail = previous.then(() => next);

    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

/**
 * Common async store used by both local SQLite and Netlify/Postgres.
 * SQL passed through run/one/all intentionally keeps the existing `?`
 * placeholders; the Postgres implementation translates them to $1, $2, ...
 */
export abstract class BaseAsyncStore {
  abstract all(sql: string, ...params: DbValue[]): Promise<DbRow[]>;
  abstract one(sql: string, ...params: DbValue[]): Promise<DbRow | undefined>;
  abstract run(sql: string, ...params: DbValue[]): Promise<unknown>;
  abstract transaction<T>(fn: () => Promise<T> | T): Promise<T>;
  abstract close(): Promise<void>;
  abstract lockUser(user: string): Promise<void>;
  abstract takeRateLimit(key: string, limit: number, windowMs: number): Promise<boolean>;
  abstract acquireChatLease(user: string, lease: string, ttlMs: number): Promise<boolean>;
  abstract releaseChatLease(user: string, lease: string): Promise<void>;

  async audit(user: string, event: string): Promise<void> {
    await this.run('INSERT INTO audit_logs VALUES (?,?,?,?)', id(), user, event, now());
  }

  async createUser(
    email: string,
    hash: string,
    name: string,
    locale: Locale,
    demo = false,
  ): Promise<string> {
    const user = id();

    await this.transaction(async () => {
      await this.run(
        'INSERT INTO users VALUES (?,?,?,?,?)',
        user,
        email,
        hash,
        now(),
        Number(demo),
      );
      await this.run(
        'INSERT INTO profiles VALUES (?,?,?,?)',
        user,
        name,
        locale,
        Number(demo),
      );
      await this.run(
        'INSERT INTO privacy_settings VALUES (?,?,?,?,?,?)',
        user,
        Number(defaultPrivacy.memoryEnabled),
        Number(defaultPrivacy.predictionsEnabled),
        Number(defaultPrivacy.sound),
        Number(defaultPrivacy.haptics),
        Number(defaultPrivacy.reducedMotion),
      );
      await this.audit(user, demo ? 'demo_created' : 'account_created');
    });

    return user;
  }

  async profile(user: string): Promise<Profile> {
    const row = await this.one(
      'SELECT p.*,u.demo FROM profiles p JOIN users u ON u.id=p.user_id WHERE user_id=?',
      user,
    );
    if (!row) throw new Error('Profile not found');

    return {
      id: user,
      name: String(row.name),
      locale: row.locale as Locale,
      onboarded: !!row.onboarded,
      demo: !!row.demo,
    };
  }

  async privacy(user: string): Promise<Privacy> {
    const row = await this.one(
      'SELECT * FROM privacy_settings WHERE user_id=?',
      user,
    );
    if (!row) throw new Error('Privacy settings not found');

    return {
      memoryEnabled: !!row.memory_enabled,
      predictionsEnabled: !!row.predictions_enabled,
      sound: !!row.sound,
      haptics: !!row.haptics,
      reducedMotion: !!row.reduced_motion,
      disabledCategories: (await this.all(
        'SELECT category FROM disabled_categories WHERE user_id=?',
        user,
      )).map((item) => item.category as Category),
    };
  }

  async setPrivacy(user: string, privacy: Privacy): Promise<void> {
    await this.transaction(async () => {
      const previous = await this.privacy(user);

      if (
        previous.memoryEnabled !== privacy.memoryEnabled
        || [...previous.disabledCategories].sort().join(',')
          !== [...privacy.disabledCategories].sort().join(',')
      ) {
        await this.invalidateChatContext(user);
      }

      await this.run(
        'UPDATE privacy_settings SET memory_enabled=?,predictions_enabled=?,sound=?,haptics=?,reduced_motion=? WHERE user_id=?',
        Number(privacy.memoryEnabled),
        Number(privacy.predictionsEnabled),
        Number(privacy.sound),
        Number(privacy.haptics),
        Number(privacy.reducedMotion),
        user,
      );

      await this.run(
        'DELETE FROM disabled_categories WHERE user_id=?',
        user,
      );

      for (const category of privacy.disabledCategories) {
        await this.run(
          'INSERT INTO disabled_categories VALUES (?,?)',
          user,
          category,
        );
      }

      await this.audit(user, 'privacy_updated');
    });
  }

  async memories(user: string): Promise<Memory[]> {
    const rows = await this.all(
      'SELECT * FROM memories WHERE user_id=? ORDER BY created_at DESC,id DESC',
      user,
    );

    return Promise.all(rows.map(async (row) => ({
      id: String(row.id),
      text: String(row.text),
      category: row.category as Category,
      kind: row.kind as Memory['kind'],
      confidence: Number(row.confidence),
      active: !!row.active,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      source: String(
        (await this.one(
          'SELECT source FROM memory_sources WHERE memory_id=? ORDER BY created_at DESC,id DESC LIMIT 1',
          row.id as DbValue,
        ))?.source ?? '',
      ),
      tags: (await this.all(
        'SELECT tag FROM memory_tags WHERE memory_id=?',
        row.id as DbValue,
      )).map((item) => String(item.tag)),
      versions: (await this.all(
        'SELECT text,at FROM memory_versions WHERE memory_id=? ORDER BY id',
        row.id as DbValue,
      )).map((item) => ({
        text: String(item.text),
        at: String(item.at),
      })),
    })));
  }

  async addMemory(
    user: string,
    memory: Memory,
    reference: string | null = null,
  ): Promise<void> {
    await this.run(
      'INSERT INTO memories VALUES (?,?,?,?,?,?,?,?,?)',
      memory.id,
      user,
      memory.text,
      memory.category,
      memory.kind,
      memory.confidence,
      memory.createdAt,
      memory.updatedAt,
      Number(memory.active),
    );

    await this.run(
      'INSERT INTO memory_sources VALUES (?,?,?,?,?)',
      id(),
      memory.id,
      memory.source,
      reference,
      memory.createdAt,
    );

    for (const tag of new Set(memory.tags)) {
      await this.run(
        'INSERT INTO memory_tags VALUES (?,?)',
        memory.id,
        String(tag),
      );
    }

    for (const version of memory.versions) {
      await this.run(
        'INSERT INTO memory_versions(memory_id,text,at) VALUES (?,?,?)',
        memory.id,
        version.text,
        version.at,
      );
    }

    await this.audit(user, 'memory_created');
  }

  async invalidateEvidence(
    user: string,
    memoryId: string,
    locale: Locale,
  ): Promise<void> {
    await this.invalidateChatContext(user);

    const redacted = locale === 'ru'
      ? 'Источник изменён или удалён. Старое объяснение очищено.'
      : 'The source changed or was deleted. The previous explanation was cleared.';

    await this.run(
      'DELETE FROM messages WHERE user_id=? AND id IN (SELECT message_id FROM message_memories WHERE memory_id=?)',
      user,
      memoryId,
    );
    await this.run(
      'UPDATE predictions SET reasoning=? WHERE user_id=? AND id IN (SELECT prediction_id FROM prediction_memories WHERE memory_id=?)',
      redacted,
      user,
      memoryId,
    );
    await this.run(
      'DELETE FROM prediction_memories WHERE memory_id=? AND prediction_id IN (SELECT id FROM predictions WHERE user_id=?)',
      memoryId,
      user,
    );
  }

  async deleteMemory(user: string, memoryId: string): Promise<void> {
    await this.invalidateEvidence(
      user,
      memoryId,
      (await this.profile(user)).locale,
    );
    await this.run(
      'DELETE FROM memories WHERE id=? AND user_id=?',
      memoryId,
      user,
    );
    await this.audit(user, 'memory_deleted');
  }

  async deleteByReference(user: string, reference: string): Promise<void> {
    const rows = await this.all(
      'SELECT m.id FROM memories m JOIN memory_sources s ON s.memory_id=m.id WHERE m.user_id=? AND s.reference_id=?',
      user,
      reference,
    );

    for (const row of rows) {
      await this.deleteMemory(user, String(row.id));
    }
  }

  async messages(user: string): Promise<Message[]> {
    const rows = await this.all(
      'SELECT * FROM messages WHERE user_id=? ORDER BY created_at,id',
      user,
    );

    return Promise.all(rows.map(async (row) => ({
      id: String(row.id),
      role: row.role as Message['role'],
      text: String(row.text),
      createdAt: String(row.created_at),
      memoryIds: (await this.all(
        'SELECT memory_id FROM message_memories WHERE message_id=?',
        row.id as DbValue,
      )).map((item) => String(item.memory_id)),
    })));
  }

  async chatEpoch(user: string): Promise<number> {
    return Number(
      (await this.one(
        'SELECT epoch FROM chat_epochs WHERE user_id=?',
        user,
      ))?.epoch ?? 0,
    );
  }

  async invalidateChatContext(user: string): Promise<void> {
    await this.run(
      'INSERT INTO chat_context_epochs(user_id,epoch) VALUES (?,1) ON CONFLICT(user_id) DO UPDATE SET epoch=chat_context_epochs.epoch+1',
      user,
    );
  }

  async contextEpoch(user: string): Promise<number> {
    return Number(
      (await this.one(
        'SELECT epoch FROM chat_context_epochs WHERE user_id=?',
        user,
      ))?.epoch ?? 0,
    );
  }

  async contextMessages(
    user: string,
  ): Promise<Array<Pick<Message, 'role' | 'text' | 'memoryIds'>>> {
    const epoch = await this.contextEpoch(user);
    const rows = await this.all(
      'SELECT m.id,m.role,m.text,m.created_at FROM messages m JOIN message_context c ON c.message_id=m.id WHERE m.user_id=? AND c.epoch=? ORDER BY m.created_at DESC,m.id DESC LIMIT 12',
      user,
      epoch,
    );

    rows.reverse();

    return Promise.all(rows.map(async (row) => ({
      role: row.role as Message['role'],
      text: String(row.text),
      memoryIds: (await this.all(
        'SELECT memory_id FROM message_memories WHERE message_id=?',
        row.id as DbValue,
      )).map((item) => String(item.memory_id)),
    })));
  }

  async clearChat(user: string): Promise<void> {
    await this.invalidateChatContext(user);
    await this.run(
      'INSERT INTO chat_epochs(user_id,epoch) VALUES (?,1) ON CONFLICT(user_id) DO UPDATE SET epoch=chat_epochs.epoch+1',
      user,
    );
    await this.run(
      'DELETE FROM conversations WHERE user_id=?',
      user,
    );
    await this.audit(user, 'chat_deleted');
  }

  async addMessage(
    user: string,
    role: Message['role'],
    text: string,
    memoryIds: string[] = [],
    includeInContext = true,
  ): Promise<void> {
    let conversation = (await this.one(
      'SELECT id FROM conversations WHERE user_id=?',
      user,
    ))?.id;

    if (!conversation) {
      conversation = id();
      await this.run(
        'INSERT INTO conversations VALUES (?,?,?)',
        conversation,
        user,
        now(),
      );
    }

    const message = id();

    await this.run(
      'INSERT INTO messages VALUES (?,?,?,?,?,?)',
      message,
      user,
      conversation as DbValue,
      role,
      text,
      now(),
    );

    if (includeInContext) {
      await this.run(
        'INSERT INTO message_context VALUES (?,?)',
        message,
        await this.contextEpoch(user),
      );
    }

    for (const memory of new Set(memoryIds)) {
      await this.run(
        'INSERT INTO message_memories VALUES (?,?)',
        message,
        memory,
      );
    }
  }

  async predictions(user: string): Promise<Prediction[]> {
    const rows = await this.all(
      'SELECT * FROM predictions WHERE user_id=? ORDER BY created_at DESC,id DESC',
      user,
    );

    return Promise.all(rows.map(async (row) => {
      const outcome = await this.one(
        'SELECT * FROM prediction_outcomes WHERE prediction_id=?',
        row.id as DbValue,
      );

      return {
        id: String(row.id),
        situation: String(row.situation),
        choice: row.choice === null ? null : String(row.choice),
        confidence: Number(row.confidence),
        reasoning: String(row.reasoning),
        createdAt: String(row.created_at),
        options: (await this.all(
          'SELECT text FROM prediction_options WHERE prediction_id=? ORDER BY position',
          row.id as DbValue,
        )).map((item) => String(item.text)),
        memoryIds: (await this.all(
          'SELECT memory_id FROM prediction_memories WHERE prediction_id=?',
          row.id as DbValue,
        )).map((item) => String(item.memory_id)),
        ...(outcome
          ? {
              outcome: {
                choice: String(outcome.choice),
                correct: !!outcome.correct,
                feedback: String(outcome.feedback),
                at: String(outcome.at),
              },
            }
          : {}),
      };
    }));
  }

  async addPrediction(
    user: string,
    prediction: Prediction,
  ): Promise<void> {
    await this.run(
      'INSERT INTO predictions VALUES (?,?,?,?,?,?,?)',
      prediction.id,
      user,
      prediction.situation,
      prediction.choice,
      prediction.confidence,
      prediction.reasoning,
      prediction.createdAt,
    );

    for (const [position, option] of prediction.options.entries()) {
      await this.run(
        'INSERT INTO prediction_options VALUES (?,?,?)',
        prediction.id,
        position,
        option,
      );
    }

    for (const memory of new Set(prediction.memoryIds)) {
      await this.run(
        'INSERT INTO prediction_memories VALUES (?,?)',
        prediction.id,
        String(memory),
      );
    }

    await this.audit(user, 'prediction_created');
  }

  async answers(user: string): Promise<Answer[]> {
    return (await this.all(
      'SELECT * FROM question_answers WHERE user_id=? ORDER BY at',
      user,
    )).map((row) => ({
      questionId: String(row.question_id),
      optionId: String(row.option_id),
      at: String(row.at),
    }));
  }

  async goals(user: string): Promise<Goal[]> {
    return (await this.all(
      'SELECT * FROM goals WHERE user_id=? ORDER BY created_at DESC,id DESC',
      user,
    )).map((row) => ({
      id: String(row.id),
      text: String(row.text),
      done: !!row.done,
      createdAt: String(row.created_at),
    }));
  }

  async relationships(user: string): Promise<Relationship[]> {
    return (await this.all(
      'SELECT * FROM relationships WHERE user_id=? ORDER BY created_at DESC,id DESC',
      user,
    )).map((row) => ({
      id: String(row.id),
      name: String(row.name),
      context: String(row.context),
      createdAt: String(row.created_at),
    }));
  }

  async snapshot(
    user: string,
    provider: 'local' | 'remote' = 'local',
  ): Promise<Snapshot> {
    const [
      profile,
      privacy,
      memories,
      predictions,
      answers,
      messages,
      goals,
      relationships,
    ] = await Promise.all([
      this.profile(user),
      this.privacy(user),
      this.memories(user),
      this.predictions(user),
      this.answers(user),
      this.messages(user),
      this.goals(user),
      this.relationships(user),
    ]);

    return {
      profile,
      privacy,
      memories,
      predictions,
      answers,
      messages,
      goals,
      relationships,
      scores: calculateScores(memories, predictions, privacy),
      question: selectQuestion(memories, answers, privacy),
      insights: buildInsights(memories, profile.locale, privacy),
      provider,
    };
  }

  async export(
    user: string,
    provider: 'local' | 'remote',
  ): Promise<{
    format: string;
    exportedAt: string;
    snapshot: Snapshot;
    account: DbRow | undefined;
    memorySources: DbRow[];
    audit: DbRow[];
    sessions: DbRow[];
  }> {
    const [snapshot, account, memorySources, audit, sessions] = await Promise.all([
      this.snapshot(user, provider),
      this.one(
        'SELECT email,created_at FROM users WHERE id=?',
        user,
      ),
      this.all(
        'SELECT s.* FROM memory_sources s JOIN memories m ON m.id=s.memory_id WHERE m.user_id=?',
        user,
      ),
      this.all(
        'SELECT event,at FROM audit_logs WHERE user_id=? ORDER BY at',
        user,
      ),
      this.all(
        'SELECT created_at,expires_at FROM sessions WHERE user_id=?',
        user,
      ),
    ]);

    return {
      format: 'ai-twin-export-v1',
      exportedAt: now(),
      snapshot,
      account,
      memorySources,
      audit,
      sessions,
    };
  }
}

export type AsyncStore = BaseAsyncStore;

class SqliteAsyncStore extends BaseAsyncStore {
  private readonly inner: Store;
  private readonly mutex = new Mutex();
  private readonly txContext = new AsyncLocalStorage<boolean>();

  constructor(path: string) {
    super();
    this.inner = new Store(path);
    this.inner.db.exec(`
      CREATE TABLE IF NOT EXISTS rate_limits (
        bucket_key TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        count INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chat_leases (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        lease_id TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
    `);
  }

  private inTransaction(): boolean {
    return this.txContext.getStore() === true;
  }

  private async guarded<T>(fn: () => T | Promise<T>): Promise<T> {
    if (this.inTransaction()) return await fn();
    return this.mutex.run(async () => await fn());
  }

  async all(sql: string, ...params: DbValue[]): Promise<DbRow[]> {
    return this.guarded(() => (
      this.inner.all(sql, ...(params as SQLInputValue[])) as DbRow[]
    ));
  }

  async one(sql: string, ...params: DbValue[]): Promise<DbRow | undefined> {
    return this.guarded(() => (
      this.inner.one(sql, ...(params as SQLInputValue[])) as DbRow | undefined
    ));
  }

  async run(sql: string, ...params: DbValue[]): Promise<unknown> {
    return this.guarded(() => (
      this.inner.run(sql, ...(params as SQLInputValue[]))
    ));
  }

  async transaction<T>(fn: () => Promise<T> | T): Promise<T> {
    if (this.inTransaction()) return await fn();

    return this.mutex.run(async () => {
      this.inner.db.exec('BEGIN IMMEDIATE');
      try {
        const result = await this.txContext.run(true, async () => await fn());
        this.inner.db.exec('COMMIT');
        return result;
      } catch (error) {
        this.inner.db.exec('ROLLBACK');
        throw error;
      }
    });
  }

  async close(): Promise<void> {
    await this.mutex.run(async () => {
      this.inner.close();
    });
  }

  async lockUser(_user: string): Promise<void> {
    // SQLite transactions are serialized by the mutex above.
  }

  async takeRateLimit(
    key: string,
    limit: number,
    windowMs: number,
  ): Promise<boolean> {
    return this.transaction(async () => {
      const current = Date.now();
      const row = await this.one(
        'SELECT window_start,count FROM rate_limits WHERE bucket_key=?',
        key,
      );

      if (!row || current - Number(row.window_start) >= windowMs) {
        await this.run(
          'INSERT INTO rate_limits(bucket_key,window_start,count) VALUES (?,?,1) ON CONFLICT(bucket_key) DO UPDATE SET window_start=excluded.window_start,count=1',
          key,
          current,
        );
        return true;
      }

      if (Number(row.count) >= limit) return false;

      await this.run(
        'UPDATE rate_limits SET count=count+1 WHERE bucket_key=?',
        key,
      );
      return true;
    });
  }

  async acquireChatLease(
    user: string,
    lease: string,
    ttlMs: number,
  ): Promise<boolean> {
    return this.transaction(async () => {
      const current = now();
      const expiresAt = new Date(Date.now() + ttlMs).toISOString();
      const active = await this.one(
        'SELECT lease_id,expires_at FROM chat_leases WHERE user_id=?',
        user,
      );

      if (
        active
        && String(active.lease_id) !== lease
        && String(active.expires_at) > current
      ) {
        return false;
      }

      await this.run(
        'INSERT INTO chat_leases(user_id,lease_id,expires_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET lease_id=excluded.lease_id,expires_at=excluded.expires_at',
        user,
        lease,
        expiresAt,
      );
      return true;
    });
  }

  async releaseChatLease(user: string, lease: string): Promise<void> {
    await this.run(
      'DELETE FROM chat_leases WHERE user_id=? AND lease_id=?',
      user,
      lease,
    );
  }
}

export async function createSqliteStore(
  path = ':memory:',
): Promise<AsyncStore> {
  return new SqliteAsyncStore(path);
}
