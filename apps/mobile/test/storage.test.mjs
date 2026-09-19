import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

// Exercise the actual client module with controllable platform storage latency.
// Transpilation replaces no application code; require only substitutes the
// native adapters that cannot run inside Node.
const source = readFileSync(new URL('../src/api.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
const addressModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/server-address.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module: addressModule, exports: addressModule.exports, URL });

const A = 'session-account-a-aaaaaaaaaaaaaaaa';
const B = 'session-account-b-bbbbbbbbbbbbbbbb';
const sample = name => ({ profile: { id: name }, memories: [{ text: `${name} private memory` }] });

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(shared = {}) {
  const data = shared.data ?? new Map();
  const credentials = shared.credentials ?? new Map();
  const webStorage = shared.webStorage ?? new Map();
  const requests = [];
  let intercept = async () => {};
  const storage = {
    async getItem(key) { await intercept('get', key); return data.get(key) ?? null; },
    async setItem(key, value) { await intercept('set', key, value); data.set(key, value); },
    async removeItem(key) { await intercept('remove', key); data.delete(key); },
  };
  const secure = {
    async getItemAsync(key) { await intercept('credential-get', key); return credentials.get(key) ?? null; },
    async setItemAsync(key, value) { await intercept('credential-set', key, value); credentials.set(key, value); },
    async deleteItemAsync(key) { await intercept('credential-remove', key); credentials.delete(key); },
  };
  const adapters = { 'react-native': { Platform: { OS: shared.platform ?? 'ios' } }, 'expo-secure-store': secure, '@react-native-async-storage/async-storage': storage, './server-address': addressModule.exports };
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports, require: name => {
    assert.ok(name in adapters, `Unexpected runtime dependency: ${name}`);
    return adapters[name];
  }, sessionStorage: { getItem: key => webStorage.get(key) ?? null, setItem: (key, value) => webStorage.set(key, value), removeItem: key => webStorage.delete(key) }, process: { env: { EXPO_PUBLIC_API_URL: shared.server ?? 'https://first.example.com/api' } }, URL, setTimeout, clearTimeout, AbortController, fetch: async (url, options) => {
    requests.push({ url, ...options });
    if (shared.fetch) return shared.fetch(url, options);
    return { ok: true, json: async () => ({ ok: true, provider: 'remote', ai: { status: 'ready' } }) };
  } });
  return {
    api: module.exports, data, credentials, webStorage, requests,
    block(operation, target) {
      const started = deferred();
      const release = deferred();
      intercept = async (kind, key) => {
        if (kind === operation && key === target) {
          intercept = async () => {};
          started.resolve();
          await release.promise;
        }
      };
      return { started: started.promise, release: release.resolve };
    },
  };
}

async function signedIn() {
  const f = fixture();
  await f.api.setSession(A);
  await f.api.cache.enable(true);
  return f;
}

test('session generation invalidates pending UI work synchronously', async () => {
  const { api } = fixture();
  const before = api.getSessionGeneration();
  const login = api.setSession(A);
  assert.equal(api.getSessionGeneration(), before + 1);
  await login;
  const logout = api.setSession(null);
  assert.equal(api.getSessionGeneration(), before + 2);
  await logout;
});

test('restoring a session retains opt-in; a new sign-in resets it', async () => {
  const f = await signedIn();
  await f.api.cache.write(sample('A'));
  const restored = fixture(f);
  assert.equal(await restored.api.restoreSession(), A);
  assert.equal(await restored.api.cache.enabled(), true);
  assert.equal((await restored.api.cache.read()).profile.id, 'A');
  await restored.api.setSession(B);
  assert.equal(await restored.api.cache.enabled(), false);
  assert.equal(await restored.api.cache.read(), null);
  assert.equal(f.data.has('twin.snapshot'), false);
});

test('sign-out purges a snapshot whose storage write was already in flight', async () => {
  const f = await signedIn();
  const gate = f.block('set', 'twin.snapshot');
  const write = f.api.cache.write(sample('A'));
  await gate.started;
  const logout = f.api.setSession(null);
  gate.release();
  await Promise.all([write, logout]);
  assert.equal(f.data.has('twin.snapshot'), false);
  assert.equal(f.data.get('twin.offline'), 'false');
  assert.equal(f.credentials.has('twin.session'), false);
});

test('disabling offline copies purges an in-flight snapshot write', async () => {
  const f = await signedIn();
  const gate = f.block('set', 'twin.snapshot');
  const write = f.api.cache.write(sample('A'));
  await gate.started;
  const disable = f.api.cache.enable(false);
  gate.release();
  await Promise.all([write, disable]);
  assert.equal(f.data.has('twin.snapshot'), false);
  assert.equal(await f.api.cache.enabled(), false);
  assert.equal(await f.api.cache.read(), null);
});

