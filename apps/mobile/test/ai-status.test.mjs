import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function loadModule(path) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports });
  return module.exports;
}
const { aiPresentation } = loadModule('../src/ai-status.ts');
const { dictionaries } = loadModule('../src/i18n.ts');

for (const locale of ['ru', 'en']) {
  const t = dictionaries[locale];
  test(`${locale}: a configured Ollama model is distinct from memory-only fallback`, () => {
    const connected = aiPresentation({ provider: 'local', ai: { engine: 'ollama', model: 'qwen3.5:4b', status: 'ready' } }, t);
    assert.equal(connected.ready, true);
    assert.equal(connected.label, t.ollamaMode);
    assert.equal(connected.body, t.ollamaBody);
    const fallback = aiPresentation({ provider: 'local' }, t);
    assert.equal(fallback.ready, false);
    assert.equal(fallback.title, t.localTitle);
    assert.notEqual(fallback.label, connected.label);
  });
  test(`${locale}: failed model status overrides an earlier remote response`, () => {
    const unavailable = aiPresentation({ provider: 'remote', ai: { engine: 'ollama', status: 'unavailable' } }, t);
    assert.equal(unavailable.ready, false);
    assert.equal(unavailable.label, t.aiUnavailable);
    assert.equal(unavailable.body, t.ollamaUnavailableBody);
    const external = aiPresentation({ provider: 'remote', ai: { engine: 'anthropic', status: 'unavailable' } }, t);
    assert.equal(external.body, t.aiUnavailableBody);
  });
  test(`${locale}: legacy external snapshots remain usable`, () => {
    const status = aiPresentation({ provider: 'remote' }, t);
    assert.equal(status.ready, true);
    assert.equal(status.label, t.remoteMode);
    assert.equal(status.ollama, false);
  });
}
