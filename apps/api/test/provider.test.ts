import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalPrediction, defaultPrivacy, makeMemory, type Memory } from '@twin/core';
import { AIProvider, providerOptionsFromEnv } from '../src/provider.js';

const memory = makeMemory({ text: 'I prefer a quiet evening at home.', category: 'tastes', source: 'Added by you' });
const context = { memories: [memory], privacy: { ...defaultPrivacy }, locale: 'en' as const };
const query = 'What evening do I prefer at home?';
const nativeCitation = (source: Memory = memory) => ({
  type: 'content_block_location', document_index: 0, document_title: 'Saved memory 1',
  start_block_index: 0, end_block_index: 1, cited_text: source.text,
});
const nativeReply = (citations: unknown[] = [nativeCitation()]) => ({
  type: 'message', role: 'assistant', stop_reason: 'end_turn',
  content: [{ type: 'text', text: 'Your preference suggests keeping this evening quiet and familiar', citations }, { type: 'text', text: '.' }],
});
const json = (value: unknown) => new Response(JSON.stringify(value));

test('environment selects providers explicitly, preserves existing gateway setup, and keeps keys server-side', () => {
  const secret = 'test-only-anthropic-key';
  assert.equal(new AIProvider(providerOptionsFromEnv({ ANTHROPIC_API_KEY: secret })).configured, false);
  assert.equal(new AIProvider(providerOptionsFromEnv({ LLM_PROVIDER: 'anthropic' })).configured, false);
  assert.equal(new AIProvider(providerOptionsFromEnv({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: '  ' })).configured, false);
  assert.equal(new AIProvider(providerOptionsFromEnv({ LLM_PROVIDER: 'local', LLM_GATEWAY_URL: 'https://example.invalid', ANTHROPIC_API_KEY: secret })).configured, false);
  const direct = providerOptionsFromEnv({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: secret, LLM_API_KEY: 'wrong-gateway-key', LLM_GATEWAY_URL: 'https://example.invalid', LLM_MODEL: 'operator-model' });
  assert.equal(direct.apiKey, secret); assert.equal(direct.endpoint, undefined); assert.equal(direct.model, 'operator-model');
  const gateway = providerOptionsFromEnv({ LLM_GATEWAY_URL: 'https://example.invalid/gateway', LLM_API_KEY: 'test-gateway-key' });
  assert.equal(gateway.provider, 'gateway'); assert.equal(new AIProvider(gateway).configured, true);
  assert.throws(() => providerOptionsFromEnv({ LLM_PROVIDER: 'typo' }), /LLM_PROVIDER/);
  assert.throws(() => new AIProvider({ endpoint: 'http://example.invalid' }), /HTTPS/);
  assert.throws(() => new AIProvider({ endpoint: 'https://user:secret@example.invalid' }), /credentials/);
  assert.throws(() => new AIProvider(providerOptionsFromEnv({ LLM_TIMEOUT_MS: 'invalid' })), /LLM_TIMEOUT_MS/);
});

test('direct Anthropic generates a cited interpretation and sends only filtered current evidence', async () => {
  let capturedUrl = '', captured: any, headers: Headers | undefined;
  const provider = new AIProvider({ provider: 'anthropic', apiKey: 'test-only-key', model: 'operator-selected-model', fetch: (async (url, init) => {
    capturedUrl = String(url); captured = JSON.parse(String(init?.body)); headers = new Headers(init?.headers);
    assert.equal(init?.redirect, 'error'); assert.ok(init?.signal);
    return json(nativeReply());
  }) as typeof fetch });
  const privateMemory = makeMemory({ text: 'A private evening with secret person Sam.', category: 'relationships', source: 'Private source label' });
  const result = await provider.reply(query, { ...context, memories: [memory, privateMemory], privacy: { ...defaultPrivacy, disabledCategories: ['relationships'] } });
  assert.equal(capturedUrl, 'https://api.anthropic.com/v1/messages');
  assert.equal(headers?.get('x-api-key'), 'test-only-key'); assert.equal(headers?.get('anthropic-version'), '2023-06-01');
  assert.equal(headers?.get('authorization'), null); assert.equal(captured.model, 'operator-selected-model');
  assert.equal(captured.messages.length, 1); assert.equal(captured.messages[0].content.length, 2);
  const document = captured.messages[0].content[0];
  assert.deepEqual(document.source, { type: 'content', content: [{ type: 'text', text: memory.text }] });
  assert.deepEqual(document.citations, { enabled: true });
  assert.equal(JSON.stringify(captured).includes('Sam'), false); assert.equal(JSON.stringify(captured).includes(memory.id), false);
  assert.equal(JSON.stringify(captured).includes('test-only-key'), false); assert.equal(JSON.stringify(captured).includes('Private source label'), false);
  assert.equal(result.provider, 'remote'); assert.deepEqual(result.result.memoryIds, [memory.id]);
  assert.match(result.result.text, /A possible interpretation/); assert.match(result.result.text, /keeping this evening quiet and familiar/);
});

