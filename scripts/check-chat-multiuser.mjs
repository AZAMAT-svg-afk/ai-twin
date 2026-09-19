import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const base = process.env.TWIN_API_URL || 'http://127.0.0.1:4318/api';
const accounts = [], results = [];
async function request(token, route, method = 'GET', body) {
  const response = await fetch(`${base}${route}`, {
    method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(240000),
  });
  const data = await response.json();
  assert.ok(response.ok, `${route}: ${response.status} ${data.code || ''}`);
  return data;
}
async function chat(account, question) {
  const start = Date.now();
  const state = await request(account.token, '/chat', 'POST', { text: question });
  assert.equal(state.profile.id, account.owner);
  assert.equal(state.provider, 'remote');
  const answer = state.messages.at(-1).text;
  results.push({ account: account.label, question, answer, seconds: +((Date.now() - start) / 1000).toFixed(2) });
  return answer;
}
try {
  for (const label of ['A', 'B']) {
    const created = await request(null, '/auth/register', 'POST', { name: 'Проверка', email: `multiuser-${randomUUID()}@example.test`, password: randomUUID(), locale: 'ru' });
    accounts.push({ label, token: created.token, owner: created.snapshot.profile.id });
  }
  await Promise.all([
    chat(accounts[0], 'Я изучаю Python. Учитывай это в нашем разговоре. Ответь кратко.'),
    chat(accounts[1], 'Я изучаю Rust. Учитывай это в нашем разговоре. Ответь кратко.'),
  ]);
  const answers = await Promise.all(accounts.map(account => chat(account, 'Какой язык программирования я изучаю?')));
  assert.match(answers[0], /Python|Пайтон|Питон/i);
  assert.doesNotMatch(answers[0], /Rust|Раст/i);
  assert.match(answers[1], /Rust|Раст/i);
  assert.doesNotMatch(answers[1], /Python|Пайтон|Питон/i);
  console.log(JSON.stringify(results, null, 2));
  console.log('PASS: two users receive real AI replies with independent conversation context');
} finally {
  await Promise.all(accounts.map(account => request(account.token, '/account', 'DELETE', { confirmation: 'DELETE' })));
  await writeFile(new URL('../docs/chat-multiuser-results.json', import.meta.url), JSON.stringify({ checkedAt: new Date().toISOString(), results }, null, 2) + '\n');
}
