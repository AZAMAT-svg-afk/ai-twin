import Fastify, { type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { categories, createLocalPrediction, createLocalReply, makeMemory, questions, type Category, type Locale, type Privacy } from '@twin/core';
import { checkPassword, createSession, hashPassword, tokenHash } from './auth.js';
import { AIProvider, providerOptionsFromEnv } from './provider.js';
import { Store, id, now } from './store.js';
import { AIQueueError, GenerationQueue, queueOptionsFromEnv, type GenerationQueueOptions } from './generation-queue.js';

declare module 'fastify' { interface FastifyRequest { owner: string; sessionHash: string; } }
export type AppOptions = {
  dbPath?: string; logger?: boolean; sessionTtlMs?: number; rateLimit?: number;
  allowedOrigins?: string[]; provider?: AIProvider;
  generationQueue?: GenerationQueueOptions; trustProxy?: number;
  androidApkPath?: string;
};
class ApiError extends Error {
  constructor(public statusCode: number, message: string, public code: string) { super(message); }
}
const str = (max = 2000, min = 1) => ({ type: 'string', minLength: min, maxLength: max, ...(min ? { pattern: '\\S' } : {}) });
const bool = { type: 'boolean' };
const locale = { type: 'string', enum: ['ru', 'en'] };
const category = { type: 'string', enum: [...categories] };
const schema = (properties: Record<string, unknown>, required: string[] = [], minProperties = 0) => ({ type: 'object', properties, required, additionalProperties: false, minProperties });
const params = schema({ id: str(100) }, ['id']);
const clean = (text: string) => text.trim();

export async function buildApp(options: AppOptions = {}) {
  const store = new Store(options.dbPath ?? process.env.DATABASE_PATH ?? './data/twin.sqlite');
  // Abandoned demos expire independently from real accounts.
  store.run('DELETE FROM users WHERE demo=1 AND created_at<?', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
  const provider = options.provider ?? new AIProvider(providerOptionsFromEnv(process.env));
  await provider.checkAvailability();
  const providerModes = new Map<string, 'local' | 'remote'>();
  const pendingChats = new Set<string>();
  const generationQueue = new GenerationQueue(options.generationQueue ?? queueOptionsFromEnv(process.env));
  const configuredApkPath = (options.androidApkPath ?? process.env.ANDROID_APK_PATH)?.trim();
  const androidApkPath = configuredApkPath ? resolve(configuredApkPath) : undefined;
  const trustProxy = options.trustProxy ?? Number(process.env.TRUST_PROXY ?? 0);
  if (!Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 1) throw new Error('TRUST_PROXY must be 0 or 1. Use 1 only behind the private reverse proxy.');
  const app = Fastify({
    trustProxy: trustProxy === 1 ? (_address: string, hop: number) => hop < 1 : false,
    logger: options.logger ? { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie', 'req.body', 'res.headers.set-cookie'] } : false,
    bodyLimit: 32768, ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });
  app.decorateRequest('owner', ''); app.decorateRequest('sessionHash', '');
  await app.register(cors, { origin: options.allowedOrigins ?? (process.env.CORS_ORIGINS?.split(',').map(v => v.trim()) ?? ['http://localhost:8081', 'http://127.0.0.1:8081', 'http://localhost:8082', 'http://127.0.0.1:8082']), methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization'] });
  await app.register(rateLimit, { max: options.rateLimit ?? 180, timeWindow: '1 minute' });
  app.addHook('onClose', async () => { store.close(); });
  const requireSession = (request: FastifyRequest) => {
    const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!token) throw new ApiError(401, 'Please sign in again.', 'UNAUTHORIZED');
    const hash = tokenHash(token);
    const session = store.one('SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?', hash, now());
    if (!session) throw new ApiError(401, 'Your session has expired. Please sign in again.', 'UNAUTHORIZED');
    request.owner = String(session.user_id); request.sessionHash = hash;
  };
  app.addHook('preHandler', async request => {
    if (request.method !== 'OPTIONS' && !(request.routeOptions.config as { public?: boolean }).public) requireSession(request);
  });
  app.addHook('onSend', async (_req, reply) => { reply.header('Cache-Control', 'no-store'); reply.header('X-Content-Type-Options', 'nosniff'); });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
    if (error instanceof AIQueueError) return reply.header('Retry-After', '10').code(503).send({ error: error.message, code: error.code });
    const err = error as { validation?: unknown; statusCode?: number; code?: string };
    if (err.validation) return reply.code(400).send({ error: 'Please check the fields and try again.', code: 'INVALID_INPUT' });
    if (err.statusCode === 429) return reply.code(429).send({ error: 'Too many requests. Try again in a minute.', code: 'RATE_LIMIT' });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: 'The request could not be accepted.', code: 'INVALID_REQUEST' });
    // Log only a machine error code; message/stack can contain bound private data.
    request.log.error({ code: err.code ?? 'INTERNAL' }, 'Request failed');
    return reply.code(500).send({ error: 'Unable to save your changes. Please try again.', code: 'INTERNAL' });
  });
  const snapshot = (user: string) => ({ ...store.snapshot(user, providerModes.get(user) ?? 'local'), ai: provider.status });
  const requireMemory = (user: string, type?: Category) => {
    const p = store.privacy(user);
    if (!p.memoryEnabled || (type && p.disabledCategories.includes(type))) throw new ApiError(403, 'Enable this memory category in Privacy to save it.', 'MEMORY_DISABLED');
  };
  const ownMemory = (user: string, memoryId: string) => {
    const m = store.memories(user).find(m => m.id === memoryId);
    if (!m) throw new ApiError(404, 'Memory was not found.', 'NOT_FOUND');
    return m;
  };
  const context = (user: string) => ({ memories: store.memories(user), privacy: store.privacy(user), locale: store.profile(user).locale, messages: store.contextMessages(user) });
  const fingerprint = (user: string) => {
    const current = context(user);
    return JSON.stringify({ memories: current.memories, locale: current.locale, contextEpoch: store.contextEpoch(user),
      memoryEnabled: current.privacy.memoryEnabled, predictionsEnabled: current.privacy.predictionsEnabled,
      disabledCategories: [...current.privacy.disabledCategories].sort() });
  };
  const authConfig = { public: true, rateLimit: { max: options.rateLimit ?? 12, timeWindow: '1 minute' } };

  app.get('/api/health', { config: { public: true } }, async () => {
    const ai = await provider.checkAvailability();
    return { ok: true, provider: ai.status === 'ready' ? 'remote' : 'local', ai };
  });
  app.route({ method: ['GET', 'HEAD'], url: '/api/downloads/android.apk', config: { public: true }, handler: async (request, reply) => {
    const unavailable = () => new ApiError(404, 'The Android download is not available yet.', 'APK_UNAVAILABLE');
    if (!androidApkPath) throw unavailable();
    // The operator configures one file. Request paths and query values never select filesystem resources.
    const file = await open(androidApkPath, 'r').catch((error: NodeJS.ErrnoException) => {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code ?? '')) throw unavailable();
      throw error;
    });
    let streaming = false;
    try {
      const info = await file.stat();
      if (!info.isFile()) throw unavailable();
      reply.type('application/vnd.android.package-archive');
      reply.header('Content-Disposition', 'attachment; filename="ai-twin-android.apk"');
      reply.header('Content-Length', info.size);
      if (request.method === 'HEAD') return reply.send();
      const stream = file.createReadStream({ autoClose: true });
      streaming = true;
      return reply.send(stream);
    } finally {
      if (!streaming) await file.close();
    }
  } });
  app.post<{ Body: { email: string; password: string; name: string; locale?: Locale } }>('/api/auth/register', {
    config: authConfig,
    schema: { body: schema({ email: { ...str(254), format: 'email' }, password: str(128, 10), name: str(80), locale }, ['email', 'password', 'name']) },
  }, async request => {
    const body = request.body, email = body.email.trim().toLowerCase();
    if (store.one('SELECT id FROM users WHERE email=?', email)) throw new ApiError(409, 'This email is already registered. Sign in instead.', 'EMAIL_EXISTS');
    const hash = await hashPassword(body.password);
    // Recheck after asynchronous scrypt so concurrent registration stays a 409.
    if (store.one('SELECT id FROM users WHERE email=?', email)) throw new ApiError(409, 'This email is already registered.', 'EMAIL_EXISTS');
    const user = store.createUser(email, hash, clean(body.name), body.locale ?? 'ru');
    return { token: createSession(store, user, options.sessionTtlMs ?? 1000 * 60 * 60 * 24 * 7), snapshot: snapshot(user) };
  });
  // Fixed dummy hash ensures nonexistent accounts also run the password KDF.
  const dummyHash = await hashPassword('a-dummy-password-that-is-not-a-user');
  app.post<{ Body: { email: string; password: string } }>('/api/auth/login', {
    config: authConfig,
    schema: { body: schema({ email: { ...str(254), format: 'email' }, password: str(128) }, ['email', 'password']) },
  }, async request => {
    const row = store.one('SELECT id,password_hash,demo FROM users WHERE email=?', clean(request.body.email).toLowerCase());
    const valid = await checkPassword(request.body.password, String(row?.password_hash ?? dummyHash));
    if (!row || !valid || row.demo) throw new ApiError(401, 'Email or password is incorrect.', 'INVALID_CREDENTIALS');
    const user = String(row.id);
    // Account may have been erased while the KDF was running.
    if (!store.one('SELECT id FROM users WHERE id=?', user)) throw new ApiError(401, 'Email or password is incorrect.', 'INVALID_CREDENTIALS');
    return { token: createSession(store, user, options.sessionTtlMs ?? 1000 * 60 * 60 * 24 * 7), snapshot: snapshot(user) };
  });
  app.post<{ Body: { locale?: Locale } }>('/api/auth/demo', { config: authConfig, schema: { body: schema({ locale }) } }, async request => {
    const language = request.body?.locale ?? 'ru';
    const user = store.createUser(`demo-${id()}@demo.invalid`, '', language === 'ru' ? 'Демо · Алекс' : 'Demo · Alex', language, true);
    store.transaction(() => {
      for (const qid of ['tastes-first', 'values-first', 'decisions-first']) {
        const q = questions.find(q => q.id === qid)!;
        const option = q.options[0];
        const memory = makeMemory({ text: option.memory[language], category: q.category, source: language === 'ru' ? 'Демонстрационный ответ' : 'Demo answer', tags: option.tags });
        store.addMemory(user, memory, q.id);
        store.run('INSERT INTO question_answers VALUES (?,?,?,?,?)', user, q.id, option.id, now(), memory.id);
      }
    });
    return { token: createSession(store, user, 1000 * 60 * 60 * 24), snapshot: snapshot(user) };
  });
  app.post('/api/auth/logout', async request => {
    if (store.profile(request.owner).demo) {
      store.run('DELETE FROM users WHERE id=?', request.owner); providerModes.delete(request.owner);
    } else store.run('DELETE FROM sessions WHERE token_hash=?', request.sessionHash);
    return { ok: true };
  });
  app.get('/api/state', async request => { await provider.checkAvailability(); requireSession(request); return snapshot(request.owner); });
  app.patch<{ Body: { name?: string; locale?: Locale; onboarded?: boolean } }>('/api/profile', {
    schema: { body: schema({ name: str(80), locale, onboarded: bool }, [], 1) },
  }, async request => {
    const current = store.profile(request.owner), patch = request.body;
    store.run('UPDATE profiles SET name=?,locale=?,onboarded=? WHERE user_id=?', patch.name?.trim() ?? current.name, patch.locale ?? current.locale, Number(patch.onboarded ?? current.onboarded), request.owner);
    if (patch.onboarded && !current.onboarded) store.audit(request.owner, 'onboarding_completed');
    return snapshot(request.owner);
  });
  app.post<{ Body: { questionId: string; optionId: string } }>('/api/answers', {
    schema: { body: schema({ questionId: str(100), optionId: str(100) }, ['questionId', 'optionId']) },
  }, async request => {
    const user = request.owner, { questionId, optionId } = request.body;
    const question = questions.find(q => q.id === questionId), option = question?.options.find(o => o.id === optionId);
    if (!question || !option) throw new ApiError(400, 'Choose an available answer.', 'INVALID_OPTION');
    requireMemory(user, question.category);
    const existing = store.one('SELECT option_id FROM question_answers WHERE user_id=? AND question_id=?', user, questionId);
    if (existing) {
      if (existing.option_id !== optionId) throw new ApiError(409, 'This question was answered. You can correct its memory.', 'ALREADY_ANSWERED');
      return snapshot(user);
    }
    const language = store.profile(user).locale;
    store.transaction(() => {
      const memory = makeMemory({ text: option.memory[language], category: question.category, source: question.text[language], tags: option.tags });
      store.addMemory(user, memory, questionId);
      store.run('INSERT INTO question_answers VALUES (?,?,?,?,?)', user, questionId, optionId, now(), memory.id);
      store.audit(user, 'question_answered');
    });
    return snapshot(user);
  });
  app.post<{ Body: { text: string; category: Category } }>('/api/memories', { schema: { body: schema({ text: str(), category }, ['text', 'category']) } }, async request => {
    requireMemory(request.owner, request.body.category);
    store.transaction(() => store.addMemory(request.owner, makeMemory({ text: clean(request.body.text), category: request.body.category, source: store.profile(request.owner).locale === 'ru' ? 'Добавлено тобой' : 'Added by you' })));
    return snapshot(request.owner);
  });
  app.patch<{ Params: { id: string }; Body: { text?: string; rejected?: boolean } }>('/api/memories/:id', { schema: { params, body: schema({ text: str(), rejected: bool }, [], 1) } }, async request => {
    const user = request.owner, memory = ownMemory(user, request.params.id), patch = request.body;
    if (patch.text !== undefined || patch.rejected === false) requireMemory(user, memory.category);
    store.transaction(() => {
      if (patch.text && patch.text.trim() !== memory.text) {
        if (memory.versions.at(-1)?.text !== memory.text) {
          store.run('INSERT INTO memory_versions(memory_id,text,at) VALUES (?,?,?)', memory.id, memory.text, memory.updatedAt);
        }
        store.invalidateEvidence(user, memory.id, store.profile(user).locale);
        store.run('UPDATE memories SET text=?,confidence=1,kind=\'fact\',updated_at=? WHERE id=? AND user_id=?', clean(patch.text), now(), memory.id, user);
        // Old semantic tags must not override the correction.
        store.run('DELETE FROM memory_tags WHERE memory_id=?', memory.id);
        store.run('INSERT INTO memory_sources VALUES (?,?,?,?,?)', id(), memory.id, store.profile(user).locale === 'ru' ? 'Исправлено тобой' : 'Corrected by you', null, now());
        store.audit(user, 'memory_corrected');
      }
      if (patch.rejected !== undefined) {
        store.run('UPDATE memories SET active=?,updated_at=? WHERE id=? AND user_id=?', Number(!patch.rejected), now(), memory.id, user);
        if (patch.rejected) store.invalidateEvidence(user, memory.id, store.profile(user).locale);
        store.audit(user, patch.rejected ? 'memory_rejected' : 'memory_restored');
      }
    });
    return snapshot(user);
  });
  app.delete<{ Params: { id: string } }>('/api/memories/:id', { schema: { params } }, async request => {
    ownMemory(request.owner, request.params.id);
    store.transaction(() => store.deleteMemory(request.owner, request.params.id));
    return snapshot(request.owner);
  });
  app.post<{ Body: { text: string } }>('/api/chat', { schema: { body: schema({ text: str(4000) }, ['text']) } }, async request => {
    const user = request.owner;
    if (pendingChats.has(user)) throw new ApiError(409, 'A reply is already being prepared. Wait for it before sending the next message.', 'CHAT_BUSY');
    pendingChats.add(user);
    const requestedAt = Date.now(), originalChatEpoch = store.chatEpoch(user), originalContextEpoch = store.contextEpoch(user);
    try {
      return await generationQueue.run(async () => {
      // Recheck intent and authorization AFTER waiting, before any user data reaches the model.
      requireSession(request);
      if (store.chatEpoch(user) !== originalChatEpoch) throw new ApiError(409, 'Chat was cleared while this message was waiting. Send a new message to continue.', 'CHAT_CLEARED');
      if (store.contextEpoch(user) !== originalContextEpoch) throw new ApiError(409, 'Memory or privacy settings changed while this message was waiting. Send the question again.', 'CONTEXT_CHANGED');
      const text = clean(request.body.text), before = fingerprint(user), chatEpoch = store.chatEpoch(user);
      let response = await provider.reply(text, context(user), Math.max(1, 230000 - (Date.now() - requestedAt)));
      requireSession(request);
      // A response started before explicit erasure must not recreate the deleted conversation.
      if (store.chatEpoch(user) !== chatEpoch) throw new ApiError(409, 'Chat was cleared while this reply was being prepared. Send a new message to continue.', 'CHAT_CLEARED');
      if (fingerprint(user) !== before) {
        const current = context(user);
        response = { result: provider.status.engine === 'ollama'
          ? { text: current.locale === 'ru' ? 'Память или настройки изменились во время ответа. Отправь вопрос ещё раз, чтобы я ответил с актуальным контекстом.' : 'Memory or settings changed while I was replying. Send the question again so I can use the current context.', memoryIds: [] }
          : createLocalReply(text, current.memories, current.privacy, current.locale), provider: 'local' };
      }
      store.transaction(() => {
        // Failed generations remain visible, but cannot teach a later model to repeat an old fallback.
        store.addMessage(user, 'user', text, [], response.provider === 'remote');
        store.addMessage(user, 'assistant', response.result.text, response.result.memoryIds, response.provider === 'remote');
        store.audit(user, 'chat_sent');
      });
      providerModes.set(user, response.provider);
      return snapshot(user);
      });
    } finally { pendingChats.delete(user); }
  });
  app.delete('/api/chat', async request => {
    store.transaction(() => store.clearChat(request.owner));
    providerModes.delete(request.owner);
    return snapshot(request.owner);
  });
  app.post<{ Body: { situation: string; options: string[] } }>('/api/predict', {
    schema: { body: schema({ situation: str(2000), options: { type: 'array', minItems: 2, maxItems: 5, uniqueItems: true, items: str(300) } }, ['situation', 'options']) },
  }, async request => {
    const user = request.owner, situation = clean(request.body.situation), choices = request.body.options.map(clean);
    if (new Set(choices.map(c => c.toLocaleLowerCase())).size !== choices.length) throw new ApiError(400, 'Options must be different.', 'DUPLICATE_OPTIONS');
    if (!store.privacy(user).predictionsEnabled) throw new ApiError(403, 'Predictions are disabled in Privacy.', 'PREDICTIONS_DISABLED');
    const before = fingerprint(user);
    let response = await provider.predict(situation, choices, context(user));
    requireSession(request);
    if (!store.privacy(user).predictionsEnabled) throw new ApiError(403, 'Predictions are disabled in Privacy.', 'PREDICTIONS_DISABLED');
    if (fingerprint(user) !== before) {
      const current = context(user);
      response = { result: createLocalPrediction(situation, choices, current.memories, current.privacy, current.locale), provider: 'local' };
    }
    store.transaction(() => store.addPrediction(user, { id: id(), situation, options: choices, ...response.result, createdAt: now() }));
    providerModes.set(user, response.provider);
    return snapshot(user);
  });
  app.post<{ Params: { id: string }; Body: { choice: string; feedback?: string } }>('/api/prediction/:id/outcome', {
    schema: { params, body: schema({ choice: str(300), feedback: str(2000, 0) }, ['choice']) },
  }, async request => {
    const user = request.owner, prediction = store.predictions(user).find(p => p.id === request.params.id);
    if (!prediction) throw new ApiError(404, 'Prediction was not found.', 'NOT_FOUND');
    if (!store.privacy(user).predictionsEnabled) throw new ApiError(403, 'Predictions are disabled in Privacy.', 'PREDICTIONS_DISABLED');
    const choice = clean(request.body.choice), feedback = request.body.feedback?.trim() ?? '';
    if (!prediction.options.includes(choice)) throw new ApiError(400, 'Choose one of the saved options.', 'INVALID_OPTION');
    if (prediction.outcome) {
      if (prediction.outcome.choice !== choice || prediction.outcome.feedback !== feedback) throw new ApiError(409, 'This outcome is already recorded.', 'OUTCOME_LOCKED');
      return snapshot(user);
    }
    const correct = prediction.choice === choice, language = store.profile(user).locale, privacy = store.privacy(user);
    store.transaction(() => {
      store.run('INSERT INTO prediction_outcomes VALUES (?,?,?,?,?)', prediction.id, choice, Number(correct), feedback, now());
      if (privacy.memoryEnabled && !privacy.disabledCategories.includes('decisions')) {
        const text = language === 'ru' ? `В ситуации «${prediction.situation}» я выбрал(а) «${choice}».${feedback ? ` Почему: ${feedback}` : ''}` : `In the situation “${prediction.situation}” I chose “${choice}”.${feedback ? ` Why: ${feedback}` : ''}`;
        store.addMemory(user, makeMemory({ text, category: 'decisions', source: language === 'ru' ? 'Твой фактический выбор' : 'Your actual choice', tags: ['observed-choice'] }), prediction.id);
      }
      store.audit(user, prediction.choice === null ? 'prediction_abstained_outcome' : correct ? 'prediction_correct' : 'prediction_wrong');
    });
    return snapshot(user);
  });
  app.patch<{ Body: Partial<Privacy> }>('/api/privacy', {
    schema: { body: schema({ memoryEnabled: bool, predictionsEnabled: bool, sound: bool, haptics: bool, reducedMotion: bool, disabledCategories: { type: 'array', maxItems: categories.length, uniqueItems: true, items: category } }, [], 1) },
  }, async request => { store.setPrivacy(request.owner, { ...store.privacy(request.owner), ...request.body }); return snapshot(request.owner); });

  app.post<{ Body: { text: string } }>('/api/goals', { schema: { body: schema({ text: str(1000) }, ['text']) } }, async request => {
    const user = request.owner; requireMemory(user, 'goals');
    store.transaction(() => {
      const goal = id(), text = clean(request.body.text);
      store.run('INSERT INTO goals VALUES (?,?,?,?,?)', goal, user, text, 0, now());
      store.addMemory(user, makeMemory({ text, category: 'goals', source: store.profile(user).locale === 'ru' ? 'Твоя цель' : 'Your goal', tags: ['goal'] }), goal);
    });
    return snapshot(user);
  });
  app.patch<{ Params: { id: string }; Body: { done: boolean } }>('/api/goals/:id', { schema: { params, body: schema({ done: bool }, ['done']) } }, async request => {
    if (!store.one('SELECT id FROM goals WHERE id=? AND user_id=?', request.params.id, request.owner)) throw new ApiError(404, 'Goal was not found.', 'NOT_FOUND');
    requireMemory(request.owner, 'goals');
    store.run('UPDATE goals SET done=? WHERE id=? AND user_id=?', Number(request.body.done), request.params.id, request.owner);
    return snapshot(request.owner);
  });
  app.delete<{ Params: { id: string } }>('/api/goals/:id', { schema: { params } }, async request => {
    if (!store.one('SELECT id FROM goals WHERE id=? AND user_id=?', request.params.id, request.owner)) throw new ApiError(404, 'Goal was not found.', 'NOT_FOUND');
    store.transaction(() => { store.deleteByReference(request.owner, request.params.id); store.run('DELETE FROM goals WHERE id=? AND user_id=?', request.params.id, request.owner); });
    return snapshot(request.owner);
  });
  app.post<{ Body: { name: string; context: string } }>('/api/relationships', { schema: { body: schema({ name: str(100), context: str(1000) }, ['name', 'context']) } }, async request => {
    const user = request.owner; requireMemory(user, 'relationships');
    store.transaction(() => {
      const relationship = id(), name = clean(request.body.name), text = clean(request.body.context);
      store.run('INSERT INTO relationships VALUES (?,?,?,?,?)', relationship, user, name, text, now());
      store.addMemory(user, makeMemory({ text: `${name}: ${text}`, category: 'relationships', source: store.profile(user).locale === 'ru' ? 'Добавленный тобой человек' : 'A person you added', tags: ['relationship'] }), relationship);
    });
    return snapshot(user);
  });
  app.delete<{ Params: { id: string } }>('/api/relationships/:id', { schema: { params } }, async request => {
    if (!store.one('SELECT id FROM relationships WHERE id=? AND user_id=?', request.params.id, request.owner)) throw new ApiError(404, 'Person was not found.', 'NOT_FOUND');
    store.transaction(() => { store.deleteByReference(request.owner, request.params.id); store.run('DELETE FROM relationships WHERE id=? AND user_id=?', request.params.id, request.owner); });
    return snapshot(request.owner);
  });
  app.get('/api/export', async (request, reply) => {
    reply.header('Content-Disposition', 'attachment; filename="twin-export.json"');
    return store.export(request.owner, providerModes.get(request.owner) ?? 'local');
  });
  app.delete<{ Body: { confirmation: string } }>('/api/account', { schema: { body: schema({ confirmation: { type: 'string', const: 'DELETE' } }, ['confirmation']) } }, async request => {
    store.transaction(() => store.run('DELETE FROM users WHERE id=?', request.owner));
    providerModes.delete(request.owner);
    return { ok: true };
  });
  return app;
}