test('queued old-account writes cannot inherit the next account owner or consent', async () => {
  const f = await signedIn();
  const gate = f.block('set', 'twin.snapshot');
  const first = f.api.cache.write(sample('A'));
  await gate.started;
  const queued = f.api.cache.write(sample('A-later'));
  const nextAccount = f.api.setSession(B);
  gate.release();
  await Promise.all([first, queued, nextAccount]);
  assert.equal(f.data.has('twin.snapshot'), false);
  await f.api.cache.write(sample('B-before-consent'));
  assert.equal(f.data.has('twin.snapshot'), false);
  await f.api.cache.enable(true);
  await f.api.cache.write(sample('B'));
  const stored = JSON.parse(f.data.get('twin.snapshot'));
  assert.equal(stored.owner, B.slice(-16));
  assert.equal(stored.snapshot.profile.id, 'B');
});

test('an offline read already in flight returns no data after sign-out starts', async () => {
  const f = await signedIn();
  await f.api.cache.write(sample('A'));
  const gate = f.block('get', 'twin.snapshot');
  const read = f.api.cache.read();
  await gate.started;
  const logout = f.api.setSession(null);
  gate.release();
  assert.equal(await read, null);
  await logout;
});

test('a delayed session restore cannot overwrite a newer sign-in', async () => {
  const f = fixture({ credentials: new Map([['twin.session', A]]) });
  const gate = f.block('credential-get', 'twin.session');
  const restore = f.api.restoreSession();
  await gate.started;
  const login = f.api.setSession(B);
  gate.release();
  assert.equal(await restore, B);
  await login;
  assert.equal(await f.api.restoreSession(), B);
});

test('bodyless requests omit JSON Content-Type so deletion and logout reach the handler', async () => {
  const f = await signedIn();
  await f.api.request('/memories/m1', 'DELETE');
  await f.api.request('/chat', 'DELETE');
  await f.api.request('/auth/logout', 'POST');
  await f.api.request();
  for (const request of f.requests) {
    assert.equal(request.headers['Content-Type'], undefined);
    assert.equal(request.body, undefined);
    assert.equal(request.headers.Authorization, `Bearer ${A}`);
  }
});

test('requests with a body include matching JSON content and Content-Type', async () => {
  const f = await signedIn();
  await f.api.request('/memories', 'POST', { text: 'A private memory', category: 'values' });
  assert.equal(f.requests[0].headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(f.requests[0].body), { text: 'A private memory', category: 'values' });
});

test('changing servers clears credentials immediately and purges old offline data', async () => {
  const f = await signedIn();
  await f.api.cache.write(sample('A'));
  const previous = f.api.getSessionGeneration();
  const change = f.api.setServerAddress('https://second.example.com/api');
  assert.equal(f.api.getSessionGeneration(), previous + 1);
  await f.api.request('/state');
  assert.equal(f.requests[0].url, 'https://second.example.com/api/state');
  assert.equal(f.requests[0].headers.Authorization, undefined, 'old credentials never reach the new server');
  await change;
  assert.equal(await f.api.cache.read(), null);
  assert.equal(await f.api.cache.enabled(), false);
  assert.equal(f.credentials.has('twin.session'), false);
  assert.equal(f.data.has('twin.snapshot'), false);
  const reopened = fixture(f);
  await reopened.api.restoreServerAddress();
  assert.equal(reopened.api.getServerAddress(), 'https://second.example.com/api');
  assert.equal(await reopened.api.restoreSession(), null);
});

test('a credential from another server cannot restore after a new build changes its default URL', async () => {
  const f = await signedIn();
  const another = fixture({ ...f, server: 'https://other.example.com/api' });
  assert.equal(await another.api.restoreSession(), null);
  await another.api.request('/state');
  assert.equal(another.requests[0].headers.Authorization, undefined);
  assert.equal(await another.api.cache.read(), null);
});

test('the public Android update migrates the preview address and removes local credentials and offline data', async () => {
  const preview = 'http://192.168.0.177:4318/api';
  const publicServer = 'https://ai-twins.netlify.app/api';
  for (const savedOverride of [false, true]) {
    const old = fixture({ server: preview, platform: 'android' });
    await old.api.setSession(A);
    await old.api.cache.enable(true);
    await old.api.cache.write(sample('private-preview-account'));
    if (savedOverride) old.data.set('twin.server', preview);
    const update = fixture({ ...old, platform: 'android', server: publicServer });
    assert.equal(await update.api.restoreServerAddress(), publicServer);
    assert.equal(await update.api.restoreSession(), null);
    assert.equal(update.credentials.has('twin.session'), false);
    assert.equal(update.data.has('twin.session.server'), false);
    assert.equal(update.data.has('twin.snapshot'), false);
    assert.equal(update.data.has('twin.server'), false);
    assert.equal(await update.api.cache.enabled(), false);
    await update.api.request('/state');
    assert.equal(update.requests[0].url, publicServer + '/state');
    assert.equal(update.requests[0].headers.Authorization, undefined);
  }
});

