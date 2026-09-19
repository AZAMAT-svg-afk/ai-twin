import Fastify, { type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { categories, createLocalPrediction, createLocalReply, makeMemory, questions, type Category, type Locale, type Privacy } from '@twin/core';
import { checkPassword, createSession, hashPassword, tokenHash } from './auth.js';
import { AIProvider, providerOptionsFromEnv } from './provider.js';
import { randomUUID } from 'node:crypto';
const now = () => new Date().toISOString();
const id = () => randomUUID();
import { createSqliteStore, type AsyncStore } from './async-store.js';
import { AIQueueError, GenerationQueue, queueOptionsFromEnv, type GenerationQueueOptions } from './generation-queue.js';
declare module 'fastify' {
    interface FastifyRequest {
        owner: string;
        sessionHash: string;
    }
}
export type AppOptions = {
    store?: AsyncStore;
    distributedRateLimit?: boolean;
    dbPath?: string;
    logger?: boolean;
    sessionTtlMs?: number;
    rateLimit?: number;
    allowedOrigins?: string[];
    provider?: AIProvider;
    generationQueue?: GenerationQueueOptions;
    trustProxy?: number;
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
    const store = options.store ?? await createSqliteStore(options.dbPath ?? process.env.DATABASE_PATH ?? './data/twin.sqlite');
    // Abandoned demos expire independently from real accounts.
    await store.run('DELETE FROM users WHERE demo=1 AND created_at<?', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
    const provider = options.provider ?? new AIProvider(providerOptionsFromEnv(process.env));
    await provider.checkAvailability();
    const providerModes = new Map<string, 'local' | 'remote'>();
    const pendingChats = new Set<string>();
    const generationQueue = new GenerationQueue(options.generationQueue ?? queueOptionsFromEnv(process.env));
    const configuredApkPath = (options.androidApkPath ?? process.env.ANDROID_APK_PATH)?.trim();
    const androidApkPath = configuredApkPath ? resolve(configuredApkPath) : undefined;
    const trustProxy = options.trustProxy ?? Number(process.env.TRUST_PROXY ?? 0);
    if (!Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 1)
        throw new Error('TRUST_PROXY must be 0 or 1. Use 1 only behind the private reverse proxy.');
    const app = Fastify({
        trustProxy: trustProxy === 1 ? (_address: string, hop: number) => hop < 1 : false,
        logger: options.logger ? { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie', 'req.body', 'res.headers.set-cookie'] } : false,
        bodyLimit: 32768, ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
    });
    app.decorateRequest('owner', '');
    app.decorateRequest('sessionHash', '');
    await app.register(cors, { origin: options.allowedOrigins ?? (process.env.CORS_ORIGINS?.split(',').map(v => v.trim()) ?? ['http://localhost:8081', 'http://127.0.0.1:8081', 'http://localhost:8082', 'http://127.0.0.1:8082']), methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization'] });
    await app.register(rateLimit, { max: options.rateLimit ?? 180, timeWindow: '1 minute' });
    app.addHook('onClose', async () => { await store.close(); });
    const requireSession = async (request: FastifyRequest) => {
        const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
        if (!token)
            throw new ApiError(401, 'Please sign in again.', 'UNAUTHORIZED');
        const hash = tokenHash(token);
        const session = await store.one('SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?', hash, now());
        if (!session)
            throw new ApiError(401, 'Your session has expired. Please sign in again.', 'UNAUTHORIZED');
        request.owner = String(session.user_id);
        request.sessionHash = hash;
    };
    app.addHook('preHandler', async (request) => {
        if (request.method !== 'OPTIONS' && options.distributedRateLimit) {
            const auth = request.url.startsWith('/api/auth/');
            const allowed = await store.takeRateLimit(`${auth ? 'auth' : 'api'}:${tokenHash(request.ip)}`, options.rateLimit ?? (auth ? 12 : 180), 60000);
            if (!allowed) throw new ApiError(429, 'Too many requests. Try again in a minute.', 'RATE_LIMIT');
        }
        if (request.method !== 'OPTIONS' && !(request.routeOptions.config as {
            public?: boolean;
        }).public)
            await requireSession(request);
    });
    // Separate Functions share one database. Lock the account while changing its state,
    // but never keep a transaction open while waiting for model inference.
    app.addHook('onRoute', route => {
        if ((route.config as { public?: boolean } | undefined)?.public || route.method === 'OPTIONS' ||
            (route.method === 'POST' && ['/api/chat', '/api/predict'].includes(route.url))) return;
        const handler = route.handler;
        route.handler = async function(request, reply) {
            return store.transaction(async () => {
                await store.lockUser(request.owner);
                await requireSession(request);
                return handler.call(this, request, reply);
            });
        };
    });
    app.addHook('onSend', async (_req, reply) => { reply.header('Cache-Control', 'no-store'); reply.header('X-Content-Type-Options', 'nosniff'); });
    app.setErrorHandler((error, request, reply) => {
        if (error instanceof ApiError)
            return reply.code(error.statusCode).send({ error: error.message, code: error.code });
        if (error instanceof AIQueueError)
            return reply.header('Retry-After', '10').code(503).send({ error: error.message, code: error.code });
        const err = error as {
            validation?: unknown;
            statusCode?: number;
            code?: string;
        };
        if (err.validation)
            return reply.code(400).send({ error: 'Please check the fields and try again.', code: 'INVALID_INPUT' });
        if (err.statusCode === 429)
            return reply.code(429).send({ error: 'Too many requests. Try again in a minute.', code: 'RATE_LIMIT' });
        if (err.statusCode && err.statusCode < 500)
            return reply.code(err.statusCode).send({ error: 'The request could not be accepted.', code: 'INVALID_REQUEST' });
        // Log only a machine error code; message/stack can contain bound private data.
        request.log.error({ code: err.code ?? 'INTERNAL' }, 'Request failed');
        return reply.code(500).send({ error: 'Unable to save your changes. Please try again.', code: 'INTERNAL' });
    });
    const snapshot = async (user: string) => ({ ...await store.snapshot(user, providerModes.get(user) ?? 'local'), ai: provider.status });
    const requireMemory = async (user: string, type?: Category) => {
        const p = await store.privacy(user);
        if (!p.memoryEnabled || (type && p.disabledCategories.includes(type)))
            throw new ApiError(403, 'Enable this memory category in Privacy to save it.', 'MEMORY_DISABLED');
    };
    const ownMemory = async (user: string, memoryId: string) => {
        const m = (await store.memories(user)).find(m => m.id === memoryId);
        if (!m)
            throw new ApiError(404, 'Memory was not found.', 'NOT_FOUND');
        return m;
    };
    const context = async (user: string) => ({ memories: await store.memories(user), privacy: await store.privacy(user), locale: (await store.profile(user)).locale, messages: await store.contextMessages(user) });
    const fingerprint = async (user: string) => {
        const current = await context(user);
        return JSON.stringify({ memories: current.memories, locale: current.locale, contextEpoch: await store.contextEpoch(user),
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
            if (!androidApkPath)
                throw unavailable();
            // The operator configures one file. Request paths and query values never select filesystem resources.
            const file = await open(androidApkPath, 'r').catch((error: NodeJS.ErrnoException) => {
                if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code ?? ''))
                    throw unavailable();
                throw error;
            });
            let streaming = false;
            try {
                const info = await file.stat();
                if (!info.isFile())
                    throw unavailable();
                reply.type('application/vnd.android.package-archive');
                reply.header('Content-Disposition', 'attachment; filename="ai-twin-android.apk"');
                reply.header('Content-Length', info.size);
                if (request.method === 'HEAD')
                    return reply.send();
                const stream = file.createReadStream({ autoClose: true });
                streaming = true;
                return reply.send(stream);
            }
            finally {
                if (!streaming)
                    await file.close();
            }
        } });
    app.post<{
        Body: {
            email: string;
            password: string;
            name: string;
            locale?: Locale;
        };
    }>('/api/auth/register', {
        config: authConfig,
        schema: { body: schema({ email: { ...str(254), format: 'email' }, password: str(128, 10), name: str(80), locale }, ['email', 'password', 'name']) },
    }, async (request) => {
        const body = request.body, email = body.email.trim().toLowerCase();
        if (await store.one('SELECT id FROM users WHERE email=?', email))
            throw new ApiError(409, 'This email is already registered. Sign in instead.', 'EMAIL_EXISTS');
        const hash = await hashPassword(body.password);
        // Recheck after asynchronous scrypt so concurrent registration stays a 409.
        if (await store.one('SELECT id FROM users WHERE email=?', email))
            throw new ApiError(409, 'This email is already registered.', 'EMAIL_EXISTS');
        try {
            return await store.transaction(async () => {
                const user = await store.createUser(email, hash, clean(body.name), body.locale ?? 'ru');
                return { token: await createSession(store, user, options.sessionTtlMs ?? 1000 * 60 * 60 * 24 * 7), snapshot: await snapshot(user) };
            });
        }
        catch (error) {
            if ((error as { code?: string }).code === '23505')
                throw new ApiError(409, 'This email is already registered. Sign in instead.', 'EMAIL_EXISTS');
            throw error;
        }
    });
    // Fixed dummy hash ensures nonexistent accounts also run the password KDF.
    const dummyHash = await hashPassword('a-dummy-password-that-is-not-a-user');
    app.post<{
        Body: {
            email: string;
            password: string;
        };
    }>('/api/auth/login', {
        config: authConfig,
        schema: { body: schema({ email: { ...str(254), format: 'email' }, password: str(128) }, ['email', 'password']) },
    }, async (request) => {
        const row = await store.one('SELECT id,password_hash,demo FROM users WHERE email=?', clean(request.body.email).toLowerCase());
        const valid = await checkPassword(request.body.password, String(row?.password_hash ?? dummyHash));
        if (!row || !valid || row.demo)
            throw new ApiError(401, 'Email or password is incorrect.', 'INVALID_CREDENTIALS');
        const user = String(row.id);
        return store.transaction(async () => {
            // Account may have been erased while the KDF was running.
            await store.lockUser(user);
            if (!await store.one('SELECT id FROM users WHERE id=?', user))
                throw new ApiError(401, 'Email or password is incorrect.', 'INVALID_CREDENTIALS');
            return { token: await createSession(store, user, options.sessionTtlMs ?? 1000 * 60 * 60 * 24 * 7), snapshot: await snapshot(user) };
        });
    });
    app.post<{
        Body: {
            locale?: Locale;
        };
    }>('/api/auth/demo', { config: authConfig, schema: { body: schema({ locale }) } }, async (request) => {
        const language = request.body?.locale ?? 'ru';
        return store.transaction(async () => {
            const user = await store.createUser(`demo-${id()}@demo.invalid`, '', language === 'ru' ? 'Р”РµРјРѕ В· РђР»РµРєСЃ' : 'Demo В· Alex', language, true);
            for (const qid of ['tastes-first', 'values-first', 'decisions-first']) {
                const q = questions.find(q => q.id === qid)!;
                const option = q.options[0];
                const memory = makeMemory({ text: option.memory[language], category: q.category, source: language === 'ru' ? 'Р”РµРјРѕРЅСЃС‚СЂР°С†РёРѕРЅРЅС‹Р№ РѕС‚РІРµС‚' : 'Demo answer', tags: option.tags });
                await store.addMemory(user, memory, q.id);
                await store.run('INSERT INTO question_answers VALUES (?,?,?,?,?)', user, q.id, option.id, now(), memory.id);
            }
            return { token: await createSession(store, user, 1000 * 60 * 60 * 24), snapshot: await snapshot(user) };
        });
    });
    app.post('/api/auth/logout', async (request) => {
        if ((await store.profile(request.owner)).demo) {
            await store.run('DELETE FROM users WHERE id=?', request.owner);
            providerModes.delete(request.owner);
        }
        else
            await store.run('DELETE FROM sessions WHERE token_hash=?', request.sessionHash);
        return { ok: true };
    });
    app.get('/api/state', async (request) => { await provider.checkAvailability(); await requireSession(request); return await snapshot(request.owner); });
    app.patch<{
        Body: {
            name?: string;
            locale?: Locale;
            onboarded?: boolean;
        };
    }>('/api/profile', {
        schema: { body: schema({ name: str(80), locale, onboarded: bool }, [], 1) },
    }, async (request) => {
        const current = await store.profile(request.owner), patch = request.body;
        await store.run('UPDATE profiles SET name=?,locale=?,onboarded=? WHERE user_id=?', patch.name?.trim() ?? current.name, patch.locale ?? current.locale, Number(patch.onboarded ?? current.onboarded), request.owner);
        if (patch.onboarded && !current.onboarded)
            await store.audit(request.owner, 'onboarding_completed');
        return await snapshot(request.owner);
    });
    app.post<{
        Body: {
            questionId: string;
            optionId: string;
        };
    }>('/api/answers', {
        schema: { body: schema({ questionId: str(100), optionId: str(100) }, ['questionId', 'optionId']) },
    }, async (request) => {
        const user = request.owner, { questionId, optionId } = request.body;
        const question = questions.find(q => q.id === questionId), option = question?.options.find(o => o.id === optionId);
        if (!question || !option)
            throw new ApiError(400, 'Choose an available answer.', 'INVALID_OPTION');
        await requireMemory(user, question.category);
        const existing = await store.one('SELECT option_id FROM question_answers WHERE user_id=? AND question_id=?', user, questionId);
        if (existing) {
            if (existing.option_id !== optionId)
                throw new ApiError(409, 'This question was answered. You can correct its memory.', 'ALREADY_ANSWERED');
            return await snapshot(user);
        }
        const language = (await store.profile(user)).locale;
        await store.transaction(async () => {
            const memory = makeMemory({ text: option.memory[language], category: question.category, source: question.text[language], tags: option.tags });
            await store.addMemory(user, memory, questionId);
            await store.run('INSERT INTO question_answers VALUES (?,?,?,?,?)', user, questionId, optionId, now(), memory.id);
            await store.audit(user, 'question_answered');
        });
        return await snapshot(user);
    });
    app.post<{
        Body: {
            text: string;
            category: Category;
        };
    }>('/api/memories', { schema: { body: schema({ text: str(), category }, ['text', 'category']) } }, async (request) => {
        await requireMemory(request.owner, request.body.category);
        await store.transaction(async () => await store.addMemory(request.owner, makeMemory({ text: clean(request.body.text), category: request.body.category, source: (await store.profile(request.owner)).locale === 'ru' ? 'Р”РѕР±Р°РІР»РµРЅРѕ С‚РѕР±РѕР№' : 'Added by you' })));
        return await snapshot(request.owner);
    });
    app.patch<{
        Params: {
            id: string;
        };
        Body: {
            text?: string;
            rejected?: boolean;
        };
    }>('/api/memories/:id', { schema: { params, body: schema({ text: str(), rejected: bool }, [], 1) } }, async (request) => {
        const user = request.owner, memory = await ownMemory(user, request.params.id), patch = request.body;
        if (patch.text !== undefined || patch.rejected === false)
            await requireMemory(user, memory.category);
        await store.transaction(async () => {
            if (patch.text && patch.text.trim() !== memory.text) {
                if (memory.versions.at(-1)?.text !== memory.text) {
                    await store.run('INSERT INTO memory_versions(memory_id,text,at) VALUES (?,?,?)', memory.id, memory.text, memory.updatedAt);
                }
                await store.invalidateEvidence(user, memory.id, (await store.profile(user)).locale);
                await store.run('UPDATE memories SET text=?,confidence=1,kind=\'fact\',updated_at=? WHERE id=? AND user_id=?', clean(patch.text), now(), memory.id, user);
                // Old semantic tags must not override the correction.
                await store.run('DELETE FROM memory_tags WHERE memory_id=?', memory.id);
                await store.run('INSERT INTO memory_sources VALUES (?,?,?,?,?)', id(), memory.id, (await store.profile(user)).locale === 'ru' ? 'РСЃРїСЂР°РІР»РµРЅРѕ С‚РѕР±РѕР№' : 'Corrected by you', null, now());
                await store.audit(user, 'memory_corrected');
            }
            if (patch.rejected !== undefined) {
                await store.run('UPDATE memories SET active=?,updated_at=? WHERE id=? AND user_id=?', Number(!patch.rejected), now(), memory.id, user);
                if (patch.rejected)
                    await store.invalidateEvidence(user, memory.id, (await store.profile(user)).locale);
                await store.audit(user, patch.rejected ? 'memory_rejected' : 'memory_restored');
            }
        });
        return await snapshot(user);
    });
    app.delete<{
        Params: {
            id: string;
        };
    }>('/api/memories/:id', { schema: { params } }, async (request) => {
        await ownMemory(request.owner, request.params.id);
        await store.transaction(async () => await store.deleteMemory(request.owner, request.params.id));
        return await snapshot(request.owner);
    });
    app.post<{
        Body: {
            text: string;
        };
    }>('/api/chat', { schema: { body: schema({ text: str(4000) }, ['text']) } }, async (request) => {
        const user = request.owner;
        if (pendingChats.has(user))
            throw new ApiError(409, 'A reply is already being prepared. Wait for it before sending the next message.', 'CHAT_BUSY');
        pendingChats.add(user);
        const requestedAt = Date.now(), lease = id();
        try {
            const original = await store.transaction(async () => {
                await store.lockUser(user);
                await requireSession(request);
                if (!await store.acquireChatLease(user, lease, 240000))
                    throw new ApiError(409, 'A reply is already being prepared. Wait for it before sending the next message.', 'CHAT_BUSY');
                return { chat: await store.chatEpoch(user), context: await store.contextEpoch(user) };
            });
            return await generationQueue.run(async () => {
                // Recheck intent and authorization AFTER waiting, before any user data reaches the model.
                const prepared = await store.transaction(async () => {
                    await store.lockUser(user);
                    await requireSession(request);
                    if (await store.chatEpoch(user) !== original.chat)
                        throw new ApiError(409, 'Chat was cleared while this message was waiting. Send a new message to continue.', 'CHAT_CLEARED');
                    if (await store.contextEpoch(user) !== original.context)
                        throw new ApiError(409, 'Memory or privacy settings changed while this message was waiting. Send the question again.', 'CONTEXT_CHANGED');
                    return { before: await fingerprint(user), context: await context(user) };
                });
                const text = clean(request.body.text);
                let response = await provider.reply(text, prepared.context, Math.max(1, 230000 - (Date.now() - requestedAt)));
                return store.transaction(async () => {
                    await store.lockUser(user);
                    await requireSession(request);
                    // The lease and epoch are checked under the same lock as message insertion.
                    const active = await store.one('SELECT lease_id FROM chat_leases WHERE user_id=? AND expires_at>?', user, now());
                    if (active?.lease_id !== lease)
                        throw new ApiError(409, 'This reply expired. Send the question again.', 'CHAT_EXPIRED');
                    if (await store.chatEpoch(user) !== original.chat)
                        throw new ApiError(409, 'Chat was cleared while this reply was being prepared. Send a new message to continue.', 'CHAT_CLEARED');
                    if (await fingerprint(user) !== prepared.before) {
                        const current = await context(user);
                        response = { result: ['ollama', 'ollama-cloud'].includes(provider.status.engine)
                                ? { text: current.locale === 'ru' ? 'РџР°РјСЏС‚СЊ РёР»Рё РЅР°СЃС‚СЂРѕР№РєРё РёР·РјРµРЅРёР»РёСЃСЊ РІРѕ РІСЂРµРјСЏ РѕС‚РІРµС‚Р°. РћС‚РїСЂР°РІСЊ РІРѕРїСЂРѕСЃ РµС‰С‘ СЂР°Р·, С‡С‚РѕР±С‹ СЏ РѕС‚РІРµС‚РёР» СЃ Р°РєС‚СѓР°Р»СЊРЅС‹Рј РєРѕРЅС‚РµРєСЃС‚РѕРј.' : 'Memory or settings changed while I was replying. Send the question again so I can use the current context.', memoryIds: [] }
                                : createLocalReply(text, current.memories, current.privacy, current.locale), provider: 'local' };
                    }
                    // Failed generations remain visible, but cannot teach a later model to repeat an old fallback.
                    await store.addMessage(user, 'user', text, [], response.provider === 'remote');
                    await store.addMessage(user, 'assistant', response.result.text, response.result.memoryIds, response.provider === 'remote');
                    await store.audit(user, 'chat_sent');
                    providerModes.set(user, response.provider);
                    return snapshot(user);
                });
            });
        }
        finally {
            pendingChats.delete(user);
            await store.releaseChatLease(user, lease);
        }
    });
    app.delete('/api/chat', async (request) => {
        await store.transaction(async () => await store.clearChat(request.owner));
        providerModes.delete(request.owner);
        return await snapshot(request.owner);
    });
    app.post<{
        Body: {
            situation: string;
            options: string[];
        };
    }>('/api/predict', {
        schema: { body: schema({ situation: str(2000), options: { type: 'array', minItems: 2, maxItems: 5, uniqueItems: true, items: str(300) } }, ['situation', 'options']) },
    }, async (request) => {
        const user = request.owner, situation = clean(request.body.situation), choices = request.body.options.map(clean);
        if (new Set(choices.map(c => c.toLocaleLowerCase())).size !== choices.length)
            throw new ApiError(400, 'Options must be different.', 'DUPLICATE_OPTIONS');
        const prepared = await store.transaction(async () => {
            await store.lockUser(user);
            await requireSession(request);
            if (!(await store.privacy(user)).predictionsEnabled)
                throw new ApiError(403, 'Predictions are disabled in Privacy.', 'PREDICTIONS_DISABLED');
            return { before: await fingerprint(user), context: await context(user) };
        });
        let response = await provider.predict(situation, choices, prepared.context);
        return store.transaction(async () => {
            await store.lockUser(user);
            await requireSession(request);
            if (!(await store.privacy(user)).predictionsEnabled)
                throw new ApiError(403, 'Predictions are disabled in Privacy.', 'PREDICTIONS_DISABLED');
            if (await fingerprint(user) !== prepared.before) {
                const current = await context(user);
                response = { result: createLocalPrediction(situation, choices, current.memories, current.privacy, current.locale), provider: 'local' };
            }
            await store.addPrediction(user, { id: id(), situation, options: choices, ...response.result, createdAt: now() });
            providerModes.set(user, response.provider);
            return snapshot(user);
        });
    });
    app.post<{
        Params: {
            id: string;
        };
        Body: {
            choice: string;
            feedback?: string;
        };
    }>('/api/prediction/:id/outcome', {
        schema: { params, body: schema({ choice: str(300), feedback: str(2000, 0) }, ['choice']) },
    }, async (request) => {
        const user = request.owner, prediction = (await store.predictions(user)).find(p => p.id === request.params.id);
        if (!prediction)
            throw new ApiError(404, 'Prediction was not found.', 'NOT_FOUND');
        if (!(await store.privacy(user)).predictionsEnabled)
            throw new ApiError(403, 'Predictions are disabled in Privacy.', 'PREDICTIONS_DISABLED');
        const choice = clean(request.body.choice), feedback = request.body.feedback?.trim() ?? '';
        if (!prediction.options.includes(choice))
            throw new ApiError(400, 'Choose one of the saved options.', 'INVALID_OPTION');
        if (prediction.outcome) {
            if (prediction.outcome.choice !== choice || prediction.outcome.feedback !== feedback)
                throw new ApiError(409, 'This outcome is already recorded.', 'OUTCOME_LOCKED');
            return await snapshot(user);
        }
        const correct = prediction.choice === choice, language = (await store.profile(user)).locale, privacy = await store.privacy(user);
        await store.transaction(async () => {
            await store.run('INSERT INTO prediction_outcomes VALUES (?,?,?,?,?)', prediction.id, choice, Number(correct), feedback, now());
            if (privacy.memoryEnabled && !privacy.disabledCategories.includes('decisions')) {
                const text = language === 'ru' ? `Р’ СЃРёС‚СѓР°С†РёРё В«${prediction.situation}В» СЏ РІС‹Р±СЂР°Р»(Р°) В«${choice}В».${feedback ? ` РџРѕС‡РµРјСѓ: ${feedback}` : ''}` : `In the situation вЂњ${prediction.situation}вЂќ I chose вЂњ${choice}вЂќ.${feedback ? ` Why: ${feedback}` : ''}`;
                await store.addMemory(user, makeMemory({ text, category: 'decisions', source: language === 'ru' ? 'РўРІРѕР№ С„Р°РєС‚РёС‡РµСЃРєРёР№ РІС‹Р±РѕСЂ' : 'Your actual choice', tags: ['observed-choice'] }), prediction.id);
            }
            await store.audit(user, prediction.choice === null ? 'prediction_abstained_outcome' : correct ? 'prediction_correct' : 'prediction_wrong');
        });
        return await snapshot(user);
    });
    app.patch<{
        Body: Partial<Privacy>;
    }>('/api/privacy', {
        schema: { body: schema({ memoryEnabled: bool, predictionsEnabled: bool, sound: bool, haptics: bool, reducedMotion: bool, disabledCategories: { type: 'array', maxItems: categories.length, uniqueItems: true, items: category } }, [], 1) },
    }, async (request) => { await store.setPrivacy(request.owner, { ...await store.privacy(request.owner), ...request.body }); return await snapshot(request.owner); });
    app.post<{
        Body: {
            text: string;
        };
    }>('/api/goals', { schema: { body: schema({ text: str(1000) }, ['text']) } }, async (request) => {
        const user = request.owner;
        await requireMemory(user, 'goals');
        await store.transaction(async () => {
            const goal = id(), text = clean(request.body.text);
            await store.run('INSERT INTO goals VALUES (?,?,?,?,?)', goal, user, text, 0, now());
            await store.addMemory(user, makeMemory({ text, category: 'goals', source: (await store.profile(user)).locale === 'ru' ? 'РўРІРѕСЏ С†РµР»СЊ' : 'Your goal', tags: ['goal'] }), goal);
        });
        return await snapshot(user);
    });
    app.patch<{
        Params: {
            id: string;
        };
        Body: {
            done: boolean;
        };
    }>('/api/goals/:id', { schema: { params, body: schema({ done: bool }, ['done']) } }, async (request) => {
        if (!await store.one('SELECT id FROM goals WHERE id=? AND user_id=?', request.params.id, request.owner))
            throw new ApiError(404, 'Goal was not found.', 'NOT_FOUND');
        await requireMemory(request.owner, 'goals');
        await store.run('UPDATE goals SET done=? WHERE id=? AND user_id=?', Number(request.body.done), request.params.id, request.owner);
        return await snapshot(request.owner);
    });
    app.delete<{
        Params: {
            id: string;
        };
    }>('/api/goals/:id', { schema: { params } }, async (request) => {
        if (!await store.one('SELECT id FROM goals WHERE id=? AND user_id=?', request.params.id, request.owner))
            throw new ApiError(404, 'Goal was not found.', 'NOT_FOUND');
        await store.transaction(async () => { await store.deleteByReference(request.owner, request.params.id); await store.run('DELETE FROM goals WHERE id=? AND user_id=?', request.params.id, request.owner); });
        return await snapshot(request.owner);
    });
    app.post<{
        Body: {
            name: string;
            context: string;
        };
    }>('/api/relationships', { schema: { body: schema({ name: str(100), context: str(1000) }, ['name', 'context']) } }, async (request) => {
        const user = request.owner;
        await requireMemory(user, 'relationships');
        await store.transaction(async () => {
            const relationship = id(), name = clean(request.body.name), text = clean(request.body.context);
            await store.run('INSERT INTO relationships VALUES (?,?,?,?,?)', relationship, user, name, text, now());
            await store.addMemory(user, makeMemory({ text: `${name}: ${text}`, category: 'relationships', source: (await store.profile(user)).locale === 'ru' ? 'Р”РѕР±Р°РІР»РµРЅРЅС‹Р№ С‚РѕР±РѕР№ С‡РµР»РѕРІРµРє' : 'A person you added', tags: ['relationship'] }), relationship);
        });
        return await snapshot(user);
    });
    app.delete<{
        Params: {
            id: string;
        };
    }>('/api/relationships/:id', { schema: { params } }, async (request) => {
        if (!await store.one('SELECT id FROM relationships WHERE id=? AND user_id=?', request.params.id, request.owner))
            throw new ApiError(404, 'Person was not found.', 'NOT_FOUND');
        await store.transaction(async () => { await store.deleteByReference(request.owner, request.params.id); await store.run('DELETE FROM relationships WHERE id=? AND user_id=?', request.params.id, request.owner); });
        return await snapshot(request.owner);
    });
    app.get('/api/export', async (request, reply) => {
        reply.header('Content-Disposition', 'attachment; filename="twin-export.json"');
        return await store.export(request.owner, providerModes.get(request.owner) ?? 'local');
    });
    app.delete<{
        Body: {
            confirmation: string;
        };
    }>('/api/account', { schema: { body: schema({ confirmation: { type: 'string', const: 'DELETE' } }, ['confirmation']) } }, async (request) => {
        await store.transaction(async () => await store.run('DELETE FROM users WHERE id=?', request.owner));
        providerModes.delete(request.owner);
        return { ok: true };
    });
    return app;
}

