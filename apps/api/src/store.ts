import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  buildInsights, calculateScores, defaultPrivacy, selectQuestion,
  type Answer, type Category, type Goal, type Locale, type Memory,
  type Message, type Prediction, type Privacy, type Profile, type Relationship, type Snapshot,
} from '@twin/core';

type Row = Record<string, string | number | null>;
export const now = () => new Date().toISOString();
export const id = () => randomUUID();

/** Prepared statements only. Every entry point requires a server-derived owner. */
export class Store {
  readonly db: DatabaseSync;
  constructor(path = ':memory:') {
    if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  }
  all(sql: string, ...params: SQLInputValue[]): Row[] { return this.db.prepare(sql).all(...params) as Row[]; }
  one(sql: string, ...params: SQLInputValue[]): Row | undefined { return this.db.prepare(sql).get(...params) as Row | undefined; }
  run(sql: string, ...params: SQLInputValue[]) { return this.db.prepare(sql).run(...params); }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  close() { this.db.close(); }
  audit(user: string, event: string) {
    this.run('INSERT INTO audit_logs VALUES (?,?,?,?)', id(), user, event, now());
  }
  createUser(email: string, hash: string, name: string, locale: Locale, demo = false) {
    const user = id();
    this.transaction(() => {
      this.run('INSERT INTO users VALUES (?,?,?,?,?)', user, email, hash, now(), Number(demo));
      this.run('INSERT INTO profiles VALUES (?,?,?,?)', user, name, locale, Number(demo));
      this.run('INSERT INTO privacy_settings VALUES (?,?,?,?,?,?)', user, Number(defaultPrivacy.memoryEnabled), Number(defaultPrivacy.predictionsEnabled), Number(defaultPrivacy.sound), Number(defaultPrivacy.haptics), Number(defaultPrivacy.reducedMotion));
      this.audit(user, demo ? 'demo_created' : 'account_created');
    });
    return user;
  }
  profile(user: string): Profile {
    const row = this.one('SELECT p.*,u.demo FROM profiles p JOIN users u ON u.id=p.user_id WHERE user_id=?', user)!;
    return { id: user, name: String(row.name), locale: row.locale as Locale, onboarded: !!row.onboarded, demo: !!row.demo };
  }
  privacy(user: string): Privacy {
    const row = this.one('SELECT * FROM privacy_settings WHERE user_id=?', user)!;
    return { memoryEnabled: !!row.memory_enabled, predictionsEnabled: !!row.predictions_enabled, sound: !!row.sound,
      haptics: !!row.haptics, reducedMotion: !!row.reduced_motion,
      disabledCategories: this.all('SELECT category FROM disabled_categories WHERE user_id=?', user).map(r => r.category as Category) };
  }
  setPrivacy(user: string, p: Privacy) {
    const previous = this.privacy(user);
    this.transaction(() => {
      if (previous.memoryEnabled !== p.memoryEnabled || [...previous.disabledCategories].sort().join(',') !== [...p.disabledCategories].sort().join(',')) this.invalidateChatContext(user);
      this.run('UPDATE privacy_settings SET memory_enabled=?,predictions_enabled=?,sound=?,haptics=?,reduced_motion=? WHERE user_id=?', Number(p.memoryEnabled), Number(p.predictionsEnabled), Number(p.sound), Number(p.haptics), Number(p.reducedMotion), user);
      this.run('DELETE FROM disabled_categories WHERE user_id=?', user);
      for (const category of p.disabledCategories) this.run('INSERT INTO disabled_categories VALUES (?,?)', user, category);
      this.audit(user, 'privacy_updated');
    });
  }
  memories(user: string): Memory[] {
    return this.all('SELECT * FROM memories WHERE user_id=? ORDER BY created_at DESC,rowid DESC', user).map(row => ({
      id: String(row.id), text: String(row.text), category: row.category as Category, kind: row.kind as Memory['kind'],
      confidence: Number(row.confidence), active: !!row.active, createdAt: String(row.created_at), updatedAt: String(row.updated_at),
      source: String(this.one('SELECT source FROM memory_sources WHERE memory_id=? ORDER BY rowid DESC LIMIT 1', row.id)?.source ?? ''),
      tags: this.all('SELECT tag FROM memory_tags WHERE memory_id=?', row.id).map(r => String(r.tag)),
      versions: this.all('SELECT text,at FROM memory_versions WHERE memory_id=? ORDER BY id', row.id).map(r => ({ text: String(r.text), at: String(r.at) })),
    }));
  }
  addMemory(user: string, memory: Memory, reference: string | null = null) {
    this.run('INSERT INTO memories VALUES (?,?,?,?,?,?,?,?,?)', memory.id, user, memory.text, memory.category, memory.kind, memory.confidence, memory.createdAt, memory.updatedAt, Number(memory.active));
    this.run('INSERT INTO memory_sources VALUES (?,?,?,?,?)', id(), memory.id, memory.source, reference, memory.createdAt);
    for (const tag of new Set(memory.tags)) this.run('INSERT INTO memory_tags VALUES (?,?)', memory.id, tag);
    for (const version of memory.versions) this.run('INSERT INTO memory_versions(memory_id,text,at) VALUES (?,?,?)', memory.id, version.text, version.at);
    this.audit(user, 'memory_created');
  }
  /** Redact previously generated quotes when their evidence is changed or forgotten. */
  invalidateEvidence(user: string, memoryId: string, locale: Locale) {
    this.invalidateChatContext(user);
    const redacted = locale === 'ru' ? 'Источник изменён или удалён. Старое объяснение очищено.' : 'The source changed or was deleted. The previous explanation was cleared.';
    this.run('DELETE FROM messages WHERE user_id=? AND id IN (SELECT message_id FROM message_memories WHERE memory_id=?)', user, memoryId);
    this.run('UPDATE predictions SET reasoning=? WHERE user_id=? AND id IN (SELECT prediction_id FROM prediction_memories WHERE memory_id=?)', redacted, user, memoryId);
    this.run('DELETE FROM prediction_memories WHERE memory_id=? AND prediction_id IN (SELECT id FROM predictions WHERE user_id=?)', memoryId, user);
  }
  deleteMemory(user: string, memoryId: string) {
    this.invalidateEvidence(user, memoryId, this.profile(user).locale);
    this.run('DELETE FROM memories WHERE id=? AND user_id=?', memoryId, user);
    this.audit(user, 'memory_deleted');
  }
  deleteByReference(user: string, reference: string) {
    const rows = this.all('SELECT m.id FROM memories m JOIN memory_sources s ON s.memory_id=m.id WHERE m.user_id=? AND s.reference_id=?', user, reference);
    for (const row of rows) this.deleteMemory(user, String(row.id));
  }
  messages(user: string): Message[] {
    return this.all('SELECT * FROM messages WHERE user_id=? ORDER BY created_at,rowid', user).map(row => ({
      id: String(row.id), role: row.role as Message['role'], text: String(row.text), createdAt: String(row.created_at),
      memoryIds: this.all('SELECT memory_id FROM message_memories WHERE message_id=?', row.id).map(r => String(r.memory_id)),
    }));
  }
  chatEpoch(user: string): number {
    return Number(this.one('SELECT epoch FROM chat_epochs WHERE user_id=?', user)?.epoch ?? 0);
  }
  invalidateChatContext(user: string) {
    this.run('INSERT INTO chat_context_epochs(user_id,epoch) VALUES (?,1) ON CONFLICT(user_id) DO UPDATE SET epoch=epoch+1', user);
  }
  contextEpoch(user: string): number {
    return Number(this.one('SELECT epoch FROM chat_context_epochs WHERE user_id=?', user)?.epoch ?? 0);
  }
  contextMessages(user: string): Array<Pick<Message, 'role' | 'text' | 'memoryIds'>> {
    // Legacy messages deliberately have no context mapping. Context loss is safer than reviving an erased fact.
    return this.all('SELECT m.id,m.role,m.text FROM messages m JOIN message_context c ON c.message_id=m.id WHERE m.user_id=? AND c.epoch=? ORDER BY m.rowid DESC LIMIT 12', user, this.contextEpoch(user))
      .reverse().map(row => ({ role: row.role as Message['role'], text: String(row.text), memoryIds: this.all('SELECT memory_id FROM message_memories WHERE message_id=?', row.id).map(reference => String(reference.memory_id)) }));
  }
  clearChat(user: string) {
    this.invalidateChatContext(user);
    this.run('INSERT INTO chat_epochs(user_id,epoch) VALUES (?,1) ON CONFLICT(user_id) DO UPDATE SET epoch=epoch+1', user);
    this.run('DELETE FROM conversations WHERE user_id=?', user);
    this.audit(user, 'chat_deleted');
  }
  addMessage(user: string, role: Message['role'], text: string, memoryIds: string[] = [], includeInContext = true) {
    let conversation = this.one('SELECT id FROM conversations WHERE user_id=?', user)?.id;
    if (!conversation) { conversation = id(); this.run('INSERT INTO conversations VALUES (?,?,?)', conversation, user, now()); }
    const message = id();
    this.run('INSERT INTO messages VALUES (?,?,?,?,?,?)', message, user, conversation, role, text, now());
    if (includeInContext) this.run('INSERT INTO message_context VALUES (?,?)', message, this.contextEpoch(user));
    for (const memory of new Set(memoryIds)) this.run('INSERT INTO message_memories VALUES (?,?)', message, memory);
  }
  predictions(user: string): Prediction[] {
    return this.all('SELECT * FROM predictions WHERE user_id=? ORDER BY created_at DESC,rowid DESC', user).map(row => {
      const outcome = this.one('SELECT * FROM prediction_outcomes WHERE prediction_id=?', row.id);
      return { id: String(row.id), situation: String(row.situation), choice: row.choice === null ? null : String(row.choice),
        confidence: Number(row.confidence), reasoning: String(row.reasoning), createdAt: String(row.created_at),
        options: this.all('SELECT text FROM prediction_options WHERE prediction_id=? ORDER BY position', row.id).map(r => String(r.text)),
        memoryIds: this.all('SELECT memory_id FROM prediction_memories WHERE prediction_id=?', row.id).map(r => String(r.memory_id)),
        ...(outcome ? { outcome: { choice: String(outcome.choice), correct: !!outcome.correct, feedback: String(outcome.feedback), at: String(outcome.at) } } : {}),
      };
    });
  }
  addPrediction(user: string, prediction: Prediction) {
    this.run('INSERT INTO predictions VALUES (?,?,?,?,?,?,?)', prediction.id, user, prediction.situation, prediction.choice, prediction.confidence, prediction.reasoning, prediction.createdAt);
    prediction.options.forEach((option, i) => this.run('INSERT INTO prediction_options VALUES (?,?,?)', prediction.id, i, option));
    for (const memory of new Set(prediction.memoryIds)) this.run('INSERT INTO prediction_memories VALUES (?,?)', prediction.id, memory);
    this.audit(user, 'prediction_created');
  }
  answers(user: string): Answer[] {
    return this.all('SELECT * FROM question_answers WHERE user_id=? ORDER BY at', user).map(row => ({ questionId: String(row.question_id), optionId: String(row.option_id), at: String(row.at) }));
  }
  goals(user: string): Goal[] {
    return this.all('SELECT * FROM goals WHERE user_id=? ORDER BY created_at DESC', user).map(row => ({ id: String(row.id), text: String(row.text), done: !!row.done, createdAt: String(row.created_at) }));
  }
  relationships(user: string): Relationship[] {
    return this.all('SELECT * FROM relationships WHERE user_id=? ORDER BY created_at DESC', user).map(row => ({ id: String(row.id), name: String(row.name), context: String(row.context), createdAt: String(row.created_at) }));
  }
  snapshot(user: string, provider: 'local' | 'remote' = 'local'): Snapshot {
    const profile = this.profile(user), privacy = this.privacy(user), memories = this.memories(user), predictions = this.predictions(user), answers = this.answers(user);
    return { profile, privacy, memories, predictions, answers, messages: this.messages(user), goals: this.goals(user), relationships: this.relationships(user),
      scores: calculateScores(memories, predictions, privacy), question: selectQuestion(memories, answers, privacy),
      insights: buildInsights(memories, profile.locale, privacy), provider };
  }
  export(user: string, provider: 'local' | 'remote') {
    return { format: 'ai-twin-export-v1', exportedAt: now(), snapshot: this.snapshot(user, provider),
      account: this.one('SELECT email,created_at FROM users WHERE id=?', user),
      memorySources: this.all('SELECT s.* FROM memory_sources s JOIN memories m ON m.id=s.memory_id WHERE m.user_id=?', user),
      audit: this.all('SELECT event,at FROM audit_logs WHERE user_id=? ORDER BY at', user),
      sessions: this.all('SELECT created_at,expires_at FROM sessions WHERE user_id=?', user),
    };
  }
}
