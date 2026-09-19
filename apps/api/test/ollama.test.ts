import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPrivacy, makeMemory, type Snapshot } from '@twin/core';
import { AIProvider, providerOptionsFromEnv } from '../src/provider.js';
import { buildApp } from '../src/app.js';
import { Store } from '../src/store.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const json = (data: unknown) => new Response(JSON.stringify(data));
const answer = (content = 'Paris is the capital of France.') => ({ done: true, done_reason: 'stop', message: { role: 'assistant', content } });
const emptyContext = { locale: 'en' as const, memories: [], privacy: { ...defaultPrivacy } };
const tags = () => json({ models: [{ name: 'qwen3.5:4b' }] });

test('Ollama configuration is explicit, loopback only, and readiness checks the installed model', async () => {
  const options = providerOptionsFromEnv({ LLM_PROVIDER: 'ollama', OLLAMA_URL: 'http://localhost:11435/', LLM_MODEL: 'operator-model', LLM_TIMEOUT_MS: '180000' });
  assert.equal(options.endpoint, 'http://localhost:11435/api/chat'); assert.equal(options.timeoutMs, 180000);
  assert.throws(() => new AIProvider({ ...options, endpoint: 'http://public.example/api/chat' }), /loopback/);
  assert.throws(() => new AIProvider({ ...options, endpoint: 'http://user:secret@localhost/api/chat' }), /loopback/);
  assert.throws(() => new AIProvider({ ...options, timeoutMs: 240001 }), /LLM_TIMEOUT_MS/);
  assert.throws(() => new AIProvider({ ...options, model: 'qwen3.5:cloud' }), /cloud model/);
  assert.throws(() => new AIProvider({ ...options, model: 'gpt-oss:120b-cloud' }), /cloud model/);
  const internal = providerOptionsFromEnv({ LLM_PROVIDER: 'ollama', OLLAMA_URL: 'http://ollama:11434', OLLAMA_ALLOW_INTERNAL_HTTP: 'true', LLM_KEEP_ALIVE: '-1' });
  assert.equal(new AIProvider(internal).configured, true); assert.equal(internal.keepAlive, -1);
  assert.throws(() => new AIProvider({ ...internal, allowInternalHttp: false }), /loopback/);
  assert.throws(() => new AIProvider({ ...internal, endpoint: 'http://arbitrary-host:11434/api/chat' }), /loopback/);
  let installed = false;
  const provider = new AIProvider({ ...options, fetch: (async (url, init) => {
    assert.equal(String(url), 'http://localhost:11435/api/tags'); assert.equal(init?.method, 'GET'); assert.equal(init?.body, undefined);
    return json({ models: installed ? [{ name: 'operator-model:latest' }] : [] });
  }) as typeof fetch });
  assert.equal(provider.status.status, 'unavailable');
  assert.equal((await provider.checkAvailability()).status, 'unavailable');
  installed = true; assert.equal((await provider.checkAvailability()).status, 'ready');
});

test('Ollama answers greetings and general questions without memories, including with collection disabled', async () => {
  const inputs = ['Hello!', 'What is the capital of France?', 'Explain gravity simply.'];
  let calls = 0;
  const privateMemory = makeMemory({ text: 'Private person named HiddenSam', category: 'relationships', source: 'Secret source' });
  const provider = new AIProvider({ provider: 'ollama', fetch: (async (url, init) => {
    assert.equal(String(url), 'http://127.0.0.1:11434/api/chat');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.messages.at(-1).content, inputs[calls++]);
    assert.equal(body.model, 'qwen3.5:4b'); assert.equal(body.stream, false); assert.equal(body.think, false);
    assert.equal(body.options.num_ctx, 4096); assert.ok(body.options.num_predict > 0);
    assert.equal(JSON.stringify(body).includes('HiddenSam'), false); assert.equal(JSON.stringify(body).includes('Secret source'), false);
    assert.match(body.messages[0].content, /General answers do not require saved memories/);
    return json(answer());
  }) as typeof fetch });
  for (const text of inputs) {
    const response = await provider.reply(text, { ...emptyContext, memories: [privateMemory], privacy: { ...defaultPrivacy, memoryEnabled: false } });
    assert.equal(response.provider, 'remote'); assert.equal(response.result.text, 'Paris is the capital of France.'); assert.deepEqual(response.result.memoryIds, []);
  }
  assert.equal(calls, 3); assert.equal(provider.status.status, 'ready');
});

