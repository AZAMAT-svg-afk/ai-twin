import assert from 'node:assert/strict';
import test from 'node:test';
import { AIQueueError, GenerationQueue, queueOptionsFromEnv } from '../src/generation-queue.js';
import { AIProvider } from '../src/provider.js';
import { buildApp } from '../src/app.js';

test('generation capacity stays bounded, FIFO tasks retain their own input, and errors release the slot', async () => {
  const queue = new GenerationQueue({ maxConcurrent: 1, maxQueue: 2 });
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const order: string[] = [];
  const first = queue.run(async () => { order.push('alice'); await waiting; return 'alice result'; });
  const second = queue.run(async () => { order.push('bob'); return 'bob result'; });
  const third = queue.run(async () => { order.push('carol'); throw new Error('ordinary task failure'); });
  const thirdCheck = assert.rejects(third, /ordinary task failure/);
  await assert.rejects(queue.run(async () => 'overflow'), AIQueueError);
  assert.deepEqual(order, ['alice']); release();
  assert.equal(await first, 'alice result'); assert.equal(await second, 'bob result'); await thirdCheck;
  assert.deepEqual(order, ['alice', 'bob', 'carol']);
  assert.equal(await queue.run(async () => 'next'), 'next');
});

test('expired queued work is removed without executing or consuming later capacity', async () => {
  const queue = new GenerationQueue({ maxConcurrent: 1, maxQueue: 1, queueTimeoutMs: 15 });
  let release!: () => void; let expiredRan = false;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const first = queue.run(async () => waiting);
  await assert.rejects(queue.run(async () => { expiredRan = true; }), AIQueueError);
  release(); await first;
  assert.equal(expiredRan, false); assert.equal(await queue.run(async () => 'usable'), 'usable');
});

test('queue configuration is bounded and environment controlled', () => {
  const options = queueOptionsFromEnv({ LLM_MAX_CONCURRENT: '2', LLM_MAX_QUEUE: '4', LLM_QUEUE_TIMEOUT_MS: '30000' });
  assert.deepEqual(options, { maxConcurrent: 2, maxQueue: 4, queueTimeoutMs: 30000 });
  assert.doesNotThrow(() => new GenerationQueue(options));
  assert.throws(() => new GenerationQueue({ maxConcurrent: 0 }), /LLM_MAX_CONCURRENT/);
  assert.throws(() => new GenerationQueue({ maxQueue: 101 }), /LLM_MAX_QUEUE/);
  assert.throws(() => new GenerationQueue({ queueTimeoutMs: 60001 }), /LLM_QUEUE_TIMEOUT_MS/);
});

test('queued users cannot revive erased context or revoked sessions; queue overflow is an explicit retryable response', async t => {
  for (const action of ['clear', 'privacy', 'forget', 'correct', 'logout', 'delete-account'] as const) await t.test(action, async sub => {
    let release!: () => void; let entered!: () => void; let calls = 0;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const provider = new AIProvider({ provider: 'ollama', fetch: (async (_url, init) => {
      if (init?.method === 'GET') return new Response(JSON.stringify({ models: [{ name: 'qwen3.5:4b' }] }));
      calls++; const input = JSON.parse(String(init?.body)); entered(); await blocked;
      return new Response(JSON.stringify({ done: true, message: { role: 'assistant', content: `Answer for ${input.messages.at(-1).content}` } }));
    }) as typeof fetch });
    const app = await buildApp({ dbPath: ':memory:', provider, generationQueue: { maxConcurrent: 1, maxQueue: 1 } }); sub.after(() => app.close());
    const account = async (email: string) => (await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, password: 'test-password-safe', name: 'Test', locale: 'en' } })).json<{ token: string }>();
    const alice = await account('alice@example.invalid'), bob = await account('bob@example.invalid'), carol = await account('carol@example.invalid');
    const request = (token: string, method: 'POST' | 'DELETE' | 'PATCH', url: string, payload?: any) => app.inject({ method, url: `/api${url}`, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
    const bobMemory = (await request(bob.token, 'POST', '/memories', { text: 'Bob private project is Lantern.', category: 'goals' })).json().memories[0];
    const active = request(alice.token, 'POST', '/chat', { text: 'Alice private question' }).then(r => r); await started;
    const queued = request(bob.token, 'POST', '/chat', { text: 'Bob private question' }).then(r => r);
    // A second same-owner request proves the first one reached the server and is holding its per-user lock.
    const concurrent = await request(bob.token, 'POST', '/chat', { text: 'Bob second tab' }); assert.equal(concurrent.json().code, 'CHAT_BUSY');
    const overflow = await request(carol.token, 'POST', '/chat', { text: 'Carol question' });
    assert.equal(overflow.statusCode, 503); assert.equal(overflow.json().code, 'AI_BUSY'); assert.equal(overflow.headers['retry-after'], '10');
    if (action === 'clear') await request(bob.token, 'DELETE', '/chat');
    if (action === 'privacy') await request(bob.token, 'PATCH', '/privacy', { memoryEnabled: false });
    if (action === 'forget') await request(bob.token, 'DELETE', `/memories/${bobMemory.id}`);
    if (action === 'correct') await request(bob.token, 'PATCH', `/memories/${bobMemory.id}`, { text: 'Bob project is now Beacon.' });
    if (action === 'logout') await request(bob.token, 'POST', '/auth/logout');
    if (action === 'delete-account') await request(bob.token, 'DELETE', '/account', { confirmation: 'DELETE' });
    release(); assert.equal((await active).statusCode, 200);
    const discarded = await queued;
    const revoked = action === 'logout' || action === 'delete-account';
    assert.equal(discarded.statusCode, revoked ? 401 : 409);
    assert.equal(discarded.json().code, revoked ? 'UNAUTHORIZED' : action === 'clear' ? 'CHAT_CLEARED' : 'CONTEXT_CHANGED');
    assert.equal(calls, 1);
    const carolNext = await request(carol.token, 'POST', '/chat', { text: 'Carol new question' });
    assert.equal(carolNext.statusCode, 200); assert.equal(calls, 2);
    assert.equal(carolNext.body.includes('Alice private question'), false); assert.equal(carolNext.body.includes('Bob private question'), false);
  });
});