test('the public Android update preserves custom servers and their sessions', async () => {
  for (const custom of ['https://custom.example.com/api', 'http://192.168.0.178:4318/api']) {
    const old = fixture({ platform: 'android' });
    await old.api.setServerAddress(custom);
    await old.api.setSession(A);
    await old.api.cache.enable(true);
    await old.api.cache.write(sample('custom-account'));
    const update = fixture({ ...old, platform: 'android', server: 'https://ai-twins.netlify.app/api' });
    assert.equal(await update.api.restoreServerAddress(), custom);
    assert.equal(await update.api.restoreSession(), A);
    assert.equal((await update.api.cache.read()).profile.id, 'custom-account');
    await update.api.request('/state');
    assert.equal(update.requests[0].url, custom + '/state');
    assert.equal(update.requests[0].headers.Authorization, `Bearer ${A}`);
  }
});

test('preview migration never redirects web clients or builds configured for another server', async () => {
  const preview = 'http://192.168.0.177:4318/api';
  for (const config of [{ platform: 'web', server: 'https://ai-twins.netlify.app/api' }, { platform: 'android', server: 'https://another.example.com/api' }]) {
    const old = fixture({ ...config, server: preview });
    await old.api.setSession(A);
    old.data.set('twin.server', preview);
    const update = fixture({ ...old, ...config });
    assert.equal(await update.api.restoreServerAddress(), preview);
    assert.equal(await update.api.restoreSession(), A);
  }
});

test('a delayed preview restore cannot clear a newer custom-server sign-in', async () => {
  const f = fixture({ platform: 'android', server: 'https://ai-twins.netlify.app/api', data: new Map([['twin.server', 'http://192.168.0.177:4318/api']]) });
  const gate = f.block('get', 'twin.server');
  const restore = f.api.restoreServerAddress();
  await gate.started;
  const change = f.api.setServerAddress('https://custom.example.com/api');
  const signIn = f.api.setSession(B);
  gate.release();
  await Promise.all([restore, change, signIn]);
  assert.equal(f.api.getServerAddress(), 'https://custom.example.com/api');
  assert.equal(await f.api.restoreSession(), B);
});

test('probing a candidate server is anonymous and does not change the active connection', async () => {
  const f = await signedIn();
  const health = await f.api.testServerConnection('https://candidate.example.com');
  assert.equal(health.ai.status, 'ready');
  assert.equal(f.requests[0].url, 'https://candidate.example.com/api/health');
  assert.equal(f.requests[0].headers, undefined);
  assert.equal(f.requests[0].redirect, 'error');
  assert.equal(f.api.getServerAddress(), 'https://first.example.com/api');
  await f.api.request();
  assert.equal(f.requests[1].headers.Authorization, `Bearer ${A}`);
});

test('a server change in another browser tab cannot rebind this tab credential', async () => {
  const first = fixture({ platform: 'web' });
  await first.api.setSession(A);
  const second = fixture({ platform: 'web', data: first.data });
  await second.api.setServerAddress('https://second.example.com/api');
  await second.api.setSession(B);
  const reloaded = fixture({ platform: 'web', data: first.data, webStorage: first.webStorage });
  await reloaded.api.restoreServerAddress();
  assert.equal(reloaded.api.getServerAddress(), 'https://second.example.com/api');
  assert.equal(await reloaded.api.restoreSession(), null);
  await reloaded.api.request('/state');
  assert.equal(reloaded.requests[0].headers.Authorization, undefined);
});

test('a failed network request reports an actionable connection code', async () => {
  const f = fixture({ fetch: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(f.api.request('/auth/demo', 'POST', {}), { code: 'SERVER_UNREACHABLE' });
});

test('chat can wait for a cold model while reads and chat deletion still time out promptly', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture({ fetch: (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }) });
  const chat = assert.rejects(f.api.request('/chat', 'POST', { text: 'Hello' }), { code: 'SERVER_TIMEOUT' });
  const read = assert.rejects(f.api.request('/state'), { code: 'SERVER_TIMEOUT' });
  const clear = assert.rejects(f.api.request('/chat', 'DELETE'), { code: 'SERVER_TIMEOUT' });
  t.mock.timers.tick(25000);
  await Promise.all([read, clear]);
  assert.equal(f.requests[0].signal.aborted, false, 'a loading model must not lose its request at 25 seconds');
  t.mock.timers.tick(214999);
  assert.equal(f.requests[0].signal.aborted, false);
  t.mock.timers.tick(1);
  await chat;
  assert.equal(f.requests[0].signal.aborted, true, 'chat must still have a finite deadline');
});