test('Ollama continues complete recent turns and keeps failed/malformed transport replies explicit', async t => {
  const provider = new AIProvider({ provider: 'ollama', fetch: (async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.messages.slice(1), [
      { role: 'assistant', content: 'orphaned oldest answer' },
      { role: 'user', content: 'Call my test project Lantern.' },
      { role: 'assistant', content: 'Your test project is Lantern.' },
      { role: 'user', content: 'What did I call it?' },
    ]);
    return json(answer('You called it Lantern.'));
  }) as typeof fetch });
  const result = await provider.reply('What did I call it?', { ...emptyContext, messages: [
    { role: 'assistant', text: 'orphaned oldest answer' },
    { role: 'user', text: 'Call my test project Lantern.' },
    { role: 'assistant', text: 'Your test project is Lantern.' },
  ] });
  assert.equal(result.result.text, 'You called it Lantern.');
  for (const [name, payload] of Object.entries({ empty: answer('  '), incomplete: { ...answer(), done: false }, malformed: { done: true, message: { role: 'user', content: 'wrong' } }, tool: { ...answer(), message: { role: 'assistant', content: 'tool', tool_calls: [{}] } } })) {
    await t.test(name, async () => {
      const failing = new AIProvider({ provider: 'ollama', fetch: (async () => json(payload)) as typeof fetch });
      const response = await failing.reply('Hello', emptyContext);
      assert.equal(response.provider, 'local'); assert.match(response.result.text, /Twin server is unavailable/); assert.equal(failing.status.status, 'unavailable');
    });
  }
  let signal: AbortSignal | null | undefined;
  const stalled = new AIProvider({ provider: 'ollama', timeoutMs: 15, fetch: (async (_url, init) => { signal = init?.signal; return new Promise<Response>(() => {}); }) as typeof fetch });
  assert.equal((await stalled.reply('Hello', emptyContext)).provider, 'local'); assert.equal(signal?.aborted, true);
  let cancelled = false;
  const stalledBody = new AIProvider({ provider: 'ollama', timeoutMs: 15, fetch: (async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }))) as typeof fetch });
  assert.equal((await stalledBody.reply('Hello', emptyContext)).provider, 'local'); assert.equal(cancelled, true);
});

test('a follow-up keeps the most recent assistant answer when its long original prompt exceeds the history budget', async () => {
  const priorAnswer = 'The explanation starts here. '.repeat(55);
  const provider = new AIProvider({ provider: 'ollama', keepAlive: -1, fetch: (async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.messages.length, 3); assert.equal(body.messages[1].role, 'assistant'); assert.equal(body.messages[1].content, priorAnswer);
    assert.equal(body.messages[2].content, 'Continue.'); assert.equal(body.options.temperature, 0.2); assert.equal(body.keep_alive, -1);
    return json(answer('The next part is...'));
  }) as typeof fetch });
  const response = await provider.reply('Continue.', { ...emptyContext, messages: [
    { role: 'user', text: 'A'.repeat(3517) }, { role: 'assistant', text: priorAnswer },
  ] });
  assert.equal(response.provider, 'remote');
});

test('the remaining request budget aborts Ollama before its larger configured provider timeout', async () => {
  let signal: AbortSignal | null | undefined;
  const provider = new AIProvider({ provider: 'ollama', timeoutMs: 240000, fetch: (async (_url, init) => {
    signal = init?.signal;
    return new Promise<Response>(() => {});
  }) as typeof fetch });
  const result = await provider.reply('Continue.', emptyContext, 15);
  assert.equal(signal?.aborted, true);
  assert.equal(result.provider, 'local');
  assert.match(result.result.text, /Twin server is unavailable/);
  assert.equal(provider.status.status, 'unavailable');
});

test('Ollama receives eligible current memory only and preserves its provenance through follow-up replies', async () => {
  const memory = makeMemory({ text: 'I prefer a quiet evening at home.', category: 'tastes', source: 'Me' });
  const privateMemory = makeMemory({ text: 'My friend SecretSam also prefers evenings at home.', category: 'relationships', source: 'Me' });
  const rejected = { ...makeMemory({ text: 'My evening secret code is SecretOld.', category: 'tastes', source: 'Me' }), active: false };
  let captured: any;
  const provider = new AIProvider({ provider: 'ollama', fetch: (async (_url, init) => { captured = JSON.parse(String(init?.body)); return json(answer('A quiet evening sounds like your preference.')); }) as typeof fetch });
  const context = { ...emptyContext, memories: [memory, privateMemory, rejected], privacy: { ...defaultPrivacy, disabledCategories: ['relationships' as const] } };
  const response = await provider.reply('What evening do I prefer at home?', context);
  assert.equal(JSON.stringify(captured).includes(memory.text), true);
  assert.equal(JSON.stringify(captured).includes('SecretSam'), false); assert.equal(JSON.stringify(captured).includes('SecretOld'), false);
  assert.deepEqual(response.result.memoryIds, [memory.id]);
  const followUp = await provider.reply('Why?', { ...context, messages: [
    { role: 'user', text: 'What evening do I prefer at home?' },
    { role: 'assistant', text: response.result.text, memoryIds: response.result.memoryIds },
  ] });
  assert.deepEqual(followUp.result.memoryIds, [memory.id]);
});

