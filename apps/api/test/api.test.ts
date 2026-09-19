import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type { Snapshot } from '@twin/core';
import { buildApp } from '../src/app.js';
import { AIProvider } from '../src/provider.js';

async function account(app: FastifyInstance, email = 'alex@example.com') {
  const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, password: 'correct-horse-battery', name: 'Alex', locale: 'ru' } });
  assert.equal(res.statusCode, 200, res.body);
  return res.json<{ token: string; snapshot: Snapshot }>();
}
function request(app: FastifyInstance, token: string, method: InjectOptions['method'], path: string, payload?: object) {
  return app.inject({ method, url: `/api${path}`, headers: { Authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
}
async function saveMemory(app: FastifyInstance, token: string, text = 'Я предпочитаю тихий вечер дома.', category = 'tastes') {
  const res = await request(app, token, 'POST', '/memories', { text, category }); assert.equal(res.statusCode, 200, res.body);
  return res.json<Snapshot>();
}
function tempDatabase() {
  const directory = mkdtempSync(join(tmpdir(), 'twin-api-test-'));
  return { path: join(directory, 'test.sqlite'), cleanup: () => {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + '\\') || resolve(directory).startsWith(resolve(tmpdir()) + '/'));
    assert.ok(directory.includes('twin-api-test-')); rmSync(directory, { recursive: true, force: true });
  } };
}

test('authentication isolates all owned resources and revokes logout sessions', async t => {
  const app = await buildApp({ dbPath: ':memory:' }); t.after(() => app.close());
  const alice = await account(app), bob = await account(app, 'bob@example.com');
  assert.equal(alice.snapshot.memories.length, 0); assert.equal(alice.snapshot.scores.understanding, 0);
  assert.equal((await app.inject('/api/state')).statusCode, 401);
  const state = await saveMemory(app, alice.token), memory = state.memories[0];
  assert.equal((await request(app, bob.token, 'GET', '/state')).json<Snapshot>().memories.length, 0);
  assert.equal((await request(app, bob.token, 'PATCH', `/memories/${memory.id}`, { text: 'Hijacked' })).statusCode, 404);
  assert.equal((await request(app, bob.token, 'DELETE', `/memories/${memory.id}`)).statusCode, 404);
  const goalRes = await request(app, alice.token, 'POST', '/goals', { text: 'Learn piano' });
  const goal = goalRes.json<Snapshot>().goals[0];
  assert.equal((await request(app, bob.token, 'PATCH', `/goals/${goal.id}`, { done: true })).statusCode, 404);
  const relRes = await request(app, alice.token, 'POST', '/relationships', { name: 'Sam', context: 'My friend' });
  const relation = relRes.json<Snapshot>().relationships[0];
  assert.equal((await request(app, bob.token, 'DELETE', `/relationships/${relation.id}`)).statusCode, 404);
  assert.equal((await request(app, bob.token, 'GET', '/export')).body.includes('My friend'), false);
  assert.equal((await request(app, alice.token, 'POST', '/auth/logout')).statusCode, 200);
  assert.equal((await request(app, alice.token, 'GET', '/state')).statusCode, 401);
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'alex@example.com', password: 'correct-horse-battery' } });
  assert.equal(login.statusCode, 200); assert.notEqual(login.json().token, alice.token);
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'alex@example.com', password: 'wrong-password' } })).statusCode, 401);
});

test('inputs reject unknown fields, whitespace, coercion, duplicate choices and excessive bodies', async t => {
  const app = await buildApp({ dbPath: ':memory:' }); t.after(() => app.close()); const { token } = await account(app);
  for (const payload of [{ text: '   ', category: 'values' }, { text: 'x', category: 'secret' }, { text: 'x', category: 'values', user_id: 'another-owner' }]) {
    assert.equal((await request(app, token, 'POST', '/memories', payload)).statusCode, 400);
  }
  assert.equal((await request(app, token, 'PATCH', '/privacy', { memoryEnabled: 'false' })).statusCode, 400);
  assert.equal((await request(app, token, 'POST', '/predict', { situation: 'Weekend?', options: ['Home', ' home '] })).statusCode, 400);
  assert.equal((await request(app, token, 'POST', '/predict', { situation: 'Weekend?', options: ['Home', 'Friends'], choice: 'Home' })).statusCode, 400);
  assert.equal((await request(app, token, 'POST', '/chat', { text: 'a'.repeat(40000) })).statusCode, 413);
  assert.equal((await request(app, token, 'DELETE', '/account', { confirmation: 'yes' })).statusCode, 400);
  assert.equal((await request(app, token, 'GET', '/state')).statusCode, 200);
});

