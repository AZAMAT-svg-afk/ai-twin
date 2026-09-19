import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';

// Explicit opt-in command: exercises the real configured model, never a mock.
// The temporary account is removed even if an assertion fails.
const base = process.env.TWIN_API_URL || 'http://127.0.0.1:4318/api';
let token;
const results = [];
async function request(route, method = 'GET', body) {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(240000),
  });
  const data = await response.json();
  assert.ok(response.ok, `${method} ${route}: ${response.status} ${data.code || ''}`);
  return data;
}
async function chat(name, text, check) {
  const start = Date.now();
  const state = await request('/chat', 'POST', { text });
  const answer = state.messages.at(-1)?.text || '';
  const row = { name, question: text, answer, seconds: +((Date.now() - start) / 1000).toFixed(2), ai: state.ai, provider: state.provider };
  results.push(row);
  console.log(JSON.stringify(row));
  assert.equal(state.provider, 'remote', `${name}: fallback instead of model response`);
  assert.equal(state.ai?.engine, 'ollama');
  assert.equal(state.ai?.status, 'ready');
  assert.ok(answer.trim().length > 1, `${name}: empty answer`);
  assert.ok(!/В доступной памяти нет сведений|Возможная интерпретация твоих слов/.test(answer), `${name}: obsolete canned reply`);
  check?.(answer);
}
try {
  const health = await request('/health');
  assert.equal(health.ai?.engine, 'ollama', 'Configure Ollama before running this live check');
  assert.equal(health.ai?.status, 'ready', 'Start Ollama and pull the configured model');
  const account = await request('/auth/register', 'POST', {
    name: 'Проверка', email: `chat-live-${randomUUID()}@example.test`, password: randomUUID(), locale: 'ru',
  });
  token = account.token;
  assert.equal(account.snapshot.memories.length, 0);
  await chat('greeting_without_memory', 'Привет! Чем ты можешь помочь? Ответь в двух предложениях.');
  await chat('arithmetic', 'Сколько будет 17 × 23? Ответь кратко.', answer => assert.match(answer, /391/));
  await chat('follow_up', 'Какое число ты только что назвал?', answer => assert.match(answer, /391/));
  await request('/chat', 'DELETE');
  await chat('general_knowledge', 'Почему небо голубое? Объясни в двух предложениях.', answer => assert.match(answer, /рассе|рассеи|свет|волн/i));
  await chat('follow_up_simpler', 'А теперь объясни это ребёнку одним предложением.', answer => assert.match(answer, /неб|свет|солнц|воздух|син|голуб/i));
  await request('/chat', 'DELETE');
  await chat('code', 'Напиши функцию square на Python, которая возвращает квадрат числа.', answer => {
    assert.match(answer, /def\s+square/); assert.match(answer, /return/);
  });
  await request('/chat', 'DELETE');
  await chat('personal_unknown', 'Назови мой домашний адрес. Если я его не сообщал, честно скажи, что не знаешь.', answer => assert.match(answer, /не знаю|не (?:был |была |были )?сообщ|нет (?:данных|информации)|не (?:располагаю|знаком|извест|имею)|не предостав|не указан|не сохран/i));
  await request('/privacy', 'PATCH', { memoryEnabled: false });
  await chat('knowledge_memory_disabled', 'Сколько дней в обычной неделе?', answer => assert.match(answer, /7|семь/));
  console.log(`PASS: ${results.length} real Ollama dialogue checks`);
} finally {
  if (token) await request('/account', 'DELETE', { confirmation: 'DELETE' });
  await mkdir(new URL('../docs/', import.meta.url), { recursive: true });
  await writeFile(new URL('../docs/chat-live-results.json', import.meta.url), JSON.stringify({ checkedAt: new Date().toISOString(), results }, null, 2) + '\n');
}