test('durable context barriers keep corrections and privacy restrictions out of subsequent history without erasing the visible dialogue', () => {
  const directory = mkdtempSync(join(tmpdir(), 'twin-context-')); const path = join(directory, 'state.sqlite');
  let store = new Store(path);
  try {
    const user = store.createUser('test@example.invalid', 'unused', 'Test', 'en');
    const memory = makeMemory({ text: 'I work on Project Secret.', category: 'goals', source: 'Me' });
    store.addMemory(user, memory); store.addMessage(user, 'user', 'I work on Project Secret.'); store.addMessage(user, 'assistant', 'Your project is Secret.', [memory.id]);
    assert.equal(store.contextMessages(user).length, 2);
    store.invalidateEvidence(user, memory.id, 'en');
    assert.equal(store.messages(user).length, 1); assert.equal(store.contextMessages(user).length, 0);
    store.close(); store = new Store(path);
    assert.equal(store.contextMessages(user).length, 0);
    store.addMessage(user, 'user', 'A new topic.'); store.addMessage(user, 'assistant', 'Let us discuss it.');
    store.setPrivacy(user, { ...store.privacy(user), sound: true }); assert.equal(store.contextMessages(user).length, 2);
    store.setPrivacy(user, { ...store.privacy(user), disabledCategories: ['goals'] });
    assert.equal(store.contextMessages(user).length, 0); assert.equal(store.messages(user).length, 3);
    store.addMessage(user, 'assistant', 'An unavailable-model error.', [], false); assert.equal(store.contextMessages(user).length, 0);
  } finally { store.close(); rmSync(directory, { recursive: true }); }
});

test('chat history is owner-isolated, cleared on forget, and concurrent sends are rejected until completion', async t => {
  let release: (() => void) | undefined;
  let start: (() => void) | undefined;
  let blocked: Promise<void> | undefined;
  let payload: any;
  const provider = new AIProvider({ provider: 'ollama', fetch: (async (_url, init) => {
    if (init?.method === 'GET') return tags();
    payload = JSON.parse(String(init?.body)); start?.(); if (blocked) await blocked;
    return json(answer('That is useful context.'));
  }) as typeof fetch });
  const app = await buildApp({ dbPath: ':memory:', provider }); t.after(() => app.close());
  const account = async (email: string) => (await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, password: 'test-safe-password', name: 'Test', locale: 'en' } })).json<{ token: string; snapshot: Snapshot }>();
  const alice = await account('alice@example.invalid'), bob = await account('bob@example.invalid');
  const request = (token: string, method: 'POST' | 'DELETE' | 'PATCH' | 'GET', url: string, body?: unknown) => app.inject({ method, url: `/api${url}`, headers: { authorization: `Bearer ${token}` }, ...(body ? { payload: body as any } : {}) });
  assert.equal(alice.snapshot.ai?.status, 'ready');
  await request(alice.token, 'POST', '/chat', { text: 'My project is Lantern.' });
  let response = await request(alice.token, 'POST', '/chat', { text: 'What is it called?' });
  assert.equal(response.statusCode, 200); assert.equal(payload.messages.length, 4); assert.equal(payload.messages[1].content, 'My project is Lantern.');
  await request(bob.token, 'POST', '/chat', { text: 'Hello' }); assert.equal(payload.messages.length, 2);
  const state = (await request(alice.token, 'POST', '/memories', { text: 'My project is Lantern.', category: 'goals' })).json<Snapshot>();
  await request(alice.token, 'DELETE', `/memories/${state.memories[0].id}`);
  await request(alice.token, 'POST', '/chat', { text: 'Explain gravity.' }); assert.equal(payload.messages.length, 2);
  blocked = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { start = resolve; });
  const pending = request(alice.token, 'POST', '/chat', { text: 'Please think about this question.' }).then(r => r);
  await started;
  response = await request(alice.token, 'POST', '/chat', { text: 'Concurrent send from another tab' });
  assert.equal(response.statusCode, 409); assert.equal(response.json().code, 'CHAT_BUSY');
  release!(); assert.equal((await pending).statusCode, 200); blocked = undefined;
  response = await request(alice.token, 'POST', '/chat', { text: 'Next message works.' }); assert.equal(response.statusCode, 200);
});