test('correction replaces retrieval evidence, rejection removes it, forgetting physically erases sources and versions', async t => {
  const tmp = tempDatabase(); const app = await buildApp({ dbPath: tmp.path }); t.after(async () => { await app.close(); tmp.cleanup(); });
  const { token } = await account(app); let state = await saveMemory(app, token); const memory = state.memories[0];
  let chat = await request(app, token, 'POST', '/chat', { text: 'Какой вечер я предпочитаю дома?' });
  assert.ok(chat.json<Snapshot>().messages.at(-1)!.memoryIds.includes(memory.id));
  const correction = await request(app, token, 'PATCH', `/memories/${memory.id}`, { text: 'Я предпочитаю проводить вечер с друзьями.' });
  state = correction.json<Snapshot>(); assert.equal(state.memories[0].text, 'Я предпочитаю проводить вечер с друзьями.');
  assert.ok(state.memories[0].versions.some(v => v.text === memory.text));
  assert.equal(state.messages.some(m => m.role === 'assistant' && m.text.includes(memory.text)), false);
  chat = await request(app, token, 'POST', '/chat', { text: 'Какой вечер я предпочитаю?' });
  assert.equal(chat.json<Snapshot>().messages.at(-1)!.text.includes(memory.text), false);
  const rejected = await request(app, token, 'PATCH', `/memories/${memory.id}`, { rejected: true });
  assert.equal(rejected.json<Snapshot>().memories[0].active, false);
  chat = await request(app, token, 'POST', '/chat', { text: 'Какой вечер я предпочитаю?' });
  assert.deepEqual(chat.json<Snapshot>().messages.at(-1)!.memoryIds, []);
  assert.equal((await request(app, token, 'DELETE', `/memories/${memory.id}`)).statusCode, 200);
  const db = new DatabaseSync(tmp.path);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memories').get()!.n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memory_sources').get()!.n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memory_versions').get()!.n, 0);
  db.close();
  assert.equal((await request(app, token, 'GET', '/export')).body.includes('Я предпочитаю проводить вечер с друзьями.'), false);
});

test('prediction is stored before outcome, actual choice stays separate, repeated outcome cannot inflate accuracy', async t => {
  const app = await buildApp({ dbPath: ':memory:' }); t.after(() => app.close()); const { token } = await account(app);
  await saveMemory(app, token);
  const predicted = await request(app, token, 'POST', '/predict', { situation: 'Как провести вечер после насыщенной недели?', options: ['Тихий вечер дома', 'Встреча с друзьями'] });
  assert.equal(predicted.statusCode, 200, predicted.body);
  const before = predicted.json<Snapshot>().predictions[0];
  assert.equal(before.choice, 'Тихий вечер дома'); assert.equal(before.outcome, undefined);
  assert.equal(predicted.json<Snapshot>().scores.predictionCount, 0);
  const outsider = await account(app, 'outcome-outsider@example.com');
  assert.equal((await request(app, outsider.token, 'POST', `/prediction/${before.id}/outcome`, { choice: 'Встреча с друзьями' })).statusCode, 404);
  const payload = { choice: 'Встреча с друзьями', feedback: 'У друга сегодня день рождения.' };
  const outcome = await request(app, token, 'POST', `/prediction/${before.id}/outcome`, payload);
  const after = outcome.json<Snapshot>().predictions[0];
  assert.equal(after.choice, before.choice); assert.equal(after.reasoning, before.reasoning); assert.equal(after.createdAt, before.createdAt);
  assert.equal(after.outcome!.correct, false); assert.ok(after.outcome!.at >= before.createdAt);
  assert.equal(outcome.json<Snapshot>().scores.predictionCount, 1); assert.equal(outcome.json<Snapshot>().scores.accuracy, 0);
  assert.ok(outcome.json<Snapshot>().memories.some(m => m.source === 'Твой фактический выбор' && m.text.includes(payload.feedback)));
  const duplicate = await request(app, token, 'POST', `/prediction/${before.id}/outcome`, payload);
  assert.equal(duplicate.statusCode, 200); assert.equal(duplicate.json<Snapshot>().scores.predictionCount, 1);
  assert.equal(duplicate.json<Snapshot>().memories.length, outcome.json<Snapshot>().memories.length);
  assert.equal((await request(app, token, 'POST', `/prediction/${before.id}/outcome`, { choice: before.choice })).statusCode, 409);
});