test('direct Anthropic rejects uncited, fabricated, partial, duplicate and malformed references', async t => {
  const variants: Record<string, unknown> = {
    'unknown document': nativeReply([{ ...nativeCitation(), document_index: 99 }]),
    'negative document': nativeReply([{ ...nativeCitation(), document_index: -1 }]),
    'fractional document': nativeReply([{ ...nativeCitation(), document_index: 0.5 }]),
    'altered quote': nativeReply([{ ...nativeCitation(), cited_text: 'I prefer parties.' }]),
    'partial quote': nativeReply([{ ...nativeCitation(), cited_text: 'a quiet evening' }]),
    'wrong offsets': nativeReply([{ ...nativeCitation(), end_block_index: 2 }]),
    'wrong citation type': nativeReply([{ ...nativeCitation(), type: 'char_location' }]),
    'duplicate citation': nativeReply([nativeCitation(), nativeCitation()]),
    'missing citation': nativeReply([]),
    'uncited appended claim': { ...nativeReply(), content: [...nativeReply().content, { type: 'text', text: 'You are a surgeon.' }] },
    'truncated answer': { ...nativeReply(), stop_reason: 'max_tokens' },
    'refusal': { ...nativeReply(), stop_reason: 'refusal' },
    'unexpected tool': { ...nativeReply(), content: [{ type: 'tool_use', name: 'send_data', input: {} }] },
  };
  for (const [name, payload] of Object.entries(variants)) await t.test(name, async () => {
    const provider = new AIProvider({ provider: 'anthropic', apiKey: 'test-only-key', fetch: (async () => json(payload)) as typeof fetch });
    const result = await provider.reply(query, context);
    assert.equal(result.provider, 'local'); assert.equal(result.result.text.includes('keeping this evening quiet and familiar'), false);
    assert.equal(result.result.text.includes('surgeon'), false);
  });
});

test('no provider request is sent with disabled collection, no evidence, or missing credentials', async () => {
  let calls = 0;
  const fetcher = (async () => { calls++; return json(nativeReply()); }) as typeof fetch;
  const provider = new AIProvider({ provider: 'anthropic', apiKey: 'test-only-key', fetch: fetcher });
  assert.equal((await provider.reply(query, { ...context, memories: [] })).provider, 'local');
  assert.equal((await provider.reply(query, { ...context, privacy: { ...defaultPrivacy, memoryEnabled: false } })).provider, 'local');
  assert.equal((await provider.reply(query, { ...context, privacy: { ...defaultPrivacy, disabledCategories: ['tastes'] } })).provider, 'local');
  assert.equal((await new AIProvider({ provider: 'anthropic', fetch: fetcher }).reply(query, context)).provider, 'local');
  await provider.predict('Evening?', ['Home', 'Friends'], { ...context, privacy: { ...defaultPrivacy, predictionsEnabled: false } });
  assert.equal(calls, 0);
});

test('provider deadlines cover a stalled connection and body; errors and oversized responses fall back', async t => {
  for (const mode of ['anthropic', 'gateway'] as const) await t.test(mode, async () => {
    let signal: AbortSignal | undefined | null, bodyCancelled = false;
    const settings = { provider: mode, apiKey: 'test-only-key', endpoint: 'http://localhost:9999/gateway', timeoutMs: 15 };
    const stalledConnection = new AIProvider({ ...settings, fetch: (async (_url, init) => { signal = init?.signal; return new Promise<Response>(() => {}); }) as typeof fetch });
    assert.equal((await stalledConnection.reply(query, context)).provider, 'local'); assert.equal(signal?.aborted, true);
    const stalledBody = new AIProvider({ ...settings, fetch: (async () => new Response(new ReadableStream({ cancel() { bodyCancelled = true; } }))) as typeof fetch });
    assert.equal((await stalledBody.reply(query, context)).provider, 'local'); assert.equal(bodyCancelled, true);
    for (const response of [new Response('unavailable', { status: 503 }), new Response('invalid json'), new Response('x'.repeat(32769))]) {
      const failing = new AIProvider({ ...settings, fetch: (async () => response) as typeof fetch });
      assert.equal((await failing.reply(query, context)).provider, 'local');
    }
  });
});

test('direct predictions use structured tool output, exact quotes, local support and confidence caps', async () => {
  const situation = 'How should I spend the evening?', options = ['Quiet evening at home', 'Party with friends'];
  const local = createLocalPrediction(situation, options, context.memories, context.privacy, context.locale);
  assert.equal(local.choice, options[0]);
  let captured: any; let chosen = options[0]; let quoted = memory.text;
  const provider = new AIProvider({ provider: 'anthropic', apiKey: 'test-only-key', fetch: (async (_url, init) => {
    captured = JSON.parse(String(init?.body));
    return json({ type: 'message', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'submit_prediction', input: {
      choice: chosen, confidence: 0.99, quotes: [{ memoryId: memory.id, text: quoted }],
    } }] });
  }) as typeof fetch });
  let result = await provider.predict(situation, options, context);
  assert.equal(result.provider, 'remote'); assert.equal(result.result.choice, options[0]); assert.ok(result.result.confidence <= local.confidence);
  assert.equal(captured.tool_choice.name, 'submit_prediction'); assert.equal(captured.tool_choice.disable_parallel_tool_use, true);
  assert.deepEqual(result.result.memoryIds, [memory.id]);
  chosen = options[1]; result = await provider.predict(situation, options, context);
  assert.equal(result.provider, 'local'); assert.equal(result.result.choice, options[0]);
  chosen = options[0]; quoted = 'I prefer parties.';
  assert.equal((await provider.predict(situation, options, context)).provider, 'local');
});
