import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const module = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/server-address.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module, exports: module.exports, URL });
const { defaultServerAddress, normalizeServerAddress } = module.exports;

test('phone browser and Expo Go use the development computer address rather than phone localhost', () => {
  assert.equal(defaultServerAddress({ platform: 'web', development: true, browserUrl: 'http://192.168.0.177:8081/path' }), 'http://192.168.0.177:4318/api');
  assert.equal(defaultServerAddress({ platform: 'android', development: true, nativeScriptUrl: 'http://192.168.0.177:8081/index.bundle?platform=android' }), 'http://192.168.0.177:4318/api');
});

test('web production uses same-origin API and standalone Android requires a configured server', () => {
  assert.equal(defaultServerAddress({ platform: 'web', development: false, browserUrl: 'https://twin.example.com/home' }), 'https://twin.example.com/api');
  assert.equal(defaultServerAddress({ platform: 'web', development: false, configured: '/api', browserUrl: 'https://twin.example.com/home' }), 'https://twin.example.com/api');
  assert.equal(defaultServerAddress({ platform: 'android', development: false, configured: '/api' }), '');
  assert.equal(defaultServerAddress({ platform: 'web', development: false, configured: 'bad-value', browserUrl: 'https://twin.example.com' }), '');
  assert.equal(defaultServerAddress({ platform: 'android', development: false, nativeScriptUrl: 'file:///android_asset/index.android.bundle' }), '');
  assert.equal(defaultServerAddress({ platform: 'android', development: false }), '');
  assert.equal(defaultServerAddress({ platform: 'web', development: true, configured: 'https://api.example.com/api/', browserUrl: 'http://localhost:8081' }), 'https://api.example.com/api');
});

test('server addresses require HTTPS publicly and reject credentials or URL suffixes', () => {
  assert.equal(normalizeServerAddress(' https://twin.example.com/ '), 'https://twin.example.com/api');
  assert.equal(normalizeServerAddress('http://10.0.0.8:4318/api'), 'http://10.0.0.8:4318/api');
  for (const bad of ['http://public.example.com/api', 'https://user:secret@example.com/api', 'https://example.com/api?key=secret', 'https://example.com/api#hash', 'javascript:alert(1)', '/api', '']) {
    assert.throws(() => normalizeServerAddress(bad), /INVALID_SERVER_URL/);
  }
});