test('answer idempotency and privacy apply to storage, retrieval, insights, questions and predictions', async t => {
  const app = await buildApp({ dbPath: ':memory:' }); t.after(() => app.close()); const { token } = await account(app);
  const answer = { questionId: 'tastes-first', optionId: 'quiet' };
  let state = (await request(app, token, 'POST', '/answers', answer)).json<Snapshot>();
  assert.equal(state.memories.length, 1);
  state = (await request(app, token, 'POST', '/answers', answer)).json<Snapshot>(); assert.equal(state.memories.length, 1);
  assert.equal((await request(app, token, 'POST', '/answers', { ...answer, optionId: 'social' })).statusCode, 409);
  state = (await request(app, token, 'PATCH', '/privacy', { disabledCategories: ['tastes', 'relationships'] })).json<Snapshot>();
  assert.equal(state.scores.categories.tastes, 0); assert.equal(state.insights.some(i => i.memoryIds.includes(state.memories[0].id)), false);
  assert.notEqual(state.question?.category, 'tastes');
  assert.equal((await request(app, token, 'POST', '/memories', { text: 'Secret', category: 'tastes' })).statusCode, 403);
  assert.equal((await request(app, token, 'POST', '/relationships', { name: 'Pat', context: 'Private' })).statusCode, 403);
  state = (await request(app, token, 'POST', '/chat', { text: 'Как провести тихий вечер дома?' })).json<Snapshot>();
  assert.deepEqual(state.messages.at(-1)!.memoryIds, []);
  await request(app, token, 'PATCH', '/privacy', { memoryEnabled: false, predictionsEnabled: false });
  assert.equal((await request(app, token, 'POST', '/answers', { questionId: 'values-first', optionId: 'freedom' })).statusCode, 403);
  assert.equal((await request(app, token, 'POST', '/goals', { text: 'Goal' })).statusCode, 403);
  assert.equal((await request(app, token, 'POST', '/predict', { situation: 'Weekend?', options: ['Home', 'Friends'] })).statusCode, 403);
  assert.equal((await request(app, token, 'GET', '/state')).json<Snapshot>().question, null);
  // Erasure remains available even with collection disabled.
  assert.equal((await request(app, token, 'DELETE', `/memories/${state.memories[0].id}`)).statusCode, 200);
});

test('account data persists across process-style restarts; tokens/passwords are hashed; account deletion cascades every table', async () => {
  const tmp = tempDatabase(); let app = await buildApp({ dbPath: tmp.path });
  try {
    const { token, snapshot } = await account(app); const user = snapshot.profile.id;
    await saveMemory(app, token, 'Persistent memory.', 'values');
    await request(app, token, 'POST', '/goals', { text: 'Persistent goal' });
    await request(app, token, 'POST', '/relationships', { name: 'Sam', context: 'Colleague' });
    await request(app, token, 'POST', '/chat', { text: 'What do you know?' });
    await app.close(); app = await buildApp({ dbPath: tmp.path });
    const state = (await request(app, token, 'GET', '/state')).json<Snapshot>();
    assert.equal(state.profile.id, user); assert.equal(state.goals.length, 1); assert.equal(state.relationships.length, 1); assert.equal(state.messages.length, 2);
    const db = new DatabaseSync(tmp.path);
    const credentials = db.prepare('SELECT password_hash FROM users').get()!;
    assert.match(String(credentials.password_hash), /^scrypt:/); assert.equal(String(credentials.password_hash).includes('correct-horse'), false);
    assert.notEqual(db.prepare('SELECT token_hash FROM sessions').get()!.token_hash, token);
    const exported = await request(app, token, 'GET', '/export');
    assert.equal(exported.statusCode, 200); assert.equal(exported.body.includes('password_hash'), false); assert.equal(exported.body.includes(token), false);
    assert.equal((await request(app, token, 'DELETE', '/account', { confirmation: 'DELETE' })).statusCode, 200);
    assert.equal((await request(app, token, 'GET', '/state')).statusCode, 401);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    for (const table of tables) {
      const tableName = String(table.name); assert.match(tableName, /^[a-z_]+$/);
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${tableName}`).get()!.n, 0, tableName);
    }
    db.close();
  } finally { await app.close(); tmp.cleanup(); }
});

test('explicit demo accounts are independent and logout erases only that demo', async t => {
  const app = await buildApp({ dbPath: ':memory:' }); t.after(() => app.close());
  const real = await account(app);
  const a = (await app.inject({ method: 'POST', url: '/api/auth/demo', payload: { locale: 'en' } })).json<{ token: string; snapshot: Snapshot }>();
  const b = (await app.inject({ method: 'POST', url: '/api/auth/demo', payload: { locale: 'ru' } })).json<{ token: string; snapshot: Snapshot }>();
  assert.equal(a.snapshot.profile.demo, true); assert.notEqual(a.snapshot.profile.id, b.snapshot.profile.id);
  assert.equal(a.snapshot.memories.length, 3); assert.ok(a.snapshot.memories.every(m => m.source === 'Demo answer'));
  await request(app, a.token, 'DELETE', `/memories/${a.snapshot.memories[0].id}`);
  assert.equal((await request(app, b.token, 'GET', '/state')).json<Snapshot>().memories.length, 3);
  assert.equal((await request(app, real.token, 'GET', '/state')).json<Snapshot>().memories.length, 0);
  await request(app, a.token, 'POST', '/auth/logout');
  assert.equal((await request(app, a.token, 'GET', '/state')).statusCode, 401);
  assert.equal((await request(app, b.token, 'GET', '/state')).statusCode, 200);
});

test('expired sessions are rejected and request rate is bounded', async t => {
  const tmp = tempDatabase(); const app = await buildApp({ dbPath: tmp.path, rateLimit: 5 }); t.after(async () => { await app.close(); tmp.cleanup(); });
  const { token } = await account(app);
  const db = new DatabaseSync(tmp.path); db.prepare('UPDATE sessions SET expires_at=?').run('2000-01-01T00:00:00.000Z'); db.close();
  assert.equal((await request(app, token, 'GET', '/state')).statusCode, 401);
  let last = 0;
  for (let i = 0; i < 7; i++) last = (await app.inject('/api/health')).statusCode;
  assert.equal(last, 429);
});

test('remote gateway receives only eligible evidence and rejects invented or altered citations with honest local fallback', async t => {
  let captured: any; let malicious = true;
  const provider = new AIProvider({ endpoint: 'http://localhost:9999/gateway', fetch: (async (_url, init) => {
    captured = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ quotes: malicious ? [{ memoryId: 'invented', text: 'You are a surgeon.' }] : [{ memoryId: captured.evidence[0].id, text: captured.evidence[0].text }] }), { status: 200 });
  }) as typeof fetch });
  const app = await buildApp({ dbPath: ':memory:', provider }); t.after(() => app.close()); const { token } = await account(app);
  await saveMemory(app, token); await saveMemory(app, token, 'Мой секретный друг — Саша.', 'relationships');
  await request(app, token, 'PATCH', '/privacy', { disabledCategories: ['relationships'] });
  let state = (await request(app, token, 'POST', '/chat', { text: 'Какой вечер я предпочитаю дома?' })).json<Snapshot>();
  assert.equal(state.provider, 'local'); assert.equal(state.messages.at(-1)!.text.includes('surgeon'), false);
  assert.equal(JSON.stringify(captured).includes('Саша'), false); assert.equal('user_id' in captured, false);
  malicious = false;
  state = (await request(app, token, 'POST', '/chat', { text: 'Какой вечер я предпочитаю дома?' })).json<Snapshot>();
  assert.equal(state.provider, 'remote'); assert.ok(state.messages.at(-1)!.memoryIds.length > 0);
});

test('privacy changes during a provider request prevent stale evidence from being stored', async t => {
  let unblock!: () => void; let started!: () => void;
  const pending = new Promise<void>(r => { unblock = r; }); const entered = new Promise<void>(r => { started = r; });
  const provider = new AIProvider({ endpoint: 'http://localhost:9999/gateway', fetch: (async (_url, init) => {
    const input = JSON.parse(String(init?.body)); started(); await pending;
    return new Response(JSON.stringify({ quotes: [{ memoryId: input.evidence[0].id, text: input.evidence[0].text }] }));
  }) as typeof fetch });
  const app = await buildApp({ dbPath: ':memory:', provider }); t.after(() => app.close()); const { token } = await account(app);
  await saveMemory(app, token);
  const response = request(app, token, 'POST', '/chat', { text: 'Какой вечер я предпочитаю дома?' });
  // Fastify injection starts when awaited / then-ed.
  const result = response.then(r => r); await entered;
  await request(app, token, 'PATCH', '/privacy', { memoryEnabled: false }); unblock();
  const state = (await result).json<Snapshot>();
  assert.equal(state.provider, 'local'); assert.deepEqual(state.messages.at(-1)!.memoryIds, []);
  assert.equal(state.messages.at(-1)!.text.includes('Я предпочитаю тихий вечер дома.'), false);
});

test('a recorded mistake teaches the next same-context forecast without rewriting history; forgetting removes the signal', async t => {
  const app = await buildApp({ dbPath: ':memory:' }); t.after(() => app.close());
  const { token } = await account(app);
  await saveMemory(app, token, 'Я предпочитаю кофе.');
  const input = { situation: 'Какой напиток я выберу?', options: ['Кофе', 'Чай'] };
  const first = (await request(app, token, 'POST', '/predict', input)).json<Snapshot>().predictions[0];
  assert.equal(first.choice, 'Кофе');
  const learned = (await request(app, token, 'POST', `/prediction/${first.id}/outcome`, { choice: 'Чай', feedback: 'Хочу меньше кофеина.' })).json<Snapshot>();
  const signal = learned.memories.find(memory => memory.tags.includes('observed-choice'))!;
  assert.ok(signal);
  const again = (await request(app, token, 'POST', '/predict', input)).json<Snapshot>();
  assert.equal(again.predictions[0].choice, 'Чай');
  assert.ok(again.predictions[0].memoryIds.includes(signal.id));
  assert.equal(again.predictions.find(prediction => prediction.id === first.id)!.outcome!.correct, false);
  assert.equal(again.scores.accuracy, 0);
  await request(app, token, 'DELETE', `/memories/${signal.id}`);
  const forgotten = (await request(app, token, 'POST', '/predict', input)).json<Snapshot>();
  assert.equal(forgotten.predictions[0].choice, 'Кофе');
  assert.equal(forgotten.scores.predictionCount, 1);
});

test('clearing chat or revoking a session while a model reply is pending cannot recreate erased messages', async t => {
  for (const action of ['clear', 'logout'] as const) await t.test(action, async sub => {
    let release!: () => void, entered!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const provider = new AIProvider({ endpoint:'http://localhost:9999/gateway', fetch:(async (_url, init) => {
      const input = JSON.parse(String(init?.body)); entered(); await blocked;
      return new Response(JSON.stringify({ quotes:[{memoryId:input.evidence[0].id,text:input.evidence[0].text}] }));
    }) as typeof fetch });
    const app = await buildApp({ dbPath:':memory:', provider }); sub.after(() => app.close());
    const { token } = await account(app); await saveMemory(app, token);
    const pending = request(app, token, 'POST', '/chat', {text:'Какой вечер я предпочитаю дома?'}).then(result => result);
    await started;
    const erased = await request(app, token, action === 'clear' ? 'DELETE' : 'POST', action === 'clear' ? '/chat' : '/auth/logout');
    assert.equal(erased.statusCode, 200); release();
    assert.equal((await pending).statusCode, action === 'clear' ? 409 : 401);
    const login = await app.inject({method:'POST',url:'/api/auth/login',payload:{email:'alex@example.com',password:'correct-horse-battery'}});
    assert.equal(login.statusCode, 200);
    assert.deepEqual(login.json<{snapshot:Snapshot}>().snapshot.messages, []);
  });
});
